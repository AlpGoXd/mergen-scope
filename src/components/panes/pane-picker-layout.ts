// Pure layout rule for the empty-pane picker (design board P9). No React: unit-tested on its own.
// The picker measures its own box (the pane body, not the window) and asks this for a size step.

export type PickerSize = 'L' | 'M' | 'S' | 'I';
export interface PickerLayout { readonly size: PickerSize; readonly cols: number }

/** Narrowest tile per size step, and the gap between tiles (px). */
const MIN_TILE: Record<PickerSize, number> = { L: 150, M: 96, S: 88, I: 34 };
const GAP: Record<PickerSize, number> = { L: 12, M: 10, S: 8, I: 6 };

/**
 * L  w ≥ 640 and h ≥ 400  large tiles: icon 24, name, one-line description, heading + sub line
 * M  w ≥ 360 and h ≥ 300  medium tiles: icon 22 and name, heading only
 * S  w ≥ 300 and h ≥ 150  small buttons: icon 16 and name on one line, one short lead line
 * I  anything smaller     icon-only buttons, the name in a tooltip
 * The grid holds pane types only (Open file… is a link under it). Two rows: columns = half the tile count,
 * rounded up, so six types are the 3 × 2 of P9 and new types widen it. The pane's width caps the columns (rows
 * grow instead). Tall narrow boxes (w < 300, h ≥ 300) use small buttons in 2 columns.
 */
export function pickerLayout(width: number, height: number, count = 6): PickerLayout {
  if (width < 300 && height >= 300) return { size: 'S', cols: 2 };
  const size: PickerSize = width >= 640 && height >= 400 ? 'L' : width >= 360 && height >= 300 ? 'M' : width >= 300 && height >= 150 ? 'S' : 'I';
  // Icon-only boxes are short, so the Open file icon joins the grid as its last cell instead of a row of its own.
  const cells = size === 'I' ? count + 1 : count;
  const wanted = Math.max(2, Math.ceil(cells / 2));
  const fits = Math.max(2, Math.floor((width + GAP[size]) / (MIN_TILE[size] + GAP[size])));
  return { size, cols: Math.min(wanted, fits) };
}
