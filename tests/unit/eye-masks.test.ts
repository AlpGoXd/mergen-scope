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

function maskFor(id = 'stm-16', csv = '') {
  const mask = resolveEyeMask(id, 'tx', csv);
  if (!mask) throw new Error('Missing mask');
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
});

describe('Counting hits and measuring margin', () => {
  it('measures a clean synthetic NRZ capture end to end', () => {
    const result = computeEye(eyeSignal({ symbols: 512, samplesPerUI: 16 }), {
      mask: { id: 'stm-16', point: 'tx', csv: '' },
    });
    expect(result.mask).toMatchObject({ hits: 0, hitRatio: 0, passes: true });
    expect(result.mask?.marginPercent).toBeGreaterThan(0);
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
