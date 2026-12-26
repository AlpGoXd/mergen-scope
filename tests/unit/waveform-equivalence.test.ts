import { describe, expect, it } from 'vitest';
import { measureWaveform } from '../../src/domain/analysis/waveform';
import { measureWaveform as measureWaveformRef } from './fixtures/waveform-reference';
import type { DataPoint } from '../../src/types/trace';

function expectEquivalent(data: readonly DataPoint[]) {
  const expected = measureWaveformRef(data);
  const actual = measureWaveform(data);
  expect(actual).toEqual(expected);
  return actual;
}

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(seed: number): () => number {
  const uniform = mulberry32(seed);
  return () => {
    const u1 = Math.max(1e-12, 1 - uniform());
    const u2 = uniform();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

function sampled(n: number, dt: number, f: (t: number, i: number) => number): DataPoint[] {
  const out = new Array<DataPoint>(n);
  for (let i = 0; i < n; i++) {
    const t = i * dt;
    out[i] = { freq: t, amp: f(t, i) };
  }
  return out;
}

describe('measureWaveform equivalence', () => {
  it('1. matches on a sine wave', () => {
    const data = sampled(5000, 1e-6, t => Math.sin(2 * Math.PI * 1000 * t));
    const r = expectEquivalent(data);
    expect(r).not.toBeNull();
    expect(r?.frequency).toBeCloseTo(1000, 6);
  });

  it('2. matches on a square wave with 30% duty cycle', () => {
    const data = sampled(2000, 1e-6, (_t, i) => (i % 100) < 30 ? 2 : -1);
    const r = expectEquivalent(data);
    expect(r).not.toBeNull();
    expect(r?.dutyCycle).toBeCloseTo(30, 6);
  });

  it('3. matches on a pulse train and overshoot variant', () => {
    const pulse = sampled(2500, 1e-7, (_t, i) => (i % 250) < 25 ? 3.3 : 0);
    const rPulse = expectEquivalent(pulse);
    expect(rPulse).not.toBeNull();

    const overshoot = sampled(2500, 1e-7, (_t, i) => {
      const phase = i % 250;
      if (phase === 0) return 4.1;
      return phase < 25 ? 3.3 : 0;
    });
    const rOver = expectEquivalent(overshoot);
    expect(rOver).not.toBeNull();
    expect(rOver?.overshoot ?? 0).toBeGreaterThan(0);
  });

  it('4. matches on noisy square waves (Gaussian and widen = 1 spread)', () => {
    const nextGauss = gaussian(42);
    // Deliberately unlike the reference: it took max and min as the levels of a noisy square wave.
    const noisyGauss = sampled(2000, 1e-6, (_t, i) => ((i % 100) < 50 ? 1 : 0) + 0.08 * nextGauss());
    const measured = measureWaveform(noisyGauss);
    expect(measured?.top).toBeCloseTo(1, 1);
    expect(measured?.base).toBeCloseTo(0, 1);
    expect(measured?.riseTime).toBeNull();

    // Spread each state uniformly across 3 adjacent histogram bins (bin width = 0.0106)
    // so the single mode bin holds < 40 % while the 3-bin widened band (widen = 1) holds >= 40 %.
    const nextUniform = mulberry32(123);
    const noisyWiden = sampled(2000, 1e-6, (_t, i) => ((i % 100) < 50 ? 1 : 0) + (nextUniform() - 0.5) * 0.03);
    // Its noise peaks are not overshoot, which the reference reported.
    expect(measureWaveform(noisyWiden)).toEqual({ ...measureWaveformRef(noisyWiden), overshoot: null, noisy: 'overshoot' });
  });

  it('5. matches on a sawtooth wave', () => {
    const data = sampled(3000, 1e-6, (_t, i) => ((i % 100) / 99) * 2 - 1);
    expect(expectEquivalent(data)).not.toBeNull();
  });

  it('6. matches on a single rising edge (RC step)', () => {
    const data = sampled(5200, 1e-8, t => t < 2e-6 ? 0 : 1 - Math.exp(-(t - 2e-6) / 1e-6));
    const r = expectEquivalent(data);
    expect(r).not.toBeNull();
    expect(r?.risingEdge).not.toBeNull();
    expect(r?.fallTime).toBeNull();
    expect(r?.period).toBeNull();
  });

  it('7. matches on a single falling edge and 1-rising + 2-falling fallback', () => {
    const singleFall = sampled(3000, 1e-8, t => t < 1e-6 ? 1 : Math.exp(-(t - 1e-6) / 5e-7));
    const rSingle = expectEquivalent(singleFall);
    expect(rSingle).not.toBeNull();
    expect(rSingle?.fallTime).not.toBeNull();
    expect(rSingle?.riseTime).toBeNull();
    expect(rSingle?.period).toBeNull();

    const oneRiseTwoFall = sampled(400, 1e-6, (_t, i) => (i < 100 ? 1 : i < 200 ? 0 : i < 300 ? 1 : 0));
    const rFallback = expectEquivalent(oneRiseTwoFall);
    expect(rFallback).not.toBeNull();
    expect(rFallback?.period).not.toBeNull();
    expect(rFallback?.periodSpan).toBeNull();
    expect(rFallback?.dutyCycle).toBeNull();
  });

  it('8. matches on flat traces (+0, -0, non-zero)', () => {
    const nonZero = expectEquivalent(sampled(10, 1e-6, () => 3.25));
    expect(nonZero?.vpp).toBe(0);
    expect(nonZero?.frequency).toBeNull();

    const posZero = expectEquivalent(sampled(10, 1e-6, () => 0));
    expect(posZero?.vpp).toBe(0);
    expect(posZero?.frequency).toBeNull();

    const negZero = expectEquivalent(sampled(10, 1e-6, () => -0));
    expect(negZero?.vpp).toBe(0);
    expect(negZero?.frequency).toBeNull();
    expect(Object.is(negZero?.max, -0)).toBe(true);
  });

  it('9. matches on two-sample traces including tiny epsilon step', () => {
    expect(expectEquivalent([{ freq: 0, amp: 0 }, { freq: 1, amp: 1 }])).not.toBeNull();
    expect(expectEquivalent([{ freq: 0, amp: 1 }, { freq: 1, amp: 0 }])).not.toBeNull();
    expect(expectEquivalent([{ freq: 0, amp: 2 }, { freq: 1, amp: 2 }])).not.toBeNull();
    expect(expectEquivalent([{ freq: 0, amp: 1 }, { freq: 1, amp: 1 + Number.EPSILON }])).not.toBeNull();
  });

  it('10. matches on empty, single-sample, and < 2 finite traces', () => {
    expect(expectEquivalent([])).toBeNull();
    expect(expectEquivalent([{ freq: 0, amp: 1 }])).toBeNull();
    expect(expectEquivalent([
      { freq: NaN, amp: 1 },
      { freq: 1, amp: NaN },
      { freq: Infinity, amp: 2 },
      { freq: 2, amp: -Infinity },
    ])).toBeNull();
    expect(expectEquivalent([
      { freq: 0, amp: 1 },
      { freq: NaN, amp: 2 },
      { freq: 2, amp: Infinity },
    ])).toBeNull();
  });

  it('11. matches on offset traces with NaN and ±Infinity at start, middle, and ends', () => {
    const base = sampled(500, 1e-6, (_t, i) => (i % 100) < 50 ? 4 : 2);
    const badStart: DataPoint[] = [
      { freq: NaN, amp: 2 },
      { freq: -Infinity, amp: 4 },
      ...base,
    ];
    const badMid: DataPoint[] = [
      ...base.slice(0, 250),
      { freq: 250e-6, amp: NaN },
      { freq: Infinity, amp: 3 },
      { freq: 251e-6, amp: -Infinity },
      ...base.slice(250),
    ];
    const badEnds: DataPoint[] = [
      { freq: 0, amp: Infinity },
      ...base,
      { freq: 500e-6, amp: NaN },
      { freq: Infinity, amp: 2 },
    ];
    const badAll: DataPoint[] = [
      { freq: NaN, amp: 2 },
      { freq: 0, amp: NaN },
      ...base.slice(0, 250),
      { freq: Infinity, amp: 4 },
      { freq: 0, amp: -Infinity },
      ...base.slice(250),
      { freq: -Infinity, amp: 3 },
      { freq: 0, amp: Infinity },
    ];

    expect(expectEquivalent(badStart)).not.toBeNull();
    expect(expectEquivalent(badMid)).not.toBeNull();
    expect(expectEquivalent(badEnds)).not.toBeNull();
    expect(expectEquivalent(badAll)).not.toBeNull();
  });

  it('12. matches on internal corner cases (wiggle, mode ties, zero amplitude, start-high, huge span)', () => {
    // (a) Exact threshold samples with a non-monotonic wiggle inside a rising transition
    const wiggle: DataPoint[] = [
      { freq: 0, amp: 0 },
      { freq: 1, amp: 0 },
      { freq: 2, amp: 0 },
      { freq: 3, amp: 0 },
      { freq: 4, amp: 0.1 }, // exact low
      { freq: 5, amp: 0.5 }, // exact mid
      { freq: 6, amp: 0.3 }, // dip back below mid
      { freq: 7, amp: 0.5 }, // exact mid again
      { freq: 8, amp: 0.9 }, // exact high
      { freq: 9, amp: 1 },
      { freq: 10, amp: 1 },
      { freq: 11, amp: 1 },
      { freq: 12, amp: 1 },
    ];
    expect(expectEquivalent(wiggle)).not.toBeNull();

    // (b) Histogram mode tie (equal counts in bin 0 vs bin 30 on lower, and bin 70 vs bin 99 on upper)
    const tie: DataPoint[] = [
      ...sampled(10, 1e-6, () => 0),
      ...sampled(10, 1e-6, (_, i) => 0.3 + i * 0).map((p, i) => ({ freq: (10 + i) * 1e-6, amp: p.amp })),
      ...sampled(10, 1e-6, () => 0.7).map((p, i) => ({ freq: (20 + i) * 1e-6, amp: p.amp })),
      ...sampled(10, 1e-6, () => 1.0).map((p, i) => ({ freq: (30 + i) * 1e-6, amp: p.amp })),
    ];
    expect(expectEquivalent(tie)).not.toBeNull();

    // (c) Zero amplitude after top === base (mid rounding makes base and top equal while vpp > 0)
    const zeroAmp: DataPoint[] = [
      { freq: 0, amp: 0 },
      ...Array.from({ length: 6 }, (_, i) => ({ freq: i + 1, amp: 1 - Number.EPSILON / 2 })),
      ...Array.from({ length: 6 }, (_, i) => ({ freq: i + 7, amp: 1 })),
      { freq: 99, amp: 2 },
    ];
    expect(expectEquivalent(zeroAmp)).not.toBeNull();

    // (d) Start-high multi-period square (falling[0] precedes rising[0])
    const startHigh = sampled(1000, 1e-6, (_t, i) => (i % 100) < 50 ? 1 : 0);
    expect(expectEquivalent(startHigh)).not.toBeNull();

    // (e) Huge span causing (v - min) / span -> Infinity / Infinity = NaN in stateLevel
    const hugeSpan: DataPoint[] = [
      { freq: 0, amp: -1e308 },
      { freq: 1, amp: -1e308 },
      { freq: 2, amp: 1e308 },
      { freq: 3, amp: 1e308 },
      { freq: 4, amp: -1e308 },
    ];
    expect(expectEquivalent(hugeSpan)).not.toBeNull();
  });

  it('13. matches on a 3,000,000-sample sine wave', { timeout: 30_000 }, () => {
    const n = 3_000_000;
    const dt = 1e-6;
    const f = 10_000;
    const data = sampled(n, dt, t => Math.sin(2 * Math.PI * f * t));

    const t0Ref = performance.now();
    const expected = measureWaveformRef(data);
    const refMs = performance.now() - t0Ref;

    const t0Opt = performance.now();
    const actual = measureWaveform(data);
    const optMs = performance.now() - t0Opt;

    console.log(`[waveform 3M sine] ref=${refMs.toFixed(1)} ms, sut=${optMs.toFixed(1)} ms`);
    expect(actual).toEqual(expected);
  });
});
