// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useFileImport } from '../../src/hooks/use-file-import';
import { useFileState } from '../../src/stores/file-store';
import { REFUSE_BYTES, WARN_BYTES } from '../../src/domain/file-size-policy';
import { warnHugeFileText, warnLargeFileText } from '../../src/domain/confirm-text';

function harness() {
  return {
    open: useFileImport(),
    files: useFileState(),
  };
}

function makeMockBinaryFile(name: string, size: number, bytes?: ArrayBuffer) {
  const payload = bytes ?? new ArrayBuffer(64);
  const slice = vi.fn((start?: number, end?: number) => {
    const sliced = payload.slice(start ?? 0, end ?? payload.byteLength);
    return {
      arrayBuffer: vi.fn(async () => sliced),
    } as unknown as Blob;
  });
  const arrayBuffer = vi.fn(async () => payload);
  const text = vi.fn(async () => '');
  const file = {
    name,
    size,
    type: 'application/octet-stream',
    slice,
    arrayBuffer,
    text,
  } as unknown as File;
  return { file, slice, arrayBuffer, text };
}

const wrapper = ({ children }: { children: React.ReactNode }) => <StoreRoot>{children}</StoreRoot>;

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

describe('useFileImport binary file-size guard (R6)', () => {
  it('asks before a file over 500 MB and skips all reads when cancelled', async () => {
    const { result } = renderHook(harness, { wrapper });
    const size = REFUSE_BYTES + 1;
    const mock = makeMockBinaryFile('huge_capture.cf32', size);

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.open([mock.file]);
    });
    const expected = warnHugeFileText('huge_capture.cf32', size);
    expect(await screen.findByRole('dialog', { name: expected.title })).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await pending;
    });

    expect(mock.slice).not.toHaveBeenCalled();
    expect(mock.arrayBuffer).not.toHaveBeenCalled();
    expect(mock.text).not.toHaveBeenCalled();
    expect(result.current.files.wizardQueue).toHaveLength(0);
    expect(result.current.files.importErrors).toHaveLength(0);
  });

  it('opens a file over 500 MB when confirmed', async () => {
    const { result } = renderHook(harness, { wrapper });
    const size = REFUSE_BYTES + 1;
    const mock = makeMockBinaryFile('huge_capture.cf32', size, new ArrayBuffer(64));

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.open([mock.file]);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: warnHugeFileText('huge_capture.cf32', size).confirmLabel }));
      await pending;
    });

    expect(result.current.files.wizardQueue).toHaveLength(1);
  });

  it('prompts on binary files over 50 MB and skips all reads when cancelled', async () => {
    const { result } = renderHook(harness, { wrapper });
    const size = WARN_BYTES + 1;
    const mock = makeMockBinaryFile('capture_60mb.trc', size);

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.open([mock.file]);
    });

    const expectedWarn = warnLargeFileText('capture_60mb.trc', size);
    expect(await screen.findByRole('dialog', { name: expectedWarn.title })).toBeInTheDocument();
    expect(screen.getByTestId('app-dialog-body')).toHaveTextContent(expectedWarn.message);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await pending;
    });

    expect(mock.slice).not.toHaveBeenCalled();
    expect(mock.arrayBuffer).not.toHaveBeenCalled();
    expect(mock.text).not.toHaveBeenCalled();
    expect(result.current.files.wizardQueue).toHaveLength(0);
    expect(result.current.files.files).toHaveLength(0);
  });

  it('reads and queues binary wizard when >50 MB warning is confirmed', async () => {
    const { result } = renderHook(harness, { wrapper });
    const size = WARN_BYTES + 1;
    const cf32 = new ArrayBuffer(64);
    const mock = makeMockBinaryFile('capture_warn.cf32', size, cf32);

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.open([mock.file]);
    });

    const expectedWarn = warnLargeFileText('capture_warn.cf32', size);
    expect(await screen.findByRole('dialog', { name: expectedWarn.title })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: expectedWarn.confirmLabel }));
      await pending;
    });

    expect(mock.slice).toHaveBeenCalledTimes(1);
    expect(mock.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(mock.text).not.toHaveBeenCalled();
    expect(result.current.files.wizardQueue).toHaveLength(1);
    expect(result.current.files.wizardQueue[0]?.fileName).toBe('capture_warn.cf32');
    expect(result.current.files.wizardQueue[0]?.rawBinary).toBe(cf32);
  });
});

describe('useFileImport text encodings', () => {
  it('opens Windows-1252 and Ctrl-Z padded tables in the text wizard with their real unit', async () => {
    const { result } = renderHook(harness, { wrapper });
    const bytes = Uint8Array.from('Time (µs),CH1 (V)\n0,1\n1,2\n2,3\n\x1a', (char) => char.charCodeAt(0));
    await act(async () => {
      await result.current.open([makeMockBinaryFile('scope.csv', bytes.length, bytes.buffer).file]);
    });
    expect(result.current.files.wizardQueue[0]?.rawBinary).toBeUndefined();
    expect(result.current.files.wizardQueue[0]?.suggestedConfig).toMatchObject({ xUnit: 'µs', xMult: 1e-6, yUnit: 'V' });
  });
});
