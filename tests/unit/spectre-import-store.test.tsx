// @vitest-environment jsdom
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ToastProvider } from '../../src/stores/toast-store';
import { DialogProvider } from '../../src/stores/dialog-store';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import {
  SpectreImportProvider,
  useOptionalSpectreImportActions,
  useOptionalSpectreImportSession,
} from '../../src/stores/spectre-import-store';
import { useFileImport } from '../../src/hooks/use-file-import';
import type { WebkitDirectoryEntry, WebkitEntry, WebkitFileEntry } from '../../src/hooks/drop-transfer';
import type { SpectreFolderFile } from '../../src/domain/parsers/spectre';

const FIXTURES = resolve('tests/fixtures/spectre');

function fixtureFile(relPath: string, name: string): File {
  const buf = readFileSync(resolve(FIXTURES, relPath));
  return new File([buf], name, { type: 'application/octet-stream' });
}

function makeWrapper() {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <ToastProvider>
        <DialogProvider>
          <AggregateWorkspaceProvider>
            <SpectreImportProvider>{children}</SpectreImportProvider>
          </AggregateWorkspaceProvider>
        </DialogProvider>
      </ToastProvider>
    );
  };
}

function makeFakeDirEntry(name: string, files: readonly File[], onReadEntries?: () => void): WebkitDirectoryEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let sent = false;
      return {
        readEntries: (cb) => {
          onReadEntries?.();
          if (sent) {
            cb([]);
            return;
          }
          sent = true;
          const entries: WebkitFileEntry[] = files.map((file) => ({
            name: file.name,
            isFile: true,
            isDirectory: false,
            file: (success) => success(file),
          }));
          cb(entries as readonly WebkitEntry[]);
        },
      };
    },
  };
}

describe('SpectreImportProvider multi-file/multi-folder opening, race safety, and context stability', () => {
  it('combines multiple Spectre files into one dialog session and reports unreadable files by name', async () => {
    const { result } = renderHook(
      () => ({
        actions: useOptionalSpectreImportActions(),
        session: useOptionalSpectreImportSession(),
        workspace: useAggregateWorkspace(),
        importFiles: useFileImport(),
      }),
      { wrapper: makeWrapper() },
    );

    const acFile = fixtureFile('rc-filter/binary/myac.ac', 'myac.ac');
    const tranFile = fixtureFile('rc-filter/binary/tran1.tran.tran', 'tran1.tran.tran');
    // Corrupt PSF ASCII header (detected as psfascii by HEADER + quoted line, fails full header parse)
    const brokenFile = new File(['HEADER\n"PSFversion" "1.00"\nTYPE\n"bad" STRUCT(\n'], 'broken.ac');

    await act(async () => {
      await result.current.importFiles([acFile, tranFile, brokenFile]);
      // Allow openSpectreFiles microtasks to settle
      await new Promise((r) => setTimeout(r, 20));
    });

    const session = result.current.session;
    expect(session).not.toBeNull();
    expect(session?.entries.length).toBe(2);
    expect(new Set(session?.entries.map((e) => e.id)).size).toBe(2);
    expect(session?.entries[0]?.displayName).toContain('myac.ac');
    expect(session?.entries[1]?.displayName).toContain('tran1.tran.tran');

    // The unreadable file is reported by name rather than silently dropped.
    expect(result.current.workspace.state.files.importErrors).toContainEqual(
      expect.objectContaining({ fileName: 'broken.ac' }),
    );
  });

  it('combines multiple dropped folders into one dialog session with unique entry IDs', async () => {
    const { result } = renderHook(
      () => ({
        actions: useOptionalSpectreImportActions(),
        session: useOptionalSpectreImportSession(),
      }),
      { wrapper: makeWrapper() },
    );

    const dirA = makeFakeDirEntry('runA', [fixtureFile('rc-filter/binary/myac.ac', 'myac.ac')]);
    const dirB = makeFakeDirEntry('runB', [fixtureFile('rc-filter/binary/myac.ac', 'myac.ac')]);

    await act(async () => {
      await result.current.actions?.openSpectreDirectoryEntries([dirA, dirB]);
    });

    const session = result.current.session;
    expect(session).not.toBeNull();
    expect(session?.entries.length).toBe(2);
    expect(new Set(session?.entries.map((e) => e.id)).size).toBe(2);
    expect(session?.entries[0]?.displayName).toBe('runA/myac');
    expect(session?.entries[1]?.displayName).toBe('runB/myac');
  });

  it('prevents a slow older inspection from overwriting a newer session or reopening after close', async () => {
    const { result } = renderHook(
      () => ({
        actions: useOptionalSpectreImportActions(),
        session: useOptionalSpectreImportSession(),
        workspace: useAggregateWorkspace(),
      }),
      { wrapper: makeWrapper() },
    );

    const acBuf = readFileSync(resolve(FIXTURES, 'rc-filter/binary/myac.ac'));
    const acAb = acBuf.buffer.slice(acBuf.byteOffset, acBuf.byteOffset + acBuf.byteLength);
    const tranBuf = readFileSync(resolve(FIXTURES, 'rc-filter/binary/tran1.tran.tran'));
    const tranAb = tranBuf.buffer.slice(tranBuf.byteOffset, tranBuf.byteOffset + tranBuf.byteLength);

    let resolveSlowHead: ((buf: ArrayBuffer) => void) | null = null;
    const slowHandle: SpectreFolderFile = {
      name: 'slow_ac.ac',
      relativePath: 'slow_ac.ac',
      size: acAb.byteLength,
      readHead: () => new Promise<ArrayBuffer>((res) => { resolveSlowHead = res; }),
      readAll: async () => acAb,
    };
    const fastHandle: SpectreFolderFile = {
      name: 'fast_tran.tran.tran',
      relativePath: 'fast_tran.tran.tran',
      size: tranAb.byteLength,
      readHead: async (n) => tranAb.slice(0, Math.min(tranAb.byteLength, n)),
      readAll: async () => tranAb,
    };

    // Start slow folder open #1, then immediately start fast folder open #2.
    const actions = result.current.actions;
    expect(actions).not.toBeNull();
    if (!actions) return;

    let slowPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      slowPromise = actions.openSpectreFolderFiles([slowHandle], 'slow-folder');
      await actions.openSpectreFolderFiles([fastHandle], 'fast-folder');
    });

    expect(result.current.session?.sourceLabel).toBe('fast-folder');

    // Now let slow open #1 finish: it must NOT replace fast-folder!
    await act(async () => {
      resolveSlowHead?.(acAb.slice(0, 4096));
      await slowPromise;
    });
    expect(result.current.session?.sourceLabel).toBe('fast-folder');

    // Now test closing while a slow inspection is in flight: must NOT reopen after close.
    let resolveSlow2: ((buf: ArrayBuffer) => void) | null = null;
    const slowHandle2: SpectreFolderFile = {
      name: 'slow2.ac',
      relativePath: 'slow2.ac',
      size: acAb.byteLength,
      readHead: () => new Promise<ArrayBuffer>((res) => { resolveSlow2 = res; }),
      readAll: async () => acAb,
    };

    let slowPromise2: Promise<void> = Promise.resolve();
    await act(async () => {
      slowPromise2 = actions.openSpectreFolderFiles([slowHandle2], 'slow-folder-2');
      actions.closeSession();
    });
    expect(result.current.session).toBeNull();

    await act(async () => {
      resolveSlow2?.(new ArrayBuffer(0)); // even an empty/erroring slow folder must not report stale error or reopen
      await slowPromise2;
    });
    expect(result.current.session).toBeNull();
    expect(result.current.workspace.state.files.importErrors).toHaveLength(0);
  });

  it('cancels an in-flight dropped directory walk when closed', async () => {
    const { result } = renderHook(
      () => ({
        actions: useOptionalSpectreImportActions(),
        session: useOptionalSpectreImportSession(),
      }),
      { wrapper: makeWrapper() },
    );

    const fileA = fixtureFile('rc-filter/binary/myac.ac', 'myac.ac');
    const secondFileRead = vi.fn();
    let releaseFirstFile: ((f: File) => void) | null = null;

    const slowDir: WebkitDirectoryEntry = {
      name: 'slow-dir',
      isFile: false,
      isDirectory: true,
      createReader: () => {
        let sent = false;
        return {
          readEntries: (cb) => {
            if (sent) { cb([]); return; }
            sent = true;
            const e1: WebkitFileEntry = {
              name: 'first.ac',
              isFile: true,
              isDirectory: false,
              file: (ok) => { releaseFirstFile = ok; },
            };
            const e2: WebkitFileEntry = {
              name: 'second.ac',
              isFile: true,
              isDirectory: false,
              file: (ok) => { secondFileRead(); ok(fileA); },
            };
            cb([e1, e2]);
          },
        };
      },
    };

    const actions = result.current.actions;
    expect(actions).not.toBeNull();
    if (!actions) return;

    let walkPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      walkPromise = actions.openSpectreDirectoryEntries([slowDir]);
      actions.closeSession();
    });

    await act(async () => {
      releaseFirstFile?.(fileA);
      await walkPromise;
    });

    expect(secondFileRead).not.toHaveBeenCalled();
    expect(result.current.session).toBeNull();
  });

  it('keeps actions context reference stable when opening and closing a session', async () => {
    const { result } = renderHook(
      () => ({
        actions: useOptionalSpectreImportActions(),
        session: useOptionalSpectreImportSession(),
      }),
      { wrapper: makeWrapper() },
    );

    const initialActions = result.current.actions;
    const initialDirHandler = initialActions?.openSpectreDirectoryEntries;

    await act(async () => {
      await result.current.actions?.openSpectreFile(fixtureFile('rc-filter/binary/myac.ac', 'myac.ac'));
    });
    expect(result.current.session).not.toBeNull();
    expect(result.current.actions).toBe(initialActions);
    expect(result.current.actions?.openSpectreDirectoryEntries).toBe(initialDirHandler);

    await act(async () => {
      result.current.actions?.closeSession();
    });
    expect(result.current.session).toBeNull();
    expect(result.current.actions).toBe(initialActions);
    expect(result.current.actions?.openSpectreDirectoryEntries).toBe(initialDirHandler);
  });

  it('combines loose Spectre files and dropped results folders into one session and reports failures without losing items', async () => {
    const { result } = renderHook(
      () => ({
        actions: useOptionalSpectreImportActions(),
        session: useOptionalSpectreImportSession(),
        workspace: useAggregateWorkspace(),
      }),
      { wrapper: makeWrapper() },
    );

    const looseAc = fixtureFile('rc-filter/binary/myac.ac', 'myac.ac');
    const dirGood = makeFakeDirEntry('runA', [fixtureFile('rc-filter/binary/tran1.tran.tran', 'tran1.tran.tran')]);
    const dirEmpty = makeFakeDirEntry('not-spectre', [new File(['hello'], 'notes.txt')]);

    await act(async () => {
      await result.current.actions?.openSpectreMixed([looseAc], [dirGood, dirEmpty], undefined, true, true);
    });

    const session = result.current.session;
    expect(session).not.toBeNull();
    expect(session?.sourceLabel).toBe('1 file and 1 folder');
    expect(session?.entries).toHaveLength(2);
    expect(new Set(session?.entries.map((e) => e.id)).size).toBe(2);
    expect(session?.entries[0]?.displayName).toContain('myac.ac');
    expect(session?.entries[1]?.displayName).toContain('runA/');
    expect(result.current.workspace.state.files.importErrors).toContainEqual(
      expect.objectContaining({ fileName: 'not-spectre' }),
    );
  });
});
