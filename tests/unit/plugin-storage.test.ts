import { afterEach, describe, expect, it, vi } from 'vitest';
import { openPluginStorage } from '../../src/plugins/plugin-storage';

function record(id: string) {
  return {
    id, source: `definePlugin(/* ${id} */)`, installedAt: 12,
    manifest: {
      id, version: '1.0.0', apiVersion: 1, name: 'Test', author: 'Tester', description: 'Test plugin',
      contributes: { devices: [{ id: 'device', name: 'Device', transport: { kind: 'none' } }] },
    },
  };
}

function request<Result>(result: Result) {
  return { result, onsuccess: () => {}, onerror: () => {} };
}

function fakeDatabase(rows: Record<string, unknown>) {
  const data = new Map(Object.entries(rows));
  const write = vi.fn();
  const remove = vi.fn();
  const transaction = vi.fn(() => {
    const get = request<unknown>(undefined);
    const tx = {
      oncomplete: () => {},
      onabort: () => {},
      abort: () => tx.onabort(),
      objectStore: () => ({
        get: (key: string) => {
          get.result = data.get(key);
          queueMicrotask(() => get.onsuccess());
          return get;
        },
        openCursor: () => {
          const cursor = request<{
            key: string;
            value: unknown;
            continue(): void;
          } | null>(null);
          const entries = data.entries();
          const advance = () => queueMicrotask(() => {
            const next = entries.next();
            cursor.result = next.done ? null : { key: next.value[0], value: next.value[1], continue: advance };
            cursor.onsuccess();
            if (!cursor.result) tx.oncomplete();
          });
          advance();
          return cursor;
        },
        put: write,
        delete: remove,
      }),
    };
    return tx;
  });
  const database = { transaction, close: vi.fn(), createObjectStore: vi.fn() };
  const open = vi.fn(() => {
    const opening = { ...request(database), onupgradeneeded: () => {} };
    queueMicrotask(() => {
      opening.onupgradeneeded();
      opening.onsuccess();
    });
    return opening;
  });
  vi.stubGlobal('indexedDB', { open });
  return { data, open, write, remove, database };
}

describe('IndexedDB plugin storage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('validates records again, skips broken and reserved entries, and returns a clean manifest', async () => {
    const good = record('good');
    const { open, database } = fakeDatabase({
      'bad-manifest': { ...record('bad-manifest'), manifest: {} },
      'bad-key': record('other-key'),
      'bad-time': { ...record('bad-time'), installedAt: 1.5 },
      'bad-source': { ...record('bad-source'), source: 'é'.repeat(600_000) },
      builtin: record('builtin'),
      good: { ...good, manifest: { ...good.manifest, unexpected: true } },
      later: record('later'),
    });
    const storage = await openPluginStorage(new Set(['builtin']), new AbortController().signal);
    expect(open).toHaveBeenCalledExactlyOnceWith('mergen-plugins', 1);
    expect(database.createObjectStore).toHaveBeenCalledExactlyOnceWith('plugins', { keyPath: 'id' });
    expect(storage?.records).toEqual([good, record('later')]);
    storage?.close();
    expect(database.close).toHaveBeenCalledOnce();
  });

  it('waits for the replacement transaction to commit, and rejects a later stale delete', async () => {
    const original = record('bridge');
    const { data, write, remove, database } = fakeDatabase({ bridge: original });
    const storage = await openPluginStorage(new Set(), new AbortController().signal);
    const previous = storage?.records[0];
    if (!storage || !previous) throw new Error('Expected a record');
    const next = { ...previous, installedAt: 13 };
    const completed = vi.fn();
    const writing = storage.write(previous, next).then(completed);
    await Promise.resolve();
    expect(write).toHaveBeenCalledExactlyOnceWith(next);
    expect(completed).not.toHaveBeenCalled();
    const transaction = database.transaction.mock.results.at(-1)?.value;
    data.set('bridge', next);
    transaction?.oncomplete();
    await writing;
    expect(completed).toHaveBeenCalledOnce();
    await expect(storage.write(previous, undefined)).rejects.toThrow('changed in another tab');
    expect(remove).not.toHaveBeenCalled();
    const deleting = storage.write(next, undefined);
    await Promise.resolve();
    expect(remove).toHaveBeenCalledExactlyOnceWith('bridge');
    database.transaction.mock.results.at(-1)?.value.oncomplete();
    await deleting;
  });

  it('rejects a reload after another tab changes the record and protects a renamed reload target', async () => {
    const { data, write, remove, database } = fakeDatabase({ bridge: record('bridge') });
    const storage = await openPluginStorage(new Set(), new AbortController().signal);
    const original = storage?.records[0];
    if (!storage || !original) throw new Error('Expected a record');
    data.set('bridge', { ...original, installedAt: 13 });
    await expect(storage.write(original, { ...original, source: 'edited' })).rejects.toThrow('changed in another tab');
    expect(write).not.toHaveBeenCalled();
    data.set('bridge', original);
    data.set('other', record('other'));
    const renamed = {
      ...original, id: 'other', manifest: { ...original.manifest, id: 'other' }, source: 'edited', installedAt: 14,
    };
    await expect(storage.write(original, renamed)).rejects.toThrow('new plugin ID is already installed');
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    data.delete('other');
    const moving = storage.write(original, renamed);
    await Promise.resolve();
    await Promise.resolve();
    expect(remove).toHaveBeenCalledExactlyOnceWith('bridge');
    expect(write).toHaveBeenCalledExactlyOnceWith(renamed);
    expect(database.transaction).toHaveBeenLastCalledWith('plugins', 'readwrite');
    database.transaction.mock.results.at(-1)?.value.oncomplete();
    await moving;
  });

  it('loads a remembered file handle and retries an uncloneable handle without losing the record', async () => {
    const fileHandle = { kind: 'file', name: 'bridge.js', getFile: vi.fn(), isSameEntry: vi.fn() } as const;
    const { write, database } = fakeDatabase({ bridge: { ...record('bridge'), fileHandle } });
    const storage = await openPluginStorage(new Set(), new AbortController().signal);
    const original = storage?.records[0];
    if (!storage || !original) throw new Error('Expected a record');
    expect(original.fileHandle).toBe(fileHandle);
    write.mockImplementationOnce(() => { throw new DOMException('', 'DataCloneError'); });
    const next = { ...original, source: 'edited', installedAt: 13 };
    const saving = storage.write(original, next);
    await Promise.resolve();
    const { fileHandle: _handle, ...withoutHandle } = next;
    expect(write.mock.calls).toEqual([[next], [withoutHandle]]);
    database.transaction.mock.results.at(-1)?.value.oncomplete();
    await expect(saving).resolves.toBe('without-file-handle');
  });

  it('falls back to session storage when opening IndexedDB throws', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('SecurityError'); } });
    await expect(openPluginStorage(new Set(), new AbortController().signal)).resolves.toBeNull();
  });

  it('preserves install order (sorted by installedAt) when reloading from IndexedDB', async () => {
    const older = { ...record('z-first'), installedAt: 100 };
    const newer = { ...record('a-second'), installedAt: 200 };
    fakeDatabase({ 'a-second': newer, 'z-first': older });
    const storage = await openPluginStorage(new Set(), new AbortController().signal);
    expect(storage?.records.map((entry) => entry.id)).toEqual(['z-first', 'a-second']);
  });
});
