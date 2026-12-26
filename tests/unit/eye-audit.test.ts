import { describe, expect, it } from 'vitest';
import { computeEqualizer } from '../../src/domain/analysis/equalizer/compute';
import { computeEye } from '../../src/domain/analysis/eye';
import { describeEyeCard, eyeKeyNumbers } from '../../src/domain/analysis/eye/card-view';
import { measureEyeMask, resolveEyeMask } from '../../src/domain/analysis/eye/masks';
import { chooseLevels, levelHistogram } from '../../src/domain/analysis/eye/signal';
import type { EyeResult } from '../../src/domain/analysis/eye/types';
import { cachedEqualizerOutcome } from '../../src/domain/analysis/tools/equalizer';
import { equalizerTool } from '../../src/domain/analysis/tools/equalizer';
import type { Trace } from '../../src/types/trace';
import { eyeSignal } from './eye-signal';

const T = 1e-10;
const header = 'polygon,time_ui,amplitude';
const diamond = `# amplitude: normalized\n${header}\nd,0.1,0.5\nd,0.5,0.9\nd,0.9,0.5\nd,0.5,0.1`;

function noise(seed: number) {
  let s = seed;
  const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  return () => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next());
}

/** NRZ 0/1 with linear edges `ramp` UI wide, or passed through a one-pole filter of `tau` UI. */
function nrz({ symbols = 2000, spu = 32, ramp = 0.2, tau = 0, sigma = 0, amplitude = 1 } = {}) {
  let bits = 12345;
  const s = Array.from({ length: symbols }, () => (bits = (Math.imul(bits, 1103515245) + 12345) >>> 0) >>> 31);
  const g = noise(7);
  const time = new Float64Array(symbols * spu);
  const value = new Float64Array(symbols * spu);
  const a = tau ? Math.exp(-1 / (tau * spu)) : 0;
  let filtered = s[0] ?? 0;
  for (let i = 0; i < time.length; i++) {
    const u = i / spu - 0.3;
    const k = Math.max(0, Math.round(u));
    const before = s[k - 1] ?? s[0] ?? 0;
    const after = s[k] ?? s.at(-1) ?? 0;
    const f = tau ? (u >= k ? 1 : 0) : Math.max(0, Math.min(1, (u - k) / ramp + 0.5));
    const level = before + (after - before) * f;
    filtered = a * filtered + (1 - a) * level;
    time[i] = (i / spu) * T;
    value[i] = amplitude * ((tau ? filtered : level) + sigma * g());
  }
  return { time, value, symbols: s };
}

function maskOf(points: readonly (readonly [number, number])[], csv = diamond) {
  const mask = resolveEyeMask('imported', 'tx', csv);
  if (!mask || 'reason' in mask) throw new Error('no mask');
  return measureEyeMask({ phaseUI: Float64Array.from(points, p => p[0]), value: Float64Array.from(points, p => p[1]),
    xSpanUI: [-0.5, 1.5], ySpanV: [-1, 2] }, mask, 0, 0, 1);
}

describe('mask test of the line between samples', () => {
  it('fails a line that crosses the mask between two clean samples', () => {
    const result = maskOf([[0.2, 0.9], [0.5, -0.1]]);
    expect(result).toMatchObject({ hits: 1, passes: false });
    expect(result?.marks).toHaveLength(1);
    expect(result?.marginPercent).toBeLessThan(-30);
  });

  it('includes the line in the margin of a passing trace', () => {
    // Both ends are far out; the middle of the line passes nearer the corner at (0.1, 0.5).
    const apart = maskOf([[0, 0.1], [0, 0.1], [0.05, 0.9]]);
    const ends = Math.min(maskOf([[0, 0.1]])?.marginPercent ?? NaN, maskOf([[0.05, 0.9]])?.marginPercent ?? NaN);
    expect(apart?.passes).toBe(true);
    expect(apart?.marginPercent).toBeLessThan(ends);
  });

  it('checks a concave polygon the same way', () => {
    const notch = `# amplitude: normalized\n${header}\nn,0.3,0.2\nn,0.7,0.2\nn,0.7,0.8\nn,0.5,0.4\nn,0.3,0.8`;
    expect(maskOf([[0.2, 0.3], [0.8, 0.3]], notch)).toMatchObject({ hits: 1, passes: false });
    expect(maskOf([[0.2, 0.9], [0.8, 0.9]], notch)).toMatchObject({ hits: 0, passes: true });
  });

  it('does not pass late edges at 4 samples per UI', () => {
    // One edge in 40 is 0.3 UI late: at 4 samples per UI only the drawn line enters the mask.
    const spu = 4;
    const symbols = 800;
    const time = new Float64Array(symbols * spu);
    const value = new Float64Array(symbols * spu);
    for (let i = 0; i < time.length; i++) {
      const u = i / spu - 0.3;
      const k = Math.round(u);
      const late = k % 40 === 7 ? 0.3 : 0;
      const bit = (n: number) => Math.abs(n % 2);
      time[i] = (i / spu) * T;
      value[i] = bit(k - 1) + (bit(k) - bit(k - 1)) * Math.max(0, Math.min(1, (u - k - late) / 0.15 + 0.5));
    }
    const result = computeEye({ time, value }, { timing: 'manual', bitLengthS: T, offsetS: 0.3 * T, clock: 'constant',
      mask: { id: 'imported', point: 'tx', csv: diamond } });
    expect(result.mask?.passes).toBe(false);
  });
});

/** 0/1 straight-line waveform through `corners` (UI, level), repeated every `period` UI. */
function repeated(corners: readonly (readonly [number, number])[], period: number, repeats = 200, spu = 64) {
  const time = new Float64Array(period * repeats * spu);
  const value = new Float64Array(time.length);
  for (let i = 0; i < time.length; i++) {
    const u = (i / spu) % period;
    const next = corners.findIndex(([x]) => x > u);
    const [x0, y0] = corners[next - 1] ?? [0, 0];
    const [x1, y1] = corners[next] ?? [period, 0];
    time[i] = (i / spu) * T;
    value[i] = y0 + (y1 - y0) * ((u - x0) / (x1 - x0));
  }
  return { time, value };
}
const manual = { timing: 'manual', bitLengthS: T, offsetS: 0, clock: 'constant' } as const;

describe('edge times', () => {
  it('follows edges past the symbol centre', () => {
    // Runs of 8 with edges 3 UI wide: the 20% and 80% points lie well past the adjacent centres.
    const result = computeEye(repeated([[0, 0], [2.5, 0], [5.5, 1], [10.5, 1], [13.5, 0]], 16), manual);
    expect((result.measurements?.timing.riseTimeS ?? NaN) / T).toBeCloseTo(0.6 * 3, 2);
  });

  it('reads thresholds from settled levels on a slow channel', () => {
    // One pole of 0.45 UI: the true 20-80% time is 0.45 ln 4 = 0.624 UI. Symbol centres read 0.49.
    const result = computeEye(nrz({ tau: 0.45, symbols: 4000 }), { ...manual, offsetS: 0.3 * T });
    expect((result.measurements?.timing.riseTimeS ?? NaN) / T).toBeCloseTo(0.45 * Math.log(4), 2);
    expect((result.measurements?.timing.fallTimeS ?? NaN) / T).toBeCloseTo(0.45 * Math.log(4), 2);
    expect((result.measurements?.amplitude.settlingTimeS ?? NaN) / T).toBeCloseTo(0.45 * Math.log(10), 1);
    expect(result.measurements?.timing.levelsUnsettled).toBeUndefined();
  });

  it('warns when there are no long runs to settle in', () => {
    const result = computeEye(repeated([[0, 0], [0.9, 0], [1.1, 1], [1.9, 1], [2.1, 0]], 2, 800), manual);
    const rise = describeEyeCard(result).find(group => group.id === 'timing')?.rows.find(row => row.label === 'Rise time');
    expect(rise).toMatchObject({ tone: 'warning', detail: expect.stringContaining('no long runs') });
    expect(rise?.value).not.toBe('—');
  });

  it('gives a warned time when edges turn back first', () => {
    // Every other pulse turns back at 65% of the swing.
    const result = computeEye(repeated([[0, 0], [1.9, 0], [2.1, 1], [3.9, 1], [4.1, 0], [5.9, 0], [6.55, 0.65], [7.2, 0]], 8), { ...manual, levels: 'nrz' });
    expect(result.measurements?.timing.riseIncomplete).toBe(true);
    expect((result.measurements?.timing.riseTimeS ?? NaN) / T).toBeCloseTo(0.12, 1);
    const rise = describeEyeCard(result).find(group => group.id === 'timing')?.rows.find(row => row.label === 'Rise time');
    expect(rise).toMatchObject({ tone: 'warning', detail: expect.stringContaining('some edges turn back') });
    expect(rise?.value).not.toBe('—');
  });
});

describe('overshoot', () => {
  it('does not read noise as overshoot', () => {
    const result = computeEye(nrz({ sigma: 0.04, symbols: 4000 }));
    expect(result.measurements?.amplitude.overshootPercent).toBeLessThan(1.5);
    expect(result.measurements?.amplitude.undershootPercent).toBeLessThan(1.5);
  });

  it('still measures a real overshoot under noise', () => {
    const { time, value, symbols } = nrz({ sigma: 0.04, symbols: 4000 });
    // Each rising edge is followed by a 15% hump that has settled at the symbol centre.
    for (let i = 0; i < value.length; i++) {
      const u = i / 32 - 0.3;
      const k = Math.round(u);
      const d = u - k - 0.2;
      if (symbols[k] === 1 && symbols[k - 1] === 0 && Math.abs(d) < 0.1) value[i] = (value[i] ?? 0) + 0.15 * (1 - Math.abs(d) / 0.1);
    }
    const shown = computeEye({ time, value }).measurements?.amplitude.overshootPercent ?? NaN;
    expect(shown).toBeGreaterThan(8);
    expect(shown).toBeLessThan(17);
  });
});

describe('few edges', () => {
  it('gives overshoot from under 20 edges, with a warning', () => {
    // 8 pulses, each rising edge passing its level by 20%.
    const result = computeEye(repeated([[0, 0], [2.9, 0], [3.1, 1.2], [3.3, 1], [7.9, 1], [8.1, 0]], 16, 8), { ...manual, levels: 'nrz' });
    expect(result.measurements?.amplitude.overshootPercent).toBeGreaterThan(15);
    const row = describeEyeCard(result).find(group => group.id === 'amplitude')?.rows.find(item => item.label === 'Overshoot');
    expect(row).toMatchObject({ tone: 'warning', detail: expect.stringContaining('under 20 edges') });
  });
});

describe('noisy closed eyes', () => {
  /** PAM4 with random symbols, 0.2 UI edges and Gaussian noise of `sigma`. */
  function pam4(sigma: number, symbols = 4000, spu = 16) {
    let s = 5;
    const sent = Array.from({ length: symbols }, () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 30) / 3);
    const g = noise(11);
    const time = new Float64Array(symbols * spu);
    const value = new Float64Array(time.length);
    for (let i = 0; i < time.length; i++) {
      const u = i / spu - 0.5;
      const k = Math.max(0, Math.round(u));
      const before = sent[k - 1] ?? sent[0] ?? 0;
      time[i] = (i / spu) * T;
      value[i] = before + ((sent[k] ?? before) - before) * Math.max(0, Math.min(1, (u - k) / 0.2 + 0.5)) + sigma * g();
    }
    return { time, value };
  }
  const settings = { ...manual, offsetS: 0.5 * T, levels: 'pam4' } as const;

  it('reads closed, not a zero height with a wide opening', () => {
    const result = computeEye(pam4(0.055, 20_000), settings);
    const cells = eyeKeyNumbers(result, 'V', '1e-12', 'pam4');
    expect(cells.slice(0, 2).map(cell => cell.value)).toEqual(['closed', 'closed']);
    expect(cells.at(-1)?.value).toBe('≥ 1 UI');
  });

  it('keeps an open noisy eye open', () => {
    const result = computeEye(pam4(0.02), settings);
    for (const eye of result.measurements?.eyes ?? []) {
      expect(eye.heightV).toBeGreaterThan(0.15);
      expect(eye.heightV).toBeLessThan(0.33);
      expect(eye.overlapping).toBeUndefined();
    }
  });

  it('gives the worst of the measured eyes with a warning when one is missing', () => {
    const base = computeEye(pam4(0.02), settings);
    const measured = base.measurements;
    if (!measured) throw new Error('no measurements');
    const eyes = measured.eyes.map((eye, i) => i === 1 ? { ...eye, widthUI: null } : eye);
    const cell = eyeKeyNumbers({ ...base, measurements: { ...measured, eyes } }, 'V', '1e-12', 'pam4')[1];
    expect(cell?.value).not.toBe('—');
    expect(cell?.warning).toContain('2 of 3 eyes');
  });
});

describe('closed and missing eyes', () => {
  it('shows a closed bathtub as at least one UI, not exactly one', () => {
    const result: EyeResult = {
      ...computeEye(eyeSignal({ symbols: 512, samplesPerUI: 16 })),
      statistics: { ber: 1e-12, contours: [], eyes: [{ closed: true, rjS: 8e-12, djS: 0, tjS: T, widthS: 0, widthUI: 0 }] },
    };
    expect(eyeKeyNumbers(result).at(-1)?.value).toBe('≥ 1 UI');
    const group = describeEyeCard(result).find(item => item.id === 'statistics');
    expect(group?.summary).toBe('TJ ≥ 1 UI');
    expect(group?.rows.find(row => row.label.startsWith('Eye width'))?.value).toBe('closed');
  });

  it('does not give a worst PAM width that skips the closed eye', () => {
    const open = { heightV: 0.2, height3SigmaV: 0.1, widthUI: 0.5, widthS: 5e-11, qFactor: 8, centreUI: 0.5 };
    const shut = { ...open, heightV: null, widthUI: null, widthS: null };
    const base = computeEye(eyeSignal({ symbols: 512, samplesPerUI: 16 }));
    const measured = base.measurements;
    if (!measured) throw new Error('no measurements');
    const result: EyeResult = { ...base, measurements: { ...measured, eyes: [open, open, shut] },
      messages: [{ code: 'closed-eye', closedEyeCount: 1 }] };
    expect(eyeKeyNumbers(result, 'V', '1e-12', 'pam4').slice(0, 2).map(cell => cell.value)).toEqual(['closed', 'closed']);
  });
});

describe('forced PAM4 levels', () => {
  it('finds two close levels instead of splitting another in two', () => {
    const levels = [0, 1 / 3, 2 / 3, 0.7];
    const g = noise(3);
    let s = 99;
    const symbols = Array.from({ length: 20000 }, () => levels[(s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 30] ?? 0);
    const centres = symbols.map(level => level + 0.02 * g());
    const found = chooseLevels(levelHistogram(centres, -0.1, 0.8), 'pam4');
    found.forEach((level, i) => expect(level).toBeCloseTo(levels[i] ?? NaN, 1));
    expect((found[3] ?? 0) - (found[2] ?? 0)).toBeLessThan(0.07);
    expect((found[2] ?? 0) - (found[1] ?? 0)).toBeGreaterThan(0.25);
  });
});

const off = {
  bitRateMode: 'manual', bitRateGbps: 10, ctleEnabled: false, ctleForm: 'peaking', ctlePeakingDb: 0, ctlePeakFreqHz: 0,
  ctleSecondPoleHz: 0, ctleDcGainDb: 0, ctleZeroHz: 1e9, ctlePole1Hz: 1e9, ctlePole2Hz: 1e9, ctleZerosText: '',
  ctlePolesText: '', ctleGainDb: 0, ctleGainRefMode: 'dc', ctleGainRefFreqHz: 0, ffeEnabled: false, ffePreTaps: 1,
  ffePostTaps: 1, ffeWeightsText: '0,1,0', ffeSpacing: 'ui', ffeNormalize: false,
} as const;

describe('DFE on a millivolt trace', () => {
  const { time, value } = nrz({ spu: 16, amplitude: 600 });
  const data = Array.from(time, (t, i) => ({ freq: t, amp: value[i] ?? 0 }));

  it.each([['manual', '100'], ['usb-gen2-ref', '50']] as const)('applies %s taps as true millivolts', (mode, taps) => {
    const result = computeEqualizer(data, { ...off, dfeEnabled: true, dfeMode: mode, dfeTapCount: 1, dfeTapsText: taps, voltsPerUnit: 1e-3 });
    if (!result.ok) throw new Error(result.reason);
    const change = Math.max(...result.data.map(p => Math.abs(p.amp - (value[Math.round(p.freq / T * 16)] ?? 0))));
    expect(change).toBeCloseTo(Number(taps), 6);
    expect(result.dfeAppliedTapsVolts?.[0]).toBeCloseTo(Number(taps) / 1000, 9);
  });

  it('takes the unit from the source trace and warns on a current', () => {
    const params = { ...Object.fromEntries(Object.entries(equalizerTool.params).map(([key, spec]) => [key, spec.defaultValue])), bitRateMode: 'manual' as const, bitRateGbps: 10, dfeEnabled: true, dfeTapsText: '100' } as unknown as Parameters<typeof cachedEqualizerOutcome>[1];
    const trace = (y: string) => ({ id: y, name: y, domain: 'time', kind: 'raw', units: { x: 's', y }, data: [...data] }) as unknown as Trace;
    const millivolts = cachedEqualizerOutcome(trace('mV'), params);
    expect(millivolts.ok && millivolts.dfeAppliedTapsVolts?.[0]).toBeCloseTo(0.1, 9);
    const amps = cachedEqualizerOutcome(trace('A'), params);
    expect(amps).toMatchObject({ ok: true, warnings: [expect.stringContaining('not a voltage')] });
    expect(amps.ok && amps.dfeAppliedTapsVolts?.[0]).toBeCloseTo(0.1, 9);
  });
});

describe('measured CTLE with a long delay', () => {
  const channel = (delay: number, step = 40e6) => ({
    id: 't', name: 's21', domain: 'frequency', kind: 'raw', units: { y: 'dB' }, data: [{ freq: 0, amp: -6 }, { freq: 1, amp: -6 }],
    touchstoneNetwork: { parameterType: 'S', samples: Array.from({ length: Math.round(80e9 / step) + 1 }, (_, i) => {
      const f = i * step;
      return { freq: f, sMatrix: [[{ re: 0.5 * Math.cos(2 * Math.PI * f * delay), im: -0.5 * Math.sin(2 * Math.PI * f * delay) }]] };
    }) },
    networkSource: { row: 0, col: 0, family: 'S', view: 'dB', parameterLabel: 'S21' },
  }) as unknown as Trace;
  const { time, value } = nrz({ spu: 16 });
  const data = Array.from(time, (t, i) => ({ freq: t, amp: value[i] ?? 0 }));
  const run = (trace: Trace) => computeEqualizer(data, { ...off, ctleEnabled: true, ctleForm: 'from-trace', ctleTrace: trace });

  it.each([7e-9, 10e-9])('delays and halves the signal for %s s', delay => {
    const result = run(channel(delay));
    if (!result.ok) throw new Error(result.reason);
    const shift = Math.round(delay * 160e9);
    const errors = result.data.slice(100, -100).map(p => Math.abs(p.amp - 0.5 * (value[Math.round(p.freq * 160e9) - shift] ?? NaN)));
    expect(Math.max(...errors)).toBeLessThan(0.05);
  });

  const worst = (result: ReturnType<typeof run>, delay: number) => {
    if (!result.ok) throw new Error(result.reason);
    const shift = Math.round(delay * 160e9);
    return Math.max(...result.data.filter(p => Math.round(p.freq * 160e9) > shift + 100).slice(0, -100)
      .map(p => Math.abs(p.amp - 0.5 * (value[Math.round(p.freq * 160e9) - shift] ?? NaN))));
  };

  it('unwraps a delay that reads as negative, and says so', () => {
    const result = run(channel(20e-9));
    expect(worst(result, 20e-9)).toBeLessThan(0.05);
    expect(result).toMatchObject({ warnings: [expect.stringContaining('up to 12.50 ns')] });
  });

  it('states the limit when a delay wraps to a plausible one', () => {
    // 30 ns reads exactly like 5 ns at a 40 MHz step.
    const result = run(channel(30e-9));
    expect(worst(result, 5e-9)).toBeLessThan(0.05);
    expect(result).toMatchObject({ warnings: [expect.stringContaining('a longer path would read wrong')] });
  });

  it('applies a delay longer than half the capture, with a warning', () => {
    const result = run(channel(150e-9, 2.5e6));
    expect(worst(result, 150e-9)).toBeLessThan(0.05);
    expect(result.ok && result.warnings?.join(' ')).toContain('over half the capture');
  });
});
