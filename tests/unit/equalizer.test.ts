import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import {
  CTLE_PRESETS,
  applyCtleBiquads,
  applyFfe,
  computeEqualizer,
  ctleToBiquads,
  defaultFfeWeights,
  evalCtleMagnitude,
  evalFfeMagnitude,
  ffeShortcutWeights,
  getCtlePreset,
  optimizeEqualizer,
  parseRootList,
  pzListToTransferFunction,
  serializeFfeWeights,
  solvePeakingToZeroPoles,
  zeroPolesToTransferFunction,
} from '../../src/domain/analysis/equalizer';
import type { EqualizerParams } from '../../src/domain/analysis/equalizer';
import type { DataPoint } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

function baseParams(overrides: Partial<EqualizerParams> = {}): EqualizerParams {
  return {
    bitRateMode: 'manual',
    bitRateGbps: 10,
    ctleEnabled: true,
    ctleForm: 'peaking',
    ctlePeakingDb: 6,
    ctlePeakFreqHz: 0,
    ctleSecondPoleHz: 0,
    ctleDcGainDb: -6,
    ctleZeroHz: 650e6,
    ctlePole1Hz: 1.95e9,
    ctlePole2Hz: 5e9,
    ctleZerosText: '650M',
    ctlePolesText: '1.95G, 5G',
    ctleGainDb: -3.5175,
    ctleGainRefMode: 'dc',
    ctleGainRefFreqHz: 2.5e9,
    ffeEnabled: false,
    ffePreTaps: 1,
    ffePostTaps: 1,
    ffeWeightsText: serializeFfeWeights(defaultFfeWeights()),
    ffeSpacing: '1ui',
    ffeNormalize: true,
    ...overrides,
  };
}

function closedFormEq13Mag(adc: number, fz: number, fp1: number, fp2: number, f: number): number {
  const num = adc * (fp1 * fp2 / fz) * Math.hypot(f, fz);
  const den = Math.hypot(f, fp1) * Math.hypot(f, fp2);
  return num / den;
}

describe('Equalizer domain math', () => {
  it('matches closed-form |H(f)| across peaking, zero-poles, and pz-list forms', () => {
    const peakingDb = 6;
    const fPeak = 2.5e9;
    const fp2 = 5e9;
    const spec = solvePeakingToZeroPoles(peakingDb, fPeak, fp2);
    const tfZp = zeroPolesToTransferFunction(spec, fPeak);
    const pzRes = pzListToTransferFunction(
      `${spec.fzHz}`,
      `${spec.fp1Hz}, ${spec.fp2Hz}`,
      spec.dcGainDb,
      'dc',
      0,
      fPeak,
    );
    expect(pzRes.ok).toBe(true);
    if (!pzRes.ok) return;

    const adc = 10 ** (spec.dcGainDb / 20);
    for (const f of [0, 100e6, 650e6, 1.5e9, 2.5e9, 5e9, 10e9]) {
      const expected = closedFormEq13Mag(adc, spec.fzHz, spec.fp1Hz, spec.fp2Hz, f);
      expect(evalCtleMagnitude(tfZp, f)).toBeCloseTo(expected, 10);
      expect(evalCtleMagnitude(pzRes.tf, f)).toBeCloseTo(expected, 10);
    }
  });

  it('solves peaking to hit the requested peak frequency and height above DC', () => {
    for (const peakingDb of [3, 6, 9, 12]) {
      const fPeak = 5e9;
      const fp2 = 10e9;
      const spec = solvePeakingToZeroPoles(peakingDb, fPeak, fp2);
      const tf = zeroPolesToTransferFunction(spec, fPeak);

      const magDc = evalCtleMagnitude(tf, 0);
      const magPeak = evalCtleMagnitude(tf, fPeak);
      const magBelow = evalCtleMagnitude(tf, fPeak * 0.99);
      const magAbove = evalCtleMagnitude(tf, fPeak * 1.01);

      expect(20 * Math.log10(magDc)).toBeCloseTo(-peakingDb, 6);
      expect(20 * Math.log10(magPeak)).toBeCloseTo(0, 6);
      expect(20 * Math.log10(magPeak / magDc)).toBeCloseTo(peakingDb, 6);
      // Strict local maximum at fPeak
      expect(magPeak).toBeGreaterThan(magBelow);
      expect(magPeak).toBeGreaterThan(magAbove);
    }
  });

  it('reproduces USB 3.2 Gen 1 Figure 6-27 table values for long and short channels', () => {
    const longPreset = getCtlePreset('usb-gen1-long');
    const shortPreset = getCtlePreset('usb-gen1-short');
    expect(longPreset).toBeDefined();
    expect(shortPreset).toBeDefined();
    if (!longPreset || !shortPreset) return;

    const tfLong = zeroPolesToTransferFunction(longPreset.spec, 2.5e9);
    // Long channel: A_dc = 0.667 (-3.52 dB), fz = 650 MHz, fp1 = 1.95 GHz, fp2 = 5 GHz
    expect(evalCtleMagnitude(tfLong, 0)).toBeCloseTo(0.667, 3);
    expect(20 * Math.log10(evalCtleMagnitude(tfLong, 0))).toBeCloseTo(-3.5175, 2);
    expect(evalCtleMagnitude(tfLong, 2.5e9)).toBeCloseTo(
      closedFormEq13Mag(0.667, 650e6, 1.95e9, 5e9, 2.5e9),
      5,
    );
    // At 2.5 GHz (Nyquist for 5 Gb/s), gain is ~+3.28 dB (peaking ~+6.8 dB over DC)
    expect(20 * Math.log10(evalCtleMagnitude(tfLong, 2.5e9))).toBeCloseTo(3.28, 1);

    const tfShort = zeroPolesToTransferFunction(shortPreset.spec, 2.5e9);
    // Short channel: A_dc = 1.0 (0 dB), fz = fp1 = 650 MHz (pole-zero cancel), fp2 = 10 GHz
    expect(20 * Math.log10(evalCtleMagnitude(tfShort, 0))).toBeCloseTo(0, 6);
    expect(20 * Math.log10(evalCtleMagnitude(tfShort, 1e9))).toBeCloseTo(-0.043, 2);
    expect(20 * Math.log10(evalCtleMagnitude(tfShort, 10e9))).toBeCloseTo(-3.01, 2);
  });

  it('gives DC gain = A_dc and high-frequency asymptote A_ac (+3 dB) for every USB 3.2 Gen 2 preset', () => {
    const gen2 = CTLE_PRESETS.filter(p => p.id.startsWith('usb-gen2-'));
    expect(gen2).toHaveLength(7);

    for (const preset of gen2) {
      const tf = zeroPolesToTransferFunction(preset.spec, 5e9);
      // DC gain equals A_dc exactly
      expect(20 * Math.log10(evalCtleMagnitude(tf, 0))).toBeCloseTo(preset.spec.dcGainDb, 5);
      // Equation 14: H(s) = A_ac·ωp2·(s + ωz) / ((s + ωp1)(s + ωp2))
      // Verify at 5 GHz (Nyquist for 10 Gb/s) against Equation 14 directly:
      const aac = 10 ** (3 / 20);
      const adc = 10 ** (preset.spec.dcGainDb / 20);
      const f = 5e9;
      const fz = (adc / aac) * 1.5e9;
      const expectedAt5G = (aac * 5e9 * Math.hypot(f, fz)) / (Math.hypot(f, 1.5e9) * Math.hypot(f, 5e9));
      expect(evalCtleMagnitude(tf, f)).toBeCloseTo(expectedAt5G, 6);
      // Mid-band asymptote (without fp2 roll-off: A_ac · ωp2 / ωp2 = A_ac = +3 dB):
      // Equivalently, |H(f)| * sqrt(1 + (f/fp2)^2) -> A_ac as f >> fp1.
      const fHigh = 50e9;
      const deEmbedded = evalCtleMagnitude(tf, fHigh) * Math.hypot(1, fHigh / preset.spec.fp2Hz);
      expect(20 * Math.log10(deEmbedded)).toBeCloseTo(3.0, 2);
    }
  });

  it('changes a sine wave amplitude by |H(f)| after settling', () => {
    const fs = 100e9; // 100 GS/s (well above poles)
    const freq = 2.5e9;
    const spec = solvePeakingToZeroPoles(6, 2.5e9, 5e9);
    const tf = zeroPolesToTransferFunction(spec, freq);
    const expectedGain = evalCtleMagnitude(tf, freq);

    const n = 2000;
    const input = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      input[i] = Math.sin((2 * Math.PI * freq * i) / fs);
    }
    const { sections, gain } = ctleToBiquads(tf, fs);
    const out = applyCtleBiquads(input, sections, gain, false);

    // Measure peak amplitude in the second half (well after settling)
    let peak = 0;
    for (let i = Math.floor(n / 2); i < n; i++) {
      peak = Math.max(peak, Math.abs(out[i] ?? 0));
    }
    // Pre-warped at freq, so discrete gain matches continuous |H(f)| tightly.
    expect(peak).toBeCloseTo(expectedGain, 3);
  });

  it('produces exact FFE impulse response and standard shortcut weights', () => {
    const weights = [-0.1, 0.75, -0.15];
    const samplesPerUi = 4;
    const n = 40;
    const impulse = new Float64Array(n);
    const center = 20;
    impulse[center] = 1;

    const res = applyFfe(impulse, weights, 1, '1ui', 10e9, 10e9 * samplesPerUi);
    // For impulse at `center`, output at srcCenter = center + k*samplesPerUi equals weights[k + pre]
    const atSrc = (srcIdx: number) => res.output[srcIdx - res.startIndex] ?? 0;
    expect(atSrc(center - samplesPerUi)).toBeCloseTo(-0.1, 10);
    expect(atSrc(center)).toBeCloseTo(0.75, 10);
    expect(atSrc(center + samplesPerUi)).toBeCloseTo(-0.15, 10);
    expect(atSrc(center + 2 * samplesPerUi)).toBeCloseTo(0, 10);

    // Check shortcuts satisfy Σ|c| = 1 and exact dB ratio
    const de35 = ffeShortcutWeights('deemph-3.5', 1, 1);
    const sum35 = de35.weights.reduce((s, w) => s + Math.abs(w), 0);
    expect(sum35).toBeCloseTo(1, 5);
    const c0_35 = de35.weights[1] ?? 0;
    const cp1_35 = de35.weights[2] ?? 0;
    expect(cp1_35).toBeLessThan(0);
    expect(20 * Math.log10((c0_35 + Math.abs(cp1_35)) / (c0_35 - Math.abs(cp1_35)))).toBeCloseTo(3.5, 4);

    const de6 = ffeShortcutWeights('deemph-6', 1, 1);
    const c0_6 = de6.weights[1] ?? 0;
    const cp1_6 = de6.weights[2] ?? 0;
    expect(20 * Math.log10((c0_6 + Math.abs(cp1_6)) / (c0_6 - Math.abs(cp1_6)))).toBeCloseTo(6.0, 4);

    const pre35 = ffeShortcutWeights('preshoot-3.5', 1, 1);
    const cm1_35 = pre35.weights[0] ?? 0;
    const c0_pre = pre35.weights[1] ?? 0;
    expect(cm1_35).toBeLessThan(0);
    expect(20 * Math.log10((c0_pre + Math.abs(cm1_35)) / (c0_pre - Math.abs(cm1_35)))).toBeCloseTo(3.5, 4);

    // FFE frequency response at DC = sum(c_k)
    expect(evalFfeMagnitude(weights, 1, 1e-10, 0)).toBeCloseTo(Math.abs(-0.1 + 0.75 - 0.15), 10);
  });

  it('accepts valid poles/zeros lists and rejects invalid ones', () => {
    const okReal = parseRootList('650M, 1.95G, 5G', 'poles');
    expect(okReal.ok).toBe(true);
    if (okReal.ok) expect(okReal.count).toBe(3);

    const okComplex = parseRootList('5G ± 3G j, 10G', 'poles');
    expect(okComplex.ok).toBe(true);
    if (okComplex.ok) {
      expect(okComplex.count).toBe(3);
      expect(okComplex.roots[0]).toEqual({ re: 5e9, im: 3e9 });
    }

    // Reject negative real part (unstable)
    expect(parseRootList('-1G', 'poles').ok).toBe(false);
    // Reject > 8 poles (5 complex pairs = 10 poles)
    expect(parseRootList('1G ± 1G j, 2G ± 1G j, 3G ± 1G j, 4G ± 1G j, 5G ± 1G j', 'poles').ok).toBe(false);
    // Reject more zeros than poles
    const improper = pzListToTransferFunction('1G, 2G, 3G', '4G, 5G', 0, 'dc', 0, 2.5e9);
    expect(improper.ok).toBe(false);
    // Reject garbage syntax
    expect(parseRootList('abc', 'zeros').ok).toBe(false);
  });

  it('resamples uneven input and never wraps around the ends', () => {
    const n = 400;
    const dt = 1e-11; // 100 GS/s -> 10 samples/UI at 10 Gb/s
    const uneven: DataPoint[] = [];
    for (let i = 0; i < n; i++) {
      // Deliberate non-uniform jitter on time axis
      const t = (i + (i > 0 && i < n - 1 ? 0.25 * Math.sin(i * 1.3) : 0)) * dt;
      // Large spike only at the very end; start is 0
      const amp = i >= n - 5 ? 100 : 0;
      uneven.push({ freq: t, amp });
    }
    const outcome = computeEqualizer(
      uneven,
      baseParams({
        bitRateMode: 'manual',
        bitRateGbps: 10,
        ctleEnabled: false,
        ffeEnabled: true,
        ffePreTaps: 1,
        ffePostTaps: 1,
        ffeWeightsText: '-0.1,0.8,-0.1',
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.resampled).toBe(true);
    // No wrap-around: the beginning of the output must remain 0 despite the 100 V spike at the end.
    expect(Math.abs(outcome.data[0]?.amp ?? 999)).toBeLessThan(1e-9);
    expect(Math.abs(outcome.data[10]?.amp ?? 999)).toBeLessThan(1e-9);
  });

  it('clearly opens the eye height on the generated lossy PRBS7 fixture', () => {
    const csv = readFileSync(resolve('tests/fixtures/eye-prbs7-lossy.csv'), 'utf8');
    const lines = csv.trim().split('\n').slice(1);
    const data: DataPoint[] = [];
    const rawTime = new Float64Array(lines.length);
    const rawVal = new Float64Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const [tStr, vStr] = (lines[i] ?? '').split(',');
      const t = Number(tStr);
      const v = Number(vStr);
      rawTime[i] = t;
      rawVal[i] = v;
      data.push({ freq: t, amp: v });
    }

    const rawEye = computeEye({ time: rawTime, value: rawVal });
    const rawHeight = rawEye.measurements?.amplitude.eyeHeightV ?? 0;

    const eq = computeEqualizer(
      data,
      baseParams({
        bitRateMode: 'auto',
        ctleEnabled: true,
        ctleForm: 'peaking',
        ctlePeakingDb: 6,
        ctlePeakFreqHz: 0,
        ffeEnabled: false,
      }),
    );
    if (!eq.ok) throw new Error(`Equalizer failed: ${eq.reason}`);
    expect(eq.ok).toBe(true);
    expect(eq.bitRateHz).toBeCloseTo(10e9, -8);

    const eqTime = new Float64Array(eq.data.length);
    const eqVal = new Float64Array(eq.data.length);
    for (let i = 0; i < eq.data.length; i++) {
      eqTime[i] = eq.data[i]?.freq ?? 0;
      eqVal[i] = eq.data[i]?.amp ?? 0;
    }
    const eqEye = computeEye({ time: eqTime, value: eqVal });
    const eqHeight = eqEye.measurements?.amplitude.eyeHeightV ?? 0;

    expect(rawHeight).toBeGreaterThan(0.15);
    expect(eqHeight).toBeGreaterThan(rawHeight);
  });

  it('applies CTLE from a measured frequency-response trace (E2), DFE (E3), and Auto-optimise (E4) on the lossy fixture', () => {
    const csv = readFileSync(resolve('tests/fixtures/eye-prbs7-lossy.csv'), 'utf8');
    const lines = csv.trim().split('\n').slice(1);
    const data: DataPoint[] = [];
    const rawTime = new Float64Array(lines.length);
    const rawVal = new Float64Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const [tStr, vStr] = (lines[i] ?? '').split(',');
      const t = Number(tStr);
      const v = Number(vStr);
      rawTime[i] = t;
      rawVal[i] = v;
      data.push({ freq: t, amp: v });
    }
    const rawHeight = computeEye({ time: rawTime, value: rawVal }).measurements?.amplitude.eyeHeightV ?? 0;

    // E2: Sample a 6 dB peaking CTLE into a CSV dB frequency-response trace and apply via from-trace.
    const spec = solvePeakingToZeroPoles(6, 5e9, 10e9);
    const tf = zeroPolesToTransferFunction(spec, 5e9);
    const freqPoints: DataPoint[] = [];
    for (let i = 0; i <= 100; i++) {
      const f = i * 250e6; // 0 .. 25 GHz
      const mag = evalCtleMagnitude(tf, f);
      freqPoints.push({ freq: f, amp: 20 * Math.log10(Math.max(mag, 1e-12)) });
    }
    const respTrace = makeTestTrace({
      id: 'ctle-csv',
      name: 'CTLE_6dB',
      dn: 'CTLE 6 dB CSV',
      domain: 'frequency',
      family: 'spectrum',
      units: { x: 'Hz', y: 'dB' },
      data: freqPoints,
    });

    const fromTraceOut = computeEqualizer(
      data,
      baseParams({
        bitRateMode: 'auto',
        ctleEnabled: true,
        ctleForm: 'from-trace',
        ctleTrace: respTrace,
        ctleTraceScale: 'db',
        ctleTracePhaseMode: 'minimum-phase',
      }),
    );
    expect(fromTraceOut.ok).toBe(true);
    if (!fromTraceOut.ok) return;
    expect(fromTraceOut.ctleSummary).toBe('Trace · CTLE 6 dB CSV');
    expect(fromTraceOut.ctleTracePhaseUsed).toBe('minimum-phase');
    const e2Eye = computeEye({
      time: Float64Array.from(fromTraceOut.data, p => p.freq),
      value: Float64Array.from(fromTraceOut.data, p => p.amp),
    });
    expect(e2Eye.measurements?.amplitude.eyeHeightV ?? 0).toBeGreaterThan(rawHeight);

    // E3: Auto DFE on the lossy fixture opens the eye and reports applied taps.
    const dfeOut = computeEqualizer(
      data,
      baseParams({
        bitRateMode: 'auto',
        ctleEnabled: false,
        ffeEnabled: false,
        dfeEnabled: true,
        dfeMode: 'auto',
        dfeTapCount: 2,
      }),
    );
    expect(dfeOut.ok).toBe(true);
    if (!dfeOut.ok) return;
    expect(dfeOut.dfeSummary).toMatch(/^Auto 2 taps/);
    expect(dfeOut.dfeAppliedTapsVolts).toHaveLength(2);
    const e3Eye = computeEye({
      time: Float64Array.from(dfeOut.data, p => p.freq),
      value: Float64Array.from(dfeOut.data, p => p.amp),
    });
    expect(e3Eye.measurements?.amplitude.eyeHeightV ?? 0).toBeGreaterThan(rawHeight);

    // E4: Auto-optimise improves eye height over baseline.
    const opt = optimizeEqualizer(
      data,
      baseParams({ bitRateMode: 'auto' }),
      { scope: 'ctle-peaking' },
    );
    expect(opt.ok).toBe(true);
    if (!opt.ok) return;
    expect(opt.improved).toBe(true);
    expect(opt.best.eyeHeightV).toBeGreaterThan(opt.baselineEyeHeightV);
  });
});
