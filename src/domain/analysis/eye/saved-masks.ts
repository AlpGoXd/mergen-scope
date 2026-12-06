import { MASK_NAME_LIMIT, parseSavedEyeMask } from './mask-templates';
import type { SavedEyeMask } from './mask-templates';

export const SAVED_MASK_LIMIT = 100;

export function parseSavedMasks(raw: string | null): SavedEyeMask[] {
  if (!raw || raw.length > 205_000) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || !('version' in value) || value.version !== 1
      || !('masks' in value) || !Array.isArray(value.masks)) return [];
    const masks: SavedEyeMask[] = [];
    for (const entry of value.masks as readonly unknown[]) {
      const mask = parseSavedEyeMask(entry);
      if (!mask || masks.some(existing => existing.id === mask.id) || savedMaskNameTaken(masks, mask.name)) continue;
      masks.push(mask);
      if (masks.length === SAVED_MASK_LIMIT) break;
    }
    return masks;
  } catch {
    return [];
  }
}

export function savedMaskNameTaken(masks: readonly SavedEyeMask[], name: string, exceptId?: string): boolean {
  const key = name.trim().toLowerCase();
  return masks.some(mask => mask.id !== exceptId && mask.name.toLowerCase() === key);
}

export function validateSavedMaskName(masks: readonly SavedEyeMask[], name: string, exceptId?: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter a name.';
  if (trimmed.length > MASK_NAME_LIMIT) return `Use ${MASK_NAME_LIMIT} characters or fewer.`;
  if (savedMaskNameTaken(masks, trimmed, exceptId)) return 'A saved mask already has this name.';
}

export function addSavedMask(masks: readonly SavedEyeMask[], draft: SavedEyeMask, position?: number) {
  const mask = parseSavedEyeMask(draft);
  if (!mask || masks.some(existing => existing.id === mask.id)) return { error: 'This mask could not be saved.' };
  const error = validateSavedMaskName(masks, mask.name);
  if (error) return { error };
  if (masks.length >= SAVED_MASK_LIMIT) return { error: 'Delete a saved mask before adding another.' };
  const next = [...masks];
  next.splice(position ?? next.length, 0, mask);
  return { masks: next };
}

export function removeSavedMask(masks: readonly SavedEyeMask[], id: string) {
  const position = masks.findIndex(mask => mask.id === id);
  const mask = masks[position];
  return mask && { masks: masks.filter(entry => entry.id !== id), mask, position };
}

export function renameSavedMask(masks: readonly SavedEyeMask[], id: string, name: string) {
  const position = masks.findIndex(mask => mask.id === id);
  const previous = masks[position];
  if (!previous) return { error: 'This mask is no longer saved.' };
  const error = validateSavedMaskName(masks, name, id);
  if (error) return { error };
  const renamed = { ...previous, name: name.trim() };
  if (previous.name === renamed.name) return { masks, previous, renamed: previous };
  const next = [...masks];
  next[position] = renamed;
  return { masks: next, previous, renamed };
}

export function isSameSavedMask(a: SavedEyeMask, b: SavedEyeMask): boolean {
  return a.id === b.id && a.shape === b.shape && a.amplitude === b.amplitude
    && a.params.x1 === b.params.x1 && a.params.x2 === b.params.x2
    && a.params.y1 === b.params.y1 && a.params.y2 === b.params.y2
    && a.bars?.upper === b.bars?.upper && a.bars?.lower === b.bars?.lower;
}
