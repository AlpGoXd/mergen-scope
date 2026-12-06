import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import { EYE_MASK_PRESETS, eyeMaskCsv, MASK_MAX_BYTES, measureEyeMask, parseEyeMaskCsv, parseEyeMaskEditor, resolveEyeMask } from '../../src/domain/analysis/eye/masks';
import type { MaskPoint } from '../../src/domain/analysis/eye/masks';
import type { EyeFold } from '../../src/domain/analysis/eye/types';
import { visibleEyeMask } from '../../src/domain/analysis/eye/eye-pane-model';
import { eyeSignal } from './eye-signal';

const header = 'polygon,time_ui,amplitude';
const box = '0.4,0.25\n0.6,0.25\n0.6,0.75\n0.4,0.75';

function fold(points: readonly MaskPoint[]): EyeFold {
  return { phaseUI: Float64Array.from(points, point => point[0]), value: Float64Array.from(points, point => point[1]),
    xSpanUI: [-0.5, 1.5], ySpanV: [-4, 10] };
}

function maskFor(id = 'stm-16', csv = '', bitRate?: number) {
  const mask = resolveEyeMask(id, 'tx', csv, bitRate);
  if (!mask || 'reason' in mask) throw new Error('Missing mask');
  return mask;
}

function expectDiamond(id: string, rate: number, heightMv: number, widthUI: number) {
  const mask = maskFor(id, '', rate * 1e9);
  expect(mask.amplitude).toBe('volts');
  expect(mask.test.rule).toEqual({ type: 'zero-hits' });
  expect(mask.test.regions).toEqual([{ kind: 'polygon', points: [
    [expect.closeTo(0.5 - widthUI / 2, 12), 0],
    [0.5, expect.closeTo(-heightMv / 2000, 12)],
    [expect.closeTo(0.5 + widthUI / 2, 12), 0],
    [0.5, expect.closeTo(heightMv / 2000, 12)],
  ] }]);
  return mask;
}

describe('Eye mask presets', () => {
  it.each([
    ['stm-1', 0.2, [[0.15, 0.5], [0.35, 0.2], [0.65, 0.2], [0.85, 0.5], [0.65, 0.8], [0.35, 0.8]]],
    ['stm-4', 0.2, [[0.25, 0.5], [0.4, 0.2], [0.6, 0.2], [0.75, 0.5], [0.6, 0.8], [0.4, 0.8]]],
    ['stm-16', 0.25, [[0.4, 0.25], [0.6, 0.25], [0.6, 0.75], [0.4, 0.75]]],
    ['10gbase', 0.4, [[0.25, 0.5], [0.4, 0.28], [0.45, 0.25], [0.55, 0.25], [0.6, 0.28],
      [0.75, 0.5], [0.6, 0.72], [0.55, 0.75], [0.45, 0.75], [0.4, 0.72]]],
  ] as const)('implements %s with the exact transmitter limits', (id, bar, points) => {
    const preset = EYE_MASK_PRESETS.find(item => item.id === id);
    expect(preset?.reference).toMatch(/Figure 2\/G\.957|chang_01_0109/);
    expect(preset?.testPoints.rx).toBeUndefined();
    expect(preset?.amplitude).toBe('normalized');
    expect(preset?.testPoints.tx).toEqual({ rule: { type: 'zero-hits' }, regions: [
      { kind: 'polygon', points }, { kind: 'upper', rail: 1, limit: 1 + bar }, { kind: 'lower', rail: 0, limit: -bar },
    ] });
  });

  it('uses the HDMI TP1 hexagon and swing limits for the transmitter', () => {
    const preset = EYE_MASK_PRESETS.find(item => item.id === 'hdmi-tmds-tp1');
    expect(preset?.testPoints.rx).toBeUndefined();
    expect(preset?.amplitude).toBe('volts');
    expect(preset?.testPoints.tx).toMatchObject({ rule: { type: 'zero-hits' } });
    expect(preset?.testPoints.tx?.regions).toEqual([
      { kind: 'polygon', points: [[0.15, 0], [0.25, -0.2], [0.75, -0.2], [0.85, 0], [0.75, 0.2], [0.25, 0.2]] },
      { kind: 'upper', limit: 0.78, rail: 0 },
      { kind: 'lower', limit: -0.78, rail: 0 },
    ]);
    const samples = fold([[0, 0.78], [0.25, 0.781], [0.75, -0.781], [0.99, -0.78]]);
    expect(measureEyeMask(samples, maskFor('hdmi-tmds-tp1'), 0, -0.4, 0.4))
      .toMatchObject({ hits: 2, passes: false, marks: [[0.25, 0.781], [0.75, -0.781]] });
  });

  it.each([
    ['tx', [[0.125, 0], [0.5, -0.4], [0.875, 0], [0.5, 0.4]]],
    ['rx', [[0.3, 0], [0.5, -0.0875], [0.7, 0], [0.5, 0.0875]]],
  ] as const)('selects the PCIe 1.x %s diamond without swing limits', (point, points) => {
    const mask = resolveEyeMask('pcie-1', point, '');
    if (!mask || 'reason' in mask) throw new Error('Missing PCIe mask');
    expect(mask?.amplitude).toBe('volts');
    expect(mask?.test.rule).toEqual({ type: 'zero-hits' });
    expect(mask?.test.regions).toEqual([{ kind: 'polygon', points }]);
  });

  it.each([
    [3.400001, 335, 0.6], [3.5, 335, 0.6], [3.711999, 335, 0.6],
    [3.712, 334.90484096, 0.6005534592], [4.5, 291.795, 0.5679], [5, 251.78, 0.5258],
    [5.94, 150, 0.4], [6, 150, 0.4],
  ])('uses the TMDS TP2_EQ diamond at %s Gb/s', (rate, heightMv, widthUI) => {
    const mask = expectDiamond('hdmi-tmds-tp2eq', rate, heightMv, widthUI);
    if (rate === 4.5) expect(mask.limits).toBe('At 4.50 Gb/s: ≥ 291.80 mV, ≥ 0.5679 UI');
  });

  it.each([3.3, 3.4, 6.000001, 10])('rejects %s Gb/s for HDMI 2.0 TP2_EQ', rate => {
    expect(resolveEyeMask('hdmi-tmds-tp2eq', 'tx', '', rate * 1e9)).toEqual({
      reason: `HDMI 2.0 TP2_EQ applies to 3.4–6.0 Gb/s; this eye is ${rate.toFixed(1)} Gb/s.`,
    });
  });

  it.each([
    [3, 150, 0.5], [6, 150, 0.4], [8, 135, 0.385], [10, 120, 0.37], [12, 100, 0.35],
  ])('uses the FRL %s Gb/s diamond including the ±1%% endpoints', (rate, heightMv, widthUI) => {
    const nominal = expectDiamond('hdmi-frl-tp2eq', rate, heightMv, widthUI);
    const tolerance = rate * 1e7;
    for (const offset of [-tolerance, tolerance]) {
      expect(resolveEyeMask('hdmi-frl-tp2eq', 'tx', '', rate * 1e9 + offset)).toEqual(nominal);
    }
    for (const offset of [-tolerance - 1, tolerance + 1]) {
      expect(resolveEyeMask('hdmi-frl-tp2eq', 'tx', '', rate * 1e9 + offset)).toHaveProperty('reason');
    }
  });

  it('explains why a non-FRL rate is rejected', () => {
    expect(resolveEyeMask('hdmi-frl-tp2eq', 'tx', '', 5e9)).toEqual({
      reason: 'FRL rates are 3, 6, 8, 10 and 12 Gb/s; this eye is 5.0 Gb/s.',
    });
  });

  it.each([
    [1, 'tx', 13, 0.525, [[0.075, 0], [0.375, 0.300], [0.625, 0.300], [0.925, 0], [0.625, -0.300], [0.375, -0.300]]],
    [2, 'tx', 14, 0.525, [[0.125, 0], [0.35, 0.175], [0.65, 0.175], [0.875, 0], [0.65, -0.175], [0.35, -0.175]]],
    [3, 'rx', 15, 0.575, [[0.10, 0], [0.40, 0.275], [0.60, 0.275], [0.90, 0], [0.60, -0.275], [0.40, -0.275]]],
    [4, 'rx', 16, 0.575, [[0.15, 0], [0.35, 0.150], [0.65, 0.150], [0.85, 0], [0.65, -0.150], [0.35, -0.150]]],
    [5, 'tx', 17, 0.525, [[0.05, 0], [0.35, 0.300], [0.65, 0.300], [0.95, 0], [0.65, -0.300], [0.35, -0.300]]],
    [6, 'rx', 18, 0.575, [[0.20, 0], [0.40, 0.150], [0.60, 0.150], [0.80, 0], [0.60, -0.150], [0.40, -0.150]]],
  ] as const)('implements USB 2.0 HS Template %s at the exact limits', (template, point, figure, bar, points) => {
    const id = `usb2-hs-template-${template}`;
    const preset = EYE_MASK_PRESETS.find(item => item.id === id);
    expect(preset).toMatchObject({
      name: `USB 2.0 HS Template ${template}`, group: 'USB', rate: '480 Mb/s', amplitude: 'volts',
      aliases: ['USB 2.0', 'High-speed', 'HS'], reference: expect.stringContaining(`§7.1.2.2, Figure 7-${figure}`),
    });
    const test = { rule: { type: 'zero-hits' }, regions: [
      { kind: 'polygon', points }, { kind: 'upper', rail: 0, limit: bar }, { kind: 'lower', rail: 0, limit: -bar },
    ] };
    expect(preset?.testPoints).toEqual({ [point]: test });
    expect(maskFor(id).test).toEqual(test);
  });

  it.each([
    [1, '5 GT/s', '≥ 100 mV, ≥ 0.34 UI', [[0.33, 0], [0.45, -0.05], [0.55, -0.05], [0.67, 0], [0.55, 0.05], [0.45, 0.05]]],
    [2, '10 GT/s', '≥ 70 mV, ≥ 0.329 UI', [[0.3355, 0], [0.45, -0.035], [0.55, -0.035], [0.6645, 0], [0.55, 0.035], [0.45, 0.035]]],
  ] as const)('implements the USB 3.2 Gen %s TP4 minimum opening', (generation, rate, limits, points) => {
    const id = `usb3-gen${generation}-tp4`;
    const preset = EYE_MASK_PRESETS.find(item => item.id === id);
    expect(preset).toMatchObject({
      name: `USB 3.2 Gen ${generation} (TP4, after EQ)`, group: 'USB', rate,
      aliases: ['USB 3.0', 'USB 3.1', 'SuperSpeed', 'SuperSpeed+', '5 Gb/s', '10 Gb/s'],
      hint: expect.stringContaining('Eye width is 1 − TJ (Table 6-20).'),
    });
    expect(maskFor(id)).toMatchObject({
      amplitude: 'volts', limits, reference: expect.stringContaining('§6.6.1 Figure 6-17 and §6.7.3 Table 6-20'),
      test: { rule: { type: 'zero-hits' }, allowPolygonBoundary: true, regions: [{ kind: 'polygon', points }] },
    });
  });
});

describe('Counting hits and measuring margin', () => {
  it.each([[0.2, true], [0.04, false]])('evaluates a ±%s V eye against the 6 Gb/s FRL mask', (rail, passes) => {
    const { time, value } = eyeSignal({ symbols: 512, samplesPerUI: 16 });
    const result = computeEye({ time: time.map(t => t * (10 / 6)), value: value.map(sample => sample * 2 * rail) }, {
      mask: { id: 'hdmi-frl-tp2eq', point: 'tx', csv: '' },
    });
    expect(result.timing?.bitRate).toBeCloseTo(6e9, -7);
    expect(result.maskInfo).toEqual({ id: 'hdmi-frl-tp2eq', limits: 'At 6.00 Gb/s: ≥ 150 mV, ≥ 0.40 UI' });
    expect(result.mask?.passes).toBe(passes);
    if (passes) expect(result.mask?.hits).toBe(0);
    else expect(result.mask?.hits).toBeGreaterThan(0);
  });

  it('measures a clean synthetic NRZ capture end to end', () => {
    const result = computeEye(eyeSignal({ symbols: 512, samplesPerUI: 16 }), {
      mask: { id: 'stm-16', point: 'tx', csv: '' },
    });
    expect(result.mask).toMatchObject({ hits: 0, hitRatio: 0, passes: true });
    expect(result.mask?.marginPercent).toBeGreaterThan(0);
  });

  it.each(['hdmi-tmds-tp1', 'pcie-1'])('passes %s TX with a clean ±0.4 V NRZ eye', id => {
    const { time, value } = eyeSignal({ symbols: 512, samplesPerUI: 16 });
    const result = computeEye({ time, value: value.map(sample => sample * 0.8) }, { mask: { id, point: 'tx', csv: '' } });
    expect(result.mask).toMatchObject({ hits: 0, hitRatio: 0, passes: true });
  });

  it('fails PCIe 1.x RX with a clean ±0.06 V NRZ eye', () => {
    const { time, value } = eyeSignal({ symbols: 512, samplesPerUI: 16 });
    const result = computeEye({ time, value: value.map(sample => sample * 0.12) }, { mask: { id: 'pcie-1', point: 'rx', csv: '' } });
    expect(result.mask?.passes).toBe(false);
    expect(result.mask?.hits).toBeGreaterThan(0);
  });

  it('accepts the exact PCIe TX minimum and counts samples inside it', () => {
    const mask = maskFor('pcie-1');
    const samples = fold([[0.5, -0.4], [0.5, 0.4], [0.125, 0], [0.875, 0]]);
    expect(measureEyeMask(samples, mask, 0, -0.4, 0.4)).toMatchObject({ hits: 0, passes: true, marginPercent: 0 });
    expect(measureEyeMask(fold([[0.5, 0.399]]), mask, 0, -0.4, 0.4)).toMatchObject({ hits: 1, passes: false });
  });

  it('passes a 480 Mb/s volts eye just outside USB Template 1 and fails one just inside it', () => {
    const { time, value } = eyeSignal({ symbols: 512, samplesPerUI: 32 });
    const mask = { id: 'usb2-hs-template-1', point: 'tx', csv: '' } as const;
    const at = (rail: number) => computeEye({
      time: time.map(t => t * (10e9 / 480e6)), value: value.map(sample => sample * 2 * rail),
    }, { mask }).mask;
    expect(at(0.301)).toMatchObject({ passes: true, hits: 0 });
    const inside = at(0.299);
    expect(inside?.passes).toBe(false);
    expect(inside?.hits).toBeGreaterThan(0);
  });

  it('accepts the USB 3.2 Gen 1 boundary at 0.45 UI and counts samples just inside it', () => {
    const mask = maskFor('usb3-gen1-tp4');
    const boundary = fold([[0.45, -0.05], [0.45, 0.05]]);
    expect(measureEyeMask(boundary, mask, 0, -0.05, 0.05)).toMatchObject({ hits: 0, passes: true, marginPercent: 0 });
    const inside = fold([[0.45, -0.049], [0.45, 0.049]]);
    expect(measureEyeMask(inside, mask, 0, -0.05, 0.05)).toMatchObject({ hits: 2, passes: false });
  });

  it('centres absolute preset coordinates at the mid level and preserves their voltages as swing changes', () => {
    const mask = maskFor('hdmi-tmds-tp1');
    const expected = [
      { kind: 'polygon', points: [[0.15, 2], [0.25, 1.8], [0.75, 1.8], [0.85, 2], [0.75, 2.2], [0.25, 2.2]] },
      { kind: 'upper', limit: expect.closeTo(2.78, 12) },
      { kind: 'lower', limit: expect.closeTo(1.22, 12) },
    ];
    const samples = fold([[0.5, 2.3]]);
    expect(measureEyeMask(samples, mask, 0, 1.5, 2.5)).toMatchObject({ hits: 0, regions: expected });
    expect(measureEyeMask(samples, mask, 0, 1, 3)).toMatchObject({ hits: 0, regions: expected });
  });

  it('counts actual samples once across UIs, even when the opening is closed', () => {
    const samples = fold([[0.625, 0.5], [1.625, 0.5], [2.625, 1.26], [3.625, -0.26], [4.625, 0], [5.625, 1.25],
      [6.625, -0.25], [7, NaN], [NaN, 0.5]]);
    const result = measureEyeMask(samples, maskFor(), 0.125, 0, 1);
    expect(result).toMatchObject({ hits: 4, hitRatio: 4 / 7, passes: false, marginPercent: -100 });
    expect(result?.marks).toEqual([[0.625, 0.5], [-0.375, 0.5], [0.625, 1.26], [-0.375, -0.26]]);
    if (!result) throw new Error('Missing mask results');
    const visible = visibleEyeMask(result, { x: { min: 0, max: 1.5 }, y: { min: -0.3, max: 1.3 } });
    expect(visible.polygons[1]?.[0]).toEqual([0.525, 0.25]);
    expect(visible.bars).toContainEqual({ limit: 1.25, top: 1.3, bottom: 1.25 });
    expect(visible.marks).toEqual([[0.625, 0.5], [0.625, 1.26]]);
  });

  it('finds analytic growth and shrink margins and respects a permitted hit ratio', () => {
    const preset = maskFor();
    const at = (y: number) => measureEyeMask(fold([[0.5, y], [0.5, 1]]), preset, 0, 0, 1);
    for (const [y, expected] of [[0.875, 50], [0.8125, 25], [0.75, 0], [0.625, -50]] as const) {
      expect(at(y)?.marginPercent).toBeCloseTo(expected, 8);
    }
    // The upper bar is at 1 + 0.25 / scale. At 1.125 V the bar reaches it at scale 2.
    expect(at(1.125)?.marginPercent).toBeCloseTo(100, 8);
    const ratioMask = { ...preset, test: { ...preset.test, rule: { type: 'hit-ratio', maxRatio: 0.25 } as const } };
    const result = measureEyeMask(fold([[0.5, 0.5], [0.5, 0.8125], [0.5, 0.875], [0.5, 1]]), ratioMask, 0, 0, 1);
    expect(result).toMatchObject({ hits: 1, hitRatio: 0.25, passes: true });
    expect(result?.marginPercent).toBeCloseTo(25, 8);
    const stricter = { ...ratioMask, test: { ...ratioMask.test, rule: { type: 'hit-ratio', maxRatio: 0.2 } as const } };
    expect(measureEyeMask(fold([[0.5, 0.5], [0.5, 0.8125], [0.5, 0.875], [0.5, 1]]), stricter, 0, 0, 1))
      .toMatchObject({ passes: false, marginPercent: -100 });
    expect(measureEyeMask(fold([]), preset, 0, 0, 1)).toBeNull();
    expect(measureEyeMask(fold([[0.5, 0.5]]), preset, 0, 1, 1)).toBeNull();
  });

  it('maps normalized amplitudes to the rail span and absolute voltages to the mid level', () => {
    const parsed = parseEyeMaskEditor('normalized', [box]);
    if (!parsed.mask) throw new Error(parsed.error);
    const normalized = maskFor('custom', eyeMaskCsv(parsed.mask));
    const volts = maskFor('imported', eyeMaskCsv({ ...parsed.mask, amplitude: 'volts' }));
    const samples = fold([[0.5, 4], [0.5, 4.5], [0.5, 6.5]]);
    const normalizedResult = measureEyeMask(samples, normalized, 0, 2, 10);
    expect(normalizedResult).toMatchObject({ hits: 3, regions: [
      { kind: 'polygon', points: [[0.4, 4], [0.6, 4], [0.6, 8], [0.4, 8]] },
    ] });
    expect(measureEyeMask(samples, volts, 0, 2, 10)).toMatchObject({ hits: 1, regions: [
      { kind: 'polygon', points: [[0.4, 6.25], [0.6, 6.25], [0.6, 6.75], [0.4, 6.75]] },
    ] });
    expect(measureEyeMask(fold([[0.5, 6500]]), volts, 0, 2000, 10000, 1000)?.hits).toBe(1);
    expect(measureEyeMask(samples, volts, 0, 2, 10, null)).toBeNull();
  });

  it('uses a monotonic margin for concave custom shapes', () => {
    const parsed = parseEyeMaskEditor('normalized', ['0.25,0.25\n0.75,0.25\n0.5,0.5\n0.75,0.75\n0.25,0.75']);
    if (!parsed.mask) throw new Error(parsed.error);
    const mask = maskFor('custom', eyeMaskCsv(parsed.mask));
    expect(measureEyeMask(fold([[0.125, 0.5]]), mask, 0, 0, 1)?.marginPercent).toBeCloseTo(50);
    expect(measureEyeMask(fold([[0.375, 0.5]]), mask, 0, 0, 1)?.marginPercent).toBeCloseTo(-50);
  });
});

describe('Eye mask CSV', () => {
  it('parses named and interleaved polygons, optional mode, CRLF, BOM and a repeated first point', () => {
    const csv = `\uFEFF# amplitude: volts\r\n${header}\r\na,0,-.1\r\nb,0,1\r\na,1,-1e-1\r\nb,1,1\r\na,.5,.1\r\nb,.5,2\r\na,0,-.1\r\na,1,-.1\r\na,0,-.1`;
    const parsed = parseEyeMaskCsv(csv);
    expect(parsed.mask?.amplitude).toBe('volts');
    expect(parsed.mask?.polygons[1]).toEqual([[0, 1], [1, 1], [0.5, 2]]);
    if (!parsed.mask) throw new Error(parsed.error);
    expect(parseEyeMaskCsv(eyeMaskCsv(parsed.mask))).toEqual(parsed);
    expect(parseEyeMaskCsv(`${header}\n1,0,.1\n1,1,.1\n1,.5,.4`).mask?.amplitude).toBe('normalized');
  });

  it.each([
    ['', /columns/],
    [`# amplitude: db\n${header}`, /amplitude header/],
    [`${header}\n1,0.2,NaN`, /row 2/],
    [`${header}\n1,0x01,1`, /row 2/],
    [`${header}\n1,1.2,1`, /0 to 1 UI/],
    [`${header}\n1,0,11`, /-10 to 10/],
    [`${header}\n1,0,0\n1,0,0\n1,1,1`, /3 different/],
    [`${header}\n1,0,0\n1,.5,.5\n1,1,1`, /nonzero area/],
    [`${header}\n${'1,0,0\n'.repeat(257)}`, /256 points/],
    [`${header}\n${Array.from({ length: 65 }, (_, i) => `${i},0,0`).join('\n')}`, /64 polygons/],
    [' '.repeat(MASK_MAX_BYTES + 1), /1 MB/],
  ])('rejects malformed and oversized input (%#)', (text, error) => {
    expect(parseEyeMaskCsv(text).error).toMatch(error);
  });
});
