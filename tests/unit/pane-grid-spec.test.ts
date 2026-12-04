import { describe, expect, it } from 'vitest';
import { appendPaneSlot, closePane, deleteColumns, deleteRows, insertColumn, insertRow, mergeRect, paneCount, paneRects, paneSelection, resizeGrid, splitPanes, xTickHidden } from '../../src/domain/pane-grid';
import type { PaneChange } from '../../src/domain/pane-grid';
import { fromLegacyPreset, toLegacyPreset } from '../../src/domain/pane-grid-legacy';
import type { GridRect, PaneGrid } from '../../src/types/pane-grid';

const rect = (c0: number, r0: number, c1 = c0, r1 = r0): GridRect => ({ c0, r0, c1, r1 });
const grid = (cols: number, rows: number, merges: GridRect[] = []): PaneGrid => ({
  cols, rows, merges, colWeights: Array<number>(cols).fill(1 / cols), rowWeights: Array<number>(rows).fill(1 / rows),
});

// Check the model invariant independently for every result used in these tests.
function geometry(g: PaneGrid, expected: GridRect[]) {
  expect(paneRects(g)).toEqual(expected);
  expect(paneCount(g)).toBe(expected.length);
  const cells = Array<number>(g.cols * g.rows).fill(0);
  for (const p of paneRects(g)) {
    for (let r = p.r0; r <= p.r1; r++) for (let c = p.c0; c <= p.c1; c++) {
      const i = r * g.cols + c;
      cells[i] = (cells[i] ?? 0) + 1;
    }
  }
  expect(cells).toEqual(Array<number>(g.cols * g.rows).fill(1));
}
function change(result: PaneChange, expected: GridRect[], removed: number[], added: number[], mapping: [number, number][]) {
  geometry(result.grid, expected);
  expect(result.removed).toEqual(removed);
  expect(result.added).toEqual(added);
  expect([...result.oldToNew.entries()]).toEqual(mapping);
}

describe('pane grid spec: geometry and edits (sections 1 and 1.2)', () => {
  it('orders by top-left, counts merged cells, and covers each cell', () => {
    geometry(grid(3, 2, [rect(1, 0, 2, 1)]), [rect(0, 0), rect(1, 0, 2, 1), rect(0, 1)]);
  });
  it('grows with new cells and shrinks by clipping merges and removing outside top-lefts', () => {
    const start = grid(2, 2, [rect(0, 0, 1, 0)]);
    change(resizeGrid(start, 3, 3), [rect(0, 0, 1, 0), rect(2, 0), rect(0, 1), rect(1, 1), rect(2, 1), rect(0, 2), rect(1, 2), rect(2, 2)], [], [1, 4, 5, 6, 7], [[0, 0], [1, 2], [2, 3]]);
    change(resizeGrid(start, 1, 1), [rect(0, 0)], [1, 2], [], [[0, 0]]);
    expect(start).toEqual(grid(2, 2, [rect(0, 0, 1, 0)]));
  });
  it('uses the current mean for inserted and grown track weights', () => {
    const g: PaneGrid = { ...grid(2, 2), colWeights: [0.25, 0.75], rowWeights: [0.4, 0.6] };
    expect(insertColumn(g, 0).grid.colWeights).toEqual([1 / 6, 1 / 3, 0.5]);
    expect(insertRow(g, 0).grid.rowWeights).toEqual([0.4 / 1.5, 0.5 / 1.5, 0.6 / 1.5]);
    expect(resizeGrid(g, 3, 2).grid.colWeights).toEqual([1 / 6, 0.5, 1 / 3]);
  });
  it('inserts columns before, across a merge, and after', () => {
    const g = grid(2, 2, [rect(0, 0, 1, 0)]);
    change(insertColumn(g, -1), [rect(0, 0), rect(1, 0, 2, 0), rect(0, 1), rect(1, 1), rect(2, 1)], [], [0, 2], [[0, 1], [1, 3], [2, 4]]);
    change(insertColumn(g, 0), [rect(0, 0, 2, 0), rect(0, 1), rect(1, 1), rect(2, 1)], [], [2], [[0, 0], [1, 1], [2, 3]]);
    change(insertColumn(g, 1), [rect(0, 0, 1, 0), rect(2, 0), rect(0, 1), rect(1, 1), rect(2, 1)], [], [1, 4], [[0, 0], [1, 2], [2, 3]]);
  });
  it('inserts rows before, across a merge, and after', () => {
    const g = grid(2, 2, [rect(0, 0, 0, 1)]);
    change(insertRow(g, -1), [rect(0, 0), rect(1, 0), rect(0, 1, 0, 2), rect(1, 1), rect(1, 2)], [], [0, 1], [[0, 2], [1, 3], [2, 4]]);
    change(insertRow(g, 0), [rect(0, 0, 0, 2), rect(1, 0), rect(1, 1), rect(1, 2)], [], [2], [[0, 0], [1, 1], [2, 3]]);
    change(insertRow(g, 1), [rect(0, 0, 0, 1), rect(1, 0), rect(1, 1), rect(0, 2), rect(1, 2)], [], [3, 4], [[0, 0], [1, 1], [2, 2]]);
  });
  it('deletes a contained pane and cuts a crossing merge on either axis', () => {
    change(deleteColumns(grid(3, 2, [rect(0, 0, 1, 0)]), 1, 1), [rect(0, 0), rect(1, 0), rect(0, 1), rect(1, 1)], [3], [], [[0, 0], [1, 1], [2, 2], [4, 3]]);
    change(deleteRows(grid(2, 3, [rect(0, 0, 0, 1)]), 1, 1), [rect(0, 0), rect(1, 0), rect(0, 1), rect(1, 1)], [2], [], [[0, 0], [1, 1], [3, 2], [4, 3]]);
  });
  it('fills the rectangle, expands across a merge, and splits a 2 by 2 pane', () => {
    change(mergeRect(grid(3, 2), rect(0, 0, 1, 1)), [rect(0, 0, 1, 1), rect(2, 0), rect(2, 1)], [1, 3, 4], [], [[0, 0], [2, 1], [5, 2]]);
    change(mergeRect(grid(3, 2, [rect(1, 0, 2, 0)]), rect(0, 0, 1, 1)), [rect(0, 0, 2, 1)], [1, 2, 3, 4], [], [[0, 0]]);
    change(splitPanes(grid(2, 2, [rect(0, 0, 1, 1)]), [0]), [rect(0, 0), rect(1, 0), rect(0, 1), rect(1, 1)], [], [1, 2, 3], [[0, 0]]);
  });
  it('identifies every untapped pane that joins an expanded selection rectangle', () => {
    const g = grid(3, 2, [rect(1, 0, 2, 0)]);
    const rects = paneRects(g);
    expect(paneSelection(g, rects, [0, 3])).toEqual({ rect: rect(0, 0, 2, 1), joining: [1, 2, 4], merged: false });
    expect(paneSelection(g, rects, [1])).toEqual({ rect: rect(1, 0, 2, 0), joining: [], merged: true });
  });
});

describe('close pane ordered rules (section 1.3)', () => {
  function close(g: PaneGrid, index: number, outcome: string, expected: GridRect[], removed: number[], mapping: [number, number][]) {
    const result = closePane(g, index);
    expect(result.outcome).toBe(outcome);
    change(result, expected, removed, [], mapping);
  }
  it('refuses the last pane', () => close(grid(1, 1), 0, 'refused', [rect(0, 0)], [], [[0, 0]]));
  it('deletes rows for full width before considering height', () => close(grid(2, 2, [rect(0, 0, 1, 0)]), 0, 'deleted-rows', [rect(0, 0), rect(1, 0)], [0], [[1, 0], [2, 1]]));
  it('deletes columns for full height', () => close(grid(2, 2, [rect(0, 0, 0, 1)]), 0, 'deleted-columns', [rect(0, 0), rect(0, 1)], [0], [[1, 0], [2, 1]]));
  it('absorbs left first when several sides fit', () => close(grid(3, 2), 1, 'absorbed', [rect(0, 0, 1, 0), rect(2, 0), rect(0, 1), rect(1, 1), rect(2, 1)], [1], [[0, 0], [2, 1], [3, 2], [4, 3], [5, 4]]));
  it('absorbs a merged closing pane into two stacked left neighbours', () => close(grid(3, 3, [rect(1, 0, 1, 1)]), 1, 'absorbed', [rect(0, 0, 1, 0), rect(2, 0), rect(0, 1, 1, 1), rect(2, 1), rect(0, 2), rect(1, 2), rect(2, 2)], [1], [[0, 0], [2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [7, 6]]));
  it('tries above when the left neighbour extends beyond the edge', () => close(grid(3, 3, [rect(0, 1, 0, 2)]), 4, 'absorbed', [rect(0, 0), rect(1, 0, 1, 1), rect(2, 0), rect(0, 1, 0, 2), rect(2, 1), rect(1, 2), rect(2, 2)], [4], [[0, 0], [1, 1], [2, 2], [3, 3], [5, 4], [6, 5], [7, 6]]));
  it('tries right when left and above do not fit', () => close(grid(3, 3, [rect(0, 1, 0, 2), rect(1, 0, 2, 0)]), 3, 'absorbed', [rect(0, 0), rect(1, 0, 2, 0), rect(0, 1, 0, 2), rect(1, 1, 2, 1), rect(1, 2), rect(2, 2)], [3], [[0, 0], [1, 1], [2, 2], [4, 3], [5, 4], [6, 5]]));
  it('tries below when left, above and right do not fit', () => close(grid(3, 3, [rect(0, 1, 0, 2), rect(1, 0, 2, 0), rect(2, 1, 2, 2)]), 3, 'absorbed', [rect(0, 0), rect(1, 0, 2, 0), rect(0, 1, 0, 2), rect(1, 1, 1, 2), rect(2, 1, 2, 2)], [3], [[0, 0], [1, 1], [2, 2], [4, 4], [5, 3]]));
  it('clears when no neighbouring side tiles the edge', () => {
    const merges = [rect(0, 0, 0, 1), rect(1, 0, 2, 0), rect(2, 1, 2, 2), rect(0, 2, 1, 2)];
    const expected = [rect(0, 0, 0, 1), rect(1, 0, 2, 0), rect(3, 0), rect(1, 1), rect(2, 1, 2, 2), rect(3, 1), rect(0, 2, 1, 2), rect(3, 2), rect(0, 3), rect(1, 3), rect(2, 3), rect(3, 3)];
    close(grid(4, 4, merges), 3, 'cleared', expected, [], expected.map((_, i) => [i, i]));
  });
});

describe('append rules (section 1.4)', () => {
  it('adds a row to a single column, including 1 by 1', () => {
    change(appendPaneSlot(grid(1, 1), 4), [rect(0, 0), rect(0, 1)], [], [1], [[0, 0]]);
    change(appendPaneSlot(grid(1, 2), 4), [rect(0, 0), rect(0, 1), rect(0, 2)], [], [2], [[0, 0], [1, 1]]);
  });
  it('adds a column to a single row', () => change(appendPaneSlot(grid(2, 1), 4), [rect(0, 0), rect(1, 0), rect(2, 0)], [], [2], [[0, 0], [1, 1]]));
  it('adds a full-width bottom pane to a general grid', () => change(appendPaneSlot(grid(2, 2), 3), [rect(0, 0), rect(1, 0), rect(0, 1), rect(1, 1), rect(0, 2, 1, 2)], [], [4], [[0, 0], [1, 1], [2, 2], [3, 3]]));
  it('adds a full-height right pane when rows are at maximum', () => change(appendPaneSlot(grid(2, 3), 3), [rect(0, 0), rect(1, 0), rect(2, 0, 2, 2), rect(0, 1), rect(1, 1), rect(0, 2), rect(1, 2)], [], [2], [[0, 0], [1, 1], [2, 3], [3, 4], [4, 5], [5, 6]]));
  it('falls back to a full-height column when a single column has maximum rows', () => change(appendPaneSlot(grid(1, 2), 2), [rect(0, 0), rect(1, 0, 1, 1), rect(0, 1)], [], [1], [[0, 0], [1, 2]]));
  it('falls back to a full-width row when a single row has maximum columns', () => change(appendPaneSlot(grid(2, 1), 2), [rect(0, 0), rect(1, 0), rect(0, 1, 1, 1)], [], [2], [[0, 0], [1, 1]]));
  it('refuses at the maximum without changing panes', () => change(appendPaneSlot(grid(2, 2), 2), [rect(0, 0), rect(1, 0), rect(0, 1), rect(1, 1)], [], [], [[0, 0], [1, 1], [2, 2], [3, 3]]));
});

describe('legacy conversions (section 2)', () => {
  it.each([
    ['rows', 3, { 'rows:0': 0.2, 'rows:1': 0.3, 'rows:2': 0.5 }, grid(1, 3), [1], [0.2, 0.3, 0.5]],
    ['columns', 3, { 'columns:0': 0.2, 'columns:1': 0.3, 'columns:2': 0.5 }, grid(3, 1), [0.2, 0.3, 0.5], [1]],
    ['grid', 4, { 'grid:c0': 0.3, 'grid:c1': 0.7, 'grid:r0': 0.4, 'grid:r1': 0.6 }, grid(2, 2), [0.3, 0.7], [0.4, 0.6]],
    ['one-side', 3, { 'side:main': 0.6, 'side:s0': 0.3, 'side:s1': 0.7 }, grid(2, 2, [rect(0, 0, 0, 1)]), [0.6, 0.4], [0.3, 0.7]],
    ['one-side', 4, { 'side:main': 0.6, 'side:s0': 0.2, 'side:s1': 0.3, 'side:s2': 0.5 }, grid(2, 3, [rect(0, 0, 0, 2)]), [0.6, 0.4], [0.2, 0.3, 0.5]],
  ] as const)('%s with %i panes round trips geometry and sizes', (preset, count, sizes, expected, cols, rows) => {
    const actual = fromLegacyPreset(preset, count, sizes);
    expect(actual.cols).toBe(expected.cols);
    expect(actual.rows).toBe(expected.rows);
    expect(actual.merges).toEqual(expected.merges);
    actual.colWeights.forEach((v, i) => expect(v).toBeCloseTo(cols[i] ?? -1));
    actual.rowWeights.forEach((v, i) => expect(v).toBeCloseTo(rows[i] ?? -1));
    const legacy = toLegacyPreset(actual);
    expect(legacy.preset).toBe(preset);
    for (const [key, value] of Object.entries(sizes)) expect(legacy.sizes[key]).toBeCloseTo(value);
    geometry(actual, paneRects(expected));
  });
});

describe('X tick visibility (section 1.2)', () => {
  const linked = { xUnit: 'Hz', xLinkGroup: 'x1' };
  it('hides only when directly below has the same span, group and known unit', () => {
    expect(xTickHidden(grid(2, 2), [linked, linked, linked, linked])).toEqual([true, true, false, false]);
    expect(xTickHidden(grid(2, 2, [rect(0, 0, 1, 0)]), [linked, linked, linked])).toEqual([false, false, false]);
    expect(xTickHidden(grid(1, 2), [linked, { xUnit: 's', xLinkGroup: 'x1' }])).toEqual([false, false]);
    expect(xTickHidden(grid(1, 2), [linked, { xUnit: 'Hz', xLinkGroup: 'x2' }])).toEqual([false, false]);
    expect(xTickHidden(grid(1, 2), [{ xUnit: null, xLinkGroup: 'x1' }, { xUnit: null, xLinkGroup: 'x1' }])).toEqual([false, false]);
  });
});
