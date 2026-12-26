// ============================================================================
// Mergen Scope — Browser File & Dropped Folder Helpers for Spectre Results
// ============================================================================
// Reads `webkitGetAsEntry()` synchronously during the drop event (before the
// browser clears DataTransfer), then recursively collects folder files up to
// MAX_FOLDER_FILES.
// ============================================================================

import { MAX_FOLDER_FILES, sanitizeRelativePath } from '../domain/parsers/spectre';
import type { SpectreFolderFile } from '../domain/parsers/spectre';

/** Minimal typed subset of the browser File and Directory Entries API. */
export interface WebkitEntry {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
}

export interface WebkitFileEntry extends WebkitEntry {
  readonly isFile: true;
  file(success: (file: File) => void, error?: (err: DOMException) => void): void;
}

export interface WebkitDirectoryReader {
  readEntries(success: (entries: readonly WebkitEntry[]) => void, error?: (err: DOMException) => void): void;
}

export interface WebkitDirectoryEntry extends WebkitEntry {
  readonly isDirectory: true;
  createReader(): WebkitDirectoryReader;
}

function readWebkitEntry(item: DataTransferItem): WebkitEntry | null {
  const candidate = item as DataTransferItem & { readonly webkitGetAsEntry?: () => unknown };
  if (typeof candidate.webkitGetAsEntry !== 'function') return null;
  const raw = candidate.webkitGetAsEntry();
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Partial<WebkitEntry>;
  if (typeof entry.isFile !== 'boolean' || typeof entry.isDirectory !== 'boolean' || typeof entry.name !== 'string') {
    return null;
  }
  return entry as WebkitEntry;
}

export interface CapturedDropTransfer {
  readonly files: readonly File[];
  readonly directories: readonly WebkitDirectoryEntry[];
}

/**
 * Capture files and dropped directories SYNCHRONOUSLY inside a DOM `drop` handler.
 * Once the drop event returns, DataTransfer items can no longer be inspected.
 */
export function captureDropTransfer(dataTransfer: DataTransfer): CapturedDropTransfer {
  const files: File[] = [];
  const directories: WebkitDirectoryEntry[] = [];
  let usedItems = false;

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const item = dataTransfer.items[i];
      if (!item || item.kind !== 'file') continue;
      const entry = readWebkitEntry(item);
      if (entry) {
        usedItems = true;
        if (entry.isDirectory) {
          directories.push(entry as WebkitDirectoryEntry);
        } else if (entry.isFile) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
        continue;
      }
      const f = item.getAsFile();
      if (f) {
        usedItems = true;
        files.push(f);
      }
    }
  }

  if (!usedItems && dataTransfer.files && dataTransfer.files.length > 0) {
    for (let i = 0; i < dataTransfer.files.length; i++) {
      const f = dataTransfer.files[i];
      if (f) files.push(f);
    }
  }

  return { files, directories };
}

/** Adapt a browser File to the pure domain SpectreFolderFile interface. */
export function fileToSpectreHandle(file: File, relativePath?: string): SpectreFolderFile {
  const safePath = sanitizeRelativePath(relativePath ?? file.name) ?? file.name;
  return {
    name: file.name,
    relativePath: safePath,
    size: file.size,
    readHead: (maxBytes: number) => file.slice(0, Math.min(file.size, maxBytes)).arrayBuffer(),
    readRange: (start: number, end: number) => file.slice(Math.max(0, start), Math.min(file.size, end)).arrayBuffer(),
    readAll: () => file.arrayBuffer(),
  };
}

/** Extract files and root folder name from a `<input webkitdirectory>` FileList. */
export function folderFilesFromInput(
  fileList: FileList | readonly File[],
): { readonly folderName: string | null; readonly files: readonly SpectreFolderFile[] } {
  const list = Array.from(fileList);
  if (list.length === 0) return { folderName: null, files: [] };

  let rootName: string | null = null;
  const firstRel = (list[0] as File & { readonly webkitRelativePath?: string }).webkitRelativePath;
  if (firstRel && firstRel.includes('/')) {
    const candidate = firstRel.split('/')[0]?.trim();
    if (candidate) rootName = candidate;
  }

  const files: SpectreFolderFile[] = list.map((file) => {
    const rawRel = (file as File & { readonly webkitRelativePath?: string }).webkitRelativePath || file.name;
    const normalized = rawRel.replace(/\\/g, '/');
    let rel = normalized;
    if (rootName && normalized.startsWith(`${rootName}/`)) {
      rel = normalized.slice(rootName.length + 1);
    }
    return fileToSpectreHandle(file, rel || file.name);
  });

  return { folderName: rootName, files };
}

function readAllDirectoryEntries(
  reader: WebkitDirectoryReader,
  isCancelled?: () => boolean,
): Promise<WebkitEntry[]> {
  return new Promise((resolve, reject) => {
    const all: WebkitEntry[] = [];
    const nextBatch = (): void => {
      if (isCancelled?.()) {
        resolve(all);
        return;
      }
      reader.readEntries(
        (batch) => {
          if (isCancelled?.() || batch.length === 0) {
            resolve(all);
          } else {
            for (const item of batch) all.push(item);
            nextBatch();
          }
        },
        (err) => reject(err),
      );
    };
    nextBatch();
  });
}

function readFileEntry(entry: WebkitFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

/**
 * Recursively collect files inside a dropped WebkitDirectoryEntry.
 * Stops early when `isCancelled()` returns true or if more than MAX_FOLDER_FILES
 * files are encountered.
 */
export async function readDroppedDirectory(
  root: WebkitDirectoryEntry,
  isCancelled?: () => boolean,
  /** Asked once past MAX_FOLDER_FILES. Without it, or on "no", the folder is not read further. */
  confirmManyFiles?: () => Promise<boolean>,
): Promise<
  | { readonly ok: true; readonly folderName: string; readonly files: readonly SpectreFolderFile[] }
  | { readonly ok: false; readonly error: string; readonly cancelled?: boolean }
> {
  const collected: SpectreFolderFile[] = [];
  let manyAccepted = false;

  const walk = async (dir: WebkitDirectoryEntry, prefix: string, depth: number): Promise<string | null> => {
    if (isCancelled?.()) return '__cancelled__';
    if (depth > 16) return null;
    const entries = await readAllDirectoryEntries(dir.createReader(), isCancelled);
    if (isCancelled?.()) return '__cancelled__';
    for (const entry of entries) {
      if (isCancelled?.()) return '__cancelled__';
      if (entry.isDirectory) {
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        const err = await walk(entry as WebkitDirectoryEntry, nextPrefix, depth + 1);
        if (err) return err;
      } else if (entry.isFile) {
        if (collected.length >= MAX_FOLDER_FILES && !manyAccepted) {
          if (confirmManyFiles) {
            if (!await confirmManyFiles()) return '__cancelled__';
            manyAccepted = true;
          } else return `Too many files in "${root.name}". At most ${MAX_FOLDER_FILES.toLocaleString('en-US')} files can be inspected at once.`;
        }
        const file = await readFileEntry(entry as WebkitFileEntry);
        if (isCancelled?.()) return '__cancelled__';
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        collected.push(fileToSpectreHandle(file, rel));
      }
    }
    return null;
  };

  try {
    const err = await walk(root, '', 0);
    if (err === '__cancelled__' || isCancelled?.()) {
      return { ok: false, error: 'Cancelled.', cancelled: true };
    }
    if (err) return { ok: false, error: err };
    return { ok: true, folderName: root.name, files: collected };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : `Could not read dropped folder "${root.name}".`,
    };
  }
}
