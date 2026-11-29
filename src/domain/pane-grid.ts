import type { GridRect, PaneGrid } from '../types/pane-grid';
export type PresetId = 'rows' | 'columns' | 'grid' | 'one-side';
export type MaxGrid = 4 | 6 | 8;

export const gridLimitForCount = (count: number | undefined): MaxGrid => count === 64 ? 8 : count === 36 ? 6 : 4;
export const maxPanes = (maxGrid: MaxGrid): number => maxGrid ** 2;
export const gridLimitMessage = (maxGrid: MaxGrid): string => `The grid is at its ${maxGrid} × ${maxGrid} maximum`;
export const gridAboveLimit = (grid: PaneGrid, maxGrid: MaxGrid): boolean => grid.cols > maxGrid || grid.rows > maxGrid;
export const gridGrowthBlocked = (grid: PaneGrid, cols: number, rows: number, maxGrid: MaxGrid): boolean =>
  (cols > grid.cols || rows > grid.rows) && (cols > maxGrid || rows > maxGrid);

export const PANE_GAP = 8;
export const MIN_PANE_WIDTH = 160;
export const MIN_PANE_HEIGHT = 120;
/** Every pane at least this big (CSS px) is comfortable; between the minimum and this it is small. */
export const COMFORTABLE_PANE_WIDTH = 320;
export const COMFORTABLE_PANE_HEIGHT = 200;
export const MAX_GRID_TRACKS = 8;
export const MAX_GRID_PANES = MAX_GRID_TRACKS ** 2;

export type GridAxis = 'column' | 'row';

export interface PaneChange {
  readonly grid: PaneGrid;
  readonly removed: readonly number[];
  readonly added: readonly number[];
  readonly oldToNew: ReadonlyMap<number, number>;
}

type CloseOutcome = 'deleted-rows' | 'deleted-columns' | 'absorbed' | 'cleared' | 'refused';

type NormalisedGrid = {
  readonly grid: PaneGrid;
  readonly validDimensions: boolean;
  readonly repairedMerges: boolean;
};

export interface GapSegment {
  readonly axis: GridAxis;
  /** Index of the track before the gap. */
  readonly boundary: number;
  /** Inclusive indices along the other axis. */
  readonly start: number;
  readonly end: number;
}

const axes: readonly GridAxis[] = ['column', 'row'];
const area = ({ c0, r0, c1, r1 }: GridRect): number => (c1 - c0 + 1) * (r1 - r0 + 1);
const overlaps = (a: GridRect, b: GridRect): boolean => a.c0 <= b.c1 && a.c1 >= b.c0 && a.r0 <= b.r1 && a.r1 >= b.r0;
const contains = (outer: GridRect, inner: GridRect): boolean => outer.c0 <= inner.c0 && outer.c1 >= inner.c1 && outer.r0 <= inner.r0 && outer.r1 >= inner.r1;
const opposite = (axis: GridAxis): GridAxis => axis === 'column' ? 'row' : 'column';
const span = (rect: GridRect, axis: GridAxis): readonly [number, number] => axis === 'column' ? [rect.c0, rect.c1] : [rect.r0, rect.r1];
const withSpan = (rect: GridRect, axis: GridAxis, start: number, end: number): GridRect => axis === 'column'
  ? { ...rect, c0: start, c1: end }
  : { ...rect, r0: start, r1: end };
const weightsOn = (grid: PaneGrid, axis: GridAxis): readonly number[] => axis === 'column' ? grid.colWeights : grid.rowWeights;
const withTracks = (grid: PaneGrid, axis: GridAxis, weights: readonly number[]): PaneGrid => axis === 'column'
  ? { ...grid, cols: weights.length, colWeights: weights }
  : { ...grid, rows: weights.length, rowWeights: weights };
const trackCount = (grid: PaneGrid, axis: GridAxis): number => axis === 'column' ? grid.cols : grid.rows;

const equal = (length: number): number[] => Array.from({ length }, () => 1 / length);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const dimension = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_GRID_TRACKS;
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function normaliseWeights(raw: unknown, count: number): number[] {
  if (!Array.isArray(raw) || raw.length !== count) return equal(count);
  const weights = Array.from<unknown>(raw);
  if (!weights.every(positive)) return equal(count);
  const sum = weights.reduce((total, value) => total + value, 0);
  // Keep already normalised weights stable through repeated loads, allowing floating-point rounding.
  if (Math.abs(sum - 1) <= Number.EPSILON * count) return weights;
  const largest = Number.isFinite(sum) ? 1 : Math.max(...weights);
  const scaled = weights.map(weight => weight / largest);
  const scaledSum = scaled.reduce((total, value) => total + value, 0);
  const result = scaled.map(weight => weight / scaledSum);
  return result.every(positive) ? result : equal(count);
}

function rectIn(raw: unknown, cols: number, rows: number): GridRect | undefined {
  if (!object(raw)) return undefined;
  const { c0, r0, c1, r1 } = raw;
  if (typeof c0 !== 'number' || typeof r0 !== 'number' || typeof c1 !== 'number' || typeof r1 !== 'number'
    || ![c0, r0, c1, r1].every(Number.isInteger) || c0 < 0 || r0 < 0 || c1 < c0 || r1 < r0 || c1 >= cols || r1 >= rows) return undefined;
  return { c0, r0, c1, r1 };
}

export function normaliseGrid(raw: unknown, fallback: PaneGrid): NormalisedGrid {
  if (!object(raw) || !dimension(raw.cols) || !dimension(raw.rows)) {
    return { grid: fallback, validDimensions: false, repairedMerges: false };
  }
  const { cols, rows } = raw;
  const merges: GridRect[] = [];
  let repairedMerges = !Array.isArray(raw.merges);
  if (Array.isArray(raw.merges)) {
    for (const item of raw.merges) {
      const rect = rectIn(item, cols, rows);
      if (!rect || area(rect) === 1 || merges.some(merge => overlaps(rect, merge))) repairedMerges = true;
      else merges.push(rect);
    }
  }
  return {
    grid: { cols, rows, merges, colWeights: normaliseWeights(raw.colWeights, cols), rowWeights: normaliseWeights(raw.rowWeights, rows) },
    validDimensions: true,
    repairedMerges,
  };
}

export function paneRects(grid: PaneGrid): GridRect[] {
  const panes: GridRect[] = [];
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      const cell = { c0: col, r0: row, c1: col, r1: row };
      const merge = grid.merges.find(rect => contains(rect, cell));
      if (merge === undefined) panes.push(cell);
      else if (merge.c0 === col && merge.r0 === row) panes.push(merge);
    }
  }
  return panes;
}

export function paneCount(grid: PaneGrid): number {
  return grid.cols * grid.rows - grid.merges.reduce((reduction, merge) => reduction + area(merge) - 1, 0);
}

function paneChange(grid: PaneGrid, survivors: readonly (GridRect | undefined)[]): PaneChange {
  const cellIndex = (rect: GridRect) => rect.r0 * grid.cols + rect.c0;
  const newOrder = new Map(paneRects(grid).map((rect, index) => [cellIndex(rect), index]));
  const oldToNew = new Map<number, number>();
  const added = new Set(newOrder.values());
  const removed: number[] = [];
  survivors.forEach((rect, oldIndex) => {
    const newIndex = rect && newOrder.get(cellIndex(rect));
    if (newIndex === undefined) removed.push(oldIndex);
    else {
      oldToNew.set(oldIndex, newIndex);
      added.delete(newIndex);
    }
  });
  return { grid, added: [...added], removed, oldToNew };
}

function changeRects(grid: PaneGrid, survivors: readonly (GridRect | undefined)[], extraMerges: readonly GridRect[] = []): PaneChange {
  const merges = survivors.filter((rect): rect is GridRect => rect !== undefined && area(rect) > 1);
  return paneChange({ ...grid, merges: [...merges, ...extraMerges] }, survivors);
}

const unchanged = (grid: PaneGrid) => paneChange(grid, paneRects(grid));

function resizedWeights(weights: readonly number[], length: number): readonly number[] {
  if (length === weights.length) return weights;
  const mean = 1 / weights.length;
  return normaliseWeights(Array.from({ length }, (_, index) => weights[index] ?? mean), length);
}

export function resizeGrid(grid: PaneGrid, cols: number, rows: number): PaneChange {
  if (!dimension(cols) || !dimension(rows) || (cols === grid.cols && rows === grid.rows)) return unchanged(grid);
  const next = { ...grid, cols, rows, colWeights: resizedWeights(grid.colWeights, cols), rowWeights: resizedWeights(grid.rowWeights, rows) };
  const survivors = paneRects(grid).map(rect => rect.c0 >= cols || rect.r0 >= rows ? undefined : {
    ...rect, c1: Math.min(rect.c1, cols - 1), r1: Math.min(rect.r1, rows - 1),
  });
  return changeRects(next, survivors);
}

function insertTrack(grid: PaneGrid, axis: GridAxis, after: number): PaneChange {
  const weights = weightsOn(grid, axis);
  const count = weights.length;
  if (!Number.isInteger(after) || after < -1 || after >= count || count >= MAX_GRID_TRACKS) return unchanged(grid);
  const index = after + 1;
  const next = withTracks(grid, axis, normaliseWeights([...weights.slice(0, index), 1 / count, ...weights.slice(index)], count + 1));
  const survivors = paneRects(grid).map(rect => {
    const [start, end] = span(rect, axis);
    return withSpan(rect, axis, start < index ? start : start + 1, end < index ? end : end + 1);
  });
  return changeRects(next, survivors);
}

export const insertColumn = (grid: PaneGrid, after: number): PaneChange => insertTrack(grid, 'column', after);
export const insertRow = (grid: PaneGrid, after: number): PaneChange => insertTrack(grid, 'row', after);

function deleteTracks(grid: PaneGrid, axis: GridAxis, first: number, last: number): PaneChange {
  const weights = weightsOn(grid, axis);
  const count = last - first + 1;
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last >= weights.length || count < 1 || count === weights.length) return unchanged(grid);
  const next = withTracks(grid, axis, normaliseWeights([...weights.slice(0, first), ...weights.slice(last + 1)], weights.length - count));
  const survivors = paneRects(grid).map(rect => {
    const [start, end] = span(rect, axis);
    const intersection = Math.max(0, Math.min(end, last) - Math.max(start, first) + 1);
    const remaining = end - start + 1 - intersection;
    if (remaining === 0) return undefined;
    const shifted = start - Math.min(count, Math.max(0, start - first));
    return withSpan(rect, axis, shifted, shifted + remaining - 1);
  });
  return changeRects(next, survivors);
}

export const deleteColumns = (grid: PaneGrid, first: number, last: number): PaneChange => deleteTracks(grid, 'column', first, last);
export const deleteRows = (grid: PaneGrid, first: number, last: number): PaneChange => deleteTracks(grid, 'row', first, last);

export function expandOverMerges(grid: PaneGrid, rect: GridRect): GridRect {
  let expanded = rect;
  let crossing = grid.merges.find(merge => overlaps(expanded, merge) && !contains(expanded, merge));
  while (crossing) {
    expanded = {
      c0: Math.min(expanded.c0, crossing.c0), r0: Math.min(expanded.r0, crossing.r0),
      c1: Math.max(expanded.c1, crossing.c1), r1: Math.max(expanded.r1, crossing.r1),
    };
    crossing = grid.merges.find(merge => overlaps(expanded, merge) && !contains(expanded, merge));
  }
  return expanded;
}

export function paneSelection(grid: PaneGrid, rects: readonly GridRect[], indices: readonly number[]) {
  const selected = indices.flatMap(index => { const rect = rects[index]; return rect ? [rect] : []; });
  const first = selected[0];
  if (!first) return null;
  const rect = expandOverMerges(grid, selected.reduce((bounds, pane) => ({
    c0: Math.min(bounds.c0, pane.c0), r0: Math.min(bounds.r0, pane.r0),
    c1: Math.max(bounds.c1, pane.c1), r1: Math.max(bounds.r1, pane.r1),
  }), first));
  const joining = rects.flatMap((pane, index) => contains(rect, pane) && !indices.includes(index) ? [index] : []);
  return { rect, joining, merged: selected.some(pane => area(pane) > 1) };
}

export function mergeRect(grid: PaneGrid, rect: GridRect): PaneChange {
  if (!rectIn(rect, grid.cols, grid.rows)) return unchanged(grid);
  const expanded = expandOverMerges(grid, rect);
  const survivors = paneRects(grid).map(pane => {
    if (!contains(expanded, pane)) return pane;
    return pane.c0 === expanded.c0 && pane.r0 === expanded.r0 ? expanded : undefined;
  });
  return changeRects(grid, survivors);
}

/** Minimal pane shape the survivor rule needs. */
interface SurvivorPane { readonly id: string; readonly renderMode: string }

/**
 * Which pane keeps its identity when `rect` (expanded over merges) is merged. Indices are in pane order.
 * First selected pane with content, else first pane with content in row-major order, else the top-left pane.
 * Content means traces in the pane or a type other than the default Chart. `topLeft` is -1 when no pane is inside.
 */
export function mergeSurvivor(
  grid: PaneGrid, rect: GridRect, panes: readonly SurvivorPane[],
  tracePaneMap: Readonly<Record<string, readonly string[]>>, selection: readonly string[] = [],
): { readonly survivor: number; readonly topLeft: number } {
  const expanded = expandOverMerges(grid, rect);
  const inside = paneRects(grid).flatMap((pane, index) => contains(expanded, pane) && panes[index] ? [index] : []);
  const topLeft = inside[0] ?? -1;
  const occupied = new Set(Object.values(tracePaneMap).flat());
  const hasContent = (index: number) => {
    const pane = panes[index];
    return !!pane && (pane.renderMode !== 'cartesian' || occupied.has(pane.id));
  };
  const chosen = selection.map(id => panes.findIndex(pane => pane.id === id)).find(index => inside.includes(index) && hasContent(index))
    ?? inside.find(hasContent);
  return { survivor: chosen ?? topLeft, topLeft };
}

export function splitPanes(grid: PaneGrid, paneIndices: readonly number[]): PaneChange {
  const selected = new Set(paneIndices);
  const survivors = paneRects(grid).map((pane, index) => selected.has(index)
    ? { ...pane, c1: pane.c0, r1: pane.r0 }
    : pane);
  return changeRects(grid, survivors);
}

export function equalWeights(grid: PaneGrid): PaneGrid {
  return { ...grid, colWeights: equal(grid.cols), rowWeights: equal(grid.rows) };
}

export function evenPair(grid: PaneGrid, axis: GridAxis, boundary: number): PaneGrid {
  const weights = weightsOn(grid, axis);
  const first = weights[boundary];
  const second = weights[boundary + 1];
  if (first === undefined || second === undefined) return grid;
  const mean = (first + second) / 2;
  const next = [...weights];
  next[boundary] = mean;
  next[boundary + 1] = mean;
  return withTracks(grid, axis, next);
}

export function moveBoundary(grid: PaneGrid, axis: GridAxis, boundary: number, deltaPx: number, trackPx: number, minPx: number | readonly [number, number]): PaneGrid {
  if (!Number.isInteger(boundary) || !Number.isFinite(trackPx)) return grid;
  const tracks = weightsOn(grid, axis);
  const first = tracks[boundary];
  const second = tracks[boundary + 1];
  if (first === undefined || second === undefined || trackPx <= 0 || !Number.isFinite(deltaPx) || deltaPx === 0) return grid;
  const total = first + second;
  const minima = typeof minPx === 'number' ? [minPx, minPx] as const : minPx;
  if (!minima.every(Number.isFinite)) return grid;
  const left = Math.max(0, minima[0] / trackPx);
  const right = Math.max(0, minima[1] / trackPx);
  const scale = left + right > total ? total / (left + right) : 1;
  const next = Math.max(left * scale, Math.min(total - right * scale, first + deltaPx / trackPx));
  if (next <= 0 || next >= total || next === first) return grid;
  const weights = [...tracks];
  weights[boundary] = next;
  weights[boundary + 1] = total - next;
  return withTracks(grid, axis, weights);
}

export function boundaryPercentages(grid: PaneGrid, axis: GridAxis, boundary: number): readonly [number, number] | undefined {
  const weights = weightsOn(grid, axis);
  const first = weights[boundary], second = weights[boundary + 1];
  if (first === undefined || second === undefined) return undefined;
  const percent = Math.round(100 * first / (first + second));
  return [percent, 100 - percent];
}

function absorbOnSide(grid: PaneGrid, panes: readonly GridRect[], closing: GridRect, axis: GridAxis, direction: -1 | 1): PaneChange | undefined {
  const [start, end] = span(closing, axis);
  const across = opposite(axis);
  const [acrossStart, acrossEnd] = span(closing, across);
  const edge = direction === -1 ? start - 1 : end + 1;
  const neighbours = new Set(panes.filter(pane => {
    const [along0, along1] = span(pane, axis);
    const [across0, across1] = span(pane, across);
    return along0 <= edge && along1 >= edge && across0 <= acrossEnd && across1 >= acrossStart;
  }));
  if (neighbours.size === 0 || [...neighbours].some(pane => {
    const [across0, across1] = span(pane, across);
    return across0 < acrossStart || across1 > acrossEnd;
  })) return undefined;
  // The neighbours already cover the edge because the grid has no holes.
  const survivors = panes.map(pane => {
    if (pane === closing) return undefined;
    if (!neighbours.has(pane)) return pane;
    const [along0, along1] = span(pane, axis);
    return direction === -1 ? withSpan(pane, axis, along0, end) : withSpan(pane, axis, start, along1);
  });
  return changeRects(grid, survivors);
}

export function closePane(grid: PaneGrid, paneIndex: number): PaneChange & { readonly outcome: CloseOutcome } {
  const panes = paneRects(grid);
  const closing = panes[paneIndex];
  if (panes.length === 1 || closing === undefined) return { ...unchanged(grid), outcome: 'refused' };
  if (closing.c0 === 0 && closing.c1 === grid.cols - 1) return { ...deleteRows(grid, closing.r0, closing.r1), outcome: 'deleted-rows' };
  if (closing.r0 === 0 && closing.r1 === grid.rows - 1) return { ...deleteColumns(grid, closing.c0, closing.c1), outcome: 'deleted-columns' };
  for (const [axis, direction] of [['column', -1], ['row', -1], ['column', 1], ['row', 1]] as const) {
    const absorbed = absorbOnSide(grid, panes, closing, axis, direction);
    if (absorbed) return { ...absorbed, outcome: 'absorbed' };
  }
  return { ...unchanged(grid), outcome: 'cleared' };
}

export function appendPaneSlot(grid: PaneGrid, max: number): PaneChange {
  if (!dimension(max) || grid.cols > max || grid.rows > max) return unchanged(grid);
  if (grid.cols === 1 && grid.rows < max) return resizeGrid(grid, grid.cols, grid.rows + 1);
  if (grid.rows === 1 && grid.cols < max) return resizeGrid(grid, grid.cols + 1, grid.rows);
  const survivors = paneRects(grid);
  if (grid.rows < max) {
    const next = { ...grid, rows: grid.rows + 1, rowWeights: resizedWeights(grid.rowWeights, grid.rows + 1) };
    const merge = { c0: 0, r0: grid.rows, c1: grid.cols - 1, r1: grid.rows };
    return changeRects(next, survivors, [merge]);
  }
  if (grid.cols < max) {
    const next = { ...grid, cols: grid.cols + 1, colWeights: resizedWeights(grid.colWeights, grid.cols + 1) };
    const merge = { c0: grid.cols, r0: 0, c1: grid.cols, r1: grid.rows - 1 };
    return changeRects(next, survivors, [merge]);
  }
  return unchanged(grid);
}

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

export function gapSegments(grid: PaneGrid): GapSegment[] {
  const segments: GapSegment[] = [];
  for (const axis of axes) {
    const across = opposite(axis);
    const length = trackCount(grid, across);
    for (let boundary = 0; boundary < trackCount(grid, axis) - 1; boundary++) {
      const blocked = new Set<number>();
      for (const merge of grid.merges) {
        const [first, last] = span(merge, axis);
        if (first > boundary || last <= boundary) continue;
        const [start, end] = span(merge, across);
        for (let index = start; index <= end; index++) blocked.add(index);
      }
      let start = 0;
      for (let index = 0; index <= length; index++) {
        if (index < length && !blocked.has(index)) continue;
        if (index > start) segments.push({ axis, boundary, start, end: index - 1 });
        start = index + 1;
      }
    }
  }
  return segments;
}

export function xTickHidden(grid: PaneGrid, panes: readonly { xUnit: string | null; xLinkGroup: string | null }[]): boolean[] {
  const rects = paneRects(grid);
  return rects.map((rect, index) => {
    const pane = panes[index];
    if (!pane?.xUnit || !pane.xLinkGroup) return false;
    const below = rects.findIndex(candidate => candidate.r0 === rect.r1 + 1 && candidate.c0 === rect.c0 && candidate.c1 === rect.c1);
    const neighbour = panes[below];
    return neighbour?.xLinkGroup === pane.xLinkGroup && neighbour.xUnit === pane.xUnit;
  });
}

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

export type GridSizeTier = 'comfortable' | 'small' | 'too-small';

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
