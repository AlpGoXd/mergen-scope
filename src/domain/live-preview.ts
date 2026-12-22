// ============================================================================
// Mergen Scope — Readings Still Being Measured
// ============================================================================
// Pure, React-free. While a device measures, charts draw the points that came in
// so far over the last complete reading. The workspace keeps the complete one, so
// saving, undo, Capture and analysis never see half a reading.
// ============================================================================

import type { RawFileRecord } from '../types/file';
import type { TouchstoneNetwork } from '../types/touchstone';
import type { DataPoint, Trace } from '../types/trace';
import type { NormalizedPluginData } from './plugin-reading';
import { rawTraceFileId } from './live-traces';
import { updateNetworkFile } from './touchstone/selections';

interface PreviewCurve {
  readonly x: Float64Array;
  readonly y: Float64Array;
}

/** The points measured so far for one live file. */
export interface LivePreview {
  /** By trace name, which is also what panes know their traces by. */
  readonly curves: ReadonlyMap<string, PreviewCurve>;
  /** The newest measured x, in Hz or seconds. */
  readonly cursorX: number;
  /** The last x of the finished reading, if the device said so. */
  readonly endX: number | undefined;
  /** Whether the previous reading is drawn after the cursor. */
  readonly overPrevious: boolean;
}

export type LivePreviews = ReadonlyMap<string, LivePreview>;

/** Metadata of a file whose only reading was cut off, or is still running. */
export const INCOMPLETE_META = { Capture: 'Incomplete' } as const;

/** Pairs of points kept per part of a curve before the chart reduces them to its own width. Many curves share the first budget. */
const WINDOW_PAIRS = 16_000;
const MAX_WINDOW_PAIRS = 4_000;
const MIN_WINDOW_PAIRS = 1_000;
const MAX_OUTSIDE_PAIRS = 250;

function curveOf(data: readonly DataPoint[]): PreviewCurve {
  const x = new Float64Array(data.length);
  const y = new Float64Array(data.length);
  // A plain loop: Float64Array.from with a callback takes over 100 ms for a long capture.
  for (let i = 0; i < data.length; i += 1) {
    const point = data[i];
    x[i] = point?.freq ?? NaN;
    y[i] = point?.amp ?? NaN;
  }
  return { x, y };
}

export function traceCurves(
  reading: Extract<NormalizedPluginData, { kind: 'traces' }>,
  fileId: string,
): Map<string, PreviewCurve> {
  return new Map(reading.traces.map(({ id, x, y }) => [`${fileId}:plugin:${id}`, { x, y }]));
}

/** The views of `file` calculated from the part of the network measured so far. */
export function networkCurves(file: RawFileRecord, network: TouchstoneNetwork): Map<string, PreviewCurve> {
  return new Map(updateNetworkFile(file, network).traces.map((trace) => [trace.name, curveOf(trace.data)]));
}

/** `previousStart` is the first x of the last complete reading, or null during the first one. */
export function makeLivePreview(
  curves: ReadonlyMap<string, PreviewCurve>,
  endX: number | undefined,
  previousStart: number | null,
): LivePreview | null {
  let startX = Infinity;
  let cursorX = Infinity;
  for (const { x } of curves.values()) {
    startX = Math.min(startX, x[0] ?? Infinity);
    cursorX = Math.min(cursorX, x.at(-1) ?? Infinity);
  }
  if (!Number.isFinite(cursorX)) return null;
  return {
    curves,
    cursorX,
    endX: endX !== undefined && endX > cursorX ? endX : undefined,
    // One that starts later has another range: joining the two would draw a line that was never measured.
    overPrevious: previousStart !== null && previousStart <= startX + Math.abs(startX) * 1e-9,
  };
}

interface XRange { readonly left: number; readonly right: number }

/** The first index in [low, high) whose x is above `limit`. */
function indexAbove(x: ArrayLike<number>, low: number, high: number, limit: number): number {
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((x[middle] ?? Infinity) <= limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Add points [from, to), as the lowest and highest of each group when there are too many. */
function addReduced(out: DataPoint[], { x, y }: PreviewCurve, from: number, to: number, pairs: number): void {
  const add = (index: number) => { out.push({ freq: x[index] ?? 0, amp: y[index] ?? 0 }); };
  if (to - from <= pairs * 2 + 2) {
    for (let i = from; i < to; i += 1) add(i);
    return;
  }
  add(from);
  const size = (to - from - 2) / pairs;
  for (let group = 0; group < pairs; group += 1) {
    const start = from + 1 + Math.floor(group * size);
    const end = from + 1 + Math.floor((group + 1) * size);
    let low = start;
    let high = start;
    let lowest = y[start] ?? 0;
    let highest = lowest;
    for (let i = start + 1; i < end; i += 1) {
      const value = y[i] ?? 0;
      if (value < lowest) { lowest = value; low = i; }
      else if (value > highest) { highest = value; high = i; }
    }
    add(Math.min(low, high));
    if (low !== high) add(Math.max(low, high));
  }
  add(to - 1);
}

/** Few enough points to draw: fine inside the visible range and coarse outside it, where only the extent matters. */
function reduceCurve(curve: PreviewCurve, range: XRange | null, pairs: number): DataPoint[] {
  const { x } = curve;
  // One point beyond each side keeps the line running to the edge of the plot.
  const left = range ? Math.max(0, indexAbove(x, 0, x.length, range.left) - 1) : 0;
  const right = range ? Math.min(x.length, indexAbove(x, left, x.length, range.right) + 1) : x.length;
  const out: DataPoint[] = [];
  addReduced(out, curve, 0, left, MAX_OUTSIDE_PAIRS);
  addReduced(out, curve, left, right, pairs);
  addReduced(out, curve, right, x.length, MAX_OUTSIDE_PAIRS);
  return out;
}

const previousPoints = new WeakMap<readonly DataPoint[], { readonly range: XRange | null; readonly points: readonly DataPoint[] }>();

/** The previous reading stays the same while the next one is measured, so reduce it once per visible range. */
function reducePrevious(data: readonly DataPoint[], range: XRange | null, pairs: number): readonly DataPoint[] {
  const cached = previousPoints.get(data);
  if (cached && cached.range?.left === range?.left && cached.range?.right === range?.right) return cached.points;
  const points = reduceCurve(curveOf(data), range, pairs);
  previousPoints.set(data, { range, points });
  return points;
}

/** The trace as a chart draws it now: the new points, then what is left of the previous reading. */
export function previewTrace(trace: Trace, preview: LivePreview, range: XRange | null): Trace {
  const curve = preview.curves.get(trace.name);
  const newest = curve?.x.at(-1);
  if (!curve || newest === undefined) return trace;
  const pairs = Math.max(MIN_WINDOW_PAIRS, Math.min(MAX_WINDOW_PAIRS, Math.floor(WINDOW_PAIRS / preview.curves.size)));
  const data = reduceCurve(curve, range, pairs);
  if (preview.overPrevious) {
    // Room for the rounding of start + i * step.
    const end = preview.endX === undefined ? Infinity : preview.endX + Math.abs(preview.endX) * 1e-9;
    for (const point of reducePrevious(trace.data, range, pairs)) {
      if (point.freq > newest && point.freq <= end) data.push(point);
    }
  }
  return { ...trace, data };
}

/** The newest measured point in a pane while a device is still reading. */
export interface CaptureCursor {
  readonly x: number;
  /** Everything drawn after the cursor is the previous reading. */
  readonly overPrevious: boolean;
}

/** Cursors for the traces a pane draws. `end` is the last x the running readings will reach. */
export function paneCapture(
  traces: readonly Trace[],
  files: readonly RawFileRecord[],
  previews: LivePreviews,
): { readonly cursors: readonly CaptureCursor[]; readonly end: number | null } {
  const found = new Map<string, LivePreview>();
  let end: number | null = null;
  let other = false;
  for (const trace of traces) {
    const fileId = rawTraceFileId(trace, files);
    const preview = fileId === null ? undefined : previews.get(fileId);
    if (fileId === null || !preview) {
      other = true;
      continue;
    }
    if (preview.endX !== undefined) end = Math.max(end ?? -Infinity, preview.endX);
    found.set(fileId, preview);
  }
  // Dimming covers the whole plot, so it is only right when one reading is all there is.
  const alone = !other && found.size === 1;
  return {
    cursors: [...found.values()].map(({ cursorX, overPrevious }) => ({ x: cursorX, overPrevious: overPrevious && alone })),
    end,
  };
}

/** Previews by live file, outside the workspace: only the charts that draw a file follow it. */
export interface LivePreviewStore {
  get(fileId: string): LivePreview | undefined;
  /** Changes whenever one of these files' previews does. */
  version(fileIds: readonly string[]): number;
  set(fileId: string, preview: LivePreview | null): void;
  subscribe(listener: () => void): () => void;
}

export function createLivePreviewStore(): LivePreviewStore {
  const entries = new Map<string, { readonly preview: LivePreview | null; readonly version: number }>();
  const listeners = new Set<() => void>();
  return {
    get: (fileId) => entries.get(fileId)?.preview ?? undefined,
    version: (fileIds) => fileIds.reduce((sum, id) => sum + (entries.get(id)?.version ?? 0), 0),
    set(fileId, preview) {
      const previous = entries.get(fileId);
      if (!preview && !previous?.preview) return;
      entries.set(fileId, { preview, version: (previous?.version ?? 0) + 1 });
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
