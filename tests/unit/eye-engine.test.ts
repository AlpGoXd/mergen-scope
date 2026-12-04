import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import { eyeSignal, gaussianNoise } from './eye-signal';

const cleanSignal = eyeSignal();
const manual = { timing: 'manual', bitLengthS: cleanSignal.uiS, offsetS: cleanSignal.offsetS, clock: 'constant' } as const;

describe('computeEye', () => {
  it.each([false, true])('recovers noisy non-uniform timing and detects levels (PAM4 = %s)', (pam4) => {
    const signal = eyeSignal({ pam4, irregular: true, noiseV: 0.017, jitterUI: 0.015 });
    const result = computeEye(signal, { clock: 'constant' });
    const timing = result.timing;
    expect(timing?.source).toBe('auto');
    expect(timing?.edgeCount).toBeGreaterThan(250);
    expect(Math.abs((timing?.bitRate ?? 0) / 1e10 - 1)).toBeLessThan(0.001);
    expect(Math.abs((timing?.offsetS ?? 0) - signal.offsetS) / signal.uiS).toBeLessThan(0.02);
    expect(result.levels?.count).toBe(pam4 ? 4 : 2);
    if (pam4) {
      expect(result.measurements?.rlm).toBeGreaterThan(0.97);
      expect(result.measurements?.eyes).toHaveLength(3);
      for (const eye of result.measurements?.eyes ?? []) {
        expect(eye.heightV).toBeGreaterThan(0.2);
        expect(eye.widthUI).toBeGreaterThan(0.75);
        expect(eye.qFactor).toBeGreaterThan(8);
      }
    }
  });

  it('measures a clean NRZ opening, edge shape, and balanced rails', () => {
    const result = computeEye(cleanSignal, { clock: 'constant' });
    expect(result.measurements?.amplitude.eyeHeightV).toBeCloseTo(1, 5);
    expect(result.measurements?.amplitude.eyeAmplitudeV).toBeCloseTo(1, 5);
    expect(result.measurements?.amplitude.crossingPercent).toBeCloseTo(50, 3);
    expect(result.measurements?.timing.eyeWidthUI).toBeGreaterThan(0.995);
    expect((result.measurements?.timing.riseTimeS ?? 0) / cleanSignal.rampS).toBeCloseTo(0.6, 2);
    expect((result.measurements?.timing.fallTimeS ?? 0) / cleanSignal.rampS).toBeCloseTo(0.6, 2);
    expect((result.measurements?.timing.slewRateVPerS ?? 0) * cleanSignal.rampS).toBeCloseTo(1, 2);
    expect((result.measurements?.amplitude.settlingTimeS ?? 0) / cleanSignal.rampS).toBeCloseTo(0.45, 1);
    expect(result.measurements?.equalization.verdict).toBe('balanced');
    expect(result.overlay?.openings[0]?.height).toEqual({ x: 0.5, y1: -0.5, y2: 0.5 });
    expect(result.overlay?.openings[0]?.crossings).toHaveLength(2);
    const other = computeEye(cleanSignal, { ...manual, riseFall: '10-90' });
    expect((other.measurements?.timing.riseTimeS ?? 0) / cleanSignal.rampS).toBeCloseTo(0.8, 1);
  });

  it('distinguishes ISI from pre-emphasis even with a DC offset', () => {
    const lowPass = computeEye(eyeSignal({ lowPassUI: 0.28, dcV: 2 }), manual);
    const boosted = computeEye(eyeSignal({ ffe: 0.24, dcV: 2 }), manual);
    expect(lowPass.timing).toMatchObject({ source: 'manual', bitLengthS: cleanSignal.uiS, offsetS: cleanSignal.offsetS });
    expect(lowPass.measurements?.equalization.verdict).toBe('under');
    expect(lowPass.measurements?.equalization.ratioDb).toBeLessThan(-0.4);
    expect(lowPass.measurements?.equalization.ddjS).toBeGreaterThan(0.005 * cleanSignal.uiS);
    expect(boosted.measurements?.equalization.verdict).toBe('over');
    expect(boosted.measurements?.equalization.ratioDb).toBeGreaterThan(0.4);
  });

  it('measures DCD independently of the fitted crossing voltage', () => {
    const delayed = computeEye(eyeSignal({ fallDelayUI: 0.04 }), manual);
    expect((delayed.measurements?.timing.dcdS ?? 0) / cleanSignal.uiS).toBeCloseTo(0.04, 3);
    expect(delayed.measurements?.amplitude.crossingPercent).toBeCloseTo(62.5, 0);
    expect(delayed.overlay?.openings[0]?.width.y).toBeCloseTo(0.125, 3);
  });

  it('reports noise, Q, SNR, and the broadened crossing distribution', () => {
    const quiet = computeEye(eyeSignal({ noiseV: 0.01 }), manual).measurements;
    const noisy = computeEye(eyeSignal({ noiseV: 0.05, jitterUI: 0.05 }), manual).measurements;
    for (const rail of noisy?.amplitude.railNoiseRmsV ?? []) {
      expect(rail).toBeGreaterThan(0.035);
      expect(rail).toBeLessThan(0.056);
    }
    expect(noisy?.amplitude.qFactor).toBeGreaterThan(8);
    expect(noisy?.amplitude.qFactor).toBeLessThan(quiet?.amplitude.qFactor ?? 0);
    expect(noisy?.amplitude.snrDb).toBeLessThan(quiet?.amplitude.snrDb ?? 0);
    expect(noisy?.timing.jitterPeakToPeakS).toBeGreaterThan(0.2 * cleanSignal.uiS);
    expect(noisy?.timing.jitterRmsS).toBeGreaterThan(0.035 * cleanSignal.uiS);
    expect(noisy?.timing.eyeWidthUI).toBeLessThan(quiet?.timing.eyeWidthUI ?? 0);
  });

  it('tracks slow wander with the PLL while retaining random crossing jitter', () => {
    const signal = eyeSignal({ symbols: 49_152, samplesPerUI: 12, wanderUI: 0.19, jitterUI: 0.012 });
    const constant = computeEye(signal, { clock: 'constant' });
    const pll = computeEye(signal, { clock: 'pll' });
    const fixedJitter = constant.measurements?.timing.jitterRmsS ?? 0;
    const trackedJitter = pll.measurements?.timing.jitterRmsS ?? 0;
    expect(fixedJitter).toBeGreaterThan(0.11 * signal.uiS);
    expect(trackedJitter).toBeGreaterThan(0.009 * signal.uiS);
    expect(trackedJitter).toBeLessThan(0.4 * fixedJitter);
    expect(pll.messages.map(({ code }) => code)).not.toContain('rough-statistics');
  });

  it('reports short captures and a closed eye without producing opening measurements', () => {
    const signal = eyeSignal({ symbols: 80 });
    const short = computeEye(signal, manual);
    expect(short.messages).toContainEqual({ code: 'too-little-data', uiCount: 80, edgeCount: short.timing?.edgeCount });
    expect(short.messages.map(({ code }) => code)).toContain('rough-statistics');
    const noise = gaussianNoise(0x9821);
    const result = computeEye({ time: signal.time, value: signal.value.map(() => noise()) }, { ...manual, levels: 'nrz' });
    expect(result.messages).toContainEqual({ code: 'closed-eye', closedEyeCount: 1 });
    expect(result.measurements?.amplitude.eyeHeightV).toBeNull();
    expect(result.measurements?.timing.eyeWidthUI).toBeNull();
    expect(result.overlay).toBeNull();
  });

  it('handles bad rows, empty data, too few edges, and invalid timing without throwing', () => {
    expect(computeEye({ time: [], value: [] }).messages).toEqual([{ code: 'no-edges', edgeCount: 0 }]);
    expect(computeEye({ time: [0, 1], value: [NaN, NaN] }).timing).toBeNull();
    expect(computeEye({ time: [0, 1, 1], value: [0, 1, 0] }).timing).toBeNull();
    expect(computeEye(eyeSignal({ symbols: 20 }), manual).messages[0]?.code).toBe('no-edges');
    expect(computeEye(cleanSignal, { ...manual, bitLengthS: 0 }).messages[0]?.code).toBe('timing-not-found');
    expect(computeEye(cleanSignal, { ...manual, bitLengthS: 1e-20 }).histogram).toBeNull();
    const oversized = { length: 10_000_001 };
    expect(computeEye({ time: oversized, value: oversized }).timing).toBeNull();
    const value = cleanSignal.value.slice();
    value[1024] = NaN;
    expect(computeEye({ time: cleanSignal.time, value }, manual).timing?.uiCount).toBe(1024);
  });

  it('honours forced levels and uses offsets relative to the start of the selected range', () => {
    const signal = eyeSignal({ pam4: true });
    const time = signal.time.map((t) => t + 2e-3);
    const result = computeEye({ time, value: signal.value }, { ...manual, levels: 'pam4' });
    expect(result.levels).toMatchObject({ source: 'forced', count: 4, modulation: 'pam4' });
    expect(result.measurements?.rlm).toBeCloseTo(1, 6);
    expect(result.measurements?.eyes.every((eye) => (eye.heightV ?? 0) > 0.32)).toBe(true);
    expect(computeEye(signal, { ...manual, levels: 'nrz' }).levels?.count).toBe(2);
  });

  it('folds and interpolates sparse samples into the requested spans', () => {
    const signal = eyeSignal({ symbols: 128, samplesPerUI: 4, irregular: true });
    const one = computeEye(signal, { ...manual, uiShown: 1 }).histogram;
    const histogram = computeEye(signal, { ...manual, uiShown: 3 }).histogram;
    expect(histogram).toMatchObject({ xBins: 384, yBins: 256, xSpanUI: [-0.5, 2.5], ySpanV: [-0.55, 0.55] });
    expect(histogram?.counts.reduce((sum, count) => sum + count, 0)).toBe(histogram?.pointCount);
    expect(histogram?.counts.reduce((max, count) => Math.max(max, count), 0)).toBe(histogram?.maxCount);
    expect(histogram?.pointCount).toBe(one?.pointCount);
    expect(one?.pointCount).toBeGreaterThan(signal.value.length);
  });

  it('preserves differences between consecutive UIs in a multi-UI fold', () => {
    const time = Float64Array.from({ length: 256 }, (_, i) => i / 8 * cleanSignal.uiS);
    const value = time.map((_, i) => Math.floor(i / 8) % 2 === 0 ? -0.5 : 0.5);
    const histogram = computeEye({ time, value }, { ...manual, offsetS: 0 }).histogram;
    const lowRail = 11 * (histogram?.xBins ?? 0);
    expect(histogram?.counts[lowRail + 125]).toBeGreaterThan(0);
    expect(histogram?.counts[lowRail + 253]).toBe(0);
  });

  it('folds one million samples in under two seconds', () => {
    const signal = eyeSignal({ symbols: 31_250, samplesPerUI: 32, noiseV: 0.017, jitterUI: 0.015 });
    const start = performance.now();
    const result = computeEye(signal);
    const elapsed = performance.now() - start;
    console.info(`Eye engine, ${signal.time.length.toLocaleString()} samples: ${elapsed.toFixed(1)} ms`);
    expect(result.histogram?.pointCount).toBeGreaterThan(signal.time.length);
    expect(elapsed).toBeLessThan(2000);
  });
});
