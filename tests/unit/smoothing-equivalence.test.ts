import { afterEach, describe, expect, it, vi } from "vitest";
import { smoothTraceData } from "../../src/domain/trace-ops";
import type { SmoothResult, SmoothingMethod } from "../../src/domain/trace-ops";
import type { DataPoint } from "../../src/types/trace";

// ---------------------------------------------------------------------------
// Reference: the straightforward per-window kernels that smoothTraceData used
// before it was made fast. Kept verbatim; do not optimise.
// ---------------------------------------------------------------------------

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

function medianOfNumbers(vals: readonly number[]): number | null {
  if (!vals.length) return null;
  const sorted = vals.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  if (upper === undefined) return null;
  if (sorted.length % 2) return upper;
  const lower = sorted[mid - 1];
  return lower === undefined ? null : (lower + upper) / 2;
}

function solveLinearSystem(mat: number[][], vec: number[]): number[] | null {
  const n = mat.length;
  const a = mat.map((row, i) => [...row, vec[i] ?? NaN]);
  for (let col = 0; col < n; col++) {
    const currentRow = a[col];
    if (currentRow === undefined) return null;
    let pivotIndex = col;
    let pivotRow = currentRow;
    for (let row = col + 1; row < n; row++) {
      const candidate = a[row];
      if (candidate === undefined) return null;
      if (Math.abs(candidate[col] ?? NaN) > Math.abs(pivotRow[col] ?? NaN)) {
        pivotIndex = row;
        pivotRow = candidate;
      }
    }
    const d = pivotRow[col];
    if (d === undefined || Math.abs(d) < 1e-12) return null;
    if (pivotIndex !== col) {
      a[col] = pivotRow;
      a[pivotIndex] = currentRow;
    }
    for (let j = col; j <= n; j++) pivotRow[j] = (pivotRow[j] ?? NaN) / d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const row = a[r];
      if (row === undefined) return null;
      const factor = row[col];
      if (!factor) continue;
      for (let c = col; c <= n; c++) row[c] = (row[c] ?? NaN) - factor * (pivotRow[c] ?? NaN);
    }
  }
  return a.map((row) => row[n] ?? NaN);
}

function savitzkyGolayValue(
  data: readonly DataPoint[],
  idx: number,
  windowSize: number,
  order: number,
): number | null {
  const half = Math.floor(windowSize / 2);
  const lo = Math.max(0, idx - half);
  const hi = Math.min(data.length - 1, idx + half);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = lo; i <= hi; i++) {
    const d = data[i];
    if (d !== undefined && Number.isFinite(d.amp)) {
      xs.push(i - idx);
      ys.push(d.amp);
    }
  }
  const deg = Math.min(order, xs.length - 1);
  if (xs.length === 0) return null;
  if (deg <= 0) return ys.reduce((a, b) => a + b, 0) / ys.length;

  const size = deg + 1;
  const mat: number[][] = [];
  const vec: number[] = [];
  for (let r = 0; r < size; r++) {
    const row: number[] = [];
    mat[r] = row;
    for (let c = 0; c < size; c++) {
      let sum = 0;
      for (const x of xs) sum += Math.pow(x, r + c);
      row[c] = sum;
    }
    let rhs = 0;
    for (let m = 0; m < xs.length; m++) rhs += (ys[m] ?? NaN) * Math.pow(xs[m] ?? NaN, r);
    vec[r] = rhs;
  }
  const intercept = solveLinearSystem(mat, vec)?.[0];
  return intercept !== undefined && Number.isFinite(intercept) ? intercept : ys.reduce((a, b) => a + b, 0) / ys.length;
}

function referenceSmooth(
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

  const half = Math.floor(win / 2);

  if (mode === "moving-average") {
    return {
      data: src.map((p, idx) => {
        const lo = Math.max(0, idx - half);
        const hi = Math.min(src.length - 1, idx + half);
        let sum = 0;
        let count = 0;
        for (let i = lo; i <= hi; i++) {
          const sample = src[i];
          if (sample !== undefined && Number.isFinite(sample.amp)) { sum += sample.amp; count++; }
        }
        return { freq: p.freq, amp: count ? sum / count : p.amp };
      }),
      window: win,
      polyOrder: null,
    };
  }

  if (mode === "median-filter") {
    return {
      data: src.map((p, idx) => {
        const lo = Math.max(0, idx - half);
        const hi = Math.min(src.length - 1, idx + half);
        const vals: number[] = [];
        for (let i = lo; i <= hi; i++) {
          const sample = src[i];
          if (sample !== undefined && Number.isFinite(sample.amp)) vals.push(sample.amp);
        }
        const med = medianOfNumbers(vals);
        return { freq: p.freq, amp: Number.isFinite(med) && med !== null ? med : p.amp };
      }),
      window: win,
      polyOrder: null,
    };
  }

  if (mode === "savitzky-golay") {
    let ord = Math.round(parseFloat(String(polyOrder)));
    if (!Number.isFinite(ord)) ord = 2;
    ord = Math.max(1, Math.min(ord, win - 1));
    return {
      data: src.map((p, idx) => {
        const y = savitzkyGolayValue(src, idx, win, ord);
        return { freq: p.freq, amp: Number.isFinite(y) && y !== null ? y : p.amp };
      }),
      window: win,
      polyOrder: ord,
    };
  }

  return { data: src.map((p) => ({ freq: p.freq, amp: p.amp })), window: win, polyOrder: Number(polyOrder) || null };
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function series(length: number, amp: (i: number, rnd: () => number) => number, seed = 7): DataPoint[] {
  const rnd = random(seed);
  let freq = 1e6;
  // Uneven spacing on purpose: the windows count samples, not x distance.
  return Array.from({ length }, (_, i) => ({ freq: (freq += rnd() < 0.1 ? 1000 * rnd() : rnd()), amp: amp(i, rnd) }));
}

const INPUTS: readonly (readonly [string, DataPoint[]])[] = [
  ["uniform noise", series(131, (_, r) => r() * 200 - 100)],
  ["noisy sine in dB", series(160, (i, r) => -60 + 20 * Math.sin(i / 17) + 3 * (r() - 0.5))],
  ["large offset, small ripple", series(120, (i, r) => 1e9 + Math.sin(i / 5) + r() * 1e-3)],
  ["spikes", series(130, (i, r) => (i % 61 === 3 ? 1e15 : r() * 1e-6))],
  ["ties and signed zeros", series(90, (_, r) => [-1, -0, 0, 1][Math.floor(r() * 4)] ?? 0)],
  ["scattered gaps", series(140, (_, r) => (r() < 0.15 ? NaN : r() < 0.03 ? Infinity : r() * 10))],
  ["long gaps", series(150, (i, r) => ((i > 20 && i < 100) || i < 6 || i > 140 ? NaN : r()))],
  ["mostly gaps", series(100, (_, r) => (r() < 0.9 ? -Infinity : r()))],
  ["all gaps", series(20, () => NaN)],
  ...[0, 1, 2, 3, 4, 5, 6, 8].map((n) => [`tiny ${n}`, series(n, (_, r) => r() * 5 - 2)] as const),
];

const windowsFor = (n: number): unknown[] =>
  [undefined, "4", 1, 2, 3, 5, 6, 11, 12, 31, 64, n - 1, n, n + 1, 10 * n];

function expectSameShape(actual: SmoothResult, expected: SmoothResult): void {
  expect(actual.window).toBe(expected.window);
  expect(actual.polyOrder).toBe(expected.polyOrder);
  expect(actual.data.length).toBe(expected.data.length);
}

function firstDifference(actual: SmoothResult, expected: SmoothResult, tolerance: (i: number) => number): string | null {
  for (let i = 0; i < expected.data.length; i++) {
    const a = actual.data[i];
    const e = expected.data[i];
    if (!a || !e) return `missing point ${i}`;
    if (!Object.is(a.freq, e.freq)) return `freq at ${i}`;
    if (!Object.is(a.amp, e.amp) && !(Math.abs(a.amp - e.amp) <= tolerance(i))) return `amp at ${i}: ${a.amp} != ${e.amp}`;
  }
  return null;
}

function compare(data: DataPoint[], method: SmoothingMethod, window: unknown, order?: unknown): void {
  const actual = smoothTraceData(data, method, window, order);
  const expected = referenceSmooth(data, method, window, order);
  expectSameShape(actual, expected);
  // Median and Savitzky-Golay must be bit-identical. The moving average adds the
  // same samples in another order: each order is within (m - 1) * eps / 2 * sum|y|
  // of the true sum of m samples, so after dividing by m the two means differ by
  // at most eps * sum|y| over the window, the division's rounding included.
  const half = Math.floor(expected.window / 2);
  const tolerance = method !== "moving-average" ? () => 0 : (i: number) => {
    let sum = 0;
    for (const p of data.slice(Math.max(0, i - half), i + half + 1)) if (Number.isFinite(p.amp)) sum += Math.abs(p.amp);
    return Number.EPSILON * sum;
  };
  expect(firstDifference(actual, expected, tolerance), `${method} window ${String(window)} order ${String(order)}`).toBeNull();
}

describe("smoothing matches the reference kernels", () => {
  it.each(INPUTS)("moving average and median: %s", (_, data) => {
    for (const window of windowsFor(data.length)) {
      compare(data, "moving-average", window);
      compare(data, "median-filter", window);
    }
  });

  it.each(INPUTS)("Savitzky-Golay: %s", (_, data) => {
    for (const window of windowsFor(data.length)) {
      for (const order of [undefined, 1, 2, 3, 4]) compare(data, "savitzky-golay", window, order);
    }
    // High orders are ill-conditioned or singular; the result must still be the same.
    for (const [window, order] of [[11, 9], [31, 12], [101, 100], [7, 0]]) compare(data, "savitzky-golay", window, order);
  }, 30_000);
});

describe("smoothing cost does not grow with window times length", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each<SmoothingMethod>(["moving-average", "median-filter", "savitzky-golay"])(
    "%s reads each amplitude a fixed number of times",
    (method) => {
      let reads = 0;
      const data = series(2000, (_, r) => r()).map((p) => ({ freq: p.freq, get amp() { reads++; return p.amp; } }));
      smoothTraceData(data, method, 201, 2);
      expect(reads).toBeGreaterThan(0);
      expect(reads).toBeLessThanOrEqual(2 * data.length);
    },
  );

  it("Savitzky-Golay computes the powers once, not for every point", () => {
    const data = series(2000, (_, r) => r());
    const pow = vi.spyOn(Math, "pow");
    smoothTraceData(data, "savitzky-golay", 201, 2);
    // Powers 0 to 4 of each of the 201 offsets.
    expect(pow.mock.calls.length).toBeLessThanOrEqual(5 * 201);
  });
});
