import type { PaneGrid } from '../types/pane-grid';
import {
  equal, MAX_GRID_PANES, MAX_GRID_TRACKS, normaliseWeights, paneCount, paneRects, positive, span, weightsOn,
} from './pane-grid';

export type PresetId = 'rows' | 'columns' | 'grid' | 'one-side';

export function fromLegacyPreset(preset: PresetId, count: number, sizes: Readonly<Record<string, number>>): PaneGrid {
  if (!Number.isInteger(count) || count < 1 || count > MAX_GRID_PANES) throw new RangeError('Pane count is outside the grid model');
  const read = (prefix: string, length: number) => normaliseWeights(Array.from({ length }, (_, index) => sizes[`${prefix}${index}`]), length);
  if (count > MAX_GRID_TRACKS) {
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const lastCol = (count - 1) % cols;
    const merges = lastCol === cols - 1 ? [] : [{ c0: lastCol, c1: cols - 1, r0: rows - 1, r1: rows - 1 }];
    return { cols, rows, merges, colWeights: equal(cols), rowWeights: equal(rows) };
  }
  if (preset === 'columns') return { cols: count, rows: 1, merges: [], colWeights: read('columns:', count), rowWeights: [1] };
  if (preset === 'grid' && count === 4) return { cols: 2, rows: 2, merges: [], colWeights: read('grid:c', 2), rowWeights: read('grid:r', 2) };
  if (preset === 'one-side' && (count === 3 || count === 4)) {
    const rows = count - 1;
    const main = sizes['side:main'];
    return {
      cols: 2, rows, merges: [{ c0: 0, c1: 0, r0: 0, r1: rows - 1 }],
      colWeights: positive(main) && main < 1 ? [main, 1 - main] : [0.5, 0.5], rowWeights: read('side:s', rows),
    };
  }
  return { cols: 1, rows: count, merges: [], colWeights: [1], rowWeights: read('rows:', count) };
}

export function toLegacyPreset(grid: PaneGrid): { preset: PresetId; sizes: Record<string, number> } {
  const keyed = (prefix: string, weights: readonly number[]) => Object.fromEntries(weights.map((weight, i) => [prefix + i, weight]));
  if (grid.cols === 1 || grid.rows === 1) {
    const axis = grid.cols === 1 ? 'row' : 'column';
    const preset = axis === 'row' ? 'rows' : 'columns';
    const weights = weightsOn(grid, axis);
    // Older builds have one track per pane. Preserve the combined space of a merged pane.
    const tracks = paneRects(grid).map(rect => {
      const [start, end] = span(rect, axis);
      return weights.slice(start, end + 1).reduce((sum, weight) => sum + weight, 0);
    });
    return { preset, sizes: keyed(preset + ':', tracks) };
  }
  if (grid.cols === 2 && grid.rows === 2 && grid.merges.length === 0) return {
    preset: 'grid', sizes: { ...keyed('grid:c', grid.colWeights), ...keyed('grid:r', grid.rowWeights) },
  };
  const merge = grid.merges[0];
  if (grid.cols === 2 && (grid.rows === 2 || grid.rows === 3) && grid.merges.length === 1
    && merge?.c0 === 0 && merge.c1 === 0 && merge.r0 === 0 && merge.r1 === grid.rows - 1) return {
    preset: 'one-side', sizes: { 'side:main': grid.colWeights[0] ?? 0.5, ...keyed('side:s', grid.rowWeights) },
  };
  return { preset: 'rows', sizes: keyed('rows:', equal(paneCount(grid))) };
}
