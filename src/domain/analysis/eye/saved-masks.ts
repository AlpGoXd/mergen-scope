import { parseSavedEyeMask } from './mask-templates';
import type { SavedEyeMask } from './mask-templates';

export const SAVED_MASKS_KEY = 'mergen-eye-masks';
export const SAVED_MASK_LIMIT = 100;

export function readSavedMasks(storage?: Pick<Storage, 'getItem'>): SavedEyeMask[] {
  try {
    const raw = (storage ?? localStorage).getItem(SAVED_MASKS_KEY);
    if (!raw || raw.length > 205_000) return [];
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || !('version' in value) || value.version !== 1
      || !('masks' in value) || !Array.isArray(value.masks)) return [];
    const masks: SavedEyeMask[] = [];
    for (const entry of value.masks as readonly unknown[]) {
      const mask = parseSavedEyeMask(entry);
      if (!mask || masks.some(existing => existing.id === mask.id || sameName(existing.name, mask.name))) continue;
      masks.push(mask);
      if (masks.length === SAVED_MASK_LIMIT) break;
    }
    return masks;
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

const sameName = (first: string, second: string) => first.toLowerCase() === second.toLowerCase();
export const savedMaskNameTaken = (masks: readonly SavedEyeMask[], name: string) =>
  masks.some(mask => sameName(mask.name, name.trim()));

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
  const masks = getSavedMasks();
  const mask = parseSavedEyeMask(draft);
  if (!mask || masks.some(existing => existing.id === mask.id)) return 'This mask could not be saved.';
  if (savedMaskNameTaken(masks, mask.name)) return 'A saved mask already has this name.';
  if (masks.length >= SAVED_MASK_LIMIT) return 'Delete a saved mask before adding another.';
  const next = [...masks];
  next.splice(position ?? next.length, 0, mask);
  update(next);
  return undefined;
}

export function removeSavedMask(id: string): { mask: SavedEyeMask; position: number } | undefined {
  const masks = getSavedMasks();
  const position = masks.findIndex(mask => mask.id === id);
  const mask = masks[position];
  if (!mask) return undefined;
  update(masks.filter(entry => entry.id !== id));
  return { mask, position };
}
