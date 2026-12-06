import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import type { EyeResult } from '../../src/domain/analysis/eye';
import { describeEyeCard, eyeCardMessage, eyeFoundLevelsText } from '../../src/domain/analysis/eye/card-view';
import { eyeFoldWindow, foldEye, parseCustomEyeLevels, prepareEyeFold, readCapture } from '../../src/domain/analysis/eye/signal';
import { findClockEdges, pllNaturalFrequency, pllPeakingDb, resolveEyePll, trackClock } from '../../src/domain/analysis/eye/clock';
import { eyeSignal, gaussianNoise } from './eye-signal';

const cleanSignal = eyeSignal();
const manual = { timing: 'manual', bitLengthS: cleanSignal.uiS, offsetS: cleanSignal.offsetS, clock: 'constant' } as const;
const sparseTime = Float64Array.from({ length: 9 * 32 * 8 }, (_, i) => (i / 8) * cleanSignal.uiS);
const sparseSignal = { time: sparseTime, value: sparseTime.map((_, i) => Math.floor(i / (32 * 8)) % 2) };

function eyeFixture(name: string) {
  const rows = readFileSync(`tests/fixtures/${name}.csv`, 'utf8').trim().split('\n').slice(1);
  const time: number[] = [];
  const value: number[] = [];
  for (const row of rows) {
    const [t, v] = row.split(',');
    time.push(Number(t));
    value.push(Number(v));
  }
  return { time, value };
}

function referenceRaster({ fold }: EyeResult) {
  if (!fold) return null;
  return foldEye(fold, { xBins: 128 * (fold.xSpanUI[1] - fold.xSpanUI[0]), yBins: 256, xSpanUI: fold.xSpanUI, ySpanV: fold.ySpanV });
}

function rawInnerOpening(phaseUI: Float64Array, volts: readonly number[], centreUI: number) {
  let lowerEdge = -Infinity;
  let upperEdge = Infinity;
  for (const [i, phase] of phaseUI.entries()) {
    const relative = phase - centreUI;
    const v = volts[i];
    if (v === undefined || Math.abs(relative - Math.round(relative)) > 0.034) continue;
    // The lossy fixture is bipolar and has fewer than 1,000 symbols per rail.
    if (v < 0) lowerEdge = Math.max(lowerEdge, v);
    else upperEdge = Math.min(upperEdge, v);
  }
  return upperEdge - lowerEdge;
}

describe('computeEye', () => {
  it.each([2, 3, 4, 6, 8])('detects %i noisy levels and measures each eye', count => {
    const gap = 1 / (count - 1);
    const levels = Array.from({ length: count }, (_, i) => -0.5 + i * gap);
    const noiseV = 0.012;
    const signal = eyeSignal({ levels, noiseV, jitterUI: 0.012, irregular: true });
    const result = computeEye(signal, {}, ['pulse-response', 'jitter-histogram', 'tie', 'jitter-spectrum', 'level-histogram']);
    expect(result.levels?.count).toBe(count);
    expect(result.timing?.bitLengthS).toBeCloseTo(signal.uiS, 13);
    expect(result.measurements?.eyes).toHaveLength(count - 1);
    expect(result.overlay?.openings.filter(Boolean)).toHaveLength(count - 1);
    expect(result.measurements?.equalization.verdict).toBe('balanced');
    for (const eye of result.measurements?.eyes ?? []) {
      // Both opening measurements remove about six Gaussian standard deviations.
      expect(Math.abs((eye.heightV ?? 0) - (gap - 6 * noiseV))).toBeLessThan(0.03);
      expect(Math.abs((eye.height3SigmaV ?? 0) - (gap - 6 * noiseV))).toBeLessThan(0.03);
      expect(eye.widthUI).toBeGreaterThan(0.73);
      expect(eye.widthUI).toBeLessThanOrEqual(1);
      expect(eye.qFactor).toBeGreaterThan(gap / (2.5 * noiseV));
    }
    for (const opening of result.overlay?.openings ?? []) {
      assert(opening);
      expect(opening.height.x).toBeCloseTo((opening.width.x1 + opening.width.x2) / 2, 12);
      expect(opening?.crossings).toHaveLength(2);
    }
    for (const key of ['pulse-response', 'jitter-histogram', 'tie', 'jitter-spectrum', 'level-histogram']) {
      expect(result.traceData?.[key]?.data.length).toBeGreaterThan(0);
    }
  });

  it('finds uneven PAM4 rails and reports min / mean spacing', () => {
    const signal = eyeSignal({ levels: [-0.5, -0.18333333333333335, 0.18, 0.5], noiseV: 0.016, jitterUI: 0.01 });
    const result = computeEye(signal);
    expect(result.levels?.modulation).toBe('pam4');
    expect(Math.abs((result.measurements?.levelSpacing ?? 0) - 0.95)).toBeLessThan(0.015);
    expect(result.measurements?.eyeSkewS).toBeGreaterThan(0);
    expect(result.measurements?.eyeSkewS).toBeLessThan(0.12 * signal.uiS);
  });

  it('uses the full custom list for classification and derives spacing from the measured levels', () => {
    const signal = eyeSignal({ levels: [-0.5, -0.3, 0, 0.2, 0.5] });
    const result = computeEye(signal, { ...manual, levels: 'custom', customLevels: '0.5, -.3, .2, 0, -.5' });
    expect(result.levels).toMatchObject({ modulation: 'pam5', count: 5 });
    expect(result.measurements?.eyes).toHaveLength(4);
    expect(result.measurements?.levelSpacing).toBeCloseTo(0.8, 10);
    expect(describeEyeCard(result).find(group => group.id === 'eyes')?.summary).toMatch(/^Worst: eye [13] · H 0.20 V$/);
  });

  it('sorts Custom voltages, allows rail endpoints with margin and validates capture bounds', () => {
    expect(parseCustomEyeLevels(' 0.54, −.54, 0e0 ', [-0.5, 0.5])).toEqual({ levels: [-0.54, 0, 0.54] });
    for (const invalid of ['', '0', '0, 0', '0, ', '0, Infinity', '0, 1e999', '0, NaN', '0, 0x1', '0,1,2,3,4,5,6,7,8']) {
      expect(parseCustomEyeLevels(invalid).reason).toBeDefined();
    }
    const result = computeEye(cleanSignal, { ...manual, levels: 'custom', customLevels: '-0.56, 0.5' });
    expect(result.messages[0]?.code).toBe('invalid-custom-levels');
    expect(result.fold).toBeNull();
  });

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
      expect(result.measurements?.levelSpacing).toBeGreaterThan(0.97);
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
    expect(result.overlay?.openings[0]?.height).toEqual({ x: expect.closeTo(0.5, 12), y1: -0.5, y2: 0.5 });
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

  it('agrees with the 3σ height on a clean NRZ signal with Gaussian noise', () => {
    const result = computeEye(eyeSignal({ symbols: 4096, noiseV: 0.04 }), manual);
    const measured = result.measurements?.amplitude.eyeHeightV;
    const statistical = result.measurements?.amplitude.eyeHeight3SigmaV;
    assert(measured != null && statistical != null);
    expect(Math.abs(measured - statistical) / statistical).toBeLessThan(0.15);
    expect(result.measurements?.eyes[0]?.height3SigmaV).toBe(statistical);
  });

  it.each([
    ['eye-prbs7-lossy', 'nrz', 2],
    ['eye-prbs7-nrz', 'nrz', 2],
    ['eye-prbs7-nrz-noisy', 'nrz', 2],
    ['eye-pam3', 'pam3', 3],
    ['eye-pam4', 'pam4', 4],
  ] as const)('detects %s as %s at shifted offsets', (fixture, modulation, count) => {
    const samples = eyeFixture(fixture);
    const automatic = computeEye(samples);
    expect(automatic.levels).toMatchObject({ source: 'auto', count, modulation });
    if (fixture === 'eye-prbs7-lossy') {
      expect(eyeFoundLevelsText(automatic.levels)).toBe('Found 2 · ISI sub-levels ignored');
    } else if (modulation === 'nrz') {
      expect(eyeFoundLevelsText(automatic.levels)).toBe('Found 2 levels → NRZ');
    }
    assert(automatic.timing);
    const { bitLengthS, offsetS } = automatic.timing;
    for (const shift of [0, -0.18, 0.18, -0.3, 0.3, 0.45]) {
      const shiftedOffset = offsetS + shift * bitLengthS;
      for (const clock of ['constant', 'pll'] as const) {
        const result = computeEye(samples, { ...manual, clock, bitLengthS, offsetS: shiftedOffset });
        expect(result.levels, `${clock}, ${shift} UI`).toMatchObject({ source: 'auto', count, modulation });
        expect(result.timing?.offsetS).toBe(shiftedOffset);
        if (fixture === 'eye-prbs7-lossy') {
          expect(eyeFoundLevelsText(result.levels)).toBe('Found 2 · ISI sub-levels ignored');
        }
      }
    }
  });

  it('rejects three tight rails made from adjacent NRZ bits without direct outer jumps', () => {
    // Each symbol is the average of the current and previous bit. The middle
    // rail must occur between any visit to the low and high rails.
    const signal = eyeSignal({ ffe: -0.5, noiseV: 0.008, jitterUI: 0.01 });
    const result = computeEye(signal, manual);
    expect(result.levels).toMatchObject({ count: 2, modulation: 'nrz', isiSubLevelsIgnored: true });
  });

  it.each([false, true])('measures the lossy PRBS7 inner opening from the raw centre slice (offset timing = %s)', offsetTiming => {
    const samples = eyeFixture('eye-prbs7-lossy');
    const automatic = computeEye(samples);
    assert(automatic.timing);
    const { bitLengthS, offsetS } = automatic.timing;
    const result = offsetTiming
      ? computeEye(samples, { ...manual, bitLengthS, offsetS: offsetS + 0.18 * bitLengthS })
      : automatic;
    const centre = result.measurements?.eyes[0]?.centreUI;
    const height = result.measurements?.amplitude.eyeHeightV;
    const bar = result.overlay?.openings[0]?.height;
    assert(result.fold && bar && centre != null && height != null);
    const reference = rawInnerOpening(result.fold.phaseUI, samples.value, centre);
    expect(Math.abs(height - reference) / reference).toBeLessThan(0.15);
    expect(height).toBeGreaterThan(0.15);
    expect(height).toBeCloseTo(bar.y2 - bar.y1, 12);
    expect(bar.x).toBeCloseTo(centre, 12);
    if (offsetTiming) {
      expect(Math.abs(centre - 0.5)).toBeGreaterThan(0.12);
      expect(Math.abs(height - rawInnerOpening(result.fold.phaseUI, samples.value, 0.5))).toBeGreaterThan(0.08);
    } else {
      expect(result.measurements?.amplitude.eyeHeight3SigmaV).toBeCloseTo(0.01, 2);
      expect(result.measurements?.amplitude.qFactor).toBeCloseTo(3.1, 1);
    }
  });

  it('discards one outlier bit in a long, clean eye', () => {
    const signal = eyeSignal({ symbols: 4096 });
    const spikeS = signal.offsetS + 3.5 * signal.uiS; // High bit inside the opening PRBS run.
    const samples = { ...signal, value: signal.value.map((v, i) =>
      Math.abs((signal.time[i] ?? Infinity) - spikeS) < 0.05 * signal.uiS ? -0.5 : v) };
    const settings = { ...manual, offsetS: signal.offsetS + 0.18 * signal.uiS };
    const result = computeEye(samples, settings);
    expect(result.measurements?.eyes[0]?.centreUI).toBeCloseTo(0.32, 5);
    expect(result.measurements?.amplitude.eyeHeightV).toBeCloseTo(1, 5);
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

  it.each([0.1, 1, 10])('measures PLL jitter transfer at %s times the corner frequency', (frequencyRatio) => {
    const bandwidthPeriodUI = 800;
    const jitterPeriodUI = bandwidthPeriodUI / frequencyRatio;
    const settlingUI = 8 * bandwidthPeriodUI;
    const amplitudeUI = 0.2;
    const signal = eyeSignal({
      symbols: settlingUI + Math.max(8 * jitterPeriodUI, 2048),
      samplesPerUI: 16,
      wanderUI: amplitudeUI,
      wanderPeriodUI: jitterPeriodUI,
    });
    const edges = findClockEdges(signal.time, signal.value, 0, 0.12);
    const fit = { period: signal.uiS, offset: signal.offsetS };
    const anchors = trackClock(edges, fit, 1 / (bandwidthPeriodUI * signal.uiS));
    expect(anchors).toHaveLength(edges.length);

    // Compare the recovered and injected phase at the same PRBS transitions.
    // Discard startup so its transient does not affect the RMS ratios.
    let injectedPower = 0;
    let recoveredPower = 0;
    let residualPower = 0;
    for (const { time, ui } of anchors) {
      if (ui < settlingUI) continue;
      const injected = amplitudeUI * Math.sin(2 * Math.PI * ui / jitterPeriodUI);
      const recovered = (time - fit.offset) / fit.period - ui;
      injectedPower += injected ** 2;
      recoveredPower += recovered ** 2;
      residualPower += (injected - recovered) ** 2;
    }
    const transfer = Math.sqrt(recoveredPower / injectedPower);
    const transferDb = 20 * Math.log10(transfer);
    const residual = Math.sqrt(residualPower / injectedPower);
    console.info(`PLL at ${frequencyRatio} × corner: ${(100 * transfer).toFixed(2)}% transfer (${transferDb.toFixed(2)} dB), ${(100 * residual).toFixed(2)}% residual`);
    if (frequencyRatio < 1) {
      expect(transfer).toBeGreaterThanOrEqual(0.9);
      expect(residual).toBeLessThanOrEqual(0.15);
    } else if (frequencyRatio > 1) {
      expect(transfer).toBeLessThanOrEqual(0.15);
      expect(residual).toBeGreaterThanOrEqual(0.85);
    } else {
      expect(Math.abs(transferDb + 3)).toBeLessThanOrEqual(1);
    }
  });

  it.each([
    { order: 'first', damping: 0.707 },
    { order: 'second', damping: 0.3 },
    { order: 'second', damping: 0.707 },
    { order: 'second', damping: 1 },
    { order: 'second', damping: 2 },
  ] as const)('measures the recovery corner for $order order at ζ = $damping', ({ order, damping }) => {
    const fit = { period: 1e-10, offset: 0 };
    const bandwidthHz = 5e6;
    const amplitude = 0.1;
    function response(frequencyRatio: number) {
      const tonePeriodUI = Math.round(1 / (bandwidthHz * frequencyRatio * fit.period));
      const settlingUI = 20_000;
      const edges = Array.from({ length: settlingUI + 8 * tonePeriodUI }, (_, ui) =>
        (ui + amplitude * Math.sin(2 * Math.PI * ui / tonePeriodUI)) * fit.period,
      );
      const anchors = trackClock(edges, fit, bandwidthHz, order, damping);
      expect(anchors).toHaveLength(edges.length);
      const recoveredPower = anchors.slice(settlingUI).reduce((power, { time, ui }) =>
        power + (time / fit.period - ui) ** 2, 0);
      return 10 * Math.log10(recoveredPower / (8 * tonePeriodUI * amplitude ** 2 / 2));
    }
    const halfPowerDb = 10 * Math.log10(0.5);
    expect(response(0.98)).toBeGreaterThan(halfPowerDb);
    expect(response(1)).toBeCloseTo(halfPowerDb, 1);
    expect(response(1.02)).toBeLessThan(halfPowerDb);
  });

  it('computes near-2 dB peaking for the USB damping and zero peaking for first order', () => {
    expect(pllPeakingDb('second', 0.707)).toBeCloseTo(2.09, 2);
    expect(pllPeakingDb('first', 0.707)).toBe(0);
  });

  it.each([
    ['usb-gen1', 10e6, 30.530066e6],
    ['usb-gen2', 15e6, 45.795098e6],
  ] as const)('resolves %s to the specified natural angular frequency', (pllPreset, bandwidthHz, omegaN) => {
    const pll = resolveEyePll({ pllPreset, pllBandwidthHz: 1e6, pllOrder: 'first', pllDamping: 2 }, 10e9);
    expect(pll).toEqual({ bandwidthHz, order: 'second', damping: 0.707 });
    expect(pllNaturalFrequency(2 * Math.PI * pll.bandwidthHz, pll.damping) / 1e6).toBeCloseTo(omegaN / 1e6, 5);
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
    expect(result.measurements?.eyes[0]?.heightV).toBeNull();
    expect(result.measurements?.timing.eyeWidthUI).toBeNull();
    expect(result.overlay).toBeNull();
  });

  it('folds eight edges with manual constant timing and reports only rail-based measurements', () => {
    const result = computeEye(sparseSignal, { ...manual, offsetS: 0 });
    expect(result.timing).toMatchObject({ edgeCount: 8, uiCount: 288 });
    expect(result.fold?.phaseUI).toHaveLength(sparseTime.length);
    expect(result.overlay).toBeNull();
    expect(result.messages).not.toContainEqual({ code: 'closed-eye', closedEyeCount: 1 });
    const message = result.messages.find(({ code }) => code === 'few-edges');
    expect(message && eyeCardMessage(message)).toEqual({
      tone: 'info', text: 'Only 8 edges found. Timing results need at least 16 edges.',
    });
    expect(result.measurements?.amplitude).toMatchObject({
      eyeHeightV: 1, eyeAmplitudeV: 1, oneLevelV: 1, zeroLevelV: 0, railNoiseRmsV: [0, 0],
      crossingPercent: null, overshootPercent: null, undershootPercent: null, settlingTimeS: null,
    });
    expect(result.measurements?.equalization).toEqual({
      transitionMeanV: null, runMeanV: null, ratioDb: null, verdict: null, ddjS: null,
    });
    const [amplitude, timing] = describeEyeCard(result);
    expect(amplitude?.rows).toContainEqual({ label: 'Eye height', value: '1.00 V' });
    expect(amplitude?.rows).toContainEqual({ label: 'Crossing', value: '—' });
    expect(timing?.rows.length).toBeGreaterThan(0);
    expect(timing?.rows.every(({ value }) => value === '—')).toBe(true);
  });

  it.each([
    { timing: 'auto', clock: 'constant' },
    { ...manual, clock: 'pll' },
  ] as const)('still requires clock edges with $timing timing and a $clock clock', (settings) => {
    const result = computeEye(sparseSignal, settings);
    expect(result.fold).toBeNull();
    expect(result.messages).toEqual([{ code: 'no-edges', edgeCount: 8 }]);
  });

  it('handles bad rows, empty data, too few edges, and invalid timing without throwing', () => {
    expect(computeEye({ time: [], value: [] }).messages).toEqual([{ code: 'no-edges', edgeCount: 0 }]);
    expect(computeEye({ time: [0, 1], value: [NaN, NaN] }).timing).toBeNull();
    expect(computeEye({ time: [0, 1, 1], value: [0, 1, 0] }).timing).toBeNull();
    expect(computeEye({ time: [0, 1], value: [1, 1] }, manual).messages[0]?.code).toBe('no-edges');
    expect(computeEye({ time: [1, 0], value: [0, 1] }, manual).messages[0]?.code).toBe('time-not-increasing');
    expect(computeEye(cleanSignal, { ...manual, bitLengthS: 0 }).messages[0]?.code).toBe('timing-not-found');
    expect(computeEye(cleanSignal, { ...manual, bitLengthS: 1e-20 }).fold).toBeNull();
    const oversized = { length: 10_000_001 };
    expect(computeEye({ time: oversized, value: oversized }).messages).toEqual([{ code: 'too-many-samples' }]);
    const value = cleanSignal.value.slice();
    value[1024] = NaN;
    expect(computeEye({ time: cleanSignal.time, value }, manual).timing?.uiCount).toBe(1024);
  });

  it('keeps auto and manual offsets on the trace time axis', () => {
    const signal = eyeSignal({ pam4: true, irregular: true });
    const shift = 2e-3;
    const shifted = { time: signal.time.map((t) => t + shift), value: signal.value };
    const settings = { ...manual, levels: 'pam4' } as const;
    const auto = computeEye(signal, { levels: 'pam4' }).timing;
    const shiftedAuto = computeEye(shifted, { levels: 'pam4' }).timing;
    expect(auto?.offsetS).toBeGreaterThanOrEqual(0);
    expect(auto?.offsetS).toBeLessThan(signal.uiS);
    expect(shiftedAuto?.offsetS).toBeGreaterThanOrEqual(shift);
    expect(shiftedAuto?.offsetS).toBeLessThan(shift + signal.uiS);
    expect((shiftedAuto?.offsetS ?? 0) - shift).toBeCloseTo(auto?.offsetS ?? 0, 16);

    const baseline = computeEye(signal, settings);
    expect(baseline.levels).toMatchObject({ source: 'forced', count: 4, modulation: 'pam4' });
    expect(baseline.measurements?.levelSpacing).toBeCloseTo(1, 6);
    expect(baseline.measurements?.eyes.every((eye) => (eye.heightV ?? 0) > 0.32)).toBe(true);
    const reference = referenceRaster(baseline);
    assert(reference);
    for (const cycles of [-2, 0, 1026]) {
      const offsetS = shift + signal.offsetS + cycles * signal.uiS;
      const result = computeEye(shifted, { ...settings, offsetS });
      expect(result.timing).toMatchObject({ offsetS, uiCount: baseline.timing?.uiCount });
      const histogram = referenceRaster(result);
      assert(histogram);
      const binDifference = reference.counts.reduce((sum, count, i) => sum + Math.abs(count - (histogram.counts[i] ?? 0)), 0);
      expect(binDifference).toBeLessThan(0.02 * reference.pointCount);
    }
    expect(computeEye(signal, { ...manual, levels: 'nrz' }).levels?.count).toBe(2);
  });

  it('skips invalid rows and keeps the first sample at each duplicate timestamp', () => {
    const time: number[] = [];
    const value: number[] = [];
    let duplicates = 0;
    for (const [i, t] of cleanSignal.time.entries()) {
      time.push(t);
      value.push(cleanSignal.value[i] ?? NaN);
      if (i % 10 === 0) {
        // Invalid rows do not replace the previous valid timestamp.
        time.push(NaN, t);
        value.push(0, 42);
        duplicates++;
      }
    }
    const clean = computeEye(cleanSignal);
    const result = computeEye({ time, value });
    expect(result.timing).toEqual({ ...clean.timing, skippedSamples: 2 * duplicates });
    expect(result.measurements).toEqual(clean.measurements);
    expect(result.fold).toEqual(clean.fold);
  });

  it('reports the original sample index when time decreases', () => {
    const time = cleanSignal.time.slice();
    time[99] = NaN;
    time[100] = -cleanSignal.uiS;
    const result = computeEye({ time, value: cleanSignal.value });
    expect(result.messages).toEqual([{ code: 'time-not-increasing', sampleIndex: 100 }]);
    expect(result.fold).toBeNull();
  });

  it('folds and interpolates sparse samples into the requested spans', () => {
    const signal = eyeSignal({ symbols: 128, samplesPerUI: 4, irregular: true });
    const one = referenceRaster(computeEye(signal, { ...manual, uiShown: 1 }));
    const histogram = referenceRaster(computeEye(signal, { ...manual, uiShown: 3 }));
    expect(histogram).toMatchObject({ xBins: 384, yBins: 256, xSpanUI: [0, 3], ySpanV: [-0.55, 0.55] });
    expect(histogram?.counts.reduce((sum, count) => sum + count, 0)).toBe(histogram?.pointCount);
    expect(histogram?.counts.reduce((max, count) => Math.max(max, count), 0)).toBe(histogram?.maxCount);
    expect(histogram?.pointCount).toBeGreaterThan(signal.value.length);
    expect(one?.pointCount).toBeGreaterThan(signal.value.length);
  });

  it.each([
    [1, 0, 1], [2, -0.5, 1.5], [3, 0, 3], [4, -0.5, 3.5],
    [5, 0, 5], [6, -0.5, 5.5], [7, 0, 7], [8, -0.5, 7.5],
  ])('centres the %i-UI fold on an eye', (uiShown, min, max) => {
    expect(eyeFoldWindow(uiShown)).toEqual([min, max]);
    const result = computeEye(cleanSignal, { ...manual, uiShown });
    expect(result.fold?.xSpanUI).toEqual([min, max]);
    const opening = result.overlay?.openings[0];
    const centre = (min + max) / 2;
    expect(opening?.height.x).toBeCloseTo(centre, 12);
    expect(opening?.width.x1).toBeCloseTo(centre - 0.5);
    expect(opening?.width.x2).toBeCloseTo(centre + 0.5);
  });

  it.each([1, 2, 3])('folds %i UI without missing or doubling edge columns', uiShown => {
    const xSpanUI = eyeFoldWindow(uiShown);
    const xBins = 4 * uiShown;
    for (const offset of [-xSpanUI[0], -xSpanUI[0] - 0.125]) {
      const time = Float64Array.from({ length: xBins + 1 }, (_, i) => i / 4);
      const value = time.map((_, i) => i === xBins ? 1 : 0);
      const capture = readCapture({ time, value });
      assert(capture && !('decreasingIndex' in capture));
      const { fold } = prepareEyeFold(capture, { offset, period: 1 }, [], xSpanUI);
      const histogram = foldEye(fold, { xBins, yBins: 1, xSpanUI, ySpanV: [0, 2] });
      assert(histogram);
      const [first, ...rest] = histogram.counts;
      expect(first).toBe(2);
      expect(rest).toEqual(Array(xBins - 1).fill(1));
    }
  });

  it('preserves differences between consecutive UIs in a multi-UI fold', () => {
    const time = Float64Array.from({ length: 256 }, (_, i) => i / 8 * cleanSignal.uiS);
    const value = time.map((_, i) => Math.floor(i / 8) % 2 === 0 ? -0.5 : 0.5);
    // Start the visible range one UI later and keep the same manual offset.
    for (const start of [0, 8]) {
      const histogram = referenceRaster(computeEye({ time: time.subarray(start), value: value.subarray(start) }, { ...manual, offsetS: 0 }));
      const lowRail = 11 * (histogram?.xBins ?? 0);
      expect(histogram?.counts[lowRail + 125]).toBeGreaterThan(0);
      expect(histogram?.counts[lowRail + 253]).toBe(0);
    }
  });

  it('clips paths to the visible window at the requested resolution without changing any measurement', () => {
    const signal = eyeSignal({ samplesPerUI: 8, noiseV: 0.025, jitterUI: 0.03, lowPassUI: 0.085 });
    const { fold, ...results } = computeEye(signal);
    assert(fold);
    const baseline = structuredClone(results);
    const full = foldEye(fold, { xBins: 640, yBins: 360, xSpanUI: fold.xSpanUI, ySpanV: fold.ySpanV });
    const zoom = { xBins: 900, yBins: 500, xSpanUI: [-0.15, 0.15], ySpanV: [-0.2, 0.2] } as const;
    const detail = foldEye(fold, zoom);
    expect(detail).toMatchObject(zoom);
    expect(detail?.counts.length).toBe(900 * 500);
    expect(detail?.pointCount).toBeGreaterThan(0);
    expect(full?.counts.length).toBe(640 * 360);
    expect(results).toEqual(baseline);
    expect(computeEye(signal).measurements).toEqual(baseline.measurements);
    expect(foldEye(fold, { ...zoom, ySpanV: [1, 2] })?.pointCount).toBe(0);
    expect(foldEye(fold, { ...zoom, xBins: 100_000 })).toBeNull();
    expect(foldEye(fold, { ...zoom, ySpanV: [0, Infinity] })).toBeNull();
  });

  it('draws through a narrow window between sparse samples and leaves longer gaps empty', () => {
    const phaseUI = Float64Array.of(0, 0.4, 1.9);
    const value = Float64Array.of(-1, 1, -1);
    const fold = { phaseUI, value, xSpanUI: [-0.5, 1.5], ySpanV: [-1, 1] } as const;
    const raster = { xBins: 20, yBins: 10, xSpanUI: [0.15, 0.25], ySpanV: [-0.2, 0.2] } as const;
    expect(foldEye(fold, raster)?.pointCount).toBeGreaterThanOrEqual(10);
    expect(foldEye(fold, { ...raster, xSpanUI: [0.9, 1] })?.pointCount).toBe(0);
  });

  it('folds one million samples at plot resolution in under two seconds', () => {
    const signal = eyeSignal({ symbols: 31_250, samplesPerUI: 32, noiseV: 0.017, jitterUI: 0.015 });
    const start = performance.now();
    const result = computeEye(signal);
    const measured = performance.now();
    const { fold } = result;
    assert(fold);
    const histogram = foldEye(fold, { xBins: 1200, yBins: 600, xSpanUI: fold.xSpanUI, ySpanV: fold.ySpanV });
    const finished = performance.now();
    console.info(`Eye engine, ${signal.time.length.toLocaleString()} samples: ${(measured - start).toFixed(1)} ms compute + ${(finished - measured).toFixed(1)} ms fold (1200 × 600)`);
    expect(histogram?.pointCount).toBeGreaterThan(signal.time.length);
    expect(finished - start).toBeLessThan(2000);
  });
});
