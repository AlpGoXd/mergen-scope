import { phaseBetween } from './clock';
import type { ClockAnchor, ClockFit } from './clock';
import type { EyeHistogram, EyeSamples } from './types';

const MAX_SAMPLES = 10_000_000;
const LEVEL_BINS = 256;
const X_BINS_PER_UI = 128;
const Y_BINS = 256;

export interface Capture {
  readonly time: Float64Array;
  readonly value: Float64Array;
  readonly min: number;
  readonly max: number;
  readonly start: number;
  readonly duration: number;
  readonly skippedSamples: number;
}

export function readCapture(samples: EyeSamples): Capture | { readonly decreasingIndex: number } | null {
  const size = samples.time.length;
  if (!Number.isSafeInteger(size) || size < 2 || size > MAX_SAMPLES || size !== samples.value.length) return null;
  const time = new Float64Array(size);
  const value = new Float64Array(size);
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  let start = 0;
  let last = -Infinity;
  let duration = -Infinity;
  for (let i = 0; i < size; i++) {
    const t = samples.time[i];
    const v = samples.value[i];
    if (t === undefined || v === undefined || !Number.isFinite(t) || !Number.isFinite(v)) continue;
    if (t < last) return { decreasingIndex: i };
    if (t === last) continue;
    if (count === 0) start = t;
    const elapsed = t - start;
    if (!Number.isFinite(elapsed) || elapsed <= duration) return null;
    time[count] = elapsed;
    value[count] = v;
    count++;
    last = t;
    duration = elapsed;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (count < 2 || !(max > min) || !Number.isFinite((max - min) ** 2)) return null;
  return { time: time.subarray(0, count), value: value.subarray(0, count), min, max, start, duration, skippedSamples: size - count };
}

interface LevelBin {
  count: number;
  mean: number;
}

export function levelHistogram(values: Iterable<number>, min: number, max: number): LevelBin[] {
  const bins: LevelBin[] = Array.from({ length: LEVEL_BINS }, () => ({ count: 0, mean: 0 }));
  const scale = (LEVEL_BINS - 1) / (max - min);
  for (const value of values) {
    const bin = bins[Math.round((value - min) * scale)];
    if (bin) {
      bin.count++;
      bin.mean += (value - bin.mean) / bin.count;
    }
  }
  return bins.filter((bin) => bin.count > 0);
}

export function nearestLevel(value: number, levels: readonly number[]): number {
  for (let i = 0; i + 1 < levels.length; i++) {
    const level = levels[i] ?? 0;
    const next = levels[i + 1] ?? level;
    if (value - level <= (next - level) / 2) return i;
  }
  return levels.length - 1;
}

function cluster(bins: readonly LevelBin[], count: 2 | 4, total: number) {
  const loRank = total * 0.05;
  const hiRank = total * 0.95;
  let lo = bins[0]?.mean ?? 0;
  let hi = lo;
  let occurrences = 0;
  for (const bin of bins) {
    occurrences += bin.count;
    if (occurrences <= loRank) lo = bin.mean;
    hi = bin.mean;
    if (occurrences >= hiRank) break;
  }
  let levels = Array.from({ length: count }, (_, i) => lo + (hi - lo) * i / (count - 1));
  for (let iteration = 0; iteration < 24; iteration++) {
    const groups = levels.map(() => ({ count: 0, mean: 0 }));
    for (const bin of bins) {
      const group = groups[nearestLevel(bin.mean, levels)];
      if (!group) continue;
      group.count += bin.count;
      group.mean += (bin.mean - group.mean) * (bin.count / group.count);
    }
    const next = levels.map((level, i) => groups[i]?.count ? groups[i].mean : level);
    if (next.every((level, i) => level === levels[i])) break;
    levels = next;
  }
  return levels;
}

export function chooseLevels(bins: readonly LevelBin[], mode: 'auto' | 'nrz' | 'pam4'): number[] {
  const total = bins.reduce((sum, bin) => sum + bin.count, 0);
  if (mode === 'nrz') return cluster(bins, 2, total);
  const four = cluster(bins, 4, total);
  if (mode === 'pam4') return four;
  const gaps = four.slice(1).map((level, i) => level - (four[i] ?? level));
  const smallest = Math.min(...gaps);
  if (smallest > 0 && smallest >= 0.6 * Math.max(...gaps)) {
    const populations = [0, 0, 0, 0];
    let concentrated = 0;
    for (const bin of bins) {
      const index = nearestLevel(bin.mean, four);
      const level = four[index];
      if (level !== undefined && Math.abs(bin.mean - level) <= 0.25 * smallest) {
        concentrated += bin.count;
        populations[index] = (populations[index] ?? 0) + bin.count;
      }
    }
    if (concentrated >= 0.78 * total && populations.every((count) => count >= 0.09 * total)) return four;
  }
  return cluster(bins, 2, total);
}

export interface Centre {
  readonly ui: number;
  readonly time: number;
  readonly value: number;
  /** Index of the sample at or immediately after the centre. */
  readonly after: number;
}

export function foldEye(capture: Capture, fit: ClockFit, anchors: readonly ClockAnchor[], uiShown: number) {
  const { time, value, min, max } = capture;
  const padding = (max - min) * 0.05;
  const yMin = min - padding;
  const yMax = max + padding;
  const yScale = Y_BINS / (yMax - yMin);
  const xBins = X_BINS_PER_UI * uiShown;
  const counts = new Uint32Array(xBins * Y_BINS);
  const centres: Centre[] = [];
  let maxCount = 0;
  let pointCount = 0;

  function add(x: number, y: number) {
    // Fold consecutive UIs as a window. Rasterize before wrapping, so the
    // paths between samples remain continuous up to the edge of each window.
    const wrapped = Math.floor(x) % xBins;
    const column = wrapped < 0 ? wrapped + xBins : wrapped;
    const row = Math.max(0, Math.min(Y_BINS - 1, Math.floor(y)));
    const index = row * xBins + column;
    const count = (counts[index] ?? 0) + 1;
    counts[index] = count;
    maxCount = Math.max(maxCount, count);
    pointCount++;
  }

  let anchor = 0;
  while ((anchors[anchor]?.time ?? Infinity) < 0) anchor++;
  let previousTime = 0;
  let previousValue = value[0] ?? min;
  let previousUI = phaseBetween(0, fit, anchors[anchor - 1], anchors[anchor]);
  let previousX = (previousUI + 0.5) * X_BINS_PER_UI;
  let previousY = (previousValue - yMin) * yScale;
  add(previousX, previousY);
  for (let i = 1; i < time.length; i++) {
    const t = time[i] ?? previousTime;
    const v = value[i] ?? previousValue;
    while ((anchors[anchor]?.time ?? Infinity) < t) anchor++;
    const ui = phaseBetween(t, fit, anchors[anchor - 1], anchors[anchor]);
    const x = (ui + 0.5) * X_BINS_PER_UI;
    const y = (v - yMin) * yScale;
    if (ui - previousUI > 1) {
      // A gap longer than a symbol cannot describe a continuous eye trace.
      add(x, y);
    } else {
      const dx = x - previousX;
      const dy = y - previousY;
      const steps = Math.min(Y_BINS, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
      for (let step = 1; step < steps; step++) add(previousX + dx * step / steps, previousY + dy * step / steps);
      add(x, y);
      const centreIndex = Math.floor(ui - 0.5);
      const centreUI = centreIndex + 0.5;
      if (centreUI > previousUI) {
        const fraction = (centreUI - previousUI) / (ui - previousUI);
        centres.push({ ui: centreIndex, time: previousTime + (t - previousTime) * fraction, value: previousValue + (v - previousValue) * fraction, after: i });
      }
    }
    previousTime = t;
    previousValue = v;
    previousUI = ui;
    previousX = x;
    previousY = y;
  }
  const histogram: EyeHistogram = {
    xBins, yBins: Y_BINS, counts, xSpanUI: [-0.5, uiShown - 0.5], ySpanV: [yMin, yMax], pointCount, maxCount,
  };
  return { histogram, centres };
}
