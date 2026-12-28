import type { PluginFileHandle } from '../types/plugin';
import { MAX_INSTALLED_SOURCE_BYTES } from './plugin-source';

type PickerWindow = Window & {
  showOpenFilePicker?(options: {
    types: { description: string; accept: Record<string, string[]> }[];
    excludeAcceptAllOption: boolean;
    multiple?: boolean;
  }): Promise<PluginFileHandle[]>;
};

export function isPluginFileHandle(value: unknown): value is PluginFileHandle {
  if (typeof value !== 'object' || value === null) return false;
  const handle = value as Partial<PluginFileHandle>;
  return handle.kind === 'file' && typeof handle.getFile === 'function';
}

export async function readPluginFile(file: File): Promise<string> {
  if (!/\.js$/i.test(file.name)) throw new Error('Choose a .js plugin file.');
  if (file.size > MAX_INSTALLED_SOURCE_BYTES) throw new Error('Plugin file must be at most 1 MiB.');
  try {
    return await file.text();
  } catch {
    throw new Error('Could not read the plugin file.');
  }
}

export async function pickPluginFiles(win: PickerWindow, multiple: boolean): Promise<PluginFileHandle[] | 'fallback' | undefined> {
  if (!win.showOpenFilePicker) return 'fallback';
  try {
    return await win.showOpenFilePicker({
      multiple,
      types: [{ description: 'Plugin JavaScript', accept: { 'text/javascript': ['.js'] } }],
      excludeAcceptAllOption: true,
    });
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'AbortError') return undefined;
      if (error.name === 'SecurityError' || error.name === 'NotAllowedError') return 'fallback';
    }
    throw error;
  }
}

/** Call from the Reload click so a rehydrated handle can request a read grant. */
export async function readRememberedPluginFile(handle: PluginFileHandle): Promise<File> {
  const descriptor = { mode: 'read' } as const;
  try {
    const permission = await handle.queryPermission?.(descriptor);
    if (permission !== undefined && permission !== 'granted') {
      if (permission === 'denied' || await handle.requestPermission?.(descriptor) !== 'granted') {
        throw new DOMException('', 'NotAllowedError');
      }
    }
    return await handle.getFile();
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'NotFoundError') {
        throw new Error('The plugin file is missing. Click Reload again to choose a file.');
      }
      if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
        throw new Error('Permission to read the plugin file was refused. Click Reload again to choose a file.');
      }
    }
    throw new Error('Could not read the plugin file. Click Reload again to choose a file.');
  }
}
