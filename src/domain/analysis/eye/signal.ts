import { phaseBetween } from './clock';
import type { ClockAnchor, ClockFit } from './clock';
import type { EyeFold, EyeHistogram, EyeLevelMode, EyeModulation, EyeSamples } from './types';

export const MAX_EYE_SAMPLES = 10_000_000;
const LEVEL_BINS = 256;
const FIXED_LEVEL_COUNTS = { nrz: 2, pam3: 3, pam4: 4, pam6: 6, pam8: 8 } as const;
const AUTO_LEVEL_COUNTS: readonly number[] = Object.values(FIXED_LEVEL_COUNTS);
export const EYE_LEVEL_MODES = ['auto', 'nrz', 'pam3', 'pam4', 'pam6', 'pam8', 'custom'] as const;
export const MAX_EYE_PIXELS = 16_777_216;
export const MAX_EYE_DIMENSION = 16_384;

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
  if (!Number.isSafeInteger(size) || size < 2 || size > MAX_EYE_SAMPLES || size !== samples.value.length) return null;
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

function emptyLevelHistogram(): LevelBin[] {
  return Array.from({ length: LEVEL_BINS }, () => ({ count: 0, mean: 0 }));
}

function addLevelSample(bins: LevelBin[], value: number, min: number, scale: number) {
  const bin = bins[Math.round((value - min) * scale)];
  if (bin) {
    bin.count++;
    bin.mean += (value - bin.mean) / bin.count;
  }
}

export function levelHistogram(values: Iterable<number>, min: number, max: number): LevelBin[] {
  const bins = emptyLevelHistogram();
  const scale = (LEVEL_BINS - 1) / (max - min);
  for (const value of values) addLevelSample(bins, value, min, scale);
  return bins;
}

export function eyeModulation(count: number): EyeModulation {
  switch (count) {
    case 3: return 'pam3';
    case 4: return 'pam4';
    case 5: return 'pam5';
    case 6: return 'pam6';
    case 7: return 'pam7';
    case 8: return 'pam8';
    default: return 'nrz';
  }
}

export function fixedEyeLevelCount(mode: string): number | undefined {
  return Object.hasOwn(FIXED_LEVEL_COUNTS, mode) ? FIXED_LEVEL_COUNTS[mode as keyof typeof FIXED_LEVEL_COUNTS] : undefined;
}

export function parseCustomEyeLevels(text: string, range?: readonly [number, number]):
  { levels: number[]; reason?: never } | { levels?: never; reason: string } {
  const invalid = { reason: 'Enter 2–8 distinct voltages separated by commas.' };
  if (text.length > 256) return invalid;
  const entries = text.split(',');
  if (entries.length < 2 || entries.length > 8) return invalid;
  const levels = entries.map(entry => {
    const value = entry.trim().replace('−', '-');
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN;
  }).sort((a, b) => a - b);
  if (levels.some(level => !Number.isFinite(level)) || new Set(levels).size !== levels.length) return invalid;
  if (range) {
    const [min, max] = range;
    const margin = (max - min) * 0.05;
    if (levels.some(level => level < min - margin || level > max + margin)) {
      return { reason: 'Enter voltages within the capture range, allowing 5% at either end.' };
    }
  }
  return { levels };
}

export function nearestLevel(value: number, levels: readonly number[]): number {
  for (let i = 0; i + 1 < levels.length; i++) {
    const level = levels[i] ?? 0;
    const next = levels[i + 1] ?? level;
    if (value - level <= (next - level) / 2) return i;
  }
  return levels.length - 1;
}

function cluster(bins: readonly LevelBin[], count: number, total: number) {
  const loRank = total * 0.02;
  const hiRank = total * 0.98;
  let lo = bins[0]?.mean ?? 0;
  let hi = lo;
  let occurrences = 0;
  for (const bin of bins) {
    occurrences += bin.count;
    if (occurrences <= loRank) lo = bin.mean;
    hi = bin.mean;
    if (occurrences >= hiRank) break;
  }
  const spaced = settle(bins, Array.from({ length: count }, (_, i) => lo + (hi - lo) * i / (count - 1)));
  if (count === 2) return spaced;
  // Evenly spaced seeds can settle with one level split in two and two close levels merged.
  // Seeds with equal shares of the samples do not; keep whichever fits the samples more tightly.
  let seen = 0;
  let index = 0;
  const shared = settle(bins, Array.from({ length: count }, (_, i) => {
    const rank = total * (i + 0.5) / count;
    while (index < bins.length - 1 && seen + (bins[index]?.count ?? 0) < rank) seen += bins[index++]?.count ?? 0;
    return bins[index]?.mean ?? lo;
  }));
  return spread(bins, shared) < spread(bins, spaced) ? shared : spaced;
}

function spread(bins: readonly LevelBin[], levels: readonly number[]): number {
  return bins.reduce((sum, bin) => sum + bin.count * (bin.mean - (levels[nearestLevel(bin.mean, levels)] ?? 0)) ** 2, 0);
}

function settle(bins: readonly LevelBin[], seeds: number[]): number[] {
  let levels = seeds;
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

const SMOOTHING = [1, 4, 6, 4, 1];
const MIN_PEAK_SEPARATION = 9; // Bins, over the full capture span.

function histogramPeaks(bins: readonly LevelBin[]): number[] {
  const smooth = bins.map((_, i) => SMOOTHING.reduce(
    (height, weight, j) => height + weight * (bins[i + j - 2]?.count ?? 0) / 16, 0));
  const highest = Math.max(...smooth);
  const peaks = smooth.flatMap((height, i) => {
    if (height <= (smooth[i - 1] ?? 0) || height < (smooth[i + 1] ?? 0)) return [];
    // Measure prominence above the saddle on each side before reaching a higher
    // peak (or the boundary). The square-root term rejects counting noise.
    const valley = (step: number) => {
      let low = height;
      for (let j = i + step; j >= 0 && j < smooth.length; j += step) {
        const sample = smooth[j] ?? 0;
        if (sample > height) return low;
        low = Math.min(low, sample);
      }
      return 0;
    };
    const prominence = height - Math.max(valley(-1), valley(1));
    if (prominence < Math.max(0.02 * highest, 0.18 * height, 1.5 * Math.sqrt(height))) return [];
    return [{ i, prominence }];
  }).sort((a, b) => b.prominence - a.prominence);
  const separated: typeof peaks = [];
  for (const peak of peaks) {
    if (separated.every(other => Math.abs(other.i - peak.i) >= MIN_PEAK_SEPARATION)) separated.push(peak);
  }
  return separated.sort((a, b) => a.i - b.i).flatMap(({ i }) => {
    const nearby = bins.slice(Math.max(0, i - 2), i + 3);
    const count = nearby.reduce((sum, bin) => sum + bin.count, 0);
    return count ? [nearby.reduce((sum, bin) => sum + bin.mean * (bin.count / count), 0)] : [];
  });
}

function hasRegularSpacing(peaks: readonly number[]): boolean {
  if (!AUTO_LEVEL_COUNTS.includes(peaks.length)) return false;
  const meanGap = ((peaks.at(-1) ?? 0) - (peaks[0] ?? 0)) / (peaks.length - 1);
  return peaks.slice(1).every((level, i) => level - (peaks[i] ?? level) >= 0.65 * meanGap);
}

export function chooseLevels(histogram: readonly LevelBin[], mode: Exclude<EyeLevelMode, 'custom'>): number[] {
  const peaks = histogramPeaks(histogram);
  const forced = fixedEyeLevelCount(mode);
  if (forced === peaks.length) return peaks;
  if (mode === 'auto' && hasRegularSpacing(peaks)) return peaks;
  const bins = histogram.filter(bin => bin.count > 0);
  const total = bins.reduce((sum, bin) => sum + bin.count, 0);
  return cluster(bins, forced ?? 2, total);
}

const LEVEL_PHASES = 16;
const LEVEL_BLOCK_UI = 64;
const MAX_LEVEL_BLOCKS = 32;

function hasOuterTransitions(values: Float64Array, levels: readonly number[]): boolean {
  const highest = levels.length - 1;
  let previous = -1;
  let pairs = 0;
  let jumps = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i] ?? NaN;
    const current = Number.isFinite(value) ? nearestLevel(value, levels) : -1;
    if (i % LEVEL_BLOCK_UI !== 0 && previous >= 0 && current >= 0) {
      pairs++;
      if ((previous === 0 && current === highest) || (previous === highest && current === 0)) jumps++;
    }
    previous = current;
  }
  // Uniform random PAM-N gives 2/N² outer jumps per pair. Allow down to
  // 15% of that rate, and only reject when at least 10 jumps were expected.
  const expected = 2 * pairs / levels.length ** 2;
  return expected < 10 || jumps >= 0.15 * expected;
}

function levelSeparation(bins: readonly LevelBin[], levels: readonly number[], binWidth: number): number {
  const counts = levels.map(() => 0);
  const squaredErrors = levels.map(() => 0);
  for (const bin of bins) {
    const i = nearestLevel(bin.mean, levels);
    counts[i] = (counts[i] ?? 0) + bin.count;
    squaredErrors[i] = (squaredErrors[i] ?? 0) + bin.count * (bin.mean - (levels[i] ?? bin.mean)) ** 2;
  }
  if (counts.some(count => count === 0)) return -Infinity;
  const spread = squaredErrors.map((sum, i) => Math.sqrt(sum / (counts[i] ?? 1)));
  let worst = Infinity;
  for (let i = 1; i < levels.length; i++) {
    const gap = (levels[i] ?? 0) - (levels[i - 1] ?? 0);
    worst = Math.min(worst, gap / Math.max(binWidth, (spread[i] ?? 0) + (spread[i - 1] ?? 0)));
  }
  return worst;
}

export function detectEyeLevels(capture: Capture, phaseOfSample: (index: number) => number, fallback: number[]) {
  const { value, min, max } = capture;
  const firstUI = Math.ceil(phaseOfSample(0));
  const uiCount = Math.floor(phaseOfSample(value.length - 1)) - firstUI;
  const blockCount = Math.min(MAX_LEVEL_BLOCKS, Math.ceil(uiCount / LEVEL_BLOCK_UI));
  if (blockCount <= 0) return { levels: fallback, isiSubLevelsIgnored: false };
  const bins = Array.from({ length: LEVEL_PHASES }, emptyLevelHistogram);
  const values = bins.map(() => new Float64Array(blockCount * LEVEL_BLOCK_UI).fill(NaN));
  const scale = (LEVEL_BINS - 1) / (max - min);
  let after = 1;
  // Spread bounded, consecutive blocks across long captures. Visit phase
  // targets in order so each interpolation bracket serves all phases within it.
  for (let block = 0; block < blockCount; block++) {
    const startUI = firstUI + (uiCount <= blockCount * LEVEL_BLOCK_UI
      ? block * LEVEL_BLOCK_UI
      : Math.floor(block * (uiCount - LEVEL_BLOCK_UI) / (blockCount - 1)));
    const size = Math.min(LEVEL_BLOCK_UI, firstUI + uiCount - startUI);
    for (let ui = 0; ui < size; ui++) {
      for (let phase = 0; phase < LEVEL_PHASES; phase++) {
        const target = startUI + ui + phase / LEVEL_PHASES;
        if (target > phaseOfSample(after)) {
          after++;
          if (target > phaseOfSample(after)) {
            let high = value.length - 1;
            while (after < high) {
              const mid = (after + high) >>> 1;
              if (phaseOfSample(mid) < target) after = mid + 1;
              else high = mid;
            }
          }
        }
        const left = phaseOfSample(after - 1);
        const right = phaseOfSample(after);
        const beforeV = value[after - 1] ?? NaN;
        const afterV = value[after] ?? NaN;
        const sample = target === right ? afterV
          : target === left ? beforeV
          : right - left <= 1 && right > left ? beforeV + (afterV - beforeV) * (target - left) / (right - left)
          : NaN;
        const histogram = bins[phase];
        const series = values[phase];
        if (histogram && series && Number.isFinite(sample)) {
          addLevelSample(histogram, sample, min, scale);
          series[block * LEVEL_BLOCK_UI + ui] = sample;
        }
      }
    }
  }

  let levels = fallback;
  let bestScore = -Infinity;
  let isiSubLevelsIgnored = false;
  for (const [phase, histogram] of bins.entries()) {
    const peaks = histogramPeaks(histogram);
    const series = values[phase];
    const regular = hasRegularSpacing(peaks);
    const rejected = peaks.length > 2 && regular && series !== undefined && !hasOuterTransitions(series, peaks);
    const occupied = histogram.filter(bin => bin.count > 0);
    const total = occupied.reduce((sum, bin) => sum + bin.count, 0);
    const candidate = regular && !rejected ? peaks : cluster(occupied, 2, total);
    const score = levelSeparation(occupied, candidate, 1 / scale);
    if (score > bestScore) {
      bestScore = score;
      levels = candidate;
      // Ordinary edges can produce extra peaks near a crossing, even on a clean eye.
      isiSubLevelsIgnored = candidate.length === 2 && peaks.length > 2;
    }
  }
  return { levels, isiSubLevelsIgnored };
}

export interface Centre {
  readonly ui: number;
  readonly time: number;
  readonly value: number;
  /** Index of the sample at or immediately after the centre. */
  readonly after: number;
}

export function eyeFoldWindow(requestedUI: unknown): EyeFold['xSpanUI'] {
  const uiShown = typeof requestedUI === 'number' && Number.isFinite(requestedUI)
    ? Math.max(1, Math.min(8, Math.round(requestedUI))) : 2;
  const centre = Math.floor((uiShown - 1) / 2) + 0.5;
  return [centre - uiShown / 2, centre + uiShown / 2];
}

export function prepareEyeFold(capture: Capture, fit: ClockFit, anchors: readonly ClockAnchor[], xSpanUI: EyeFold['xSpanUI']) {
  const { time, value, min, max } = capture;
  const padding = (max - min) * 0.05;
  const phaseUI = new Float64Array(time.length);
  const centres: Centre[] = [];
  let anchor = 0;
  let previousTime = 0;
  let previousValue = value[0] ?? min;
  while ((anchors[anchor]?.time ?? Infinity) < 0) anchor++;
  let previousUI = phaseBetween(0, fit, anchors[anchor - 1], anchors[anchor]);
  phaseUI[0] = previousUI;

  for (let i = 1; i < time.length; i++) {
    const t = time[i] ?? previousTime;
    const v = value[i] ?? previousValue;
    while ((anchors[anchor]?.time ?? Infinity) < t) anchor++;
    const ui = phaseBetween(t, fit, anchors[anchor - 1], anchors[anchor]);
    phaseUI[i] = ui;
    const centreIndex = Math.floor(ui - 0.5);
    const centreUI = centreIndex + 0.5;
    if (ui - previousUI <= 1 && centreUI > previousUI) {
      const fraction = (centreUI - previousUI) / (ui - previousUI);
      centres.push({ ui: centreIndex, time: previousTime + (t - previousTime) * fraction, value: previousValue + (v - previousValue) * fraction, after: i });
    }
    previousTime = t;
    previousValue = v;
    previousUI = ui;
  }
  const fold: EyeFold = { phaseUI, value, xSpanUI, ySpanV: [min - padding, max + padding] };
  return { fold, centres };
}

export type EyeRaster = Pick<EyeHistogram, 'xBins' | 'yBins' | 'xSpanUI' | 'ySpanV'>;

/** Rasterize the visible segments into one bin per requested pixel. */
export function foldEye(fold: EyeFold, raster: EyeRaster): EyeHistogram | null {
  const { xBins, yBins, xSpanUI, ySpanV } = raster;
  const [xMin, xMax] = xSpanUI;
  const [yMin, yMax] = ySpanV;
  const [foldMin, foldMax] = fold.xSpanUI;
  const wrap = foldMax - foldMin;
  const xScale = xBins / (xMax - xMin);
  const yScale = yBins / (yMax - yMin);
  if (!Number.isInteger(xBins) || !Number.isInteger(yBins) || xBins < 1 || yBins < 1
    || Math.max(xBins, yBins) > MAX_EYE_DIMENSION || xBins * yBins > MAX_EYE_PIXELS
    || xMin < foldMin || xMax > foldMax || !(wrap > 0)
    || !(xScale > 0 && yScale > 0) || !Number.isFinite(xScale) || !Number.isFinite(yScale)) return null;

  const counts = new Uint32Array(xBins * yBins);
  const { phaseUI, value } = fold;
  let maxCount = 0;
  let pointCount = 0;

  function add(x: number, y: number) {
    const index = Math.min(yBins - 1, Math.max(0, Math.floor(y))) * xBins
      + Math.min(xBins - 1, Math.max(0, Math.floor(x)));
    const count = (counts[index] ?? 0) + 1;
    counts[index] = count;
    if (count > maxCount) maxCount = count;
    pointCount++;
  }

  function segment(x0: number, y0: number, x1: number, y1: number, includeStart: boolean, endsAtSeam = false) {
    if (x1 < 0 || x0 > xBins || Math.max(y0, y1) < 0 || Math.min(y0, y1) > yBins) return;
    const dx = x1 - x0;
    const dy = y1 - y0;
    // Clip before interpolation so deep zooms only visit visible pixels.
    let first = x0 < 0 ? -x0 / dx : 0;
    let last = x1 > xBins ? (xBins - x0) / dx : 1;
    if (y0 < 0) first = Math.max(first, -y0 / dy);
    if (y0 > yBins) first = Math.max(first, (yBins - y0) / dy);
    if (y1 < 0) last = Math.min(last, -y0 / dy);
    if (y1 > yBins) last = Math.min(last, (yBins - y0) / dy);
    if (first > last) return;
    const steps = Math.max(1, Math.ceil((last - first) * Math.max(dx, Math.abs(dy))));
    if (first > 0) add(x0 + dx * first, y0 + dy * first);
    else if (includeStart) {
      // Add the interpolated seam point only when the next point misses its bin.
      const next = last / steps;
      const seamRow = Math.min(yBins - 1, Math.floor(y0));
      const nextRow = Math.min(yBins - 1, Math.floor(y0 + dy * next));
      if (last === 0 || dx * next >= 1 || seamRow !== nextRow) add(x0, y0);
    }
    for (let i = 1; i < steps; i++) {
      const fraction = first + (last - first) * i / steps;
      add(x0 + dx * fraction, y0 + dy * fraction);
    }
    // The seam sample belongs to the first column of the next window.
    if (endsAtSeam && last === 1) return;
    if (first < last || (first === 0 && !includeStart)) add(x0 + dx * last, y0 + dy * last);
  }

  let previousUI = phaseUI[0] ?? NaN;
  let previousX = previousUI - Math.floor((previousUI - foldMin) / wrap) * wrap;
  let previousY = ((value[0] ?? NaN) - yMin) * yScale;
  const wrapX = (foldMax - xMin) * xScale;
  const startX = (foldMin - xMin) * xScale;
  if (previousX >= xMin && previousX <= xMax && previousY >= 0 && previousY <= yBins) {
    add((previousX - xMin) * xScale, previousY);
  }
  for (let i = 1; i < phaseUI.length; i++) {
    const ui = phaseUI[i] ?? NaN;
    const y = ((value[i] ?? NaN) - yMin) * yScale;
    const delta = ui - previousUI;
    const windowStart = Math.floor((ui - foldMin) / wrap) * wrap;
    const x = ui - windowStart;
    const px = (x - xMin) * xScale;
    if (!(delta >= 0 && delta <= 1) || !Number.isFinite(previousY) || !Number.isFinite(y)) {
      // A gap longer than a symbol cannot describe a continuous path.
      if (x >= xMin && x <= xMax && y >= 0 && y <= yBins) add(px, y);
    } else if (previousUI - windowStart < foldMin) {
      const projected = previousUI - windowStart;
      const atSeam = x === foldMin ? y : previousY + (y - previousY) * (foldMin - projected) / delta;
      segment((previousX - xMin) * xScale, previousY, wrapX, atSeam, false, true);
      if (x > foldMin) segment(startX, atSeam, px, y, true);
      else if (x >= xMin && y >= 0 && y <= yBins) add(px, y);
    } else {
      segment((previousX - xMin) * xScale, previousY, px, y, false);
    }
    previousUI = ui;
    previousX = x;
    previousY = y;
  }

  return { ...raster, counts, maxCount, pointCount };
}
