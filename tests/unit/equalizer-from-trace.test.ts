import { describe, expect, it } from 'vitest';
import {
  applyTraceCtle,
  designTraceKernel,
  evalMeasuredResponseComplex,
  evalMeasuredResponseMagnitude,
  extractTraceResponse,
  isFrequencyResponseTrace,
  TRACE_PHASE_MODES,
  TRACE_RESPONSE_SCALES,
} from '../../src/domain/analysis/equalizer/from-trace';
import type { MeasuredTraceResponse } from '../../src/domain/analysis/equalizer/from-trace';
import { evalCtleComplex } from '../../src/domain/analysis/equalizer/ctle';
import { getCtlePreset } from '../../src/domain/analysis/equalizer/presets';
import { zeroPolesToTransferFunction } from '../../src/domain/analysis/equalizer/ctle';
import type { NetworkSource, TouchstoneNetwork } from '../../src/types/touchstone';
import type { DataPoint, RawTrace, Trace } from '../../src/types/trace';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeTrace(overrides: Partial<RawTrace> & { data: readonly DataPoint[] }): RawTrace {
  return {
    id: 'trace-1',
    kind: 'raw',
    sourceTraceIds: ['trace-1'],
    operationType: null,
    parameters: null,
    units: { x: 'Hz', y: 'dB' },
    paneId: null,
    name: 'T1_1',
    mode: 'Write',
    detector: 'RMS',
    family: 'network',
    domain: 'frequency',
    file: 'channel.csv',
    dn: 'Channel',
    ...overrides,
  };
}

const usbLong = (() => {
  const preset = getCtlePreset('usb-gen1-long');
  if (!preset) throw new Error('missing preset');
  return zeroPolesToTransferFunction(preset.spec, 0);
})();

function ctleLinearSamples(maxHz: number, stepHz: number): { f: number; re: number; im: number }[] {
  const out: { f: number; re: number; im: number }[] = [];
  for (let f = 0; f <= maxHz + 1; f += stepHz) {
    const c = evalCtleComplex(usbLong, f);
    out.push({ f, re: c.re, im: c.im });
  }
  return out;
}

function makeNetwork(samples: readonly { f: number; re: number; im: number }[]): TouchstoneNetwork {
  return {
    parameterType: 'S',
    portCount: 2,
    referenceOhms: [50, 50],
    freqUnit: 'Hz',
    dataFormat: 'RI',
    comments: [],
    matrixFormat: 'full',
    version: 1,
    samples: samples.map(s => ({
      freq: s.f,
      sMatrix: [
        [{ re: 0, im: 0 }, { re: 0, im: 0 }],
        [{ re: s.re, im: s.im }, { re: 0, im: 0 }],
      ],
    })),
  };
}

function makeS21Trace(
  samples: readonly { f: number; re: number; im: number }[],
  source: Partial<NetworkSource> = {},
): RawTrace {
  return makeTrace({
    data: samples.map(s => ({ freq: s.f, amp: 20 * Math.log10(Math.hypot(s.re, s.im) || 1e-12) })),
    touchstoneNetwork: makeNetwork(samples),
    networkSource: { family: 'S', basis: 'single-ended', parameterLabel: 'S21', view: 'dB', row: 1, col: 0, ...source },
  });
}

function measuredFrom(samples: readonly { f: number; re: number; im: number }[], complex: boolean): MeasuredTraceResponse {
  const trace = complex
    ? makeS21Trace(samples)
    : makeTrace({ data: samples.map(s => ({ freq: s.f, amp: 20 * Math.log10(Math.hypot(s.re, s.im)) })) });
  const res = extractTraceResponse(trace);
  if (!res.ok) throw new Error(res.error);
  return res.response;
}

const FS = 40e9;
const SINE_COUNT = 12_000;
const WINDOW = 8000; // 5 MHz bins -> 500 MHz / 2.5 GHz / 5 GHz are all integer cycles over the window

/** Complex gain of `y` relative to a unit sine at `freqHz` (steady-state window [2000, 10000)). */
function measureGain(y: Float64Array, freqHz: number): { re: number; im: number; mag: number } {
  const w = 2 * Math.PI * freqHz / FS;
  let s = 0, c = 0;
  for (let i = 2000; i < 2000 + WINDOW; i++) {
    s += (y[i] ?? 0) * Math.sin(w * i);
    c += (y[i] ?? 0) * Math.cos(w * i);
  }
  const re = (2 / WINDOW) * s;
  const im = (2 / WINDOW) * c;
  return { re, im, mag: Math.hypot(re, im) };
}

function sine(freqHz: number, n = SINE_COUNT): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * freqHz * i / FS);
  return x;
}

const dB = (x: number) => 20 * Math.log10(x);

// ---------------------------------------------------------------------------
// isFrequencyResponseTrace
// ---------------------------------------------------------------------------

describe('isFrequencyResponseTrace', () => {
  const csv = makeTrace({ data: [{ freq: 1e6, amp: -1 }, { freq: 2e6, amp: -2 }] });

  it('exposes the option lists', () => {
    expect(TRACE_RESPONSE_SCALES).toEqual(['auto', 'db', 'linear']);
    expect(TRACE_PHASE_MODES).toEqual(['auto', 'complex', 'minimum-phase', 'zero-phase']);
  });

  it('accepts frequency CSV and S21 Touchstone traces', () => {
    expect(isFrequencyResponseTrace(csv)).toBe(true);
    expect(isFrequencyResponseTrace(makeS21Trace(ctleLinearSamples(1e9, 1e8)))).toBe(true);
  });

  it('rejects time traces and traces with fewer than 2 points', () => {
    expect(isFrequencyResponseTrace(makeTrace({ domain: 'time', data: csv.data }))).toBe(false);
    expect(isFrequencyResponseTrace(makeTrace({ data: [{ freq: 1, amp: 1 }] }))).toBe(false);
    expect(isFrequencyResponseTrace(makeTrace({ data: [] }))).toBe(false);
  });

  it('rejects non-magnitude Touchstone views without a complex matrix', () => {
    for (const view of ['Phase', 'VSWR', 'Group delay', 'Real', 'Imag', 'Return loss']) {
      const t = makeTrace({
        data: csv.data,
        networkSource: { family: 'S', parameterLabel: 'S21', view, row: 1, col: 0 },
      });
      expect(isFrequencyResponseTrace(t), view).toBe(false);
    }
    expect(isFrequencyResponseTrace(makeTrace({
      data: csv.data,
      networkSource: { family: 'S', view: 'dB', row: 1, col: 0 },
    }))).toBe(true);
  });

  it('accepts Phase/Real views when the full complex matrix with valid row/col is available', () => {
    const t = makeS21Trace(ctleLinearSamples(1e9, 1e8), { view: 'Phase' });
    expect(isFrequencyResponseTrace(t)).toBe(true);
    const bad = makeS21Trace(ctleLinearSamples(1e9, 1e8), { view: 'Phase', row: 7 });
    expect(isFrequencyResponseTrace(bad)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// extractTraceResponse
// ---------------------------------------------------------------------------

describe('extractTraceResponse', () => {
  it('extracts complex S21 from a Touchstone network', () => {
    const samples = ctleLinearSamples(2e9, 1e8);
    const res = extractTraceResponse(makeS21Trace(samples));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = res.response;
    expect(r.hasComplexPhase).toBe(true);
    expect(r.scaleUsed).toBe('linear');
    expect(r.sourceLabel).toBe('S21');
    expect(r.freqsHz.length).toBe(samples.length);
    expect(r.minFreqHz).toBe(0);
    expect(r.maxFreqHz).toBeCloseTo(2e9, 0);
    const k = 10;
    expect(r.re[k]).toBeCloseTo(samples[k]?.re ?? NaN, 12);
    expect(r.im[k]).toBeCloseTo(samples[k]?.im ?? NaN, 12);
    expect(Math.abs(r.im[k] ?? 0)).toBeGreaterThan(0);
  });

  it('sorts, deduplicates and drops bad Touchstone samples', () => {
    const net = makeNetwork([
      { f: 3e9, re: 0.3, im: 0 },
      { f: 1e9, re: 0.9, im: 0 },
      { f: 1e9, re: 0.8, im: 0.1 }, // duplicate: last wins
      { f: -5, re: 1, im: 0 },
      { f: Number.NaN, re: 1, im: 0 },
      { f: 2e9, re: Number.NaN, im: 0 },
      { f: 2.5e9, re: 0.5, im: 0 },
    ]);
    const res = extractTraceResponse(makeTrace({
      data: [{ freq: 1, amp: 0 }, { freq: 2, amp: 0 }],
      touchstoneNetwork: net,
      networkSource: { family: 'S', parameterLabel: 'S21', row: 1, col: 0 },
    }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Array.from(res.response.freqsHz)).toEqual([1e9, 2.5e9, 3e9]);
    expect(res.response.re[0]).toBeCloseTo(0.8, 12);
    expect(res.response.im[0]).toBeCloseTo(0.1, 12);
  });

  it('falls back to the scalar path for mixed-mode cells without a mixed-mode order, and for bad row/col', () => {
    const samples = ctleLinearSamples(1e9, 1e8);
    const mm = extractTraceResponse(makeS21Trace(samples, { basis: 'mixed-mode' }));
    expect(mm.ok && mm.response.hasComplexPhase).toBe(false);
    const bad = extractTraceResponse(makeS21Trace(samples, { col: 5 }));
    expect(bad.ok && bad.response.hasComplexPhase).toBe(false);
  });

  it('reads a CSV dB response (auto scale from units)', () => {
    const res = extractTraceResponse(makeTrace({
      data: [{ freq: 0, amp: 0 }, { freq: 1e9, amp: -6.0206 }, { freq: 2e9, amp: -20 }],
    }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.response.scaleUsed).toBe('db');
    expect(res.response.hasComplexPhase).toBe(false);
    expect(res.response.re[1]).toBeCloseTo(0.5, 4);
    expect(res.response.re[2]).toBeCloseTo(0.1, 6);
    expect(Array.from(res.response.im)).toEqual([0, 0, 0]);
  });

  it('detects dB from the Touchstone view and honours an explicit scale override', () => {
    const data = [{ freq: 1e9, amp: -20 }, { freq: 2e9, amp: -20 }];
    const view = extractTraceResponse(makeTrace({
      units: { x: 'Hz', y: null }, data, networkSource: { view: 'dB' },
    }));
    expect(view.ok && view.response.scaleUsed).toBe('db');
    const forcedLinear = extractTraceResponse(makeTrace({ data: [{ freq: 1e9, amp: 2 }, { freq: 2e9, amp: 3 }] }), 'linear');
    expect(forcedLinear.ok && forcedLinear.response.scaleUsed).toBe('linear');
    expect(forcedLinear.ok && forcedLinear.response.re[1]).toBe(3);
    const forcedDb = extractTraceResponse(makeTrace({ units: { x: 'Hz', y: 'V' }, data }), 'db');
    expect(forcedDb.ok && forcedDb.response.re[0]).toBeCloseTo(0.1, 9);
  });

  it('clamps extreme dB values', () => {
    const res = extractTraceResponse(makeTrace({
      data: [{ freq: 1, amp: -1e6 }, { freq: 2, amp: 1e6 }],
    }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.response.re[0]).toBeCloseTo(1e-12, 14);
    expect(res.response.re[1]).toBeCloseTo(1e6, 0);
  });

  it('reads a CSV linear response', () => {
    const res = extractTraceResponse(makeTrace({
      units: { x: 'Hz', y: 'U' },
      data: [{ freq: 1e6, amp: 1 }, { freq: 2e6, amp: 0.5 }, { freq: 3e6, amp: -0.1 }],
    }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.response.scaleUsed).toBe('linear');
    expect(Array.from(res.response.re)).toEqual([1, 0.5, 0]);
  });

  it('sorts unsorted data and removes duplicate frequencies', () => {
    const res = extractTraceResponse(makeTrace({
      units: { x: 'Hz', y: 'U' },
      data: [
        { freq: 3e6, amp: 0.3 },
        { freq: 1e6, amp: 1 },
        { freq: 2e6, amp: 0.5 },
        { freq: 2e6, amp: 0.6 },
        { freq: -1, amp: 9 },
        { freq: 4e6, amp: Number.NaN },
        { freq: Number.POSITIVE_INFINITY, amp: 1 },
      ],
    }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Array.from(res.response.freqsHz)).toEqual([1e6, 2e6, 3e6]);
    expect(Array.from(res.response.re)).toEqual([1, 0.6, 0.3]);
    expect(res.response.minFreqHz).toBe(1e6);
    expect(res.response.maxFreqHz).toBe(3e6);
  });

  it('rejects invalid inputs cleanly', () => {
    const lin = { units: { x: 'Hz', y: 'U' } } as const;
    const fail = (t: Trace) => {
      const r = extractTraceResponse(t);
      expect(r.ok).toBe(false);
      return r.ok ? '' : r.error;
    };
    expect(fail(makeTrace({ domain: 'time', data: [{ freq: 0, amp: 1 }, { freq: 1, amp: 1 }] }))).toMatch(/frequency/i);
    expect(fail(makeTrace({ ...lin, data: [] }))).toMatch(/2/);
    expect(fail(makeTrace({ ...lin, data: [{ freq: 1, amp: 1 }] }))).toMatch(/2/);
    expect(fail(makeTrace({ ...lin, data: [{ freq: 1, amp: 1 }, { freq: 1, amp: 2 }] }))).toMatch(/distinct/);
    expect(fail(makeTrace({ ...lin, data: [{ freq: -1, amp: 1 }, { freq: -2, amp: 1 }] }))).toMatch(/2/);
    expect(fail(makeTrace({ ...lin, data: [{ freq: Number.NaN, amp: 1 }, { freq: 1, amp: Number.NaN }] }))).toMatch(/2/);
    expect(fail(makeTrace({ ...lin, data: [{ freq: 1, amp: -1 }, { freq: 2, amp: -2 }] }))).toMatch(/positive/);
    expect(fail(makeTrace({
      data: [{ freq: 1, amp: 0 }, { freq: 2, amp: 0 }],
      networkSource: { view: 'Phase', row: 1, col: 0 },
    }))).toMatch(/magnitude/);
  });
});

// ---------------------------------------------------------------------------
// evalMeasuredResponse*
// ---------------------------------------------------------------------------

describe('evalMeasuredResponse', () => {
  const mag: MeasuredTraceResponse = {
    freqsHz: Float64Array.of(1e9, 2e9, 4e9),
    re: Float64Array.of(1, 0.5, 0.25),
    im: new Float64Array(3),
    hasComplexPhase: false,
    scaleUsed: 'linear',
    sourceLabel: 'mag',
    minFreqHz: 1e9,
    maxFreqHz: 4e9,
  };

  it('clamps outside the measured range and interpolates linearly inside', () => {
    expect(evalMeasuredResponseMagnitude(mag, 0)).toBe(1);
    expect(evalMeasuredResponseMagnitude(mag, 1e9)).toBe(1);
    expect(evalMeasuredResponseMagnitude(mag, 1.5e9)).toBeCloseTo(0.75, 12);
    expect(evalMeasuredResponseMagnitude(mag, 3e9)).toBeCloseTo(0.375, 12);
    expect(evalMeasuredResponseMagnitude(mag, 4e9)).toBe(0.25);
    expect(evalMeasuredResponseMagnitude(mag, 9e9)).toBe(0.25);
    expect(evalMeasuredResponseComplex(mag, 1.5e9).im).toBe(0);
  });

  it('interpolates complex responses by magnitude and shortest-angle phase (no cancellation dip)', () => {
    const a = Math.PI * 0.9;
    const b = -Math.PI * 0.9; // 0.2*pi apart through +-pi, not 1.8*pi
    const r: MeasuredTraceResponse = {
      freqsHz: Float64Array.of(1, 2),
      re: Float64Array.of(Math.cos(a), Math.cos(b)),
      im: Float64Array.of(Math.sin(a), Math.sin(b)),
      hasComplexPhase: true,
      scaleUsed: 'linear',
      sourceLabel: 'c',
      minFreqHz: 1,
      maxFreqHz: 2,
    };
    const mid = evalMeasuredResponseComplex(r, 1.5);
    expect(Math.hypot(mid.re, mid.im)).toBeCloseTo(1, 12);
    expect(mid.re).toBeCloseTo(-1, 12);
    const at = evalMeasuredResponseComplex(r, 1);
    expect(at.re).toBeCloseTo(Math.cos(a), 12);
    expect(at.im).toBeCloseTo(Math.sin(a), 12);
  });

  it('is exact at grid points and accurate between them for an analytic CTLE', () => {
    const resp = measuredFrom(ctleLinearSamples(20e9, 20e6), true);
    for (const f of [1e9, 2.5e9, 5e9, 7.77e9]) {
      const want = evalCtleComplex(usbLong, f);
      const got = evalMeasuredResponseComplex(resp, f);
      expect(got.re).toBeCloseTo(want.re, 3);
      expect(got.im).toBeCloseTo(want.im, 3);
    }
  });
});

// ---------------------------------------------------------------------------
// applyTraceCtle
// ---------------------------------------------------------------------------

describe('applyTraceCtle', () => {
  const samples = ctleLinearSamples(20e9, 20e6);
  const complexResp = measuredFrom(samples, true);
  const dbResp = measuredFrom(samples, false);
  const freqs = [500e6, 2.5e9, 5e9];

  it('applies the analytic USB 3.2 Gen 1 CTLE gain to sines (complex S21, magnitude and phase)', () => {
    for (const f of freqs) {
      const out = applyTraceCtle(sine(f), FS, complexResp);
      expect(out.phaseUsed).toBe('complex');
      const g = measureGain(out.output, f);
      const want = evalCtleComplex(usbLong, f);
      const wantMag = Math.hypot(want.re, want.im);
      expect(Math.abs(dB(g.mag / wantMag)), `${f} Hz`).toBeLessThan(0.25);
      expect(g.re).toBeCloseTo(want.re, 1);
      expect(g.im).toBeCloseTo(want.im, 1);
    }
  });

  it('applies the dB-only magnitude response with minimum phase', () => {
    for (const f of freqs) {
      const out = applyTraceCtle(sine(f), FS, dbResp);
      expect(out.phaseUsed).toBe('minimum-phase');
      const g = measureGain(out.output, f);
      const want = evalCtleComplex(usbLong, f);
      expect(Math.abs(dB(g.mag / Math.hypot(want.re, want.im))), `${f} Hz`).toBeLessThan(0.25);
    }
  });

  it('minimum-phase, complex and zero-phase all preserve the magnitude response', () => {
    for (const mode of ['complex', 'minimum-phase', 'zero-phase'] as const) {
      for (const f of freqs) {
        const out = applyTraceCtle(sine(f), FS, complexResp, { phaseMode: mode });
        expect(out.phaseUsed).toBe(mode);
        const g = measureGain(out.output, f);
        const want = evalCtleComplex(usbLong, f);
        expect(Math.abs(dB(g.mag / Math.hypot(want.re, want.im))), `${mode} @ ${f}`).toBeLessThan(0.5);
      }
    }
  });

  it('zero-phase output is aligned in time with the input (no phase shift)', () => {
    const f = 2.5e9;
    const out = applyTraceCtle(sine(f), FS, dbResp, { phaseMode: 'zero-phase' });
    const g = measureGain(out.output, f);
    expect(Math.abs(g.im)).toBeLessThan(0.02 * g.mag);
    expect(g.re).toBeGreaterThan(0);
  });

  it('minimum-phase kernel is causal and matches the magnitude response from a DFT of the taps', () => {
    const { kernel, delay, phaseUsed } = designTraceKernel(dbResp, FS, 'minimum-phase', 1024);
    expect(phaseUsed).toBe('minimum-phase');
    expect(delay).toBe(0);
    expect(kernel.length).toBe(1024);
    for (const f of freqs) {
      let re = 0, im = 0;
      for (let n = 0; n < kernel.length; n++) {
        const a = -2 * Math.PI * f * n / FS;
        re += (kernel[n] ?? 0) * Math.cos(a);
        im += (kernel[n] ?? 0) * Math.sin(a);
      }
      const want = evalCtleComplex(usbLong, f);
      expect(Math.abs(dB(Math.hypot(re, im) / Math.hypot(want.re, want.im)))).toBeLessThan(0.25);
    }
  });

  it('a flat 0 dB trace is the identity', () => {
    const flat = extractTraceResponse(makeTrace({
      data: [{ freq: 0, amp: 0 }, { freq: 10e9, amp: 0 }, { freq: 20e9, amp: 0 }],
    }));
    expect(flat.ok).toBe(true);
    if (!flat.ok) return;
    for (const mode of ['auto', 'minimum-phase', 'zero-phase'] as const) {
      const x = sine(2.5e9);
      const out = applyTraceCtle(x, FS, flat.response, { phaseMode: mode });
      let maxErr = 0;
      for (let i = 1000; i < SINE_COUNT - 1000; i++) maxErr = Math.max(maxErr, Math.abs((out.output[i] ?? 0) - (x[i] ?? 0)));
      expect(maxErr, mode).toBeLessThan(0.01);
    }
  });

  it('a flat linear complex response with gain 2 doubles a DC level with no start-up transient', () => {
    const flat = measuredFrom(
      [{ f: 0, re: 2, im: 0 }, { f: 10e9, re: 2, im: 0 }, { f: 20e9, re: 2, im: 0 }],
      true,
    );
    const x = new Float64Array(3000).fill(0.7);
    const out = applyTraceCtle(x, FS, flat);
    for (let i = 0; i < x.length; i++) expect(out.output[i]).toBeCloseTo(1.4, 6);
  });

  it('preserves DC gain and does not start with a step transient for a low-pass-ish CTLE', () => {
    const x = new Float64Array(4000).fill(1);
    const out = applyTraceCtle(x, FS, complexResp);
    const dc = evalMeasuredResponseMagnitude(complexResp, 0);
    expect(dc).toBeCloseTo(0.667, 2);
    for (const i of [0, 1, 50, 1999, 3999]) expect(out.output[i]).toBeCloseTo(dc, 3);
  });

  it('keeps overlap-save seamless across many blocks on a long trace', () => {
    const n = 20_000;
    const f = 2.5e9;
    const x = sine(f, n);
    const out = applyTraceCtle(x, FS, complexResp);
    expect(out.output.length).toBe(n);
    const want = evalCtleComplex(usbLong, f);
    const wantMag = Math.hypot(want.re, want.im);
    // Every 1000-sample slice in the steady-state region has the same amplitude (no block seams).
    for (let start = 1500; start + 1000 <= n - 1500; start += 1000) {
      let s = 0, c = 0;
      const w = 2 * Math.PI * f / FS;
      for (let i = start; i < start + 1000; i++) {
        s += (out.output[i] ?? 0) * Math.sin(w * i);
        c += (out.output[i] ?? 0) * Math.cos(w * i);
      }
      const mag = Math.hypot(s, c) * 2 / 1000;
      expect(Math.abs(dB(mag / wantMag)), `slice ${start}`).toBeLessThan(0.25);
    }
  });

  it('matches direct convolution with the designed kernel (explicit kernel length)', () => {
    const n = 700;
    const x = new Float64Array(n);
    let seed = 12345;
    for (let i = 0; i < n; i++) {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      x[i] = seed / 4294967296 - 0.5;
    }
    const L = 64;
    const out = applyTraceCtle(x, FS, dbResp, { phaseMode: 'minimum-phase', kernelLength: L });
    const { kernel } = designTraceKernel(dbResp, FS, 'minimum-phase', L);
    for (const i of [0, 10, 63, 64, 300, 699]) {
      let acc = 0;
      for (let k = 0; k < L; k++) acc += (kernel[k] ?? 0) * (x[Math.max(0, i - k)] ?? 0);
      expect(out.output[i]).toBeCloseTo(acc, 9);
    }
  });

  it('processes a 500k-sample trace quickly', () => {
    const n = 500_000;
    const x = sine(2.5e9, n);
    const t0 = performance.now();
    const out = applyTraceCtle(x, FS, dbResp);
    const ms = performance.now() - t0;
    expect(out.output.length).toBe(n);
    expect(Number.isFinite(out.output[n - 1])).toBe(true);
    expect(ms).toBeLessThan(5000);
  });

  it('reports settling samples and extrapolation flags', () => {
    const out = applyTraceCtle(sine(1e9, 4000), FS, complexResp);
    expect(out.settlingSamples).toBeGreaterThan(0);
    expect(out.settlingSamples).toBeLessThan(1024);
    expect(out.extrapolatedLow).toBe(false); // starts at 0 Hz
    expect(out.extrapolatedHigh).toBe(false); // reaches 20 GHz = fs/2

    const narrow = extractTraceResponse(makeTrace({
      data: [{ freq: 1e9, amp: 0 }, { freq: 5e9, amp: -3 }],
    }));
    expect(narrow.ok).toBe(true);
    if (!narrow.ok) return;
    const o2 = applyTraceCtle(sine(1e9, 4000), FS, narrow.response);
    expect(o2.extrapolatedLow).toBe(true);
    expect(o2.extrapolatedHigh).toBe(true);
    const zp = applyTraceCtle(sine(1e9, 4000), FS, narrow.response, { phaseMode: 'zero-phase' });
    expect(zp.settlingSamples).toBeGreaterThan(0);
    expect(zp.settlingSamples).toBeLessThanOrEqual(512);
  });

  it('falls back to minimum phase when complex is requested for a magnitude-only trace', () => {
    const out = applyTraceCtle(sine(1e9, 2000), FS, dbResp, { phaseMode: 'complex' });
    expect(out.phaseUsed).toBe('minimum-phase');
  });

  it('handles short, empty and degenerate inputs without throwing', () => {
    const short = applyTraceCtle(Float64Array.of(1, 1, 1), FS, complexResp);
    expect(short.output.length).toBe(3);
    for (const v of short.output) expect(Number.isFinite(v)).toBe(true);

    const empty = applyTraceCtle(new Float64Array(0), FS, complexResp);
    expect(empty.output.length).toBe(0);

    const badRate = applyTraceCtle(Float64Array.of(1, 2, 3), 0, complexResp);
    expect(Array.from(badRate.output)).toEqual([1, 2, 3]);
    expect(badRate.settlingSamples).toBe(0);

    const withNaN = applyTraceCtle(Float64Array.of(1, Number.NaN, 1, 1, Number.POSITIVE_INFINITY, 1), FS, complexResp);
    for (const v of withNaN.output) expect(Number.isFinite(v)).toBe(true);
  });

  it('honours a kernel length override (rounded to a power of two)', () => {
    const k = designTraceKernel(dbResp, FS, 'zero-phase', 256);
    expect(k.kernel.length).toBe(256);
    expect(k.delay).toBe(128);
    // Symmetric about the centre tap.
    for (let i = 1; i < 128; i++) expect(k.kernel[128 + i]).toBeCloseTo(k.kernel[128 - i] ?? NaN, 10);
    const out = applyTraceCtle(sine(1e9, 3000), FS, dbResp, { kernelLength: 200 });
    expect(out.output.length).toBe(3000);
  });
});
