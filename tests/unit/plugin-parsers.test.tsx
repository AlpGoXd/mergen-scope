// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from '../../src/stores/toast-store';
import { DialogProvider } from '../../src/stores/dialog-store';
import { ShortcutProvider } from '../../src/stores/shortcut-store';
import { SharedHoverProvider } from '../../src/stores/shared-hover-store';
import { PointerReadoutProvider } from '../../src/stores/pointer-readout-store';
import { PaneViewProvider } from '../../src/stores/pane-view-store';
import {
  AggregateWorkspaceProvider,
  snapshotFromWorkspace,
  useAggregateWorkspace,
} from '../../src/stores/aggregate-workspace-store';
import { SpectreImportProvider, useOptionalSpectreImportSession } from '../../src/stores/spectre-import-store';
import { PluginProvider, usePlugins } from '../../src/stores/plugin-store';
import { PluginParseProvider } from '../../src/stores/plugin-parse-store';
import { useFileState } from '../../src/stores/file-store';
import { useTraceState } from '../../src/stores/trace-store';
import { usePaneState } from '../../src/stores/pane-store';
import { ChartWorkspace } from '../../src/components/chart/ChartWorkspace';
import { ImportWizardModal } from '../../src/components/wizard/ImportWizardModal';
import { PluginParseToast } from '../../src/components/shared/PluginParseToast';
import { DATA_FILE_ACCEPT, useDataFileAccept, useFileImport } from '../../src/hooks/use-file-import';
import { MAX_PARSER_INPUT_BYTES } from '../../src/domain/plugin-api';
import { PLUGIN_TRACES_FORMAT } from '../../src/domain/plugin-conversion';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import type { ParserDefinition, PluginDefinition } from '../../src/types/plugin';
import type { WebkitDirectoryEntry, WebkitEntry, WebkitFileEntry } from '../../src/hooks/drop-transfer';

vi.mock('../../src/components/shared/PretextLabel', () => ({ PretextLabel: ({ text }: { text: string }) => text }));

const SPECTRE_FIXTURES = resolve('tests/fixtures/spectre/rc-filter/binary');

function makeParserPlugin(
  id: string,
  name: string,
  parser: Partial<ParserDefinition> & Pick<ParserDefinition, 'extensions' | 'parse'>,
): PluginDefinition {
  return {
    id,
    name,
    version: '1.0.0',
    apiVersion: 1,
    author: 'Tests',
    description: `${name} parser`,
    contributes: {
      parsers: [{ id: parser.id ?? 'main', name: parser.name ?? name, ...parser }],
    },
  };
}

function makeWrapper(builtins: readonly PluginDefinition[], showUi = false) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <ToastProvider>
        <DialogProvider>
          <ShortcutProvider>
            <SharedHoverProvider>
              <PointerReadoutProvider>
                <PaneViewProvider>
                  <AggregateWorkspaceProvider>
                    <SpectreImportProvider>
                      <PluginProvider plugins={builtins}>
                        <PluginParseProvider>
                          <PluginParseToast />
                          {showUi && (
                            <>
                              <ChartWorkspace />
                              <ImportWizardModal />
                            </>
                          )}
                          {children}
                        </PluginParseProvider>
                      </PluginProvider>
                    </SpectreImportProvider>
                  </AggregateWorkspaceProvider>
                </PaneViewProvider>
              </PointerReadoutProvider>
            </SharedHoverProvider>
          </ShortcutProvider>
        </DialogProvider>
      </ToastProvider>
    );
  };
}

function useHarness() {
  return {
    open: useFileImport(),
    accept: useDataFileAccept(),
    plugins: usePlugins(),
    toast: useToast(),
    workspace: useAggregateWorkspace(),
    files: useFileState(),
    traces: useTraceState(),
    panes: usePaneState(),
    spectreSession: useOptionalSpectreImportSession(),
  };
}

function makeFakeDirEntry(name: string, files: readonly File[]): WebkitDirectoryEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let sent = false;
      return {
        readEntries: (cb) => {
          if (sent) { cb([]); return; }
          sent = true;
          const entries: WebkitFileEntry[] = files.map((file) => ({
            name: file.name,
            isFile: true,
            isDirectory: false,
            file: (ok) => ok(file),
          }));
          cb(entries as readonly WebkitEntry[]);
        },
      };
    },
  };
}

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('plugin file parsers in the open flow', () => {
  it('runs built-in formats (Touchstone, R&S .dat, Spectre, .json, workspace route) before any plugin', async () => {
    const parseSpy = vi.fn(() => ({
      kind: 'traces' as const,
      name: 'Should not run',
      traces: [{ id: 'x', name: 'X', domain: 'time' as const, x: [0, 1], y: [1, 2], yUnit: 'V' }],
    }));
    const greedy = makeParserPlugin('greedy', 'Greedy Parser', {
      extensions: ['.s2p', '.dat', '.ac', '.json', '.benchlog'],
      parse: parseSpy,
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([greedy]) });
    act(() => result.current.plugins.setEnabled('greedy', true));

    const s2p = new File(
      ['# HZ S RI R 50\n1000000 0.1 0 0.8 0 0.8 0 0.1 0\n2000000 0.2 0 0.7 0 0.7 0 0.2 0\n'],
      'dut.s2p',
    );
    const rsDat = new File(
      ['Type;FSV-30;\nVersion;1.0;\nx-Unit;Hz;\ny-Unit;dBm;\nValues;2;\n1000000;-20\n2000000;-30\n'],
      'spectrum.dat',
    );
    const acBuf = readFileSync(resolve(SPECTRE_FIXTURES, 'myac.ac'));
    const spectreAc = new File([acBuf], 'myac.ac');
    const badJson = new File(['{not valid json'], 'broken.json');

    await act(async () => {
      await result.current.open([s2p, rsDat, spectreAc]);
      await result.current.open([badJson]);
      // Workspace route must never invoke plugins even for a matching extension.
      await result.current.open([new File(['not a workspace'], 'state.benchlog')], undefined, true);
    });

    expect(parseSpy).not.toHaveBeenCalled();
    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['dut.s2p', 'spectrum.dat']);
    expect(result.current.spectreSession).not.toBeNull();
  });

  it('shows plugin name and reason on parse failure and still offers the import wizard', async () => {
    const secondSpy = vi.fn();
    const failing = makeParserPlugin('failing', 'Lab Bench Reader', {
      extensions: ['.benchlog'],
      detect: () => true,
      parse: () => { throw new Error('Unsupported revision 9'); },
    });
    const backup = makeParserPlugin('backup', 'Backup Reader', {
      extensions: ['.benchlog'],
      parse: () => {
        secondSpy();
        return { kind: 'traces', name: 'Backup', traces: [{ id: 'a', name: 'A', domain: 'time', x: [0, 1], y: [1, 2], yUnit: 'V' }] };
      },
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([failing, backup], true) });
    act(() => {
      result.current.plugins.setEnabled('failing', true);
      result.current.plugins.setEnabled('backup', true);
    });

    const csvLike = new File(['Time,CH1\n0,1\n1,2\n2,3\n'], 'broken.benchlog');
    await act(async () => {
      await result.current.open([csvLike]);
    });

    expect(secondSpy).not.toHaveBeenCalled();
    const alert = screen.getByTestId('import-error');
    expect(alert.textContent).toContain('broken.benchlog');
    expect(alert.textContent).toContain('Lab Bench Reader: Unsupported revision 9');

    // Clicking "Import wizard…" opens the wizard for the file.
    fireEvent.click(screen.getByRole('button', { name: 'Import wizard…' }));
    expect(screen.getByTestId('import-wizard')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByTestId('import-wizard-confirm'));
    });

    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['broken.benchlog']);
    expect(result.current.traces.allKnownTraces).toHaveLength(1);
  });

  it('asks before a plugin reads a file over 100 MiB, and says why when declined', async () => {
    const parseSpy = vi.fn();
    const reader = makeParserPlugin('big', 'Big Reader', {
      extensions: ['.benchlog'],
      parse: parseSpy,
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([reader]) });
    act(() => result.current.plugins.setEnabled('big', true));

    const payload = 'Time,CH1\n0,1\n1,2\n';
    const bigFile = {
      name: 'huge.benchlog',
      size: MAX_PARSER_INPUT_BYTES + 1024,
      slice: () => ({ arrayBuffer: async () => new TextEncoder().encode(payload).buffer }),
      arrayBuffer: async () => new TextEncoder().encode(payload).buffer,
      text: async () => payload,
    } as unknown as File;

    let opening!: Promise<void>;
    act(() => { opening = result.current.open([bigFile]); });
    // Confirm the >50 MB warning first.
    const openBtn = await screen.findByRole('button', { name: 'Open anyway' });
    fireEvent.click(openBtn);
    // Then the plugin size question; saying no keeps the plugin away from the file.
    await screen.findByRole('dialog', { name: 'Read a very large file with a plugin?' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await opening;
    });

    expect(parseSpy).not.toHaveBeenCalled();
    expect(result.current.files.importErrors).toContainEqual(
      expect.objectContaining({
        fileName: 'huge.benchlog',
        message: expect.stringMatching(/100 MiB/i),
      }),
    );
    expect(result.current.files.importErrors[0]?.wizardFallback).toBeDefined();
  });

  it('hands a file over 100 MiB to the plugin once both questions are accepted', async () => {
    const parseSpy = vi.fn(() => ({ kind: 'traces', name: 'x', traces: [{ name: 'a', x: [0, 1], y: [1, 2], xUnit: 's', yUnit: 'V' }] }));
    const reader = makeParserPlugin('big', 'Big Reader', { extensions: ['.benchlog'], parse: parseSpy as never });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([reader]) });
    act(() => result.current.plugins.setEnabled('big', true));

    const payload = 'Time,CH1\n0,1\n1,2\n';
    const bigFile = {
      name: 'huge.benchlog',
      size: MAX_PARSER_INPUT_BYTES + 1024,
      slice: () => ({ arrayBuffer: async () => new TextEncoder().encode(payload).buffer }),
      arrayBuffer: async () => new TextEncoder().encode(payload).buffer,
      text: async () => payload,
    } as unknown as File;

    let opening!: Promise<void>;
    act(() => { opening = result.current.open([bigFile]); });
    fireEvent.click(await screen.findByRole('button', { name: 'Open anyway' }));
    await screen.findByRole('dialog', { name: 'Read a very large file with a plugin?' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open anyway' }));
      await opening;
    });

    expect(parseSpy).toHaveBeenCalled();
  });

  it('shows progress with plugin and file name while parsing and cancels cleanly', async () => {
    let releaseParse: (() => void) | null = null;
    const abortedSpy = vi.fn();
    const slow = makeParserPlugin('slow', 'Slow Logger', {
      extensions: ['.benchlog'],
      parse: (_input, ctx) => new Promise((resolve, reject) => {
        ctx.setProgress(0.4, 'Scanning frames');
        ctx.signal.addEventListener('abort', () => {
          abortedSpy();
          reject(new Error('aborted'));
        }, { once: true });
        releaseParse = () => resolve({
          kind: 'traces',
          name: 'Done',
          traces: [{ id: 'c', name: 'C', domain: 'time', x: [0, 1], y: [1, 2], yUnit: 'V' }],
        });
      }),
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([slow]) });
    act(() => result.current.plugins.setEnabled('slow', true));

    let opening!: Promise<void>;
    act(() => { opening = result.current.open([new File(['abc'], 'capture.benchlog')]); });

    const toast = await screen.findByTestId('plugin-parse-progress');
    expect(toast.textContent).toContain('capture.benchlog');
    expect(toast.textContent).toContain('Slow Logger');
    expect(toast.textContent).toContain('40%');
    expect(toast.textContent).toContain('Scanning frames');

    // Only the start announcement is inside the live region; bar, % and progress text stay outside it.
    expect(toast.getAttribute('role')).toBeNull();
    expect(toast.getAttribute('aria-live')).toBeNull();
    const liveStatus = toast.querySelector('[role="status"]');
    expect(liveStatus?.textContent).toBe('Reading capture.benchlog with Slow Logger…');
    expect(liveStatus?.textContent).not.toContain('40%');
    expect(liveStatus?.textContent).not.toContain('Scanning frames');
    const bar = toast.querySelector('progress');
    expect(bar?.getAttribute('aria-label')).toBe('Reading capture.benchlog with Slow Logger…');
    const describedBy = bar?.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toBe('Scanning frames');

    // Showing a normal toast during a parse stacks inside the single .ui-toast-host instead of overlapping.
    act(() => result.current.toast.show({ message: 'Normal toast during parse' }));
    expect(document.querySelectorAll('.ui-toast-host')).toHaveLength(1);
    const host = document.querySelector('.ui-toast-host');
    expect(host?.contains(toast)).toBe(true);
    expect(host?.textContent).toContain('Normal toast during parse');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await opening;
    });

    expect(abortedSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('plugin-parse-progress')).toBeNull();
    expect(result.current.files.files).toHaveLength(0);
    expect(releaseParse).not.toBeNull();
  });

  it('cancelling one file in a mixed batch still opens ordinary and parsed files as one undo step', async () => {
    const reader = makeParserPlugin('batch-cancel', 'Batch Cancel Reader', {
      extensions: ['.benchlog'],
      parse: (input, ctx) => {
        if (input.fileName === 'cancel-me.benchlog') {
          return new Promise((_resolve, reject) => {
            ctx.setProgress(0.2, 'Waiting');
            ctx.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
          });
        }
        return {
          kind: 'traces',
          name: input.fileName,
          traces: [{ id: 'ch1', name: 'CH1', domain: 'frequency', x: [1e6, 2e6], y: [-10, -20], yUnit: 'dBm' }],
        };
      },
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([reader]) });
    act(() => result.current.plugins.setEnabled('batch-cancel', true));

    const s2p = new File(
      ['# HZ S RI R 50\n1000000 0.1 0 0.8 0 0.8 0 0.1 0\n2000000 0.2 0 0.7 0 0.7 0 0.2 0\n'],
      'ordinary.s2p',
    );
    const parsedFile = new File(['ok'], 'parsed.benchlog');
    const cancelledFile = new File(['hang'], 'cancel-me.benchlog');

    let opening!: Promise<void>;
    act(() => { opening = result.current.open([s2p, parsedFile, cancelledFile]); });

    const progress = await screen.findByTestId('plugin-parse-progress');
    expect(progress.textContent).toContain('cancel-me.benchlog');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await opening;
    });

    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['ordinary.s2p', 'parsed.benchlog']);
    expect(result.current.workspace.history.past).toHaveLength(1);
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(result.current.files.files).toHaveLength(0);
    act(() => result.current.workspace.historyDispatch({ type: 'redo' }));
    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['ordinary.s2p', 'parsed.benchlog']);
  });

  it('cancelling the first of two plugin candidates still parses and opens the second', async () => {
    const seen: string[] = [];
    const reader = makeParserPlugin('two-candidates', 'Two Candidate Reader', {
      extensions: ['.benchlog'],
      parse: (input, ctx) => {
        seen.push(input.fileName);
        if (input.fileName === 'first.benchlog') {
          return new Promise((_resolve, reject) => {
            ctx.setProgress(0.1, 'First working');
            ctx.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
          });
        }
        return {
          kind: 'traces',
          name: 'Second',
          traces: [{ id: 'ch1', name: 'CH1', domain: 'time', x: [0, 1], y: [2, 3], yUnit: 'V' }],
        };
      },
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([reader]) });
    act(() => result.current.plugins.setEnabled('two-candidates', true));

    let opening!: Promise<void>;
    act(() => {
      opening = result.current.open([new File(['a'], 'first.benchlog'), new File(['b'], 'second.benchlog')]);
    });

    const progress = await screen.findByTestId('plugin-parse-progress');
    expect(progress.textContent).toContain('first.benchlog');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await opening;
    });

    expect(seen).toEqual(['first.benchlog', 'second.benchlog']);
    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['second.benchlog']);
  });

  it('stops a parse and says so when the plugin is turned off during parsing', async () => {
    const slow = makeParserPlugin('removable', 'Live Bench Plugin', {
      extensions: ['.benchlog'],
      parse: (_input, ctx) => new Promise((_resolve, reject) => {
        ctx.setProgress(0.2, 'Working');
        ctx.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      }),
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([slow]) });
    act(() => result.current.plugins.setEnabled('removable', true));

    let opening!: Promise<void>;
    act(() => { opening = result.current.open([new File(['x,y\n0,1\n1,2'], 'run.benchlog')]); });

    await screen.findByTestId('plugin-parse-progress');
    await act(async () => {
      result.current.plugins.setEnabled('removable', false);
      await opening;
    });

    expect(screen.queryByTestId('plugin-parse-progress')).toBeNull();
    expect(result.current.files.importErrors).toContainEqual(
      expect.objectContaining({
        fileName: 'run.benchlog',
        message: 'Live Bench Plugin was turned off while reading this file.',
      }),
    );
  });

  it('replaces a multi-trace plugin file by stable channel IDs, preserving trace identity and pane assignment', async () => {
    let call = 0;
    const reader = makeParserPlugin('replace-test', 'Replace Reader', {
      extensions: ['.benchlog'],
      parse: () => {
        call += 1;
        return {
          kind: 'traces',
          name: 'Scope',
          traces: [
            { id: 'ch1', name: 'CH1', domain: 'time', x: [0, 1], y: [call, call + 1], yUnit: 'V' },
            { id: 'ch2', name: 'CH2', domain: 'time', x: [0, 1], y: [call * 10, call * 10 + 1], yUnit: 'V' },
          ],
        };
      },
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([reader]) });
    act(() => result.current.plugins.setEnabled('replace-test', true));

    await act(async () => {
      await result.current.open([new File(['v1'], 'same.benchlog')]);
    });
    const initialIds = result.current.traces.allKnownTraces.map((t) => t.id);
    expect(initialIds).toHaveLength(2);

    let second!: Promise<void>;
    act(() => { second = result.current.open([new File(['v2'], 'same.benchlog')]); });
    expect(await screen.findByRole('dialog', { name: 'same.benchlog is already open.' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
      await second;
    });

    expect(result.current.files.files).toHaveLength(1);
    expect(result.current.traces.allKnownTraces.map((t) => t.id)).toEqual(initialIds);
    expect(result.current.traces.allKnownTraces[0]?.data[0]?.amp).toBe(2);
    expect(result.current.traces.allKnownTraces[1]?.data[0]?.amp).toBe(20);
  });

  it('stops a parse and says so when an installed plugin is removed during parsing', async () => {
    const parserSource = `
      definePlugin({
        id: 'ext-removable',
        name: 'Removable External',
        version: '1.0.0',
        apiVersion: 1,
        author: 'Tests',
        description: 'External parser for removal test',
        contributes: {
          parsers: [{
            id: 'p',
            name: 'P',
            extensions: ['.benchlog'],
            parse() { return new Promise(() => {}); },
          }],
        },
      });
    `;
    const manifest = {
      id: 'ext-removable',
      name: 'Removable External',
      version: '1.0.0',
      apiVersion: 1 as const,
      author: 'Tests',
      description: 'External parser for removal test',
      contributes: { parsers: [{ id: 'p', name: 'P', extensions: ['.benchlog'] }] },
    };
    const sandboxModule = await import('../../src/plugins/sandbox');
    const runnerModule = await import('../../src/plugins/registry');
    vi.spyOn(sandboxModule, 'readPluginManifest').mockResolvedValue({ ok: true, manifest });
    vi.spyOn(runnerModule, 'openPluginRunner').mockImplementation(() => ({
      detect: async () => true,
      parse: (_id, _input, opts) => new Promise((_resolve, reject) => {
        opts?.onProgress?.({ fraction: 0.3, text: 'Reading' });
        opts?.signal?.addEventListener('abort', () => reject(new Error('Plugin operation cancelled.')), { once: true });
      }),
      compute: async () => { throw new Error('unused'); },
      export: async () => { throw new Error('unused'); },
      dispose: vi.fn(),
    }));

    const { result } = renderHook(useHarness, { wrapper: makeWrapper([]) });
    let record!: Awaited<ReturnType<typeof result.current.plugins.install>>;
    await act(async () => {
      const candidate = await result.current.plugins.prepareInstall(parserSource);
      record = await result.current.plugins.install(candidate);
    });

    let opening!: Promise<void>;
    act(() => { opening = result.current.open([new File(['x,y\n0,1\n1,2'], 'drop.benchlog')]); });
    await screen.findByTestId('plugin-parse-progress');

    await act(async () => {
      await result.current.plugins.remove(record);
      await opening;
    });

    expect(screen.queryByTestId('plugin-parse-progress')).toBeNull();
    expect(result.current.files.importErrors).toContainEqual(
      expect.objectContaining({
        fileName: 'drop.benchlog',
        message: 'Removable External was removed while reading this file.',
      }),
    );
  });

  it('opens several files in one undo step even when one fails, and supports undo/redo', async () => {
    const reader = makeParserPlugin('multi', 'Batch Reader', {
      extensions: ['.benchlog'],
      parse: (input) => {
        if (input.fileName === 'bad.benchlog') throw new Error('Checksum mismatch');
        return {
          kind: 'traces',
          name: input.fileName,
          traces: [{ id: 'ch1', name: 'CH1', domain: 'frequency', x: [1e6, 2e6], y: [-10, -20], yUnit: 'dBm' }],
        };
      },
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([reader]) });
    act(() => result.current.plugins.setEnabled('multi', true));

    const goodA = new File(['ok'], 'goodA.benchlog');
    const bad = new File(['Time,Y\n0,1\n1,2'], 'bad.benchlog');
    const s2p = new File(
      ['# HZ S RI R 50\n1000000 0.1 0 0.8 0 0.8 0 0.1 0\n2000000 0.2 0 0.7 0 0.7 0 0.2 0\n'],
      'goodB.s2p',
    );

    await act(async () => {
      await result.current.open([goodA, bad, s2p]);
    });

    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['goodA.benchlog', 'goodB.s2p']);
    expect(result.current.files.importErrors).toContainEqual(
      expect.objectContaining({
        fileName: 'bad.benchlog',
        message: 'Batch Reader: Checksum mismatch',
      }),
    );
    expect(result.current.workspace.history.past).toHaveLength(1);

    // One undo removes both opened files together; redo restores them.
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(result.current.files.files).toHaveLength(0);
    act(() => result.current.workspace.historyDispatch({ type: 'redo' }));
    expect(result.current.files.files.map((f) => f.fileName)).toEqual(['goodA.benchlog', 'goodB.s2p']);
  });

  it('drops results with a clear message if another workspace was opened while parsing', async () => {
    let finishParse!: () => void;
    const slow = makeParserPlugin('stale', 'Stale Reader', {
      extensions: ['.benchlog'],
      parse: () => new Promise((resolve) => {
        finishParse = () => resolve({
          kind: 'traces',
          name: 'Late',
          traces: [{ id: 'ch1', name: 'CH1', domain: 'time', x: [0, 1], y: [1, 2], yUnit: 'V' }],
        });
      }),
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([slow]) });
    act(() => result.current.plugins.setEnabled('stale', true));

    const emptySnap = snapshotFromWorkspace(result.current.workspace.state);
    if (!emptySnap) throw new Error('Expected empty snapshot');

    let opening!: Promise<void>;
    act(() => {
      opening = result.current.open([new File(['late1'], 'late1.benchlog'), new File(['late2'], 'late2.benchlog')]);
    });
    await screen.findByTestId('plugin-parse-progress');

    // Load another workspace while the plugin parse is still running.
    act(() => {
      result.current.workspace.dispatch({ slice: 'load', snapshot: emptySnap, legacy: false });
    });

    await act(async () => {
      finishParse();
      await opening;
    });

    expect(result.current.files.files).toHaveLength(0);
    expect(result.current.files.importErrors).toHaveLength(0);
    expect(
      screen.getByText('2 files were not opened because another workspace was opened meanwhile.'),
    ).toBeTruthy();

    // When the user answers Cancel in a dialog even if the workspace changed, no stale message is shown.
    const existing = new File(
      ['# HZ S RI R 50\n1000000 0.1 0 0.8 0 0.8 0 0.1 0\n2000000 0.2 0 0.7 0 0.7 0 0.2 0\n'],
      'dup.s2p',
    );
    await act(async () => {
      await result.current.open([existing]);
    });
    let dupOpen!: Promise<void>;
    act(() => { dupOpen = result.current.open([existing]); });
    await screen.findByRole('dialog', { name: 'dup.s2p is already open.' });
    act(() => {
      result.current.workspace.dispatch({ slice: 'load', snapshot: emptySnap, legacy: false });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await dupOpen;
    });
    expect(screen.queryByText(/dup\.s2p was not opened because another workspace was opened meanwhile/)).toBeNull();
  });

  it('saves plugin trace and network files as ordinary data that reopen without the plugin', async () => {
    const dual = makeParserPlugin('dual', 'Dual Bench Plugin', {
      extensions: ['.benchlog'],
      parse: (input) => {
        if (input.fileName.startsWith('net')) {
          return {
            kind: 'network',
            network: {
              name: 'Filter',
              ports: 2,
              z0: 50,
              freqHz: [1e6, 2e6],
              s: {
                S11: { re: [0.1, 0.2], im: [0, 0] },
                S21: { re: [0.8, 0.7], im: [0, 0] },
              },
            },
          };
        }
        return {
          kind: 'traces',
          name: 'Scope',
          traces: [
            { id: 'ch1', name: 'CH1', domain: 'time', x: [0, 1e-3], y: [1, 2], yUnit: 'V' },
            { id: 'ch2', name: 'CH2', domain: 'time', x: [0, 1e-3], y: [3, 4], yUnit: 'V' },
          ],
          meta: { Probe: '10x' },
        };
      },
    });
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([dual]) });
    act(() => result.current.plugins.setEnabled('dual', true));

    await act(async () => {
      await result.current.open([new File(['a'], 'scope.benchlog'), new File(['b'], 'net.benchlog')]);
    });

    const scopeFile = result.current.files.files.find((f) => f.fileName === 'scope.benchlog');
    const netFile = result.current.files.files.find((f) => f.fileName === 'net.benchlog');
    expect(scopeFile?.format).toBe(PLUGIN_TRACES_FORMAT);
    expect(scopeFile?.meta).toEqual({ Probe: '10x', Plugin: 'Dual Bench Plugin' });
    expect(netFile?.format).toBe('touchstone');
    expect(netFile?.meta['Plugin']).toBe('Dual Bench Plugin');

    const saved = snapshotFromWorkspace(result.current.workspace.state);
    if (!saved) throw new Error('Expected snapshot');
    const serialized = JSON.stringify({ kind: 'mergen-scope-workspace', version: 5, snapshot: saved });
    const migrated = migrateWorkspaceV5(JSON.parse(serialized));
    expect(migrated).not.toBeNull();

    // Reopen in a brand-new host WITHOUT the plugin installed!
    const { result: reopened } = renderHook(useHarness, { wrapper: makeWrapper([]) });
    await act(async () => {
      await reopened.current.open([new File([serialized], 'saved.json')], undefined, true);
    });

    expect(reopened.current.files.files.map((f) => f.fileName)).toEqual(['scope.benchlog', 'net.benchlog']);
    expect(reopened.current.files.files[0]?.format).toBe(PLUGIN_TRACES_FORMAT);
    expect(reopened.current.files.files[0]?.meta['Plugin']).toBe('Dual Bench Plugin');
    expect(reopened.current.files.files[1]?.touchstoneNetwork?.portCount).toBe(2);
    expect(reopened.current.traces.allKnownTraces.length).toBeGreaterThanOrEqual(4);
  });

  it('updates DATA_FILE_ACCEPT when parser plugins are enabled and disabled without re-rendering ChartPane-like import callers', async () => {
    let finishParse!: () => void;
    let pushProgress!: (f: number, text: string) => void;
    const reader = makeParserPlugin('accept-test', 'Accept Plugin', {
      extensions: ['.benchlog', '.a.xyz'],
      parse: (_input, ctx) => new Promise((resolve) => {
        pushProgress = (f, text) => ctx.setProgress(f, text);
        finishParse = () => resolve({
          kind: 'traces',
          name: 'Done',
          traces: [{ id: 'c', name: 'C', domain: 'time', x: [0, 1], y: [1, 2], yUnit: 'V' }],
        });
      }),
    });

    const chartLikeRenders = vi.fn();
    let triggerOpen!: ReturnType<typeof useFileImport>;
    let togglePlugin!: (on: boolean) => void;
    let latestAccept = '';

    const ChartLikePane = React.memo(function ChartLikePane() {
      const importFiles = useFileImport();
      triggerOpen = importFiles;
      chartLikeRenders();
      return null;
    });

    function AcceptWatcher() {
      const accept = useDataFileAccept();
      const plugins = usePlugins();
      latestAccept = accept;
      togglePlugin = (on: boolean) => plugins.setEnabled('accept-test', on);
      return null;
    }

    const Wrapper = makeWrapper([reader]);
    render(
      <Wrapper>
        <ChartLikePane />
        <AcceptWatcher />
      </Wrapper>,
    );

    expect(latestAccept).toBe(DATA_FILE_ACCEPT);
    const rendersBefore = chartLikeRenders.mock.calls.length;

    // Enabling the plugin updates accept, but does NOT re-render ChartLikePane!
    act(() => togglePlugin(true));
    expect(latestAccept).toContain('.benchlog');
    expect(latestAccept).toContain('.a.xyz');
    expect(chartLikeRenders.mock.calls.length).toBe(rendersBefore);

    // Starting a parse and reporting progress does NOT re-render ChartLikePane!
    let opening!: Promise<void>;
    act(() => { opening = triggerOpen([new File(['abc'], 'a.benchlog')]); });
    await screen.findByTestId('plugin-parse-progress');
    expect(chartLikeRenders.mock.calls.length).toBe(rendersBefore);

    act(() => { pushProgress(0.6, 'Halfway'); });
    expect(screen.getByTestId('plugin-parse-progress').textContent).toContain('60%');
    expect(chartLikeRenders.mock.calls.length).toBe(rendersBefore);

    // Cancelling ends the parse without workspace changes and does NOT re-render ChartLikePane!
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await opening;
    });
    expect(chartLikeRenders.mock.calls.length).toBe(rendersBefore);

    // Disabling the plugin removes its extensions from accept without re-rendering ChartLikePane!
    act(() => togglePlugin(false));
    expect(latestAccept).toBe(DATA_FILE_ACCEPT);
    expect(chartLikeRenders.mock.calls.length).toBe(rendersBefore);
    expect(finishParse).toBeDefined();
  });

  it('combines loose Spectre files and dropped results folders into one session in a single drop', async () => {
    const { result } = renderHook(useHarness, { wrapper: makeWrapper([]) });

    const looseAc = new File([readFileSync(resolve(SPECTRE_FIXTURES, 'myac.ac'))], 'myac.ac');
    const folderTran = new File([readFileSync(resolve(SPECTRE_FIXTURES, 'tran1.tran.tran'))], 'tran1.tran.tran');
    const dir = makeFakeDirEntry('sim-run', [folderTran]);

    await act(async () => {
      await result.current.open([looseAc], undefined, false, true, [dir]);
      await new Promise((r) => setTimeout(r, 20));
    });

    const session = result.current.spectreSession;
    expect(session).not.toBeNull();
    expect(session?.entries).toHaveLength(2);
    expect(new Set(session?.entries.map((e) => e.id)).size).toBe(2);
    expect(session?.entries.some((e) => e.displayName.includes('myac'))).toBe(true);
    expect(session?.entries.some((e) => e.displayName.includes('sim-run/'))).toBe(true);
  });
});
