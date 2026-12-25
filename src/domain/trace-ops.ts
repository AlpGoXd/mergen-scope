// ============================================================================
// Mergen Scope — Trace Operations
// ============================================================================
// Ported from: app-modules/trace-ops-helpers.js (235 lines)
// Smoothing, binary trace math, and interpolation helpers.
// ============================================================================

import type { DataPoint } from "../types/trace.ts";
import { interpolatePointAtX } from "./trace-math.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Smoothing method. */
export type SmoothingMethod = "none" | "moving-average" | "median-filter" | "savitzky-golay";

/** Interpolation method for binary trace math. */
export type InterpolationMethod = "auto" | "exact" | "linear" | "nearest" | "previous" | "next" | "cubic";

/** Binary trace math operation. */
export type BinaryOp = "add" | "subtract" | "multiply" | "divide";

/** Result of smoothing. */
export interface SmoothResult {
  readonly data: readonly DataPoint[];
  readonly window: number;
  readonly polyOrder: number | null;
}

/** Result of binary trace math computation. */
export interface BinaryTraceMathResult {
  readonly data?: readonly DataPoint[];
  readonly error?: string;
  readonly appliedInterpolation?: string;
  readonly droppedPoints?: number;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function ampsFromExactMatch(data: readonly DataPoint[], freq: number): number | null {
  for (const p of data) {
    if (p && Number.isFinite(p.freq) && p.freq === freq && Number.isFinite(p.amp)) return p.amp;
    if (p && Number.isFinite(p.freq) && p.freq > freq) break;
  }
  return null;
}

function cubicInterpolateSegment(
  p0: DataPoint | null,
  p1: DataPoint,
  p2: DataPoint,
  p3: DataPoint | null,
  x: number,
): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(p1.freq) || !Number.isFinite(p2.freq) || p1.freq === p2.freq) {
    return null;
  }
  const t = (x - p1.freq) / (p2.freq - p1.freq);
  if (!Number.isFinite(t)) return null;
  const y0 = (p0 && Number.isFinite(p0.amp)) ? p0.amp : p1.amp;
  const y1 = p1.amp;
  const y2 = p2.amp;
  const y3 = (p3 && Number.isFinite(p3.amp)) ? p3.amp : p2.amp;
  return 0.5 * ((2 * y1) + (-y0 + y2) * t + (2 * y0 - 5 * y1 + 4 * y2 - y3) * t * t + (-y0 + 3 * y1 - 3 * y2 + y3) * t * t * t);
}

function interpolateAmpAtFreq(
  data: readonly DataPoint[],
  freq: number,
  method: InterpolationMethod,
): number | null {
  if (!data.length || !Number.isFinite(freq)) return null;
  const mode = method ?? "linear";
  let prev: DataPoint | null = null;

  for (let i = 0; i < data.length; i++) {
    const p = data[i];
    if (p === undefined || !Number.isFinite(p.freq) || !Number.isFinite(p.amp)) continue;
    if (p.freq === freq) return p.amp;
    if (p.freq > freq) {
      if (!prev) return null;
      if (mode === "exact") return null;
      if (mode === "nearest") return Math.abs(freq - prev.freq) <= Math.abs(p.freq - freq) ? prev.amp : p.amp;
      if (mode === "previous") return prev.amp;
      if (mode === "next") return p.amp;
      if (mode === "cubic") {
        let p0: DataPoint | null = null;
        let p3: DataPoint | null = null;
        for (let j = i - 2; j >= 0; j--) {
          const d = data[j];
          if (d !== undefined && Number.isFinite(d.freq) && Number.isFinite(d.amp)) { p0 = d; break; }
        }
        for (let k = i + 1; k < data.length; k++) {
          const d = data[k];
          if (d !== undefined && Number.isFinite(d.freq) && Number.isFinite(d.amp)) { p3 = d; break; }
        }
        const cubicAmp = cubicInterpolateSegment(p0, prev, p, p3, freq);
        if (Number.isFinite(cubicAmp) && cubicAmp !== null) return cubicAmp;
      }
      // Fallback to linear
      const ip = interpolatePointAtX(prev, p, freq);
      return ip && Number.isFinite(ip.amp) ? ip.amp : null;
    }
    prev = p;
  }
  return null;
}

function getOverlapWindow(
  aData: readonly DataPoint[],
  bData: readonly DataPoint[],
): { left: number; right: number } | null {
  const aFirst = aData[0];
  const bFirst = bData[0];
  const aLast = aData[aData.length - 1];
  const bLast = bData[bData.length - 1];
  if (aFirst === undefined || bFirst === undefined || aLast === undefined || bLast === undefined) return null;
  const left = Math.max(aFirst.freq, bFirst.freq);
  const right = Math.min(aLast.freq, bLast.freq);
  return (Number.isFinite(left) && Number.isFinite(right) && right >= left) ? { left, right } : null;
}

function getDataInWindow(
  data: readonly DataPoint[],
  window: { left: number; right: number } | null,
): DataPoint[] {
  if (!window) return [];
  return data.filter(
    (p) => p && Number.isFinite(p.freq) && p.freq >= window.left && p.freq <= window.right && Number.isFinite(p.amp),
  );
}

function overlapArraysMatchExactly(
  aData: readonly DataPoint[],
  bData: readonly DataPoint[],
): boolean {
  if (aData.length !== bData.length || !aData.length) return false;
  for (let i = 0; i < aData.length; i++) {
    const a = aData[i];
    const b = bData[i];
    if (a === undefined || b === undefined || a.freq !== b.freq) return false;
  }
  return true;
}

function normalizeOddWindowSize(raw: unknown, maxLen: number, minVal: number): number {
  let win = Math.round(parseFloat(String(raw)));
  if (!Number.isFinite(win)) win = minVal || 3;
  if (win < (minVal || 3)) win = minVal || 3;
  if (win % 2 === 0) win = win + 1;
  if (Number.isFinite(maxLen) && maxLen > 0 && win > maxLen) {
    win = maxLen;
    if (win % 2 === 0) win = Math.max(minVal || 1, win - 1);
  }
  return Math.max(minVal || 1, win);
}

// The smoothing kernels below work on sample positions, not on x values. Each
// window is [i - half, i + half] clipped to the data, and non-finite amplitudes
// are left out of it. `amps` holds NaN for those; a `null` result means the
// window had nothing usable.

/**
 * Window means from per-block prefix and suffix sums. A window is never longer
 * than a block, so it is one suffix plus one prefix. Nothing is ever subtracted,
 * so no rounding error carries from one window to the next, as it would with a
 * running sum.
 */
function movingAverageValues(amps: Float64Array, win: number): (number | null)[] {
  const n = amps.length;
  const half = Math.floor(win / 2);
  const headSum = new Float64Array(n);
  const tailSum = new Float64Array(n);
  const headCount = new Int32Array(n);
  const tailCount = new Int32Array(n);
  for (let start = 0; start < n; start += win) {
    const end = Math.min(n, start + win);
    let sum = 0;
    let count = 0;
    for (let i = start; i < end; i++) {
      const y = amps[i] ?? NaN;
      if (!Number.isNaN(y)) { sum += y; count++; }
      headSum[i] = sum;
      headCount[i] = count;
    }
    sum = 0;
    count = 0;
    for (let i = end - 1; i >= start; i--) {
      const y = amps[i] ?? NaN;
      if (!Number.isNaN(y)) { sum += y; count++; }
      tailSum[i] = sum;
      tailCount[i] = count;
    }
  }
  return Array.from({ length: n }, (_, idx) => {
    const lo = Math.max(0, idx - half);
    const hi = Math.min(n - 1, idx + half);
    let sum: number;
    let count: number;
    if (Math.floor(lo / win) !== Math.floor(hi / win)) {
      sum = (tailSum[lo] ?? 0) + (headSum[hi] ?? 0);
      count = (tailCount[lo] ?? 0) + (headCount[hi] ?? 0);
    } else if (lo % win === 0) {
      sum = headSum[hi] ?? 0;
      count = headCount[hi] ?? 0;
    } else {
      sum = tailSum[lo] ?? 0;
      count = tailCount[lo] ?? 0;
    }
    return count ? sum / count : null;
  });
}

/** Window medians from one sorted buffer that slides with the window. */
function medianValues(amps: Float64Array, win: number): (number | null)[] {
  const n = amps.length;
  const half = Math.floor(win / 2);
  const sorted = new Float64Array(win);
  let size = 0;
  // First position holding a value above `y` (or, with `orEqual`, not below it).
  const search = (y: number, orEqual: boolean): number => {
    let left = 0;
    let right = size;
    while (left < right) {
      const mid = (left + right) >>> 1;
      const v = sorted[mid] ?? NaN;
      if (v < y || (!orEqual && v === y)) left = mid + 1;
      else right = mid;
    }
    return left;
  };
  let added = 0;
  let removed = 0;
  return Array.from({ length: n }, (_, idx) => {
    for (; removed < idx - half; removed++) {
      const y = amps[removed] ?? NaN;
      if (Number.isNaN(y)) continue;
      // The oldest of equal values is the first of them, so -0 and 0 stay in sample order.
      const at = search(y, true);
      sorted.copyWithin(at, at + 1, size);
      size--;
    }
    for (; added <= Math.min(n - 1, idx + half); added++) {
      const y = amps[added] ?? NaN;
      if (Number.isNaN(y)) continue;
      const at = search(y, false);
      sorted.copyWithin(at + 1, at, size);
      sorted[at] = y;
      size++;
    }
    if (!size) return null;
    const mid = Math.floor(size / 2);
    const upper = sorted[mid] ?? NaN;
    return size % 2 ? upper : ((sorted[mid - 1] ?? NaN) + upper) / 2;
  });
}

/** One column of Gauss-Jordan elimination, kept so it can be replayed on a right-hand side. */
interface EliminationStep {
  readonly pivot: number;
  readonly divisor: number;
  readonly factors: Float64Array;
}

/** Eliminate a square matrix once, with partial pivoting. `null` when it is singular. */
function factorMatrix(a: Float64Array[]): EliminationStep[] | null {
  const n = a.length;
  const steps: EliminationStep[] = [];
  for (let col = 0; col < n; col++) {
    const currentRow = a[col];
    if (currentRow === undefined) return null;
    let pivot = col;
    let pivotRow = currentRow;
    for (let row = col + 1; row < n; row++) {
      const candidate = a[row];
      if (candidate === undefined) return null;
      if (Math.abs(candidate[col] ?? NaN) > Math.abs(pivotRow[col] ?? NaN)) {
        pivot = row;
        pivotRow = candidate;
      }
    }
    const divisor = pivotRow[col] ?? NaN;
    if (Math.abs(divisor) < 1e-12) return null;
    if (pivot !== col) {
      a[col] = pivotRow;
      a[pivot] = currentRow;
    }
    for (let j = col; j < n; j++) pivotRow[j] = (pivotRow[j] ?? NaN) / divisor;
    const factors = new Float64Array(n);
    for (let r = 0; r < n; r++) {
      const row = a[r];
      if (r === col || row === undefined) continue;
      const factor = row[col];
      if (!factor) continue;
      factors[r] = factor;
      for (let c = col; c < n; c++) row[c] = (row[c] ?? NaN) - factor * (pivotRow[c] ?? NaN);
    }
    steps.push({ pivot, divisor, factors });
  }
  return steps;
}

/** Solve for one right-hand side (overwritten) and return the constant term. */
function solveIntercept(steps: readonly EliminationStep[], b: Float64Array): number {
  steps.forEach(({ pivot, divisor, factors }, col) => {
    const top = (b[pivot] ?? NaN) / divisor;
    b[pivot] = b[col] ?? NaN;
    b[col] = top;
    for (let r = 0; r < b.length; r++) {
      const factor = factors[r];
      if (factor) b[r] = (b[r] ?? NaN) - factor * top;
    }
  });
  return b[0] ?? NaN;
}

/**
 * Local polynomial fit over sample offsets, evaluated at the centre. The normal
 * matrix depends only on which offsets are present, so the powers are computed
 * once and every complete window shares one factorisation. Clipped and gapped
 * windows are fitted individually.
 */
function savitzkyGolayValues(amps: Float64Array, win: number, order: number): (number | null)[] {
  const n = amps.length;
  const half = Math.floor(win / 2);
  const width = 2 * half + 1;
  const columns: Float64Array[] = [];
  const powers = (k: number): Float64Array =>
    (columns[k] ??= Float64Array.from({ length: width }, (_, j) => Math.pow(j - half, k)));
  const factorWindow = (lo: number, hi: number, idx: number, size: number): EliminationStep[] | null => {
    const moments = new Float64Array(2 * size - 1);
    for (let k = 0; k < moments.length; k++) {
      const column = powers(k);
      let sum = 0;
      for (let i = lo; i <= hi; i++) {
        if (!Number.isNaN(amps[i] ?? NaN)) sum += column[i - idx + half] ?? NaN;
      }
      moments[k] = sum;
    }
    return factorMatrix(Array.from({ length: size }, (_, r) => moments.slice(r, r + size)));
  };
  const finiteBefore = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) finiteBefore[i + 1] = (finiteBefore[i] ?? 0) + (Number.isNaN(amps[i] ?? NaN) ? 0 : 1);

  let complete: EliminationStep[] | null | undefined;
  return Array.from({ length: n }, (_, idx) => {
    const lo = Math.max(0, idx - half);
    const hi = Math.min(n - 1, idx + half);
    const count = (finiteBefore[hi + 1] ?? 0) - (finiteBefore[lo] ?? 0);
    if (!count) return null;
    const mean = (): number => {
      let sum = 0;
      for (let i = lo; i <= hi; i++) {
        const y = amps[i] ?? NaN;
        if (!Number.isNaN(y)) sum += y;
      }
      return sum / count;
    };
    const size = Math.min(order, count - 1) + 1;
    if (size <= 1) return mean();
    let steps: EliminationStep[] | null;
    if (count === width) {
      if (complete === undefined) complete = factorWindow(lo, hi, idx, size);
      steps = complete;
    } else {
      steps = factorWindow(lo, hi, idx, size);
    }
    if (!steps) return mean();
    const rhs = new Float64Array(size);
    for (let r = 0; r < size; r++) {
      const column = powers(r);
      let sum = 0;
      for (let i = lo; i <= hi; i++) {
        const y = amps[i] ?? NaN;
        if (!Number.isNaN(y)) sum += y * (column[i - idx + half] ?? NaN);
      }
      rhs[r] = sum;
    }
    const intercept = solveIntercept(steps, rhs);
    return Number.isFinite(intercept) ? intercept : mean();
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Smooth trace data using the specified method. */
export function smoothTraceData(
  data: readonly DataPoint[],
  method: SmoothingMethod,
  windowSize: unknown,
  polyOrder?: unknown,
): SmoothResult {
  const src: readonly DataPoint[] = Array.isArray(data) ? data : [];
  if (!src.length) return { data: [], window: Number(windowSize) || 3, polyOrder: null };
  const mode = method ?? "moving-average";

  if (mode === "none") {
    return { data: src.map((p) => ({ freq: p.freq, amp: p.amp })), window: 1, polyOrder: null };
  }

  let win = normalizeOddWindowSize(windowSize, src.length, 3);
  if (win > src.length && src.length > 0) win = normalizeOddWindowSize(src.length, src.length, 1);
  if (win < 3) {
    return { data: src.map((p) => ({ freq: p.freq, amp: p.amp })), window: win, polyOrder: Number(polyOrder) || null };
  }

  // Read every amplitude once; the kernels only look at this copy.
  const amps = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const amp = src[i]?.amp;
    amps[i] = amp !== undefined && Number.isFinite(amp) ? amp : NaN;
  }
  // A point with no usable result keeps its own amplitude.
  const withValues = (values: readonly (number | null)[]): DataPoint[] =>
    src.map((p, idx) => {
      const y = values[idx];
      return { freq: p.freq, amp: y ?? p.amp };
    });

  if (mode === "moving-average") {
    return { data: withValues(movingAverageValues(amps, win)), window: win, polyOrder: null };
  }

  if (mode === "median-filter") {
    // Two huge middle values can average to Infinity; keep the sample then.
    const medians = medianValues(amps, win).map((y) => (Number.isFinite(y) ? y : null));
    return { data: withValues(medians), window: win, polyOrder: null };
  }

  if (mode === "savitzky-golay") {
    let ord = Math.round(parseFloat(String(polyOrder)));
    if (!Number.isFinite(ord)) ord = 2;
    ord = Math.max(1, Math.min(ord, win - 1));
    const fitted = savitzkyGolayValues(amps, win, ord).map((y) => (Number.isFinite(y) ? y : null));
    return { data: withValues(fitted), window: win, polyOrder: ord };
  }

  return { data: src.map((p) => ({ freq: p.freq, amp: p.amp })), window: win, polyOrder: Number(polyOrder) || null };
}

/** Apply a binary math operation to two amplitude values. */
export function applyBinaryTraceMathOp(
  aAmp: number,
  bAmp: number,
  op: BinaryOp,
): number | null {
  if (!Number.isFinite(aAmp) || !Number.isFinite(bAmp)) return null;
  if (op === "add") return aAmp + bAmp;
  if (op === "subtract") return aAmp - bAmp;
  if (op === "multiply") return aAmp * bAmp;
  if (op === "divide") {
    if (bAmp === 0) return null;
    return aAmp / bAmp;
  }
  return null;
}

/** Compute binary trace math (A op B) with interpolation. */
export function computeBinaryTraceMathData(
  aData: readonly DataPoint[],
  bData: readonly DataPoint[],
  requestedInterpolation: InterpolationMethod,
  operation: BinaryOp,
): BinaryTraceMathResult {
  const window = getOverlapWindow(aData, bData);
  if (!window) return { error: "No overlap between the selected traces." };

  const aOverlap = getDataInWindow(aData, window);
  const bOverlap = getDataInWindow(bData, window);

  let effectiveInterpolation = requestedInterpolation;
  const exactAligned = aOverlap.length > 0 && bOverlap.length > 0 && overlapArraysMatchExactly(aOverlap, bOverlap);

  if (requestedInterpolation === "auto") {
    effectiveInterpolation = exactAligned ? "exact" : "linear";
  }
  if (requestedInterpolation === "exact" && !exactAligned) {
    return { error: "Exact only requires matching X samples over the overlap range." };
  }

  let dropped = 0;
  const data = (aOverlap.length ? aOverlap : bOverlap).flatMap((p) => {
    const aAmp = aOverlap.length ? p.amp : interpolateAmpAtFreq(aData, p.freq, effectiveInterpolation);
    const bAmp = effectiveInterpolation === "exact"
      ? ampsFromExactMatch(bOverlap, p.freq)
      : interpolateAmpAtFreq(bData, p.freq, effectiveInterpolation);
    if (aAmp === null || bAmp === null) { dropped++; return []; }
    const amp = applyBinaryTraceMathOp(aAmp, bAmp, operation);
    if (!Number.isFinite(amp) || amp === null) { dropped++; return []; }
    return [{ freq: p.freq, amp }];
  });

  if (!data.length) {
    return {
      error: operation === "divide"
        ? "A / B produced no valid points over the overlap range."
        : "No valid points were produced over the overlap range.",
    };
  }

  return { data, appliedInterpolation: effectiveInterpolation, droppedPoints: dropped };
}
