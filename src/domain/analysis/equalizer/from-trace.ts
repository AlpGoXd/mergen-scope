import { fftInPlace } from '../fft';
import { formatScalarWithUnit } from '../../format';
import type { TouchstoneSample } from '../../../types/touchstone';
import type { Trace } from '../../../types/trace';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const TRACE_RESPONSE_SCALES = ['auto', 'db', 'linear'] as const;
export type TraceResponseScale = typeof TRACE_RESPONSE_SCALES[number];

export const TRACE_PHASE_MODES = ['auto', 'complex', 'minimum-phase', 'zero-phase'] as const;
export type TracePhaseMode = typeof TRACE_PHASE_MODES[number];

/** A measured transfer function H(f) on a strictly increasing frequency grid. */
export interface MeasuredTraceResponse {
  /** Strictly increasing, `>= 0`. */
  readonly freqsHz: Float64Array;
  readonly re: Float64Array;
  readonly im: Float64Array;
  /** True when `re`/`im` carry real phase (Touchstone S-parameter); false for magnitude-only traces. */
  readonly hasComplexPhase: boolean;
  readonly scaleUsed: 'db' | 'linear';
  readonly sourceLabel: string;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
}

export type ExtractTraceResponseResult =
  | { readonly ok: true; readonly response: MeasuredTraceResponse }
  | { readonly ok: false; readonly error: string };

export interface ApplyTraceFilterOptions {
  /** Default `'auto'`: `'complex'` when the response has phase, else `'minimum-phase'`. */
  readonly phaseMode?: TracePhaseMode;
  /** Optional FIR length override (rounded up to a power of two, clamped to `[16, 16384]`). */
  readonly kernelLength?: number;
}

export interface ApplyTraceFilterResult {
  readonly output: Float64Array;
  readonly settlingSamples: number;
  readonly phaseUsed: 'complex' | 'minimum-phase' | 'zero-phase';
  readonly extrapolatedLow: boolean;
  readonly extrapolatedHigh: boolean;
  /** Why the output may be wrong: what was assumed about the delay, or what the FIR left out. */
  readonly warnings?: readonly string[];
}

export interface TraceFilterKernel {
  /** Real FIR taps. */
  readonly kernel: Float64Array;
  /** Index of the "time zero" tap; `y[n] = sum_k kernel[k] * x[n + delay - k]`. */
  readonly delay: number;
  readonly phaseUsed: 'complex' | 'minimum-phase' | 'zero-phase';
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DB_MIN = -240;
const DB_MAX = 120;
const LOG_FLOOR = 1e-12;
const DEFAULT_KERNEL_LENGTH = 1024;
const MIN_KERNEL_LENGTH = 16;
const MAX_KERNEL_LENGTH = 16_384;
/** The kernel is designed on a grid this many times longer than the final FIR, then truncated. */
const DESIGN_OVERSAMPLE = 4;
const TAIL_TAPER_FRACTION = 0.1;
const SETTLING_THRESHOLD = 0.01;
/** Largest share of the impulse response's energy the FIR may leave out. */
const MAX_LOST_ENERGY = 0.01;

/** Touchstone views that cannot be read as a (linear or dB) magnitude response. */
const NON_MAGNITUDE_VIEWS: ReadonlySet<string> = new Set([
  'phase', 'vswr', 'group delay', 'real', 'imag', 'return loss',
]);

// ---------------------------------------------------------------------------
// Trace -> response extraction
// ---------------------------------------------------------------------------

interface ComplexCell {
  readonly samples: readonly TouchstoneSample[];
  readonly row: number;
  readonly col: number;
}

/** Returns the complex S-matrix cell behind a raw Touchstone trace, when it is a usable transfer response. */
function complexCell(trace: Trace): ComplexCell | null {
  if (trace.kind !== 'raw') return null;
  const net = trace.touchstoneNetwork;
  const src = trace.networkSource;
  if (!net || !src) return null;
  if (net.parameterType !== 'S') return null;
  const { row, col } = src;
  if (row === undefined || col === undefined) return null;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return null;
  if (!(src.family === undefined || src.family === 'S' || src.family === 'MM')) return null;
  if (src.basis === 'mixed-mode' && !net.mixedModeOrder) return null;
  const anyCell = net.samples.some(s => s.sMatrix[row]?.[col] !== undefined);
  if (!anyCell) return null;
  return { samples: net.samples, row, col };
}

/** True when a trace is a frequency-domain transfer response usable as a CTLE. */
export function isFrequencyResponseTrace(trace: Trace): boolean {
  if (trace.domain !== 'frequency') return false;
  if (!Array.isArray(trace.data) || trace.data.length < 2) return false;
  if (trace.kind === 'raw' && trace.networkSource) {
    const src = trace.networkSource;
    const view = (src.view ?? '').trim().toLowerCase();
    const hasComplex = complexCell(trace) !== null;
    if (view && NON_MAGNITUDE_VIEWS.has(view) && !hasComplex) return false;
    if (src.metric && !hasComplex) return false;
  }
  return true;
}

interface RawPoint {
  readonly f: number;
  readonly re: number;
  readonly im: number;
}

function finishResponse(
  points: RawPoint[],
  hasComplexPhase: boolean,
  scaleUsed: 'db' | 'linear',
  sourceLabel: string,
): ExtractTraceResponseResult {
  // Stable sort ascending, then keep the last of identical frequencies.
  const sorted = points.slice().sort((a, b) => a.f - b.f);
  const kept: RawPoint[] = [];
  for (const p of sorted) {
    const prev = kept[kept.length - 1];
    if (prev && prev.f === p.f) kept[kept.length - 1] = p;
    else kept.push(p);
  }
  if (kept.length < 2) return { ok: false, error: 'Response trace needs at least 2 distinct frequencies' };
  const n = kept.length;
  const freqsHz = new Float64Array(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = kept[i];
    if (!p) continue;
    freqsHz[i] = p.f;
    re[i] = p.re;
    im[i] = p.im;
  }
  return {
    ok: true,
    response: {
      freqsHz, re, im, hasComplexPhase, scaleUsed, sourceLabel,
      minFreqHz: freqsHz[0] ?? 0,
      maxFreqHz: freqsHz[n - 1] ?? 0,
    },
  };
}

function labelOf(trace: Trace): string {
  const src = trace.kind === 'raw' ? trace.networkSource : undefined;
  return src?.parameterLabel || trace.dn || trace.name || trace.id;
}

/** Turn a frequency-domain trace into a measured complex (or magnitude-only) transfer response. */
export function extractTraceResponse(trace: Trace, scale: TraceResponseScale = 'auto'): ExtractTraceResponseResult {
  if (trace.domain !== 'frequency') return { ok: false, error: 'Response trace must be a frequency-domain trace' };
  const label = labelOf(trace);

  const cell = complexCell(trace);
  if (cell) {
    const points: RawPoint[] = [];
    for (const sample of cell.samples) {
      const c = sample.sMatrix[cell.row]?.[cell.col];
      if (!c) continue;
      if (!Number.isFinite(sample.freq) || sample.freq < 0) continue;
      if (!Number.isFinite(c.re) || !Number.isFinite(c.im)) continue;
      points.push({ f: sample.freq, re: c.re, im: c.im });
    }
    if (points.length < 2) return { ok: false, error: 'Response trace needs at least 2 valid frequency points' };
    return finishResponse(points, true, 'linear', label);
  }

  if (trace.kind === 'raw' && trace.networkSource) {
    const view = (trace.networkSource.view ?? '').trim().toLowerCase();
    if ((view && NON_MAGNITUDE_VIEWS.has(view)) || trace.networkSource.metric) {
      return { ok: false, error: `Trace view "${trace.networkSource.view ?? trace.networkSource.metric}" is not a magnitude response` };
    }
  }

  const detected: 'db' | 'linear' =
    (trace.units.y ?? '').toString().toLowerCase().includes('db') ||
    (trace.kind === 'raw' && trace.networkSource?.view === 'dB')
      ? 'db'
      : 'linear';
  const scaleUsed: 'db' | 'linear' = scale === 'auto' ? detected : scale;

  const valid: { f: number; amp: number }[] = [];
  for (const p of trace.data) {
    if (!Number.isFinite(p.freq) || p.freq < 0) continue;
    if (!Number.isFinite(p.amp)) continue;
    valid.push({ f: p.freq, amp: p.amp });
  }
  if (valid.length < 2) return { ok: false, error: 'Response trace needs at least 2 valid frequency points' };

  const points: RawPoint[] = [];
  if (scaleUsed === 'db') {
    for (const p of valid) {
      const dB = Math.min(DB_MAX, Math.max(DB_MIN, p.amp));
      const mag = 10 ** (dB / 20);
      if (!Number.isFinite(mag)) continue;
      points.push({ f: p.f, re: mag, im: 0 });
    }
  } else {
    if (!valid.some(p => p.amp > 0)) {
      return { ok: false, error: 'Linear response trace has no positive magnitude values' };
    }
    for (const p of valid) points.push({ f: p.f, re: Math.max(0, p.amp), im: 0 });
  }
  if (points.length < 2) return { ok: false, error: 'Response trace needs at least 2 valid frequency points' };
  return finishResponse(points, false, scaleUsed, label);
}

// ---------------------------------------------------------------------------
// Response evaluation
// ---------------------------------------------------------------------------

/** Evaluate the interpolated complex H(f). Clamps outside the measured range. */
export function evalMeasuredResponseComplex(
  resp: MeasuredTraceResponse,
  freqHz: number,
): { readonly re: number; readonly im: number } {
  const n = resp.freqsHz.length;
  if (n === 0) return { re: 0, im: 0 };
  const last = n - 1;
  const f0 = resp.freqsHz[0] ?? 0;
  const fN = resp.freqsHz[last] ?? 0;
  if (n === 1 || !(freqHz > f0)) return { re: resp.re[0] ?? 0, im: resp.im[0] ?? 0 };
  if (freqHz >= fN) return { re: resp.re[last] ?? 0, im: resp.im[last] ?? 0 };

  // Largest index lo with freqs[lo] <= freqHz (lo < last here).
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((resp.freqsHz[mid] ?? 0) <= freqHz) lo = mid;
    else hi = mid;
  }
  const fa = resp.freqsHz[lo] ?? 0;
  const fb = resp.freqsHz[hi] ?? fa;
  const span = fb - fa;
  const t = span > 0 ? (freqHz - fa) / span : 0;
  const ra = resp.re[lo] ?? 0, ia = resp.im[lo] ?? 0;
  const rb = resp.re[hi] ?? 0, ib = resp.im[hi] ?? 0;

  if (!resp.hasComplexPhase) {
    return { re: ra + t * (rb - ra), im: 0 };
  }
  const magA = Math.hypot(ra, ia);
  const magB = Math.hypot(rb, ib);
  const phaseA = Math.atan2(ia, ra);
  let delta = Math.atan2(ib, rb) - phaseA;
  if (delta > Math.PI) delta -= 2 * Math.PI;
  else if (delta < -Math.PI) delta += 2 * Math.PI;
  const mag = magA + t * (magB - magA);
  const phase = phaseA + t * delta;
  return { re: mag * Math.cos(phase), im: mag * Math.sin(phase) };
}

export function evalMeasuredResponseMagnitude(resp: MeasuredTraceResponse, freqHz: number): number {
  const c = evalMeasuredResponseComplex(resp, freqHz);
  return Math.hypot(c.re, c.im);
}

// ---------------------------------------------------------------------------
// Kernel design
// ---------------------------------------------------------------------------

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function chooseKernelLength(requested: number | undefined, inputLength: number): number {
  if (requested !== undefined && Number.isFinite(requested) && requested >= 1) {
    return Math.min(MAX_KERNEL_LENGTH, Math.max(MIN_KERNEL_LENGTH, nextPowerOfTwo(Math.round(requested))));
  }
  const cap = Math.max(64, nextPowerOfTwo(Math.max(1, inputLength)));
  return Math.min(DEFAULT_KERNEL_LENGTH, cap);
}

/** Inverse FFT via conjugation: IFFT(x) = conj(FFT(conj(x))) / N. */
function ifftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 0; i < n; i++) im[i] = -(im[i] ?? 0);
  fftInPlace(re, im);
  const inv = 1 / n;
  for (let i = 0; i < n; i++) {
    re[i] = (re[i] ?? 0) * inv;
    im[i] = -(im[i] ?? 0) * inv;
  }
}

/** Signed magnitude of a bin that must be real (DC and Nyquist of a real impulse response). */
function realBin(c: { readonly re: number; readonly im: number }): number {
  const mag = Math.hypot(c.re, c.im);
  return c.re < 0 ? -mag : mag;
}

function resolvePhase(requested: TracePhaseMode, resp: MeasuredTraceResponse): 'complex' | 'minimum-phase' | 'zero-phase' {
  if (requested === 'zero-phase') return 'zero-phase';
  if (requested === 'minimum-phase') return 'minimum-phase';
  // 'complex' needs real phase; a magnitude-only trace falls back to minimum-phase. 'auto' picks by data.
  return resp.hasComplexPhase ? 'complex' : 'minimum-phase';
}

function cyclicShiftToKernel(h: Float64Array, length: number, offset: number): Float64Array {
  const m = h.length;
  const kernel = new Float64Array(length);
  for (let j = 0; j < length; j++) {
    kernel[j] = h[(((j - offset) % m) + m) % m] ?? 0;
  }
  return kernel;
}

function applyTailTaper(kernel: Float64Array): void {
  const len = kernel.length;
  const tail = Math.max(1, Math.floor(len * TAIL_TAPER_FRACTION));
  const start = len - tail;
  for (let i = start; i < len; i++) {
    const w = 0.5 * (1 + Math.cos((Math.PI * (i - start)) / tail));
    kernel[i] = (kernel[i] ?? 0) * w;
  }
}

function applyHeadTaper(kernel: Float64Array, count: number): void {
  for (let i = 0; i < count; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / count));
    kernel[i] = (kernel[i] ?? 0) * w;
  }
}

/** Rescale so the kernel's DC gain equals the response's DC gain (undoes small gain drift from truncation). */
function normalizeDcGain(kernel: Float64Array, target: number): void {
  let sum = 0;
  for (let i = 0; i < kernel.length; i++) sum += kernel[i] ?? 0;
  if (!Number.isFinite(sum) || Math.abs(sum) < 1e-12 || Math.abs(target) < 1e-12) return;
  const ratio = target / sum;
  if (!(ratio > 0.25 && ratio < 4)) return;
  for (let i = 0; i < kernel.length; i++) kernel[i] = (kernel[i] ?? 0) * ratio;
}

/** Design the real FIR kernel for a measured response at a given sample rate. */
export function designTraceKernel(
  resp: MeasuredTraceResponse,
  sampleRateHz: number,
  phase: 'complex' | 'minimum-phase' | 'zero-phase',
  length: number,
): TraceFilterKernel {
  const L = length;
  const M = L * DESIGN_OVERSAMPLE;
  const half = M / 2;
  const binHz = sampleRateHz / M;
  const dcGain = realBin(evalMeasuredResponseComplex(resp, 0));

  const re = new Float64Array(M);
  const im = new Float64Array(M);
  let kernel: Float64Array;
  let delay = 0;

  if (phase === 'complex') {
    re[0] = dcGain;
    for (let k = 1; k < half; k++) {
      const c = evalMeasuredResponseComplex(resp, k * binHz);
      re[k] = c.re;
      im[k] = c.im;
      re[M - k] = c.re;
      im[M - k] = -c.im;
    }
    re[half] = realBin(evalMeasuredResponseComplex(resp, half * binHz));
    ifftInPlace(re, im);
    const pre = Math.max(4, L >> 3);
    kernel = cyclicShiftToKernel(re, L, pre);
    delay = pre;
    applyHeadTaper(kernel, pre);
    applyTailTaper(kernel);
  } else if (phase === 'zero-phase') {
    re[0] = Math.abs(dcGain);
    for (let k = 1; k <= half; k++) {
      const mag = evalMeasuredResponseMagnitude(resp, k * binHz);
      re[k] = mag;
      if (k < half) re[M - k] = mag;
    }
    ifftInPlace(re, im);
    delay = L >> 1;
    kernel = cyclicShiftToKernel(re, L, delay);
    // Periodic Hann is symmetric about index L/2, where the kernel is centred.
    for (let i = 0; i < L; i++) {
      kernel[i] = (kernel[i] ?? 0) * 0.5 * (1 - Math.cos((2 * Math.PI * i) / L));
    }
  } else {
    // Real-cepstrum minimum-phase reconstruction.
    for (let k = 0; k <= half; k++) {
      const mag = Math.max(LOG_FLOOR, evalMeasuredResponseMagnitude(resp, k * binHz));
      const lg = Math.log(mag);
      re[k] = lg;
      if (k > 0 && k < half) re[M - k] = lg;
    }
    ifftInPlace(re, im); // re = real cepstrum c[n]
    for (let n = 1; n < half; n++) re[n] = 2 * (re[n] ?? 0);
    for (let n = half + 1; n < M; n++) re[n] = 0;
    im.fill(0);
    fftInPlace(re, im); // log H_min
    for (let k = 0; k < M; k++) {
      const mag = Math.exp(re[k] ?? 0);
      const ph = im[k] ?? 0;
      re[k] = mag * Math.cos(ph);
      im[k] = mag * Math.sin(ph);
    }
    ifftInPlace(re, im);
    kernel = cyclicShiftToKernel(re, L, 0);
    applyTailTaper(kernel);
  }

  normalizeDcGain(kernel, phase === 'zero-phase' ? Math.abs(dcGain) : dcGain);
  return { kernel, delay, phaseUsed: phase };
}

/** Delay of the response in seconds: the magnitude-weighted median of its group delay. A step in
 * phase can only be read within half a turn, so delays beyond 1 / (2 × step) come out wrong. */
function bulkDelaySeconds(resp: MeasuredTraceResponse): number {
  const steps: { delay: number; weight: number }[] = [];
  let total = 0;
  for (let i = 1; i < resp.freqsHz.length; i++) {
    const re0 = resp.re[i - 1] ?? 0, im0 = resp.im[i - 1] ?? 0;
    const re1 = resp.re[i] ?? 0, im1 = resp.im[i] ?? 0;
    const step = (resp.freqsHz[i] ?? 0) - (resp.freqsHz[i - 1] ?? 0);
    const weight = (re0 * re0 + im0 * im0) * (re1 * re1 + im1 * im1);
    if (!(step > 0 && weight > 0)) continue;
    const turn = Math.atan2(im1 * re0 - re1 * im0, re1 * re0 + im1 * im0);
    steps.push({ delay: -turn / (2 * Math.PI * step), weight });
    total += weight;
  }
  steps.sort((a, b) => a.delay - b.delay);
  let sum = 0;
  for (const { delay, weight } of steps) {
    sum += weight;
    if (sum >= total / 2) return delay;
  }
  return 0;
}

/** The response with `seconds` of delay taken out. */
function advanceResponse(resp: MeasuredTraceResponse, seconds: number): MeasuredTraceResponse {
  // Rotate the measured points: between them the raw phase may turn too far to interpolate.
  const re = new Float64Array(resp.re.length);
  const im = new Float64Array(resp.im.length);
  for (let k = 0; k < re.length; k++) {
    const angle = 2 * Math.PI * (resp.freqsHz[k] ?? 0) * seconds;
    const a = resp.re[k] ?? 0, b = resp.im[k] ?? 0;
    re[k] = a * Math.cos(angle) - b * Math.sin(angle);
    im[k] = a * Math.sin(angle) + b * Math.cos(angle);
  }
  return { ...resp, re, im };
}

/** The usual spacing of the measured frequencies. */
function frequencyStep(resp: MeasuredTraceResponse): number {
  const steps = resp.freqsHz.slice(1).map((f, i) => f - (resp.freqsHz[i] ?? 0)).sort();
  return steps[steps.length >> 1] ?? 0;
}

const nanoseconds = (seconds: number) => `${formatScalarWithUnit(seconds * 1e9, '', { digits: 2 })} ns`;

/** Share of the impulse response's energy that falls outside the kernel's window. */
function lostEnergy(resp: MeasuredTraceResponse, sampleRateHz: number, length: number, pre: number): number {
  const bins = length * DESIGN_OVERSAMPLE;
  const re = new Float64Array(bins);
  const im = new Float64Array(bins);
  for (let k = 0; k <= bins / 2; k++) {
    const c = evalMeasuredResponseComplex(resp, k * sampleRateHz / bins);
    re[k] = c.re;
    if (k === 0 || k === bins / 2) continue;
    im[k] = c.im;
    re[bins - k] = c.re;
    im[bins - k] = -c.im;
  }
  ifftInPlace(re, im);
  const end = length - pre - Math.floor(length * TAIL_TAPER_FRACTION / 2);
  let all = 0;
  let outside = 0;
  for (let n = 0; n < bins; n++) {
    const energy = (re[n] ?? 0) ** 2;
    all += energy;
    if (n >= end && n < bins - pre) outside += energy;
  }
  return all > 0 ? outside / all : 0;
}

// ---------------------------------------------------------------------------
// Overlap-save convolution
// ---------------------------------------------------------------------------

/**
 * `y[n] = sum_k h[k] * x[n + delay - k]` using overlap-save FFT blocks.
 * The signal is extended with `x[0]` before the start and `x[last]` after the end
 * so a DC level produces no edge transient.
 */
function convolveOverlapSave(x: Float64Array, h: Float64Array, delay: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  const L = h.length;
  const B = nextPowerOfTwo(DESIGN_OVERSAMPLE * L);
  const step = B - (L - 1);

  const hRe = new Float64Array(B);
  const hIm = new Float64Array(B);
  hRe.set(h);
  fftInPlace(hRe, hIm);

  const bRe = new Float64Array(B);
  const bIm = new Float64Array(B);
  const first = x[0] ?? 0;
  const lastValue = x[n - 1] ?? 0;
  const end = delay + n;

  for (let s = delay; s < end; s += step) {
    const base = s - (L - 1);
    for (let j = 0; j < B; j++) {
      const idx = base + j;
      bRe[j] = idx < 0 ? first : idx >= n ? lastValue : (x[idx] ?? 0);
      bIm[j] = 0;
    }
    fftInPlace(bRe, bIm);
    for (let j = 0; j < B; j++) {
      const ar = bRe[j] ?? 0, ai = bIm[j] ?? 0;
      const br = hRe[j] ?? 0, bi = hIm[j] ?? 0;
      bRe[j] = ar * br - ai * bi;
      bIm[j] = ar * bi + ai * br;
    }
    ifftInPlace(bRe, bIm);
    const count = Math.min(step, end - s);
    for (let t = 0; t < count; t++) out[s - delay + t] = bRe[L - 1 + t] ?? 0;
  }
  return out;
}

function measureKernelSettling(kernel: Float64Array, delay: number): number {
  let peak = 0;
  for (let i = 0; i < kernel.length; i++) {
    const a = Math.abs(kernel[i] ?? 0);
    if (a > peak) peak = a;
  }
  if (!(peak > 0)) return 0;
  const threshold = SETTLING_THRESHOLD * peak;
  let lastAbove = 0;
  for (let i = 0; i < kernel.length; i++) {
    if (Math.abs(kernel[i] ?? 0) >= threshold) lastAbove = i;
  }
  return Math.max(1, lastAbove + 1 - delay);
}

// ---------------------------------------------------------------------------
// Public filter
// ---------------------------------------------------------------------------

/** Filter a uniformly sampled signal with a measured frequency-response trace. */
export function applyTraceCtle(
  input: Float64Array,
  sampleRateHz: number,
  resp: MeasuredTraceResponse,
  options: ApplyTraceFilterOptions = {},
): ApplyTraceFilterResult {
  const phaseUsed = resolvePhase(options.phaseMode ?? 'auto', resp);
  const extrapolatedLow = resp.minFreqHz > 0;
  const extrapolatedHigh = Number.isFinite(sampleRateHz) && resp.maxFreqHz < sampleRateHz / 2;

  // Hold the last finite value over NaN/Infinity so one bad sample cannot poison a whole FFT block.
  const clean = new Float64Array(input.length);
  let held = 0;
  for (let i = 0; i < input.length; i++) {
    const v = input[i] ?? 0;
    if (Number.isFinite(v)) held = v;
    clean[i] = held;
  }

  if (input.length === 0 || !Number.isFinite(sampleRateHz) || sampleRateHz <= 0 || resp.freqsHz.length === 0) {
    return { output: clean, settlingSamples: 0, phaseUsed, extrapolatedLow, extrapolatedHigh };
  }

  let length = chooseKernelLength(options.kernelLength, input.length);
  // Only measured phase carries a delay. One too long for the FIR is taken out before the design
  // and put back as a shift of the output, so the taps cover just the shape of the response.
  let shaped = resp;
  let shift = 0;
  const warnings: string[] = [];
  if (phaseUsed === 'complex') {
    const step = frequencyStep(resp);
    // Phase steps can only be read within half a turn: delays 1 / step apart look the same.
    const limit = 1 / (2 * step);
    let seconds = bulkDelaySeconds(resp);
    const negative = Math.round(seconds * sampleRateHz) < -Math.max(4, length >> 3);
    const passive = resp.re.every((value, i) => Math.hypot(value, resp.im[i] ?? 0) <= 1.05);
    const stepText = `The ${formatScalarWithUnit(step / 1e6, '', { digits: 2 })} MHz frequency step only tells delays up to ${nanoseconds(limit)} apart`;
    if (negative && passive && step > 0) {
      seconds += 1 / step;
      warnings.push(`${stepText}. The phase reads as a negative delay, so ${nanoseconds(seconds)} was assumed. Check it, or use a finer step.`);
    } else if (limit < input.length / sampleRateHz) {
      warnings.push(`${stepText}. The delay was read as ${nanoseconds(seconds)}; a longer path would read wrong.`);
    }
    const samples = Math.round(seconds * sampleRateHz);
    if (samples < -Math.max(4, length >> 3) || samples > length >> 2) {
      shift = samples;
      shaped = advanceResponse(resp, samples / sampleRateHz);
    }
    let lost = lostEnergy(shaped, sampleRateHz, length, Math.max(4, length >> 3));
    while (lost > MAX_LOST_ENERGY && options.kernelLength === undefined && length < MAX_KERNEL_LENGTH) {
      length *= 2;
      lost = lostEnergy(shaped, sampleRateHz, length, Math.max(4, length >> 3));
    }
    if (lost > MAX_LOST_ENERGY) {
      warnings.push(`The response rings for longer than the filter holds: about ${Math.ceil(100 * lost)} % of it is left out. Minimum phase may fit better.`);
    }
  }
  const design = designTraceKernel(shaped, sampleRateHz, phaseUsed, length);
  const delay = design.delay - shift;
  const output = convolveOverlapSave(clean, design.kernel, delay);
  // Dropping the settling of so long a delay would leave next to nothing to show.
  const longDelay = shift >= input.length / 2;
  if (longDelay) {
    warnings.push(`The delay of ${nanoseconds(shift / sampleRateHz)} is over half the capture: the output up to there is filter settling, not signal.`);
  }
  return {
    output,
    settlingSamples: longDelay ? 0 : measureKernelSettling(design.kernel, delay),
    phaseUsed,
    extrapolatedLow,
    extrapolatedHigh,
    ...(warnings.length ? { warnings } : {}),
  };
}
