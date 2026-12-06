import {
  addSavedMask as addToList, parseSavedMasks, removeSavedMask as removeFromList,
  renameSavedMask as renameInList, SAVED_MASK_LIMIT,
} from '../../domain/analysis/eye/saved-masks';
import type { SavedEyeMask } from '../../domain/analysis/eye/mask-templates';

export const SAVED_MASKS_KEY = 'mergen-eye-masks';

export function readSavedMasks(storage?: Pick<Storage, 'getItem'>): SavedEyeMask[] {
  try {
    return parseSavedMasks((storage ?? localStorage).getItem(SAVED_MASKS_KEY));
  } catch {
    return [];
  }
}

export function writeSavedMasks(masks: readonly SavedEyeMask[], storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(SAVED_MASKS_KEY, JSON.stringify({ version: 1, masks: masks.slice(0, SAVED_MASK_LIMIT) }));
  } catch {
    // The in-memory list still works if browser storage is unavailable.
  }
}

let snapshot: readonly SavedEyeMask[] | undefined;
const listeners = new Set<() => void>();

export function getSavedMasks(): readonly SavedEyeMask[] {
  return snapshot ??= readSavedMasks();
}

function publish(masks: readonly SavedEyeMask[]) {
  snapshot = masks;
  for (const listener of listeners) listener();
}

function storageChanged(event: StorageEvent) {
  if (event.key === SAVED_MASKS_KEY || event.key === null) publish(readSavedMasks());
}

export function subscribeSavedMasks(listener: () => void): () => void {
  listeners.add(listener);
  // Install once per page so edits are received even between Eye cards.
  window.addEventListener('storage', storageChanged);
  return () => { listeners.delete(listener); };
}

function update(masks: readonly SavedEyeMask[]) {
  writeSavedMasks(masks);
  publish(masks);
}

export function addSavedMask(draft: SavedEyeMask, position?: number): string | undefined {
  const result = addToList(getSavedMasks(), draft, position);
  if (result.masks) update(result.masks);
  return result.error;
}

export function removeSavedMask(id: string) {
  const removed = removeFromList(getSavedMasks(), id);
  if (removed) update(removed.masks);
  return removed;
}

export function renameSavedMask(id: string, name: string) {
  const current = getSavedMasks();
  const result = renameInList(current, id, name);
  if ('error' in result) return { error: result.error };
  if (result.masks !== current) update(result.masks);
  return { previous: result.previous, renamed: result.renamed };
}
