import { findClockEdges, hasClockEdges, MAX_UI } from '../eye/clock';
import { chooseLevels, detectEyeLevels, levelHistogram, nearestLevel, readCapture } from '../eye/signal';
import type { Capture } from '../eye/signal';

export const DFE_MODES = ['manual', 'auto', 'usb-gen2-ref'] as const;
export type DfeMode = typeof DFE_MODES[number];

export const MAX_DFE_TAPS = 8;
export const USB_GEN2_DFE_MIN_MV = 0;
export const USB_GEN2_DFE_MAX_MV = 50;
export const USB_GEN2_DFE_SOURCE = 'USB 3.2 Specification Rev. 1.1 (June 2022), §6.8.2.2.2, Equation 15.';

const MIN_CENTRE_ROWS_EXTRA = 8;
const MIN_EDGE_ALIGNMENT = 0.35;
const SINGULAR_RATIO = 1e-9;

export interface DfeParams {
  readonly mode: DfeMode;
  /** 1..8. Ignored (forced to 1) in `usb-gen2-ref` mode. */
  readonly tapCount: number;
  /** Manual weights in mV. In `usb-gen2-ref` mode, `tapsMv[0]` is d1 unless `usbAutoD1` is set. */
  readonly tapsMv: readonly number[];
  /** In `usb-gen2-ref` mode, estimate d1 from the capture and clamp it to 0–50 mV. */
  readonly usbAutoD1?: boolean;
  /** Volts in one unit of `value` (default 1). `tapsMv` and `appliedTapsVolts` are true volts. */
  readonly voltsPerUnit?: number;
}

export interface DfePulseEstimateOk {
  readonly ok: true;
  /** Post-cursor weights d1..dK in volts (signed). */
  readonly tapsVolts: readonly number[];
  /** Main cursor h0 in volts per unit symbol (symbols are normalised to −1..+1). */
  readonly mainCursorVolts: number;
  readonly source: 'pulse' | 'ls';
  /** Complete, isolated pulses found (K bottom-level symbols either side of one top-level symbol). */
  readonly isolatedPulseCount: number;
}

export interface DfePulseEstimateErr {
  readonly ok: false;
  readonly reason: string;
}

export type DfePulseEstimateResult = DfePulseEstimateOk | DfePulseEstimateErr;

export interface DfeApplyOk {
  readonly ok: true;
  readonly output: Float64Array;
  readonly appliedTapsVolts: readonly number[];
  readonly tapSource: 'manual' | 'auto-pulse' | 'auto-ls' | 'usb-gen2-ref' | 'usb-gen2-ref-auto';
  readonly uiCount: number;
  readonly settlingUi: number;
  readonly levelCount: number;
}

export interface DfeApplyErr {
  readonly ok: false;
  readonly reason: string;
}

export type DfeApplyResult = DfeApplyOk | DfeApplyErr;

export interface DfeEstimateOptions {
  /** `auto` (default) prefers least squares, then isolated pulses. */
  readonly method?: 'auto' | 'pulse' | 'ls';
}

// ---------------------------------------------------------------------------
// Tap text helpers
// ---------------------------------------------------------------------------

function clampTapCount(count: number): number {
  if (!Number.isFinite(count)) return 1;
  return Math.max(1, Math.min(MAX_DFE_TAPS, Math.trunc(count)));
}

export function defaultDfeTapsMv(tapCount = 1): number[] {
  const out = new Array<number>(clampTapCount(tapCount)).fill(0);
  out[0] = 20;
  return out;
}

export function serializeDfeTapsMv(tapsMv: readonly number[]): string {
  return tapsMv.map(mv => (Number.isFinite(mv) ? String(Math.round(mv * 1e3) / 1e3) : '0')).join(',');
}

export function parseDfeTapsMv(text: string, tapCount: number): number[] {
  const count = clampTapCount(tapCount);
  const raw = text
    .split(',')
    .map(part => part.trim().replace(/−/g, '-'))
    .filter(part => part !== '')
    .map(Number)
    .filter(value => Number.isFinite(value));
  if (raw.length === 0) return defaultDfeTapsMv(count);
  const out = new Array<number>(count).fill(0);
  for (let i = 0; i < Math.min(raw.length, count); i++) out[i] = raw[i] ?? 0;
  return out;
}

export function resizeDfeTapsMv(tapsMv: readonly number[], nextTapCount: number): number[] {
  const count = clampTapCount(nextTapCount);
  if (tapsMv.length === 0) return defaultDfeTapsMv(count);
  const out = new Array<number>(count).fill(0);
  for (let i = 0; i < Math.min(tapsMv.length, count); i++) {
    const value = tapsMv[i];
    out[i] = value !== undefined && Number.isFinite(value) ? value : 0;
  }
  return out;
}

function formatMv(volts: number, decimals?: number): string {
  const mv = volts * 1e3;
  if (!Number.isFinite(mv)) return '—';
  const rounded = Math.abs(mv) < 0.05 ? 0 : mv;
  const sign = rounded < 0 ? '−' : '';
  const magnitude = decimals === undefined ? Number(Math.abs(rounded).toFixed(1)) : Math.abs(rounded).toFixed(decimals);
  return `${sign}${magnitude}`;
}

export function buildDfeSummary(
  enabled: boolean,
  mode: DfeMode,
  appliedTapsVolts: readonly number[],
): string {
  if (!enabled) return 'Off';
  if (mode === 'usb-gen2-ref') return `USB Gen 2 · d1 ${formatMv(appliedTapsVolts[0] ?? 0, 1)} mV`;
  const prefix = mode === 'auto' ? 'Auto ' : '';
  const count = appliedTapsVolts.length;
  if (count === 0) return `${prefix}0 taps`;
  if (count === 1) return `${prefix}1 tap · d1 ${formatMv(appliedTapsVolts[0] ?? 0, 1)} mV`;
  const shown = appliedTapsVolts.slice(0, 4).map(volts => formatMv(volts)).join(' / ');
  const suffix = count > 4 ? ' / …' : '';
  return `${prefix}${count} taps · ${shown}${suffix} mV`;
}

// ---------------------------------------------------------------------------
// Timing and level recovery (same conventions as the Eye card)
// ---------------------------------------------------------------------------

interface Recovery {
  readonly capture: Capture;
  readonly period: number;
  /** A UI boundary in capture-relative time, in [0, period). */
  readonly t0: number;
  readonly levels: readonly number[];
}

type RecoveryResult = ({ readonly ok: true } & Recovery) | { readonly ok: false; readonly reason: string };

function recoverTiming(time: Float64Array, value: Float64Array, bitRateHz: number): RecoveryResult {
  if (time.length !== value.length) return { ok: false, reason: 'Time and value arrays must have the same length.' };
  if (time.length < 4) return { ok: false, reason: 'Need at least 4 samples.' };
  if (!(bitRateHz > 0) || !Number.isFinite(bitRateHz) || !Number.isFinite(1 / bitRateHz)) {
    return { ok: false, reason: 'Enter a positive bit rate.' };
  }
  const capture = readCapture({ time, value });
  if (!capture) return { ok: false, reason: 'The capture is flat or has unusable samples.' };
  if ('decreasingIndex' in capture) return { ok: false, reason: 'Time values must increase monotonically.' };
  if (capture.skippedSamples > 0) return { ok: false, reason: 'The capture has non-finite or duplicate samples.' };
  const period = 1 / bitRateHz;
  if (capture.duration / period > MAX_UI) return { ok: false, reason: 'The capture spans too many UI for this bit rate.' };
  if ((capture.time.length - 1) * period / capture.duration < 2) {
    return { ok: false, reason: 'The capture needs at least 2 samples per UI.' };
  }

  const initial = chooseLevels(levelHistogram(capture.value, capture.min, capture.max), 'auto');
  const upperIndex = Math.floor(initial.length / 2);
  const lower = initial[upperIndex - 1] ?? capture.min;
  const upper = initial[upperIndex] ?? capture.max;
  const gap = upper - lower;
  if (!(gap > 0)) return { ok: false, reason: 'No signal levels were found.' };
  const edges = findClockEdges(capture.time, capture.value, lower + gap / 2, (initial.length > 2 ? 0.25 : 0.12) * gap);
  if (!hasClockEdges(edges)) return { ok: false, reason: 'Too few edges to recover the bit timing.' };

  // Circular mean of the crossing phases aligns UI boundaries to the transitions.
  let sumCos = 0;
  let sumSin = 0;
  for (const edge of edges) {
    const angle = 2 * Math.PI * ((edge / period) % 1);
    sumCos += Math.cos(angle);
    sumSin += Math.sin(angle);
  }
  const resultant = Math.hypot(sumCos, sumSin) / edges.length;
  if (!(resultant >= MIN_EDGE_ALIGNMENT)) return { ok: false, reason: 'The edges do not line up with this bit rate.' };
  const turns = Math.atan2(sumSin, sumCos) / (2 * Math.PI);
  const t0 = (((turns % 1) + 1) % 1) * period;

  const detected = detectEyeLevels(capture, i => ((capture.time[i] ?? NaN) - t0) / period, initial);
  const sorted = [...detected.levels];
  const usable = sorted.length >= 2 && sorted.every((level, i) => Number.isFinite(level) && level > (sorted[i - 1] ?? -Infinity));
  let levels = usable ? sorted : initial;
  if (levels.length < 2) return { ok: false, reason: 'No signal levels were found.' };
  // Heavy post-cursor ISI on PAM4 splits each rail into discrete sub-levels, which can cause
  // fine-bin histogram peak detection to fall back to 2 clusters. Check whether the UI centres
  // cleanly form 4 regularly spaced levels with genuine outer-rail transitions (impossible for
  // NRZ ISI sub-levels).
  if (levels.length === 2) {
    const centres = sampleCentres(capture, t0, period);
    const pam4 = detectPam4Centres(centres);
    if (pam4) levels = pam4;
  }
  return { ok: true, capture, period, t0, levels };
}

function detectPam4Centres(centres: Float64Array): number[] | null {
  const n = centres.length;
  if (n < 64) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = centres[i] ?? 0;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(hi > lo)) return null;
  // 1D k-means for k = 4 seeded uniformly across [lo, hi].
  let centroids = [0, 1, 2, 3].map(k => lo + ((hi - lo) * (k + 0.5)) / 4);
  const counts = new Int32Array(4);
  const sums = new Float64Array(4);
  for (let iter = 0; iter < 20; iter++) {
    counts.fill(0);
    sums.fill(0);
    for (let i = 0; i < n; i++) {
      const v = centres[i] ?? 0;
      const idx = nearestLevel(v, centroids);
      counts[idx] = (counts[idx] ?? 0) + 1;
      sums[idx] = (sums[idx] ?? 0) + v;
    }
    let changed = false;
    const next = centroids.map((c, idx) => {
      const cnt = counts[idx] ?? 0;
      if (cnt === 0) return c;
      const mean = (sums[idx] ?? 0) / cnt;
      if (Math.abs(mean - c) > 1e-12) changed = true;
      return mean;
    });
    centroids = next;
    if (!changed) break;
  }
  // Every level must be well populated (>= 8% of symbols).
  for (let k = 0; k < 4; k++) {
    if ((counts[k] ?? 0) < n * 0.08) return null;
  }
  // Gaps between adjacent levels must be regular.
  const gaps = [
    (centroids[1] ?? 0) - (centroids[0] ?? 0),
    (centroids[2] ?? 0) - (centroids[1] ?? 0),
    (centroids[3] ?? 0) - (centroids[2] ?? 0),
  ];
  const meanGap = ((gaps[0] ?? 0) + (gaps[1] ?? 0) + (gaps[2] ?? 0)) / 3;
  if (!(meanGap > 0) || gaps.some(g => g < 0.72 * meanGap || g > 1.28 * meanGap)) return null;
  // Clusters must be well separated (gap > 2 * sum of adjacent std-devs) and exhibit outer jumps.
  const sqErr = new Float64Array(4);
  let prev = -1;
  let outerJumps = 0;
  for (let i = 0; i < n; i++) {
    const v = centres[i] ?? 0;
    const idx = nearestLevel(v, centroids);
    const diff = v - (centroids[idx] ?? 0);
    sqErr[idx] = (sqErr[idx] ?? 0) + diff * diff;
    if (prev >= 0 && ((prev === 0 && idx === 3) || (prev === 3 && idx === 0))) outerJumps++;
    prev = idx;
  }
  const stds = [0, 1, 2, 3].map(k => Math.sqrt((sqErr[k] ?? 0) / Math.max(1, counts[k] ?? 1)));
  for (let k = 0; k < 3; k++) {
    const spread = (stds[k] ?? 0) + (stds[k + 1] ?? 0);
    if ((gaps[k] ?? 0) < 2.0 * spread) return null;
  }
  const expectedOuter = (2 * (n - 1)) / 16;
  if (expectedOuter >= 10 && outerJumps < 0.15 * expectedOuter) return null;
  return centroids;
}

/** Linearly interpolated samples at the centre of every complete UI. */
function sampleCentres(capture: Capture, t0: number, period: number): Float64Array {
  const { time, value } = capture;
  const end = time[time.length - 1] ?? 0;
  const count = Math.max(0, Math.floor((end - t0) / period - 0.5) + 1);
  const centres = new Float64Array(count);
  let j = 0;
  for (let n = 0; n < count; n++) {
    const tc = t0 + (n + 0.5) * period;
    while (j + 2 < time.length && (time[j + 1] ?? Infinity) < tc) j++;
    const t1 = time[j] ?? 0;
    const t2 = time[j + 1] ?? t1;
    const v1 = value[j] ?? 0;
    const v2 = value[j + 1] ?? v1;
    centres[n] = t2 > t1 ? v1 + (v2 - v1) * Math.min(1, Math.max(0, (tc - t1) / (t2 - t1))) : v1;
  }
  return centres;
}

/** Normalised symbol in [−1, +1] for the level nearest to `y`. */
function sliceSymbol(y: number, levels: readonly number[]): number {
  if (levels.length === 2) {
    const mid = ((levels[0] ?? 0) + (levels[1] ?? 0)) / 2;
    return y >= mid ? 1 : -1;
  }
  return -1 + 2 * nearestLevel(y, levels) / (levels.length - 1);
}

function feedbackAt(decisions: Float64Array, tapsVolts: readonly number[], n: number): number {
  let sum = 0;
  for (let k = 1; k <= tapsVolts.length; k++) {
    const m = n - k;
    if (m < 0 || m >= decisions.length) continue;
    sum += (tapsVolts[k - 1] ?? 0) * (decisions[m] ?? 0);
  }
  return sum;
}

/** Causal decision-feedback slicing at the UI centres. */
function decideSymbols(centres: Float64Array, levels: readonly number[], tapsVolts: readonly number[]): Float64Array {
  const decisions = new Float64Array(centres.length);
  for (let n = 0; n < centres.length; n++) {
    const y = (centres[n] ?? 0) - feedbackAt(decisions, tapsVolts, n);
    decisions[n] = sliceSymbol(y, levels);
  }
  return decisions;
}

// ---------------------------------------------------------------------------
// Post-cursor estimation
// ---------------------------------------------------------------------------

interface RawEstimate {
  readonly h0: number;
  readonly taps: number[];
}

/**
 * Least squares of  y_n ≈ c + h−1·a_{n+1} + h0·a_n + Σ d_k·a_{n−k}  over all UI.
 * The h−1 column keeps a pre-cursor from biasing the post-cursors.
 */
function solveLeastSquares(centres: Float64Array, decisions: Float64Array, tapCount: number): RawEstimate | null {
  const size = tapCount + 3;
  const rows = decisions.length - 1 - tapCount;
  if (rows < size + 4) return null;
  const normal = Array.from({ length: size }, () => new Float64Array(size + 1));
  const feature = new Float64Array(size);
  for (let n = tapCount; n + 1 < decisions.length; n++) {
    feature[0] = 1;
    feature[1] = decisions[n + 1] ?? 0;
    feature[2] = decisions[n] ?? 0;
    for (let k = 1; k <= tapCount; k++) feature[2 + k] = decisions[n - k] ?? 0;
    const y = centres[n] ?? 0;
    for (let r = 0; r < size; r++) {
      const row = normal[r];
      const fr = feature[r] ?? 0;
      if (!row) continue;
      for (let c = 0; c < size; c++) row[c] = (row[c] ?? 0) + fr * (feature[c] ?? 0);
      row[size] = (row[size] ?? 0) + fr * y;
    }
  }
  let scale = 0;
  for (let r = 0; r < size; r++) scale = Math.max(scale, normal[r]?.[r] ?? 0);
  if (!(scale > 0)) return null;
  for (let col = 0; col < size; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(normal[col]?.[col] ?? 0);
    for (let r = col + 1; r < size; r++) {
      const candidate = Math.abs(normal[r]?.[col] ?? 0);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = r;
      }
    }
    if (!(pivotAbs > SINGULAR_RATIO * scale)) return null;
    const pivot = normal[pivotRow];
    const current = normal[col];
    if (!pivot || !current) return null;
    normal[pivotRow] = current;
    normal[col] = pivot;
    const diagonal = pivot[col] ?? 1;
    for (let r = col + 1; r < size; r++) {
      const row = normal[r];
      if (!row) continue;
      const factor = (row[col] ?? 0) / diagonal;
      if (factor === 0) continue;
      for (let c = col; c <= size; c++) row[c] = (row[c] ?? 0) - factor * (pivot[c] ?? 0);
    }
  }
  const solution = new Float64Array(size);
  for (let r = size - 1; r >= 0; r--) {
    const row = normal[r];
    if (!row) return null;
    let sum = row[size] ?? 0;
    for (let c = r + 1; c < size; c++) sum -= (row[c] ?? 0) * (solution[c] ?? 0);
    solution[r] = sum / (row[r] ?? 1);
  }
  const taps = Array.from({ length: tapCount }, (_, i) => solution[3 + i] ?? 0);
  return { h0: solution[2] ?? 0, taps };
}

function isIsolatedPulse(decisions: Float64Array, n: number, tapCount: number): boolean {
  if ((decisions[n] ?? 0) !== 1) return false;
  for (let j = 1; j <= tapCount; j++) {
    if ((decisions[n - j] ?? 0) !== -1 || (decisions[n + j] ?? 0) !== -1) return false;
  }
  return true;
}

function countIsolatedPulses(decisions: Float64Array, tapCount: number): number {
  let count = 0;
  for (let n = tapCount; n + tapCount < decisions.length; n++) {
    if (isIsolatedPulse(decisions, n, tapCount)) count++;
  }
  return count;
}

/**
 * Isolated pulse response: flipping one symbol from −1 to +1 is Δa = +2, so
 * h_k = (V(k) − V_base) / 2, where V_base is the voltage after a long run of
 * bottom-level symbols (the bottom rail if there is no such run).
 */
function solveIsolatedPulses(
  centres: Float64Array,
  decisions: Float64Array,
  tapCount: number,
  bottomRail: number,
): (RawEstimate & { readonly count: number }) | null {
  const sums = new Float64Array(tapCount + 1);
  let count = 0;
  for (let n = tapCount; n + tapCount < decisions.length; n++) {
    if (!isIsolatedPulse(decisions, n, tapCount)) continue;
    count++;
    for (let k = 0; k <= tapCount; k++) sums[k] = (sums[k] ?? 0) + (centres[n + k] ?? 0);
  }
  if (count === 0) return null;
  let baseSum = 0;
  let baseCount = 0;
  for (let m = tapCount; m + 1 < decisions.length; m++) {
    let low = true;
    for (let j = -1; j <= tapCount && low; j++) low = (decisions[m - j] ?? 0) === -1;
    if (!low) continue;
    baseSum += centres[m] ?? 0;
    baseCount++;
  }
  const base = baseCount > 0 ? baseSum / baseCount : bottomRail;
  const h = Array.from(sums, sum => (sum / count - base) / 2);
  return { h0: h[0] ?? 0, taps: h.slice(1), count };
}

function estimateFromCentres(
  centres: Float64Array,
  levels: readonly number[],
  tapCount: number,
  method: 'auto' | 'pulse' | 'ls',
): DfePulseEstimateResult {
  if (centres.length < tapCount + MIN_CENTRE_ROWS_EXTRA) {
    return { ok: false, reason: 'Too few UI to estimate the post-cursors.' };
  }
  const bottomRail = levels[0] ?? 0;
  let decisions = decideSymbols(centres, levels, []);

  const solve = (symbols: Float64Array): { readonly raw: RawEstimate; readonly source: 'pulse' | 'ls' } | null => {
    if (method !== 'pulse') {
      const ls = solveLeastSquares(centres, symbols, tapCount);
      if (ls) return { raw: ls, source: 'ls' };
    }
    if (method !== 'ls') {
      const pulse = solveIsolatedPulses(centres, symbols, tapCount, bottomRail);
      if (pulse) return { raw: pulse, source: 'pulse' };
    }
    return null;
  };

  let found = solve(decisions);
  if (!found) {
    return {
      ok: false,
      reason: method === 'ls'
        ? 'The symbol pattern is too regular for a least-squares fit.'
        : 'No isolated pulse was found, and the symbols are too regular for a least-squares fit.',
    };
  }
  // One decision-directed pass removes slicing errors caused by the ISI itself.
  if (found.raw.taps.some(tap => tap !== 0)) {
    decisions = decideSymbols(centres, levels, found.raw.taps);
    found = solve(decisions) ?? found;
  }
  const { raw, source } = found;
  if (!(raw.h0 > 0) || !Number.isFinite(raw.h0) || raw.taps.some(tap => !Number.isFinite(tap))) {
    return { ok: false, reason: 'The main cursor is not positive. Check the bit rate and signal levels.' };
  }
  return {
    ok: true,
    tapsVolts: raw.taps,
    mainCursorVolts: raw.h0,
    source,
    isolatedPulseCount: countIsolatedPulses(decisions, tapCount),
  };
}

function validTapCount(tapCount: number): boolean {
  return Number.isInteger(tapCount) && tapCount >= 1 && tapCount <= MAX_DFE_TAPS;
}

/**
 * Estimate d1..dK (volts) from the capture itself. Symbols are normalised to
 * −1..+1, so for isolated pulses h_k = (V(k) − V_base) / 2, and the
 * least-squares fit returns the same quantity without needing a clean pulse.
 */
export function estimateDfeTapsFromPulse(
  time: Float64Array,
  value: Float64Array,
  bitRateHz: number,
  tapCount: number,
  options: DfeEstimateOptions = {},
): DfePulseEstimateResult {
  if (!validTapCount(tapCount)) return { ok: false, reason: `Tap count must be an integer from 1 to ${MAX_DFE_TAPS}.` };
  const recovery = recoverTiming(time, value, bitRateHz);
  if (!recovery.ok) return recovery;
  const centres = sampleCentres(recovery.capture, recovery.t0, recovery.period);
  return estimateFromCentres(centres, recovery.levels, tapCount, options.method ?? 'auto');
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

function clampVolts(volts: number, minMv: number, maxMv: number): number {
  return Math.min(maxMv * 1e-3, Math.max(minMv * 1e-3, volts));
}

export function applyDfe(
  time: Float64Array,
  value: Float64Array,
  bitRateHz: number,
  params: DfeParams,
): DfeApplyResult {
  if (!DFE_MODES.includes(params.mode)) return { ok: false, reason: 'Unknown DFE mode.' };
  const usb = params.mode === 'usb-gen2-ref';
  const tapCount = usb ? 1 : params.tapCount;
  if (!validTapCount(tapCount)) return { ok: false, reason: `Tap count must be an integer from 1 to ${MAX_DFE_TAPS}.` };
  const recovery = recoverTiming(time, value, bitRateHz);
  if (!recovery.ok) return recovery;
  const { capture, period, t0 } = recovery;
  // USB Gen 2 is NRZ: slice at the middle of the outer rails.
  const levels = usb ? [recovery.levels[0] ?? 0, recovery.levels[recovery.levels.length - 1] ?? 0] : recovery.levels;
  const centres = sampleCentres(capture, t0, period);
  if (centres.length < 1) return { ok: false, reason: 'The capture holds no complete UI.' };

  // The capture stays in its own units, so the taps are worked in those units too.
  const unit = params.voltsPerUnit ?? 1;
  if (!(unit > 0) || !Number.isFinite(unit)) return { ok: false, reason: 'The trace unit is not a voltage.' };
  const usbTap = (volts: number) => clampVolts(volts, USB_GEN2_DFE_MIN_MV, USB_GEN2_DFE_MAX_MV) / unit;
  let taps: number[];
  let tapSource: DfeApplyOk['tapSource'];
  if (params.mode === 'manual') {
    taps = [];
    for (let k = 0; k < tapCount; k++) {
      const mv = params.tapsMv[k] ?? 0;
      if (!Number.isFinite(mv)) return { ok: false, reason: 'Tap weights must be finite numbers.' };
      taps.push(mv * 1e-3 / unit);
    }
    tapSource = 'manual';
  } else if (params.mode === 'auto') {
    const estimate = estimateFromCentres(centres, levels, tapCount, 'auto');
    if (!estimate.ok) return { ok: false, reason: estimate.reason };
    taps = [...estimate.tapsVolts];
    tapSource = estimate.source === 'pulse' ? 'auto-pulse' : 'auto-ls';
  } else if (params.usbAutoD1 === true) {
    const estimate = estimateFromCentres(centres, levels, 1, 'auto');
    if (!estimate.ok) return { ok: false, reason: estimate.reason };
    taps = [usbTap((estimate.tapsVolts[0] ?? 0) * unit)];
    tapSource = 'usb-gen2-ref-auto';
  } else {
    const mv = params.tapsMv[0] ?? 0;
    if (!Number.isFinite(mv)) return { ok: false, reason: 'The d1 weight must be a finite number.' };
    taps = [usbTap(mv * 1e-3)];
    tapSource = 'usb-gen2-ref';
  }

  const decisions = decideSymbols(centres, levels, taps);
  const output = new Float64Array(value);
  let cachedUi = Number.NaN;
  let cachedFeedback = 0;
  for (let i = 0; i < output.length; i++) {
    const ui = Math.floor(((capture.time[i] ?? 0) - t0) / period);
    if (ui < 0) continue;
    if (ui !== cachedUi) {
      cachedUi = ui;
      cachedFeedback = feedbackAt(decisions, taps, ui);
    }
    output[i] = (value[i] ?? 0) - cachedFeedback;
  }

  return {
    ok: true,
    output,
    appliedTapsVolts: taps.map(tap => tap * unit),
    tapSource,
    uiCount: centres.length,
    settlingUi: taps.every(tap => tap === 0) ? 0 : taps.length,
    levelCount: levels.length,
  };
}
