import { isPlainRecord, validatePluginManifest } from '../domain/plugin-manifest';
import type { InstalledPluginRecord } from '../types/plugin';
import { isPluginFileHandle } from './plugin-file';
import { MAX_INSTALLED_SOURCE_BYTES, pluginSourceError } from './plugin-source';

export const MAX_INSTALLED_PLUGINS = 20;
const STORE = 'plugins';

export interface PluginStorage {
  readonly records: readonly InstalledPluginRecord[];
  write(previous: InstalledPluginRecord | undefined, next: InstalledPluginRecord | undefined): Promise<'without-file-handle' | void>;
  close(): void;
}

function readRecord(value: unknown): InstalledPluginRecord | undefined {
  if (!isPlainRecord(value)) return undefined;
  const { id, source, installedAt, fileHandle } = value;
  if (typeof source !== 'string' || pluginSourceError(source, MAX_INSTALLED_SOURCE_BYTES) || !/\S/.test(source)
    || typeof installedAt !== 'number' || !Number.isSafeInteger(installedAt) || installedAt < 0) return undefined;
  const checked = validatePluginManifest(value.manifest);
  if (!checked.ok || id !== checked.manifest.id) return undefined;
  return { id, source, installedAt, manifest: checked.manifest,
    ...(isPluginFileHandle(fileHandle) ? { fileHandle } : {}) };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mergen-plugins', 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Plugin storage is blocked.'));
    };
  });
}

function scanRecords(
  store: IDBObjectStore,
  excludedIds: ReadonlySet<string>,
  done: (records: InstalledPluginRecord[]) => void,
): void {
  const records: InstalledPluginRecord[] = [];
  const request = store.openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor) {
      const record = readRecord(cursor.value);
      if (record && record.id === cursor.key && !excludedIds.has(record.id)) records.push(record);
    }
    if (cursor && records.length < MAX_INSTALLED_PLUGINS) cursor.continue();
    else {
      records.sort((a, b) => a.installedAt - b.installedAt);
      done(records);
    }
  };
}

/** An unavailable database is represented by null. Write failures leave the prior installation intact. */
export async function openPluginStorage(
  excludedIds: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<PluginStorage | null> {
  let db: IDBDatabase | undefined;
  try {
    const database = await openDatabase();
    db = database;
    if (signal.aborted) {
      database.close();
      return null;
    }
    database.onversionchange = () => database.close();
    const records = await new Promise<InstalledPluginRecord[]>((resolve, reject) => {
      const tx = database.transaction(STORE);
      let found: InstalledPluginRecord[] = [];
      tx.oncomplete = () => resolve(found);
      tx.onabort = () => reject(tx.error);
      scanRecords(tx.objectStore(STORE), excludedIds, (loaded) => { found = loaded; });
    });
    if (signal.aborted) {
      database.close();
      return null;
    }

    return {
      records,
      write(previous, next) {
        return new Promise<'without-file-handle' | void>((resolve, reject) => {
          if (signal.aborted) throw signal.reason;
          const id = (previous ?? next)?.id;
          if (id === undefined) return resolve();
          const tx = database.transaction(STORE, 'readwrite');
          const store = tx.objectStore(STORE);
          let reason = 'Could not save installed plugins.';
          let handleOmitted = false;
          const abort = () => {
            try { tx.abort(); } catch { /* Already committed or aborted. */ }
          };
          signal.addEventListener('abort', abort, { once: true });
          tx.oncomplete = () => {
            signal.removeEventListener('abort', abort);
            resolve(handleOmitted ? 'without-file-handle' : undefined);
          };
          tx.onabort = () => {
            signal.removeEventListener('abort', abort);
            reject(new Error(reason));
          };

          const put = (record: InstalledPluginRecord) => {
            try {
              store.put(record);
            } catch (error) {
              if (!record.fileHandle || !(error instanceof DOMException) || error.name !== 'DataCloneError') {
                abort();
                return;
              }
              const { fileHandle: _fileHandle, ...withoutHandle } = record;
              handleOmitted = true;
              try { store.put(withoutHandle); } catch { abort(); }
            }
          };

          const request = store.get(id);
          request.onsuccess = () => {
            const current = readRecord(request.result);
            if (current?.source !== previous?.source || current?.installedAt !== previous?.installedAt) {
              reason = 'Installed plugins changed in another tab. Reload and try again.';
              abort();
            } else if (!next) {
              store.delete(id);
            } else if (previous) {
              if (id === next.id) put(next);
              else {
                const target = store.get(next.id);
                target.onsuccess = () => {
                  if (target.result !== undefined) {
                    reason = 'The new plugin ID is already installed. Choose a file with a different ID.';
                    abort();
                    return;
                  }
                  store.delete(id);
                  put(next);
                };
              }
            } else {
              scanRecords(store, excludedIds, (installed) => {
                if (installed.length < MAX_INSTALLED_PLUGINS) put(next);
                else {
                  reason = 'At most 20 plugins can be installed.';
                  abort();
                }
              });
            }
          };
        });
      },
      close: () => database.close(),
    };
  } catch {
    db?.close();
    return null;
  }
}
