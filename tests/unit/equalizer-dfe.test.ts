import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import {
  DFE_MODES,
  MAX_DFE_TAPS,
  USB_GEN2_DFE_MAX_MV,
  USB_GEN2_DFE_MIN_MV,
  USB_GEN2_DFE_SOURCE,
  applyDfe,
  buildDfeSummary,
  defaultDfeTapsMv,
  estimateDfeTapsFromPulse,
  parseDfeTapsMv,
  resizeDfeTapsMv,
  serializeDfeTapsMv,
} from '../../src/domain/analysis/equalizer/dfe';
import type { DfeParams } from '../../src/domain/analysis/equalizer/dfe';

const BIT_RATE = 10e9;
const UI = 1 / BIT_RATE;
const OFFSET_UI = 0.31;
const SAMPLES_PER_UI = 32;

/** Pulse response sampled at integer UI offsets (volts per unit symbol), cosine-interpolated between knots. */
interface Pulse {
  readonly pre?: number;
  readonly h0: number;
  readonly post: readonly number[];
}

function pulseAt(pulse: Pulse, tau: number): number {
  const knots = [pulse.pre ?? 0, pulse.h0, ...pulse.post, 0];
  const first = -1;
  const position = tau - first;
  if (position <= 0 || position >= knots.length - 1) return 0;
  const index = Math.floor(position);
  const fraction = position - index;
  const a = knots[index] ?? 0;
  const b = knots[index + 1] ?? 0;
  return a + (b - a) * (1 - Math.cos(Math.PI * fraction)) / 2;
}

function prbs7(): number[] {
  const bits: number[] = [];
  let state = 0x7f;
  for (let i = 0; i < 127; i++) {
    const out = (state >> 6) & 1;
    state = ((state << 1) | (out ^ ((state >> 5) & 1))) & 0x7f;
    bits.push(out);
  }
  return bits;
}

/** Repeating symbol pattern in the range −1..+1, rendered through `pulse`. */
function render(symbols: readonly number[], repeats: number, pulse: Pulse, noise = 0) {
  const count = symbols.length * repeats;
  const length = count * SAMPLES_PER_UI;
  const time = new Float64Array(length);
  const value = new Float64Array(length);
  let seed = 0x1234abcd;
  for (let i = 0; i < length; i++) {
    const t = i / SAMPLES_PER_UI * UI;
    time[i] = t;
    const v = (t / UI - OFFSET_UI) - 0.5;
    let sum = 0;
    for (let n = Math.ceil(v - 3); n <= Math.floor(v + 1); n++) {
      const symbol = symbols[((n % symbols.length) + symbols.length) % symbols.length] ?? 0;
      sum += symbol * pulseAt(pulse, v - n);
    }
    if (noise > 0) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      sum += noise * ((seed / 2 ** 32) - 0.5);
    }
    value[i] = sum;
  }
  return { time, value };
}

const NRZ_SYMBOLS = prbs7().map(bit => (bit ? 1 : -1));
const ISI_PULSE: Pulse = { h0: 0.5, post: [0.12, 0.04] };

function nrzCapture(pulse: Pulse = ISI_PULSE) {
  return render(NRZ_SYMBOLS, 8, pulse);
}

function eyeHeight(time: Float64Array, value: Float64Array): number {
  const eye = computeEye({ time, value }, { levels: 'nrz', timing: 'auto' });
  return eye.measurements?.amplitude.eyeHeightV ?? NaN;
}

function params(overrides: Partial<DfeParams> = {}): DfeParams {
  return { mode: 'manual', tapCount: 2, tapsMv: [120, 40], ...overrides };
}

function centreValue(time: Float64Array, value: Float64Array, centreS: number): number {
  let j = 0;
  while (j + 2 < time.length && (time[j + 1] ?? Infinity) < centreS) j++;
  const t1 = time[j] ?? 0;
  const t2 = time[j + 1] ?? t1;
  const v1 = value[j] ?? 0;
  const v2 = value[j + 1] ?? v1;
  return v1 + (v2 - v1) * (centreS - t1) / (t2 - t1);
}

describe('DFE tap helpers', () => {
  it('exports the documented constants', () => {
    expect(DFE_MODES).toEqual(['manual', 'auto', 'usb-gen2-ref']);
    expect(MAX_DFE_TAPS).toBe(8);
    expect(USB_GEN2_DFE_MIN_MV).toBe(0);
    expect(USB_GEN2_DFE_MAX_MV).toBe(50);
    expect(USB_GEN2_DFE_SOURCE).toContain('§6.8.2.2.2');
    expect(USB_GEN2_DFE_SOURCE).toContain('Equation 15');
  });

  it('builds default taps', () => {
    expect(defaultDfeTapsMv()).toEqual([20]);
    expect(defaultDfeTapsMv(3)).toEqual([20, 0, 0]);
    expect(defaultDfeTapsMv(99)).toHaveLength(MAX_DFE_TAPS);
    expect(defaultDfeTapsMv(0)).toEqual([20]);
  });

  it('serialises and parses taps, including the Unicode minus', () => {
    expect(serializeDfeTapsMv([25, 8.1234567, -2, Number.NaN])).toBe('25,8.123,-2,0');
    expect(parseDfeTapsMv('25, 8, −2', 3)).toEqual([25, 8, -2]);
    expect(parseDfeTapsMv('25', 3)).toEqual([25, 0, 0]);
    expect(parseDfeTapsMv('25, 8, 2, 7', 2)).toEqual([25, 8]);
    expect(parseDfeTapsMv('abc, 5', 2)).toEqual([5, 0]);
    expect(parseDfeTapsMv('', 2)).toEqual([20, 0]);
    expect(parseDfeTapsMv('1,2,3', 99)).toHaveLength(MAX_DFE_TAPS);
  });

  it('resizes taps while keeping existing values', () => {
    expect(resizeDfeTapsMv([25, 8], 4)).toEqual([25, 8, 0, 0]);
    expect(resizeDfeTapsMv([25, 8, 2], 1)).toEqual([25]);
    expect(resizeDfeTapsMv([], 2)).toEqual([20, 0]);
    expect(resizeDfeTapsMv([1, 2], 50)).toHaveLength(MAX_DFE_TAPS);
  });

  it('summarises the applied taps', () => {
    expect(buildDfeSummary(false, 'manual', [0.025])).toBe('Off');
    expect(buildDfeSummary(true, 'manual', [0.025])).toBe('1 tap · d1 25.0 mV');
    expect(buildDfeSummary(true, 'usb-gen2-ref', [0.03])).toBe('USB Gen 2 · d1 30.0 mV');
    expect(buildDfeSummary(true, 'auto', [0.025, 0.008, 0.002])).toBe('Auto 3 taps · 25 / 8 / 2 mV');
    expect(buildDfeSummary(true, 'manual', [0.12, 0.04])).toBe('2 taps · 120 / 40 mV');
    expect(buildDfeSummary(true, 'manual', [0.01, -0.002, 0, 0, 0.001])).toBe('5 taps · 10 / −2 / 0 / 0 / … mV');
    expect(buildDfeSummary(true, 'auto', [-0.0125])).toBe('Auto 1 tap · d1 −12.5 mV');
  });
});

describe('manual DFE', () => {
  it('cancels known post-cursor ISI and opens the eye', () => {
    const { time, value } = nrzCapture();
    const before = eyeHeight(time, value);
    const result = applyDfe(time, value, BIT_RATE, params());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tapSource).toBe('manual');
    expect(result.appliedTapsVolts[0]).toBeCloseTo(0.12, 12);
    expect(result.appliedTapsVolts[1]).toBeCloseTo(0.04, 12);
    expect(result.settlingUi).toBe(2);
    expect(result.levelCount).toBe(2);
    expect(result.output).toHaveLength(value.length);
    expect(result.uiCount).toBeGreaterThan(1000);
    const after = eyeHeight(time, result.output);
    expect(before).toBeGreaterThan(0.55);
    expect(before).toBeLessThan(0.75);
    // Ideal: 2·h0 = 1.0 V against 2·(h0 − h1 − h2) = 0.68 V before.
    expect(after).toBeGreaterThan(before + 0.2);
    expect(after).toBeGreaterThan(0.9);
  });

  it('leaves the waveform unchanged for zero taps', () => {
    const { time, value } = nrzCapture();
    const result = applyDfe(time, value, BIT_RATE, params({ tapCount: 1, tapsMv: [0] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.settlingUi).toBe(0);
    expect(Array.from(result.output)).toEqual(Array.from(value));
  });

  it('pads missing taps with zero and does not modify the input', () => {
    const { time, value } = nrzCapture();
    const snapshot = Array.from(value);
    const result = applyDfe(time, value, BIT_RATE, params({ tapCount: 3, tapsMv: [120] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.appliedTapsVolts).toEqual([0.12, 0, 0]);
    expect(Array.from(value)).toEqual(snapshot);
  });

  it('works when the capture does not start at t = 0', () => {
    const { time, value } = nrzCapture();
    const shifted = time.map(t => t + 3.7e-6);
    const result = applyDfe(shifted, value, BIT_RATE, params());
    const reference = applyDfe(time, value, BIT_RATE, params());
    expect(result.ok && reference.ok).toBe(true);
    if (!result.ok || !reference.ok) return;
    expect(eyeHeight(shifted, result.output)).toBeCloseTo(eyeHeight(time, reference.output), 6);
  });
});

describe('auto DFE', () => {
  it('recovers h+1 and h+2 from a PRBS by least squares', () => {
    const { time, value } = nrzCapture();
    const estimate = estimateDfeTapsFromPulse(time, value, BIT_RATE, 2);
    expect(estimate.ok).toBe(true);
    if (!estimate.ok) return;
    expect(estimate.source).toBe('ls');
    expect(estimate.mainCursorVolts).toBeCloseTo(0.5, 2);
    expect(estimate.tapsVolts).toHaveLength(2);
    expect(estimate.tapsVolts[0]).toBeGreaterThan(0.12 * 0.95);
    expect(estimate.tapsVolts[0]).toBeLessThan(0.12 * 1.05);
    expect(estimate.tapsVolts[1]).toBeGreaterThan(0.04 * 0.95);
    expect(estimate.tapsVolts[1]).toBeLessThan(0.04 * 1.05);
    expect(estimate.isolatedPulseCount).toBeGreaterThan(0);
  });

  it('measures the isolated pulse response with the pulse method', () => {
    const { time, value } = nrzCapture();
    const estimate = estimateDfeTapsFromPulse(time, value, BIT_RATE, 2, { method: 'pulse' });
    expect(estimate.ok).toBe(true);
    if (!estimate.ok) return;
    expect(estimate.source).toBe('pulse');
    expect(estimate.mainCursorVolts).toBeCloseTo(0.5, 2);
    expect(estimate.tapsVolts[0]).toBeCloseTo(0.12, 2);
    expect(estimate.tapsVolts[1]).toBeCloseTo(0.04, 2);
    expect(estimate.isolatedPulseCount).toBeGreaterThanOrEqual(2);
  });

  it('falls back to isolated pulses when the pattern is too regular for least squares', () => {
    // 1 0 0 repeated: the shifted symbol columns sum to the constant column.
    const { time, value } = render([1, -1, -1], 40, ISI_PULSE);
    const estimate = estimateDfeTapsFromPulse(time, value, BIT_RATE, 1);
    expect(estimate.ok).toBe(true);
    if (!estimate.ok) return;
    expect(estimate.source).toBe('pulse');
    expect(estimate.isolatedPulseCount).toBeGreaterThan(10);
    expect(estimate.tapsVolts[0]).toBeGreaterThan(0);
    const forcedLs = estimateDfeTapsFromPulse(time, value, BIT_RATE, 1, { method: 'ls' });
    expect(forcedLs.ok).toBe(false);
  });

  it('is accurate with a pre-cursor, noise and up to 8 taps', () => {
    const pulse: Pulse = { pre: 0.06, h0: 0.5, post: [0.12, 0.04, 0.02, 0.01] };
    const { time, value } = render(NRZ_SYMBOLS, 8, pulse, 0.01);
    const estimate = estimateDfeTapsFromPulse(time, value, BIT_RATE, MAX_DFE_TAPS);
    expect(estimate.ok).toBe(true);
    if (!estimate.ok) return;
    expect(estimate.tapsVolts).toHaveLength(MAX_DFE_TAPS);
    expect(estimate.tapsVolts[0]).toBeCloseTo(0.12, 1);
    expect(estimate.tapsVolts[1]).toBeCloseTo(0.04, 1);
    expect(estimate.tapsVolts[2]).toBeCloseTo(0.02, 1);
    expect(Math.abs(estimate.tapsVolts[7] ?? 1)).toBeLessThan(0.02);
  });

  it('estimates taps for a PAM4 signal', () => {
    let state = 0x2468ace1;
    const symbols = Array.from({ length: 1200 }, () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return -1 + 2 * Math.floor(state / 2 ** 32 * 4) / 3;
    });
    const { time, value } = render(symbols, 1, { h0: 0.3, post: [0.06] });
    const estimate = estimateDfeTapsFromPulse(time, value, BIT_RATE, 1);
    expect(estimate.ok).toBe(true);
    if (!estimate.ok) return;
    expect(estimate.mainCursorVolts).toBeCloseTo(0.3, 1);
    expect(estimate.tapsVolts[0]).toBeCloseTo(0.06, 2);
    const applied = applyDfe(time, value, BIT_RATE, { mode: 'auto', tapCount: 1, tapsMv: [] });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.levelCount).toBe(4);
  });

  it('applies the estimated taps and opens the eye', () => {
    const { time, value } = nrzCapture();
    const before = eyeHeight(time, value);
    const result = applyDfe(time, value, BIT_RATE, { mode: 'auto', tapCount: 2, tapsMv: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tapSource).toBe('auto-ls');
    expect(result.appliedTapsVolts[0]).toBeCloseTo(0.12, 2);
    expect(result.appliedTapsVolts[1]).toBeCloseTo(0.04, 2);
    expect(eyeHeight(time, result.output)).toBeGreaterThan(before + 0.2);
  });

  it('reports a reason when the taps cannot be estimated', () => {
    const { time, value } = render([1, -1], 60, ISI_PULSE);
    const result = applyDfe(time, value, BIT_RATE, { mode: 'auto', tapCount: 2, tapsMv: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
    expect(estimateDfeTapsFromPulse(time, value, BIT_RATE, 2).ok).toBe(false);
  });

  it('rejects an invalid tap count', () => {
    const { time, value } = nrzCapture();
    expect(estimateDfeTapsFromPulse(time, value, BIT_RATE, 0).ok).toBe(false);
    expect(estimateDfeTapsFromPulse(time, value, BIT_RATE, MAX_DFE_TAPS + 1).ok).toBe(false);
    expect(estimateDfeTapsFromPulse(time, value, BIT_RATE, 1.5).ok).toBe(false);
  });
});

describe('USB 3.2 Gen 2 one-tap reference DFE', () => {
  const usbPulse: Pulse = { h0: 0.5, post: [0.04] };

  it('clamps d1 to 0–50 mV', () => {
    const { time, value } = render(NRZ_SYMBOLS, 8, usbPulse);
    const high = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 5, tapsMv: [80] });
    const low = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [-10] });
    const inside = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [30] });
    expect(high.ok && low.ok && inside.ok).toBe(true);
    if (!high.ok || !low.ok || !inside.ok) return;
    expect(high.appliedTapsVolts).toEqual([0.05]);
    expect(low.appliedTapsVolts).toEqual([0]);
    expect(inside.appliedTapsVolts[0]).toBeCloseTo(0.03, 12);
    expect(high.tapSource).toBe('usb-gen2-ref');
    expect(low.settlingUi).toBe(0);
    expect(Array.from(low.output)).toEqual(Array.from(value));
    expect(inside.levelCount).toBe(2);
  });

  it('implements y(t) = x(t) − d1·sgn(y(t − UI))', () => {
    const { time, value } = render(NRZ_SYMBOLS, 8, usbPulse);
    const d1 = 0.03;
    const result = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [30] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const boundary = OFFSET_UI * UI;
    let checked = 0;
    let negative = 0;
    let positive = 0;
    for (let i = 0; i < time.length; i++) {
      const t = time[i] ?? 0;
      const n = Math.floor((t - boundary) / UI);
      const phase = (t - boundary) / UI - n;
      if (n < 2 || n > NRZ_SYMBOLS.length * 8 - 3 || phase < 0.2 || phase > 0.8) continue;
      const previousCentre = boundary + (n - 0.5) * UI;
      const decision = centreValue(time, result.output, previousCentre) >= 0 ? 1 : -1;
      expect((result.output[i] ?? 0) - ((value[i] ?? 0) - d1 * decision)).toBeCloseTo(0, 12);
      if (decision < 0) negative++;
      else positive++;
      checked++;
    }
    expect(checked).toBeGreaterThan(5000);
    expect(negative).toBeGreaterThan(1000);
    expect(positive).toBeGreaterThan(1000);
  });

  it('picks d1 inside 0–50 mV with usbAutoD1', () => {
    const { time, value } = render(NRZ_SYMBOLS, 8, usbPulse);
    const auto = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [0], usbAutoD1: true });
    expect(auto.ok).toBe(true);
    if (!auto.ok) return;
    expect(auto.tapSource).toBe('usb-gen2-ref-auto');
    expect(auto.appliedTapsVolts).toHaveLength(1);
    const d1 = auto.appliedTapsVolts[0] ?? NaN;
    expect(d1).toBeGreaterThan(0.04 * 0.95);
    expect(d1).toBeLessThan(0.04 * 1.05);
    const none = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [0] });
    const max = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [50] });
    if (!none.ok || !max.ok) throw new Error('expected USB DFE to succeed');
    const best = eyeHeight(time, auto.output);
    expect(best).toBeGreaterThan(eyeHeight(time, none.output));
    expect(best).toBeGreaterThan(eyeHeight(time, max.output));
  });

  it('clamps an automatic d1 that is larger than 50 mV', () => {
    const { time, value } = render(NRZ_SYMBOLS, 8, { h0: 0.5, post: [0.12] });
    const auto = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [], usbAutoD1: true });
    expect(auto.ok).toBe(true);
    if (auto.ok) expect(auto.appliedTapsVolts).toEqual([0.05]);
  });

  it('clamps an automatic d1 that is negative to zero', () => {
    const { time, value } = render(NRZ_SYMBOLS, 8, { h0: 0.5, post: [-0.03] });
    const auto = applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [], usbAutoD1: true });
    expect(auto.ok).toBe(true);
    if (auto.ok) expect(auto.appliedTapsVolts).toEqual([0]);
  });

  it('rejects a non-finite explicit d1', () => {
    const { time, value } = render(NRZ_SYMBOLS, 8, usbPulse);
    expect(applyDfe(time, value, BIT_RATE, { mode: 'usb-gen2-ref', tapCount: 1, tapsMv: [Number.NaN] }).ok).toBe(false);
  });
});

describe('DFE input validation', () => {
  it('rejects empty, short and mismatched input', () => {
    expect(applyDfe(new Float64Array(0), new Float64Array(0), BIT_RATE, params()).ok).toBe(false);
    const short = applyDfe(new Float64Array([0, 1e-11, 2e-11]), new Float64Array([0, 1, 0]), BIT_RATE, params());
    expect(short.ok).toBe(false);
    const { time, value } = nrzCapture();
    expect(applyDfe(time, value.subarray(0, 10), BIT_RATE, params()).ok).toBe(false);
    expect(estimateDfeTapsFromPulse(new Float64Array(0), new Float64Array(0), BIT_RATE, 1).ok).toBe(false);
  });

  it('rejects a flat signal', () => {
    const time = Float64Array.from({ length: 2000 }, (_, i) => i * UI / SAMPLES_PER_UI);
    const flat = new Float64Array(2000).fill(0.3);
    const result = applyDfe(time, flat, BIT_RATE, params());
    expect(result.ok).toBe(false);
    expect(estimateDfeTapsFromPulse(time, flat, BIT_RATE, 1).ok).toBe(false);
  });

  it('rejects too few edges', () => {
    const { time, value } = render([1, 1, 1, 1, -1, -1, -1, -1], 1, ISI_PULSE);
    expect(applyDfe(time, value, BIT_RATE, params()).ok).toBe(false);
  });

  it('rejects a bad bit rate, tap count and mode', () => {
    const { time, value } = nrzCapture();
    expect(applyDfe(time, value, 0, params()).ok).toBe(false);
    expect(applyDfe(time, value, Number.NaN, params()).ok).toBe(false);
    expect(applyDfe(time, value, -BIT_RATE, params()).ok).toBe(false);
    expect(applyDfe(time, value, BIT_RATE, params({ tapCount: 0 })).ok).toBe(false);
    expect(applyDfe(time, value, BIT_RATE, params({ tapCount: MAX_DFE_TAPS + 1 })).ok).toBe(false);
    expect(applyDfe(time, value, BIT_RATE, params({ tapsMv: [Number.NaN, 0] })).ok).toBe(false);
    expect(applyDfe(time, value, BIT_RATE, { ...params(), mode: 'bogus' as never }).ok).toBe(false);
  });

  it('rejects a bit rate that does not match the edges', () => {
    const { time, value } = nrzCapture();
    const result = applyDfe(time, value, BIT_RATE * 1.37, params());
    expect(result.ok).toBe(false);
  });

  it('rejects unsorted time', () => {
    const { time, value } = nrzCapture();
    const bad = time.slice();
    bad[100] = bad[50] ?? 0;
    expect(applyDfe(bad, value, BIT_RATE, params()).ok).toBe(false);
  });
});
