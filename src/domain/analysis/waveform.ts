// Time-domain waveform measurements (scope-style "Measure"): pure, no React.
// Levels follow IEEE 181 practice: the top and base state levels come from the histogram mode when the
// signal has flat states (square, pulse, settled edge), and fall back to max/min when it does not (sine).
// Edges are found with 10 % / 90 % hysteresis so noise near the middle cannot add edges.
import type { DataPoint } from '../../types/trace';
import { smoothTraceData } from '../trace-ops';

export interface WaveformEdge {
  /** Interpolated time of the 10 % crossing. */
  readonly t10: number;
  /** Interpolated time of the 50 % crossing. */
  readonly t50: number;
  /** Interpolated time of the 90 % crossing. */
  readonly t90: number;
}

export interface WaveformResult {
  readonly count: number;
  readonly max: number;
  readonly min: number;
  readonly vpp: number;
  readonly mean: number;
  readonly rms: number;
  /** Top and base state levels (histogram mode, else max and min). */
  readonly top: number;
  readonly base: number;
  /** The 10 % and 90 % reference levels between base and top. */
  readonly low: number;
  readonly high: number;
  readonly frequency: number | null;
  readonly period: number | null;
  /** Mean 10 → 90 % time over all rising edges. */
  readonly riseTime: number | null;
  /** Mean 90 → 10 % time over all falling edges. */
  readonly fallTime: number | null;
  /** (max − top) / (top − base), in percent. */
  readonly overshoot: number | null;
  /** High time over period, in percent, averaged over complete cycles. */
  readonly dutyCycle: number | null;
  /** Set when noise makes readings doubtful: overshoot only; also rise and fall; also frequency and duty, which
   * are then read from a smoothed copy. */
  readonly noisy?: 'timing' | 'levels' | 'overshoot';
  /** The first rising edge, for the chart overlay. */
  readonly risingEdge: WaveformEdge | null;
  /** The first complete period (rising 50 % to the next rising 50 %), for the chart overlay. */
  readonly periodSpan: { readonly start: number; readonly end: number } | null;
}

const BINS = 100;
/** A state level must hold this share of the samples on its side of the middle. */
const STATE_SHARE = 0.4;

/** Mean of the samples in the mode bin (widened by one bin each side if needed) on one side of the middle. */
function stateLevel(values: Float64Array, min: number, max: number, upper: boolean): number | null {
  const span = max - min;
  const mid = (min + max) / 2;
  const counts = new Int32Array(BINS);
  let sideCount = 0;
  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    if (val === undefined) continue;
    if (upper ? val < mid : val >= mid) continue;
    sideCount++;
    const rawBin = Math.floor(((val - min) / span) * BINS);
    if (Number.isNaN(rawBin)) continue;
    const bin = rawBin < 0 ? 0 : rawBin >= BINS ? BINS - 1 : rawBin;
    counts[bin] = (counts[bin] ?? 0) + 1;
  }
  if (sideCount === 0) return null;

  let mode = upper ? BINS - 1 : 0;
  for (let i = 0; i < BINS; i++) {
    if ((counts[i] ?? 0) > (counts[mode] ?? 0)) mode = i;
  }

  const threshold = STATE_SHARE * sideCount;
  const c0 = counts[mode] ?? 0;
  let widen = -1;
  let expectedCount = 0;
  if (c0 >= threshold) {
    widen = 0;
    expectedCount = c0;
  } else {
    const c1 = (mode > 0 ? (counts[mode - 1] ?? 0) : 0) + c0 + (mode + 1 < BINS ? (counts[mode + 1] ?? 0) : 0);
    if (c1 >= threshold) {
      widen = 1;
      expectedCount = c1;
    }
  }
  if (widen < 0) return null;

  let bandSum = 0;
  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    if (val === undefined) continue;
    if (upper ? val < mid : val >= mid) continue;
    const rawBin = Math.floor(((val - min) / span) * BINS);
    if (Number.isNaN(rawBin)) continue;
    const bin = rawBin < 0 ? 0 : rawBin >= BINS ? BINS - 1 : rawBin;
    if (Math.abs(bin - mode) <= widen) bandSum += val;
  }
  return bandSum / expectedCount;
}

/** Linear-interpolated quantile of an ascending array. */
function quantile(sorted: Float64Array, q: number): number {
  const at = q * (sorted.length - 1);
  const lo = sorted[Math.floor(at)] ?? NaN;
  return lo + ((sorted[Math.ceil(at)] ?? lo) - lo) * (at - Math.floor(at));
}

/**
 * Top and base of a two-level signal whose noise spreads each state over many histogram bins. Each side of the
 * middle must be a tight cluster: its interquartile range at most a quarter of the distance between the two.
 * A sine, triangle or noise alone is not, and gives null. The level is the densest value near the median
 * (mean shift over ±`reach`), so samples on the edges do not pull it inwards.
 */
function clusterLevels(values: Float64Array, min: number, max: number, reach: number): { top: number; base: number } | null {
  const mid = (min + max) / 2;
  const sides = [values.filter(v => v >= mid).sort(), values.filter(v => v < mid).sort()].map(side => {
    const median = quantile(side, 0.5);
    const iqr = quantile(side, 0.75) - quantile(side, 0.25);
    let level = median;
    for (let pass = 0; pass < 8; pass++) {
      let sum = 0, count = 0;
      for (const v of side) if (Math.abs(v - level) <= reach) { sum += v; count++; }
      if (count) level = sum / count;
    }
    return { median, iqr, level };
  });
  const [upper, lower] = sides;
  if (!upper || !lower || !(4 * Math.max(upper.iqr, lower.iqr) <= upper.median - lower.median)) return null;
  return { top: upper.level, base: lower.level };
}

/**
 * Standard deviation of sample-to-sample noise, from the median fourth difference: a smooth signal and the few
 * corners of a square wave barely move it.
 */
function noiseSigma(v: Float64Array): number {
  // Too few samples to tell noise from the signal's own shape.
  if (v.length < 100) return 0;
  const count = Math.min(v.length - 4, 20000);
  const step = (v.length - 4) / count;
  const diffs = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const k = Math.floor(i * step);
    diffs[i] = Math.abs((v[k] ?? 0) - 4 * (v[k + 1] ?? 0) + 6 * (v[k + 2] ?? 0) - 4 * (v[k + 3] ?? 0) + (v[k + 4] ?? 0));
  }
  diffs.sort();
  // Gaussian noise: the fourth difference has √70 σ, and the median of its size is 0.6745 of that.
  return quantile(diffs, 0.5) / (0.6745 * Math.sqrt(70));
}

/** Time where the segment t0 → t1 crosses `level` (linear interpolation). */
function crossing(t0: number, t1: number, v0: number, v1: number, level: number): number {
  const dv = v1 - v0;
  return dv === 0 ? t0 : t0 + ((level - v0) / dv) * (t1 - t0);
}

/** The segment v0 → v1 reaches `level` moving in the given direction (a sample exactly on the level counts). */
function crosses(v0: number, v1: number, level: number, rising: boolean): boolean {
  return (rising ? v1 > v0 : v1 < v0) && (v0 - level) * (v1 - level) <= 0;
}

/** First segment in [from, to) that crosses `level` in the given direction. */
function firstCrossing(t: Float64Array, v: Float64Array, from: number, to: number, level: number, rising: boolean): number | null {
  for (let i = from; i < to; i++) {
    const v0 = v[i];
    const v1 = v[i + 1];
    if (v0 === undefined || v1 === undefined) continue;
    if (crosses(v0, v1, level, rising)) {
      const t0 = t[i];
      const t1 = t[i + 1];
      if (t0 === undefined || t1 === undefined) continue;
      return crossing(t0, t1, v0, v1, level);
    }
  }
  return null;
}

/** Last segment in [from, to) that crosses `level` in the given direction. */
function lastCrossing(t: Float64Array, v: Float64Array, from: number, to: number, level: number, rising: boolean): number | null {
  for (let i = to - 1; i >= from; i--) {
    const v0 = v[i];
    const v1 = v[i + 1];
    if (v0 === undefined || v1 === undefined) continue;
    if (crosses(v0, v1, level, rising)) {
      const t0 = t[i];
      const t1 = t[i + 1];
      if (t0 === undefined || t1 === undefined) continue;
      return crossing(t0, t1, v0, v1, level);
    }
  }
  return null;
}

function findEdges(t: Float64Array, v: Float64Array, low: number, mid: number, high: number): { rising: WaveformEdge[]; falling: WaveformEdge[] } {
  const rising: WaveformEdge[] = [];
  const falling: WaveformEdge[] = [];
  let state: 'low' | 'high' | null = null;
  let lastLow = -1;
  let lastHigh = -1;
  for (let i = 0; i < v.length; i++) {
    const amp = v[i];
    if (amp === undefined) continue;
    if (amp <= low) {
      if (state === 'high') {
        // From the last sample at or above 90 % to this first sample at or below 10 %.
        const t90 = firstCrossing(t, v, lastHigh, i, high, false);
        const t50 = firstCrossing(t, v, lastHigh, i, mid, false);
        const t10 = lastCrossing(t, v, lastHigh, i, low, false);
        if (t90 !== null && t50 !== null && t10 !== null) falling.push({ t10, t50, t90 });
      }
      state = 'low';
      lastLow = i;
    } else if (amp >= high) {
      if (state === 'low') {
        const t10 = firstCrossing(t, v, lastLow, i, low, true);
        const t50 = firstCrossing(t, v, lastLow, i, mid, true);
        const t90 = lastCrossing(t, v, lastLow, i, high, true);
        if (t10 !== null && t50 !== null && t90 !== null) rising.push({ t10, t50, t90 });
      }
      state = 'high';
      lastHigh = i;
    }
  }
  return { rising, falling };
}

/** Measure a time trace (x in seconds, y in the trace unit). Null when fewer than two finite samples. */
export function measureWaveform(input: readonly DataPoint[], smoothed = false): WaveformResult | null {
  const len = input.length;
  if (len < 2) return null;
  const tBuf = new Float64Array(len);
  const vBuf = new Float64Array(len);
  let n = 0;
  let max = -Infinity;
  let min = Infinity;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const point = input[i];
    if (!point) continue;
    const f = point.freq;
    const a = point.amp;
    if (!Number.isFinite(f) || !Number.isFinite(a)) continue;
    tBuf[n] = f;
    vBuf[n] = a;
    n++;
    if (a > max) max = a;
    if (a < min) min = a;
    sum += a;
    sumSq += a * a;
  }
  if (n < 2) return null;
  const t = n === len ? tBuf : tBuf.subarray(0, n);
  const v = n === len ? vBuf : vBuf.subarray(0, n);
  const mean = sum / n;
  const rms = Math.sqrt(sumSq / n);
  const vpp = max - min;
  const flat: WaveformResult = { count: n, max, min, vpp, mean, rms, top: max, base: min, low: min, high: max, frequency: null, period: null, riseTime: null, fallTime: null, overshoot: null, dutyCycle: null, risingEdge: null, periodSpan: null };
  if (!(vpp > 0)) return flat;

  let upper = stateLevel(v, min, max, true);
  let lower = stateLevel(v, min, max, false);
  const sigma = noiseSigma(v);
  if ((upper === null || lower === null) && Number.isFinite(vpp)) {
    const clusters = clusterLevels(v, min, max, Math.max(2 * sigma, vpp / BINS));
    if (clusters) { upper = clusters.top; lower = clusters.base; }
  }
  const top = upper ?? max;
  const base = lower ?? min;
  const amplitude = top - base;
  if (!(amplitude > 0)) return flat;
  const low = base + 0.1 * amplitude;
  const mid = base + 0.5 * amplitude;
  const high = base + 0.9 * amplitude;
  const { rising, falling } = findEdges(t, v, low, mid, high);

  // Period from the 50 % crossings of the rising edges (falling edges when there is only one rising edge).
  const periodic = rising.length >= 2 ? rising : falling.length >= 2 ? falling : null;
  const firstEdge = periodic?.[0];
  const lastEdge = periodic?.[periodic.length - 1];
  const period = periodic && firstEdge && lastEdge && lastEdge.t50 > firstEdge.t50 ? (lastEdge.t50 - firstEdge.t50) / (periodic.length - 1) : null;

  let highTime = 0;
  let cycleTime = 0;
  let f = 0;
  for (let i = 0; i + 1 < rising.length; i++) {
    const start = rising[i];
    const end = rising[i + 1];
    if (!start || !end) continue;
    while (f < falling.length) {
      const candidate = falling[f];
      if (!candidate || candidate.t50 > start.t50) break;
      f++;
    }
    const fall = falling[f];
    if (!fall || !(fall.t50 < end.t50)) continue;
    highTime += fall.t50 - start.t50;
    cycleTime += end.t50 - start.t50;
  }

  let riseSum = 0;
  for (let i = 0; i < rising.length; i++) {
    const edge = rising[i];
    if (edge) riseSum += edge.t90 - edge.t10;
  }
  const riseTime = rising.length > 0 ? riseSum / rising.length : null;

  let fallSum = 0;
  for (let i = 0; i < falling.length; i++) {
    const edge = falling[i];
    if (edge) fallSum += edge.t10 - edge.t90;
  }
  const fallTime = falling.length > 0 ? fallSum / falling.length : null;

  // Without state levels, noise inflates max and min and so moves every reference level. With them, noise peaks
  // still read as overshoot, and strong noise shortens the measured edges. Stronger still, without state levels,
  // it adds edges of its own, so the frequency and duty cycle go too.
  const stateless = upper === null || lower === null;
  const noisy = stateless && sigma > 0.05 * vpp ? 'timing'
    : sigma > (stateless ? 0.01 * vpp : 0.02 * amplitude) ? 'levels'
    : sigma > 0.005 * amplitude ? 'overshoot' : undefined;

  const first = rising[0];
  const second = rising[1];
  const measured: WaveformResult = {
    ...flat,
    top,
    base,
    low,
    high,
    frequency: period ? 1 / period : null,
    period,
    riseTime,
    fallTime,
    overshoot: ((max - top) / amplitude) * 100,
    ...(noisy ? { noisy } : {}),
    dutyCycle: cycleTime > 0 ? (highTime / cycleTime) * 100 : null,
    risingEdge: first ?? null,
    periodSpan: first && second ? { start: first.t50, end: second.t50 } : null,
  };
  if (noisy !== 'timing' || smoothed) return measured;
  // Noise adds edges of its own: time the signal on a moving average, wide enough to bring the noise near 2 % of Vpp.
  const window = Math.max(3, Math.min(Math.floor(n / 20), Math.ceil((sigma / (0.02 * vpp)) ** 2))) | 1;
  const timing = measureWaveform(smoothTraceData(input, 'moving-average', window).data, true);
  if (!timing) return measured;
  const { frequency, period: smoothPeriod, riseTime: rise, fallTime: fall, dutyCycle, risingEdge, periodSpan } = timing;
  return { ...measured, frequency, period: smoothPeriod, riseTime: rise, fallTime: fall, dutyCycle, risingEdge, periodSpan };
}
