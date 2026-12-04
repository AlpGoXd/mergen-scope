import { describe, expect, it } from 'vitest';
import {
  appendPaneSlot, closePane, deleteColumns, deleteRows, equalWeights, evenPair, expandOverMerges,
  gapSegments, insertColumn, insertRow, mergeRect, mergeSurvivor, moveBoundary, normaliseGrid,
  paneCount, paneRects, resizeGrid, splitPanes, xTickHidden,
} from '../../src/domain/pane-grid';
import type { PaneChange } from '../../src/domain/pane-grid';
import { fromLegacyPreset, toLegacyPreset } from '../../src/domain/pane-grid-legacy';
import { gridSizeTier } from '../../src/domain/pane-grid-size';
import type { GridRect, PaneGrid } from '../../src/types/pane-grid';

const rect = (c0: number, r0: number, c1 = c0, r1 = r0): GridRect => ({ c0, r0, c1, r1 });
const grid = (cols: number, rows: number, merges: readonly GridRect[] = []): PaneGrid => ({
  cols, rows, merges,
  colWeights: Array.from({ length: cols }, () => 1 / cols),
  rowWeights: Array.from({ length: rows }, () => 1 / rows),
});

function expectChange(change: PaneChange, removed: number[], added: number[], survivors: [number, number][]) {
  expect(change.removed).toEqual(removed);
  expect(change.added).toEqual(added);
  expect([...change.oldToNew]).toEqual(survivors);
  expect(paneCount(change.grid)).toBe(added.length + survivors.length);
}

describe('grid geometry', () => {
  it('lists rectangles by top-left cell even if the merges are stored out of order', () => {
    const left = rect(0, 0, 0, 1);
    const bottom = rect(1, 2, 2, 2);
    const layout = grid(3, 3, [bottom, left]);
    expect(paneRects(layout)).toEqual([left, rect(1, 0), rect(2, 0), rect(1, 1), rect(2, 1), rect(0, 2), bottom]);
    expect(paneCount(layout)).toBe(7);
  });

  it.each([null, [], { cols: 0, rows: 2 }, { cols: 2, rows: 9 }, { cols: 1.5, rows: 3 }, { cols: '2', rows: 2 }].map(raw => ({ raw })))(
    'uses the fallback when grid dimensions are invalid ($raw)', ({ raw }) => {
      const fallback = grid(1, 2);
      expect(normaliseGrid(raw, fallback)).toEqual({ grid: fallback, validDimensions: false, repairedMerges: false });
    },
  );

  it('drops malformed, overlapping, single-cell and out-of-bounds merges and normalises weights', () => {
    const keep = rect(0, 0, 1, 0);
    const keepLater = rect(1, 1, 2, 1);
    const raw = {
      cols: 3, rows: 2,
      merges: [keep, rect(1, 0, 2, 0), rect(0, 1), rect(0, 2, 1, 2), rect(2, 0, 1, 0), rect(0.5, 0, 2, 0), null, keepLater],
      colWeights: [1, 2, 1], rowWeights: [2, 6],
    };
    expect(normaliseGrid(raw, grid(1, 1))).toEqual({
      grid: { ...grid(3, 2, [keep, keepLater]), colWeights: [0.25, 0.5, 0.25], rowWeights: [0.25, 0.75] },
      validDimensions: true, repairedMerges: true,
    });
    expect(normaliseGrid({ ...raw, merges: null }, grid(1, 1)).repairedMerges).toBe(true);
  });

  it.each([[], [1, 0], [1, -2], [1, Infinity], [1, NaN], [1, '2'], [Number.MIN_VALUE, Number.MAX_VALUE]].map(colWeights => ({ colWeights })))(
    'replaces unusable weights with equal weights ($colWeights)', ({ colWeights }) => {
      const fallback = grid(1, 1);
      expect(normaliseGrid({ ...grid(2, 2), colWeights, rowWeights: [1] }, fallback)).toEqual({
        grid: grid(2, 2), validDimensions: true, repairedMerges: false,
      });
    },
  );

  it('normalises large finite weights without overflowing and preserves already normalised weights', () => {
    const source = { ...grid(2, 6), colWeights: [Number.MAX_VALUE, Number.MAX_VALUE / 2] };
    const result = normaliseGrid(source, grid(1, 1));
    expect(result.grid.colWeights).toEqual([2 / 3, 1 / 3]);
    expect(result.grid.rowWeights).toEqual(source.rowWeights);
    expect(normaliseGrid(result.grid, grid(1, 1))).toEqual(result);
  });

  it('resizes both axes, clips a merge to one cell and keeps surviving pane identities', () => {
    const top = Object.freeze(rect(1, 0, 2, 0));
    const left = Object.freeze(rect(0, 1, 0, 2));
    const source = Object.freeze({ ...grid(3, 3, Object.freeze([top, left])), colWeights: [0.2, 0.3, 0.5], rowWeights: [0.2, 0.5, 0.3] });
    const resized = resizeGrid(source, 4, 2);
    expect(resized.grid.merges).toEqual([top]);
    expect(resized.grid.colWeights).toEqual([0.15, 0.225, 0.375, 0.25].map(value => expect.closeTo(value)));
    expect(resized.grid.rowWeights).toEqual([expect.closeTo(2 / 7), expect.closeTo(5 / 7)]);
    expectChange(resized, [5, 6], [2, 6], [[0, 0], [1, 1], [2, 3], [3, 4], [4, 5]]);
    expect(resizeGrid(source, 2, 3).grid.merges).toEqual([left]);
    expect(resizeGrid(source, 9, 2).grid).toBe(source);
    expect(source.merges).toEqual([top, left]);
  });

  it('inserts a column through a merge and fills the uncovered cell', () => {
    const source = { ...grid(3, 2, [rect(0, 0, 1, 0)]), colWeights: [0.25, 0.5, 0.25] };
    const inserted = insertColumn(source, 0);
    expect(inserted.grid.merges).toEqual([rect(0, 0, 2, 0)]);
    expect(inserted.grid.colWeights).toEqual([0.1875, 0.25, 0.375, 0.1875]);
    expectChange(inserted, [], [3], [[0, 0], [1, 1], [2, 2], [3, 4], [4, 5]]);
    expect(insertColumn(grid(8, 1), 1).added).toEqual([]);
  });

  it('inserts before the first row and through an existing vertical merge', () => {
    const source = grid(2, 2, [rect(0, 0, 0, 1)]);
    const first = insertRow(source, -1);
    expect(first.grid.merges).toEqual([rect(0, 1, 0, 2)]);
    expectChange(first, [], [0, 1], [[0, 2], [1, 3], [2, 4]]);
    const inside = insertRow(source, 0);
    expect(inside.grid.merges).toEqual([rect(0, 0, 0, 2)]);
    expectChange(inside, [], [2], [[0, 0], [1, 1], [2, 3]]);
    expect(insertRow(source, 2).grid).toBe(source);
  });

  it('deletes an inclusive column band, shrinking a crossing merge and removing a pane inside', () => {
    const source = grid(4, 2, [rect(0, 0, 3, 0), rect(1, 1, 2, 1)]);
    const deleted = deleteColumns(source, 1, 2);
    expect(deleted.grid).toEqual(grid(2, 2, [rect(0, 0, 1, 0)]));
    expectChange(deleted, [2], [], [[0, 0], [1, 1], [3, 2]]);
    expect(deleteColumns(source, 0, 3).grid).toBe(source);
  });

  it('keeps a merge that starts in a deleted row if any of it survives', () => {
    const source = { ...grid(2, 3, [rect(0, 1, 0, 2)]), rowWeights: [0.25, 0.25, 0.5] };
    const deleted = deleteRows(source, 1, 1);
    expect(deleted.grid).toEqual({ ...grid(2, 2), rowWeights: [1 / 3, 2 / 3] });
    expectChange(deleted, [3], [], [[0, 0], [1, 1], [2, 2], [4, 3]]);
    expect(deleteRows(source, 0, 2).grid).toBe(source);
    expect(deleteRows(source, 2, 1).grid).toBe(source);
  });

  it('expands over successive crossing merges and leaves the top-left pane in charge', () => {
    const source = grid(4, 3, [rect(2, 0, 3, 0), rect(1, 1, 2, 1)]);
    const selected = rect(0, 0, 1, 1);
    const expanded = rect(0, 0, 3, 1);
    expect(expandOverMerges(source, selected)).toEqual(expanded);
    const merged = mergeRect(source, selected);
    expect(merged.grid).toEqual(grid(4, 3, [expanded]));
    expectChange(merged, [1, 2, 3, 4, 5], [], [[0, 0], [6, 1], [7, 2], [8, 3], [9, 4]]);
    expect(mergeRect(source, rect(0, 0, 4, 1)).grid).toBe(source);
  });

  it('splits multiple merges, ignoring duplicate indices, single cells and absent panes', () => {
    const source = grid(3, 2, [rect(0, 0, 0, 1), rect(1, 0, 2, 0)]);
    const split = splitPanes(source, [0, 1, 0, 3, 20]);
    expect(split.grid).toEqual(grid(3, 2));
    expectChange(split, [], [2, 3], [[0, 0], [1, 1], [2, 4], [3, 5]]);
    expect(splitPanes(source, [1]).grid.merges).toEqual([rect(0, 0, 0, 1)]);
  });
});

describe('closing panes', () => {
  it('refuses to close the last pane or an absent pane', () => {
    const source = grid(2, 2, [rect(0, 0, 1, 1)]);
    const closed = closePane(source, 0);
    expect(closed.outcome).toBe('refused');
    expect(closed.grid).toBe(source);
    expectChange(closed, [], [], [[0, 0]]);
    expect(closePane(grid(2, 2), 20).outcome).toBe('refused');
  });

  it('deletes the rows occupied by a full-width pane', () => {
    const closed = closePane(grid(2, 3, [rect(0, 0, 1, 1)]), 0);
    expect(closed.outcome).toBe('deleted-rows');
    expect(closed.grid).toEqual(grid(2, 1));
    expectChange(closed, [0], [], [[1, 0], [2, 1]]);
  });

  it('deletes the columns occupied by a full-height pane', () => {
    const closed = closePane(grid(3, 2, [rect(1, 0, 2, 1)]), 1);
    expect(closed.outcome).toBe('deleted-columns');
    expect(closed.grid).toEqual(grid(1, 2));
    expectChange(closed, [1], [], [[0, 0], [2, 1]]);
  });

  it('tries the single left neighbour ahead of the other sides and keeps weights', () => {
    const source = { ...grid(2, 2), rowWeights: [0.25, 0.75] };
    const closed = closePane(source, 3);
    expect(closed.outcome).toBe('absorbed');
    expect(closed.grid.merges).toEqual([rect(0, 1, 1, 1)]);
    expect(closed.grid.rowWeights).toEqual(source.rowWeights);
    expectChange(closed, [3], [], [[0, 0], [1, 1], [2, 2]]);
  });

  it('lets two stacked left neighbours absorb a merged pane when they tile its edge', () => {
    const closed = closePane(grid(2, 3, [rect(1, 0, 1, 1)]), 1);
    expect(closed.outcome).toBe('absorbed');
    expect(closed.grid.merges).toEqual([rect(0, 0, 1, 0), rect(0, 1, 1, 1)]);
    expectChange(closed, [1], [], [[0, 0], [2, 1], [3, 2], [4, 3]]);
  });

  it('tries above when the left neighbour protrudes', () => {
    const left = rect(0, 1, 0, 2);
    const closed = closePane(grid(2, 3, [left]), 3);
    expect(closed.outcome).toBe('absorbed');
    expect(closed.grid.merges).toEqual([rect(1, 0, 1, 1), left]);
    expectChange(closed, [3], [], [[0, 0], [1, 1], [2, 2], [4, 3]]);
  });

  it('tries right ahead of below and maps a neighbour whose top-left cell moves', () => {
    const closed = closePane(grid(2, 2), 0);
    expect(closed.outcome).toBe('absorbed');
    expect(closed.grid.merges).toEqual([rect(0, 0, 1, 0)]);
    expectChange(closed, [0], [], [[1, 0], [2, 1], [3, 2]]);
  });

  it('tries below when no earlier side fits', () => {
    const right = rect(1, 0, 1, 1);
    const closed = closePane(grid(2, 2, [right]), 0);
    expect(closed.outcome).toBe('absorbed');
    expect(paneRects(closed.grid)).toEqual([rect(0, 0, 0, 1), right]);
    expectChange(closed, [0], [], [[1, 1], [2, 0]]);
  });

  it('clears the pane without changing geometry when all neighbours protrude', () => {
    const source = grid(3, 3, [rect(0, 0, 0, 1), rect(1, 0, 2, 0), rect(2, 1, 2, 2), rect(0, 2, 1, 2)]);
    const closed = closePane(source, 2);
    expect(closed.outcome).toBe('cleared');
    expect(closed.grid).toBe(source);
    expectChange(closed, [], [], [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]);
  });
});

describe('appending panes', () => {
  it('appends a row to a single pane or a vertical stack', () => {
    expect(appendPaneSlot(grid(1, 1), 4).grid).toEqual(grid(1, 2));
    const appended = appendPaneSlot(grid(1, 2), 4);
    expect(appended.grid).toEqual(grid(1, 3));
    expectChange(appended, [], [2], [[0, 0], [1, 1]]);
  });

  it('appends a column to a horizontal stack', () => {
    const appended = appendPaneSlot(grid(2, 1), 4);
    expect(appended.grid).toEqual(grid(3, 1));
    expectChange(appended, [], [2], [[0, 0], [1, 1]]);
  });

  it('appends a full-width pane at the bottom when another row fits', () => {
    const oldMerge = rect(0, 0, 0, 1);
    const appended = appendPaneSlot(grid(2, 2, [oldMerge]), 4);
    expect(appended.grid).toEqual(grid(2, 3, [oldMerge, rect(0, 2, 1, 2)]));
    expectChange(appended, [], [3], [[0, 0], [1, 1], [2, 2]]);
    expect(appendPaneSlot(grid(4, 1), 4).grid.merges).toEqual([rect(0, 1, 3, 1)]);
  });

  it('appends a full-height pane on the right when rows are at the limit', () => {
    const appended = appendPaneSlot(grid(2, 4), 4);
    expect(appended.grid).toEqual(grid(3, 4, [rect(2, 0, 2, 3)]));
    expectChange(appended, [], [2], [[0, 0], [1, 1], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8]]);
    expect(appendPaneSlot(grid(1, 4), 4).grid.merges).toEqual([rect(1, 0, 1, 3)]);
  });

  it('refuses to append at the grid limit', () => {
    const source = grid(4, 4, [rect(0, 0, 3, 3)]);
    const appended = appendPaneSlot(source, 4);
    expect(appended.grid).toBe(source);
    expectChange(appended, [], [], [[0, 0]]);
    const oversized = grid(2, 6);
    expect(appendPaneSlot(oversized, 4).grid).toBe(oversized);
  });
});

describe('track weights and gaps', () => {
  it('equalises all weights or just the tracks that surround one boundary', () => {
    const source = { ...grid(3, 2), colWeights: [0.25, 0.125, 0.625], rowWeights: [0.75, 0.25] };
    expect(equalWeights(source)).toEqual(grid(3, 2));
    expect(evenPair(source, 'column', 1)).toEqual({ ...source, colWeights: [0.25, 0.375, 0.375] });
    expect(evenPair(source, 'row', 0)).toEqual({ ...source, rowWeights: [0.5, 0.5] });
    expect(evenPair(source, 'column', 2)).toBe(source);
  });

  it('moves a boundary by pixels and limits it to the space the adjacent tracks can give', () => {
    const source = { ...grid(3, 2), colWeights: [0.25, 0.25, 0.5] };
    expect(moveBoundary(source, 'column', 0, 40, 800, 160).colWeights).toEqual([0.3, 0.2, 0.5]);
    expect(moveBoundary(source, 'column', 0, -500, 800, 160).colWeights).toEqual([0.2, 0.3, 0.5]);
    expect(moveBoundary(source, 'row', 0, 500, 400, 120).rowWeights).toEqual([0.7, expect.closeTo(0.3)]);
    expect(moveBoundary({ ...source, rowWeights: [0.75, 0.25] }, 'row', 0, -1, 100, 120).rowWeights).toEqual([0.5, 0.5]);
    expect(moveBoundary(source, 'column', 3, 40, 800, 160)).toBe(source);
    expect(moveBoundary(source, 'row', 0, 40, 0, 120)).toBe(source);
    expect(moveBoundary(source, 'row', 0, 400, 400, 0)).toBe(source);
  });

  it('emits continuous gaps interrupted by merges along either axis', () => {
    const source = grid(3, 4, [rect(0, 1, 1, 1), rect(2, 1, 2, 2)]);
    expect(gapSegments(source)).toEqual([
      { axis: 'column', boundary: 0, start: 0, end: 0 },
      { axis: 'column', boundary: 0, start: 2, end: 3 },
      { axis: 'column', boundary: 1, start: 0, end: 3 },
      { axis: 'row', boundary: 0, start: 0, end: 2 },
      { axis: 'row', boundary: 1, start: 0, end: 1 },
      { axis: 'row', boundary: 2, start: 0, end: 2 },
    ]);
    expect(gapSegments(grid(2, 2, [rect(0, 0, 1, 1)]))).toEqual([]);
  });

  it('hides X ticks only when a directly adjacent pane has the same span, group and known unit', () => {
    const source = grid(3, 3, [rect(0, 0, 1, 0), rect(2, 0, 2, 1), rect(0, 1, 1, 1)]);
    const linked = { xUnit: 'Hz', xLinkGroup: 'x1' };
    const panes = Array.from({ length: 6 }, () => linked);
    expect(xTickHidden(source, panes)).toEqual([true, true, false, false, false, false]);
    expect(xTickHidden(source, [linked, linked, { ...linked, xUnit: 's' }, linked, linked, { ...linked, xLinkGroup: 'x2' }])).toEqual(panes.map(() => false));
    expect(xTickHidden(grid(1, 2), [{ ...linked, xUnit: null }, { ...linked, xUnit: null }])).toEqual([false, false]);
    expect(xTickHidden(grid(1, 2), [{ ...linked, xLinkGroup: null }, { ...linked, xLinkGroup: null }])).toEqual([false, false]);
    expect(xTickHidden(grid(1, 2), [linked])).toEqual([false, false]);
  });
});

describe('legacy presets', () => {
  it.each([
    { preset: 'rows', count: 3, sizes: { 'rows:0': 0.25, 'rows:1': 0.25, 'rows:2': 0.5 },
      expected: { ...grid(1, 3), rowWeights: [0.25, 0.25, 0.5] } },
    { preset: 'columns', count: 2, sizes: { 'columns:0': 0.75, 'columns:1': 0.25 },
      expected: { ...grid(2, 1), colWeights: [0.75, 0.25] } },
    { preset: 'grid', count: 4, sizes: { 'grid:c0': 0.25, 'grid:c1': 0.75, 'grid:r0': 0.75, 'grid:r1': 0.25 },
      expected: { ...grid(2, 2), colWeights: [0.25, 0.75], rowWeights: [0.75, 0.25] } },
    { preset: 'one-side', count: 3, sizes: { 'side:main': 0.75, 'side:s0': 0.25, 'side:s1': 0.75 },
      expected: { ...grid(2, 2, [rect(0, 0, 0, 1)]), colWeights: [0.75, 0.25], rowWeights: [0.25, 0.75] } },
    { preset: 'one-side', count: 4, sizes: { 'side:main': 0.75, 'side:s0': 0.25, 'side:s1': 0.5, 'side:s2': 0.25 },
      expected: { ...grid(2, 3, [rect(0, 0, 0, 2)]), colWeights: [0.75, 0.25], rowWeights: [0.25, 0.5, 0.25] } },
  ] as const)('maps $preset with $count panes in both directions', ({ preset, count, sizes, expected }) => {
    expect(fromLegacyPreset(preset, count, sizes)).toEqual(expected);
    expect(toLegacyPreset(expected)).toEqual({ preset, sizes });
  });

  it('defaults invalid legacy weights and incompatible legacy shapes', () => {
    expect(fromLegacyPreset('grid', 4, { 'grid:c0': 1, 'grid:c1': -1, 'grid:r0': 1, 'grid:r1': 3 }).colWeights).toEqual([0.5, 0.5]);
    expect(fromLegacyPreset('one-side', 3, { 'side:main': 1 })).toEqual(grid(2, 2, [rect(0, 0, 0, 1)]));
    expect(fromLegacyPreset('grid', 3, {})).toEqual(grid(1, 3));
    expect(fromLegacyPreset('grid', 2, { 'rows:0': 3, 'rows:1': 1 }).rowWeights).toEqual([0.75, 0.25]);
    expect(toLegacyPreset(grid(2, 2, [rect(1, 0, 1, 1)]))).toEqual({
      preset: 'rows', sizes: { 'rows:0': 1 / 3, 'rows:1': 1 / 3, 'rows:2': 1 / 3 },
    });
    expect(toLegacyPreset(grid(1, 1))).toEqual({ preset: 'rows', sizes: { 'rows:0': 1 } });
    expect(() => fromLegacyPreset('rows', 65, {})).toThrow(RangeError);
  });

  it('combines the tracks of merged panes when projecting a linear layout', () => {
    expect(toLegacyPreset({ ...grid(1, 3, [rect(0, 1, 0, 2)]), rowWeights: [0.5, 0.25, 0.25] })).toEqual({
      preset: 'rows', sizes: { 'rows:0': 0.5, 'rows:1': 0.5 },
    });
    expect(toLegacyPreset({ ...grid(3, 1, [rect(0, 0, 1, 0)]), colWeights: [0.25, 0.5, 0.25] })).toEqual({
      preset: 'columns', sizes: { 'columns:0': 0.75, 'columns:1': 0.25 },
    });
  });

  it('packs every count above eight into a bounded near-square grid with the exact pane count', () => {
    for (let count = 9; count <= 64; count++) {
      const packed = fromLegacyPreset('rows', count, {});
      expect(paneCount(packed)).toBe(count);
      expect(paneRects(packed)).toHaveLength(count);
      expect(packed.cols).toBeLessThanOrEqual(8);
      expect(packed.cols - packed.rows).toBeLessThanOrEqual(1);
    }
    expect(fromLegacyPreset('columns', 11, {})).toEqual(grid(4, 3, [rect(2, 2, 3, 2)]));
    expect(fromLegacyPreset('rows', 64, {})).toEqual(grid(8, 8));
  });
});

describe('grid size tiers', () => {
  // A 1080p-like chart area where 8 rows of 120 px panes cannot fit but 7 can.
  const width = 1900;
  const height = 900;

  it('is comfortable when every pane is at least 320 x 200 and reports the pane size', () => {
    expect(gridSizeTier(2, 2, 1000, 800)).toEqual({ tier: 'comfortable', width: 496, height: 396 });
    expect(gridSizeTier(3, 4, 3 * 320 + 16, 4 * 200 + 24).tier).toBe('comfortable');
  });

  it('is small between 160 x 120 and 320 x 200 on either axis', () => {
    expect(gridSizeTier(3, 2, 3 * 320 + 16 - 1, 1000).tier).toBe('small');
    expect(gridSizeTier(2, 4, 1500, 4 * 200 + 24 - 1).tier).toBe('small');
    expect(gridSizeTier(2, 2, 2 * 160 + 8, 2 * 120 + 8).tier).toBe('small');
  });

  it('is too small when a pane is under 160 x 120 on either axis', () => {
    expect(gridSizeTier(2, 1, 2 * 160 + 8 - 1, 1000).tier).toBe('too-small');
    expect(gridSizeTier(1, 2, 1900, 2 * 120 + 8 - 1).tier).toBe('too-small');
    expect(gridSizeTier(1, 1, 100, 100).tier).toBe('too-small');
  });

  it('never calls 1 x 8 better than 2 x 8, or 7 x 1 better than 7 x 2', () => {
    const rank = { comfortable: 0, small: 1, 'too-small': 2 } as const;
    expect(gridSizeTier(1, 8, width, height).tier).toBe('too-small');
    for (let cols = 2; cols <= 8; cols++) expect(gridSizeTier(cols, 8, width, height).tier).toBe('too-small');
    expect(gridSizeTier(7, 1, 1100, 900).tier).toBe('too-small');
    for (const [w, h] of [[width, height], [1100, 900], [1400, 650]] as const) {
      for (let cols = 1; cols <= 8; cols++) {
        for (let rows = 1; rows <= 8; rows++) {
          const tier = rank[gridSizeTier(cols, rows, w, h).tier];
          if (cols < 8) expect(rank[gridSizeTier(cols + 1, rows, w, h).tier]).toBeGreaterThanOrEqual(tier);
          if (rows < 8) expect(rank[gridSizeTier(cols, rows + 1, w, h).tier]).toBeGreaterThanOrEqual(tier);
        }
      }
    }
  });
});

describe('merge survivor', () => {
  const panes = ['p1', 'p2', 'p3', 'p4'].map(id => ({ id, renderMode: 'cartesian' }));
  const all = rect(0, 0, 1, 1);
  const layout = grid(2, 2);

  it('takes the first selected pane that has content', () => {
    expect(mergeSurvivor(layout, all, panes, { a: ['p2'], b: ['p4'] }, ['p4', 'p2'])).toEqual({ survivor: 3, topLeft: 0 });
    expect(mergeSurvivor(layout, all, panes, { a: ['p2'], b: ['p4'] }, ['p3', 'p2', 'p4'])).toEqual({ survivor: 1, topLeft: 0 });
  });

  it('counts a type other than Chart as content', () => {
    const typed = panes.map(pane => pane.id === 'p3' ? { ...pane, renderMode: 'smith' } : pane);
    expect(mergeSurvivor(layout, all, typed, {}, ['p4', 'p3']).survivor).toBe(2);
  });

  it('falls back to reading order, then to the top-left pane', () => {
    expect(mergeSurvivor(layout, all, panes, { a: ['p3'], b: ['p2'] }, ['p4']).survivor).toBe(1);
    expect(mergeSurvivor(layout, all, panes, {}, ['p4']).survivor).toBe(0);
    expect(mergeSurvivor(layout, rect(1, 0, 1, 1), panes, {}, ['p4']).survivor).toBe(1);
  });

  it('ignores selected panes outside the expanded rectangle and expands over merges', () => {
    const merged = grid(3, 2, [rect(0, 0, 1, 0)]);
    const five = ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => ({ id, renderMode: 'cartesian' }));
    // Panes in order: p1 = merge (0,0)-(1,0), p2 = (2,0), p3 = (0,1), p4 = (1,1), p5 = (2,1).
    expect(mergeSurvivor(merged, rect(1, 0, 1, 1), five, { a: ['p5'], b: ['p4'] }, ['p5', 'p4']).survivor).toBe(3);
    expect(mergeSurvivor(merged, rect(1, 0, 1, 1), five, { a: ['p1'] }, ['p5', 'p4']).survivor).toBe(0);
  });
});
