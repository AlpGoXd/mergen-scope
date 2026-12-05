import type { PaneGrid } from '../types/pane-grid';
import { PANE_GAP, paneRects, span, trackCount } from './pane-grid';
import type { GridAxis } from './pane-grid';

export const MIN_PANE_WIDTH = 160;
export const MIN_PANE_HEIGHT = 120;
/** Every pane at least this big (CSS px) is comfortable; between the minimum and this it is small. */
export const COMFORTABLE_PANE_WIDTH = 320;
export const COMFORTABLE_PANE_HEIGHT = 200;
/** Overlay header hints switch to their short form below this measured pane width (CSS px). */
export const NARROW_PANE_HINT_WIDTH = 280;

export function isNarrowPaneWidth(width: number): boolean {
  return width > 0 && width < NARROW_PANE_HINT_WIDTH;
}

export type GridSizeTier = 'comfortable' | 'small' | 'too-small';

/** Reserve enough track space for each pane, including those spanning a gap. */
export function gridTrackMinimums(grid: PaneGrid, axis: GridAxis): number[] {
  const minimum = axis === 'column' ? MIN_PANE_WIDTH : MIN_PANE_HEIGHT;
  const tracks = Array.from({ length: trackCount(grid, axis) }, () => 0);
  const spans = paneRects(grid).map(rect => span(rect, axis)).sort(([a, b], [c, d]) => b - a - (d - c));
  for (const [start, end] of spans) {
    const current = tracks.slice(start, end + 1).reduce((sum, size) => sum + size, (end - start) * PANE_GAP);
    const extra = (minimum - current) / (end - start + 1);
    if (extra <= 0) continue;
    for (let i = start; i <= end; i++) tracks[i] = (tracks[i] ?? 0) + extra;
  }
  return tracks;
}

export function minimumTrackExtent(minima: readonly number[]): number {
  return minima.reduce((sum, size) => sum + size, (minima.length - 1) * PANE_GAP);
}

/** Estimate actual pane spans with the grid's minimums removed. */
export function smallestPaneSize(grid: PaneGrid, width: number, height: number) {
  const available = (extent: number, count: number) => Math.max(0, extent - (count - 1) * PANE_GAP);
  const extentOf = (weights: readonly number[], start: number, end: number, pixels: number) =>
    weights.slice(start, end + 1).reduce((sum, weight) => sum + weight * pixels, (end - start) * PANE_GAP);
  const colPixels = available(width, grid.cols);
  const rowPixels = available(height, grid.rows);
  let smallest: { width: number; height: number } | undefined;
  let lowest = Infinity;
  for (const { c0, c1, r0, r1 } of paneRects(grid)) {
    const size = { width: extentOf(grid.colWeights, c0, c1, colPixels), height: extentOf(grid.rowWeights, r0, r1, rowPixels) };
    const ratio = Math.min(size.width / MIN_PANE_WIDTH, size.height / MIN_PANE_HEIGHT);
    if (ratio < lowest) { smallest = size; lowest = ratio; }
  }
  return smallest;
}

/** Match CSS minmax(minimum, weight fr) after tracks hit their minimums. */
export function fittedTrackWeights(weights: readonly number[], minima: readonly number[], pixels: number): readonly number[] {
  if (pixels <= 0) return weights;
  let freeSpace = pixels;
  let freeWeight = 1;
  const fixed = new Map<number, number>();
  for (const item of weights.map((weight, index) => ({ weight, index, min: minima[index] ?? 0 }))
    .sort((a, b) => b.min / b.weight - a.min / a.weight)) {
    if (item.weight * freeSpace >= item.min * freeWeight) break;
    fixed.set(item.index, item.min);
    freeSpace -= item.min;
    freeWeight -= item.weight;
  }
  return weights.map((weight, index) => {
    const size = fixed.get(index) ?? (freeWeight > 0 ? weight * freeSpace / freeWeight : 0);
    return Math.max(Number.EPSILON, size / pixels);
  });
}

/**
 * Judge a plain `cols × rows` grid with equal weights in a chart area of `width × height` CSS px. Every cell counts as a
 * pane and the current layout's merges are ignored, so the tier only gets worse as either count grows: a merged pane
 * needs less track space than the cells it covers, and judging the candidate with the current merges made 1 × 8 look
 * fine while 2 × 8 did not. Both axes carry equal weight; the tighter one decides.
 */
export function gridSizeTier(cols: number, rows: number, width: number, height: number): { tier: GridSizeTier; width: number; height: number } {
  const paneWidth = Math.max(0, (width - (cols - 1) * PANE_GAP) / cols);
  const paneHeight = Math.max(0, (height - (rows - 1) * PANE_GAP) / rows);
  const tier = paneWidth < MIN_PANE_WIDTH || paneHeight < MIN_PANE_HEIGHT ? 'too-small'
    : paneWidth < COMFORTABLE_PANE_WIDTH || paneHeight < COMFORTABLE_PANE_HEIGHT ? 'small' : 'comfortable';
  return { tier, width: paneWidth, height: paneHeight };
}
