import { describe, expect, it } from 'vitest';
import {
  computeLogMarkerHitTolerance,
  computeMarkerHitTolerance,
  computeNearestPixelDist,
  distanceToCurve,
  findMarkerAt,
  nearestCurveIndex,
  withinXAxisTolerance,
} from '../../src/domain/chart/marker-placement';

describe('marker hit tolerance', () => {
  const bounds = { min: 100, max: 1100 };

  it('uses a seven-pixel radius at full zoom', () => {
    expect(computeMarkerHitTolerance(500, 1000, bounds)).toBe(14);
    expect(computeMarkerHitTolerance(500, 1000, null)).toBe(14);
  });

  it('approaches a three-pixel radius at deep zoom', () => {
    expect(computeMarkerHitTolerance(500, 1, bounds)).toBeCloseTo(0.006008, 10);
  });

  it('uses 0.006 of the span for zero or non-finite width', () => {
    expect(computeMarkerHitTolerance(0, 1000, bounds)).toBe(6);
    expect(computeMarkerHitTolerance(NaN, 1000, bounds)).toBe(6);
  });

  it('floors the pixel-derived tolerance at one millionth of the visible span', () => {
    expect(computeMarkerHitTolerance(10_000_000, 1000, bounds)).toBe(0.001);
  });
});

describe('X axis hit tolerance', () => {
  it('uses the same pixel radius near the low and high ends of a log axis', () => {
    const view = { min: 1e4, max: 1e10 };
    const tolerance = computeLogMarkerHitTolerance(600, view, view);
    expect(tolerance).toBeCloseTo(0.07);
    for (const freq of [1e5, 1e9]) {
      expect(withinXAxisTolerance(freq, freq * 10 ** 0.06, tolerance, 'log')).toBe(true);
      expect(withinXAxisTolerance(freq, freq * 10 ** 0.08, tolerance, 'log')).toBe(false);
    }
    expect(withinXAxisTolerance(0, 1e5, tolerance, 'log')).toBe(false);
    expect(computeLogMarkerHitTolerance(600, { min: 0, max: 10 }, view)).toBe(0);
  });
});

describe('marker under the pointer', () => {
  const upper = { id: 'upper', centre: { x: 100, y: 60 } };
  const lower = { id: 'lower', centre: { x: 100, y: 200 } };

  it('needs the pointer near the marker, not only at its frequency', () => {
    expect(findMarkerAt([upper, lower], { x: 100, y: 130 })).toBeUndefined();
    expect(findMarkerAt([upper, lower], { x: 104, y: 205 })).toBe(lower);
    expect(findMarkerAt([lower, upper], { x: 98, y: 55 })).toBe(upper);
  });

  it('takes the nearest of two close markers, and the one on top when they coincide', () => {
    const near = { id: 'near', centre: { x: 110, y: 60 } };
    expect(findMarkerAt([upper, near], { x: 107, y: 60 })).toBe(near);
    const twin = { id: 'twin', centre: { x: 100, y: 60 } };
    expect(findMarkerAt([upper, twin], { x: 100, y: 60 })).toBe(twin);
  });

  it('takes a marker by its tag, above it or below it near the top edge, but a glyph wins', () => {
    const tagged = { centre: { x: 100, y: 100 }, tag: 'M1 1 GHz' };
    expect(findMarkerAt([tagged], { x: 125, y: 80 })).toBe(tagged);
    expect(findMarkerAt([{ ...tagged, tag: null }], { x: 125, y: 80 })).toBeUndefined();
    const top = { centre: { x: 100, y: 10 }, tag: 'M1 1 GHz' };
    expect(findMarkerAt([top], { x: 125, y: 20 })).toBe(top);
    const under = { centre: { x: 100, y: 80 } };
    expect(findMarkerAt([under, tagged], { x: 100, y: 80 })).toBe(under);
  });

  it('skips markers the axes cannot show', () => {
    expect(findMarkerAt([{ centre: null, tag: 'M1' }], { x: 0, y: 0 })).toBeUndefined();
  });
});

describe('curve under the pointer', () => {
  const identity = (value: number) => value;
  const line = (amp: number) => ({ bands: [[{ freq: 0, amp }, { freq: 100, amp }]] });
  const pick = (curves: Parameters<typeof nearestCurveIndex>[0], x: number, y: number, preferred?: number) =>
    nearestCurveIndex(curves, { x, y }, identity, identity, undefined, preferred);

  it('picks the nearest of three curves', () => {
    const curves = [line(20), line(50), line(80)];
    expect(pick(curves, 50, 25)).toBe(0);
    expect(pick(curves, 50, 60)).toBe(1);
    expect(pick(curves, 50, 500)).toBe(2);
  });

  it('uses the distance to the drawn line, so a steep edge beats a flat curve further away', () => {
    const steep = { bands: [[{ freq: 0, amp: 0 }, { freq: 50, amp: 0 }, { freq: 52, amp: 100 }, { freq: 100, amp: 100 }]] };
    // At X 48 the steep curve is 60 px below the pointer, but its edge is only about 3 px to the right.
    expect(pick([line(80), steep], 48, 60)).toBe(1);
  });

  it('prefers the given curve only where curves lie on top of each other', () => {
    expect(pick([line(50), line(50.5)], 50, 50, 1)).toBe(1);
    expect(pick([line(50), line(55)], 50, 50, 1)).toBe(0);
  });

  it('leaves gaps between bands and at samples the axis cannot show', () => {
    const gap = { bands: [[{ freq: 0, amp: 50 }, { freq: 10, amp: 50 }], [{ freq: 90, amp: 50 }, { freq: 100, amp: 50 }]] };
    expect(pick([gap, line(70)], 50, 52)).toBe(1);
    const log = (value: number) => value > 0 ? Math.log10(value) * 10 : null;
    expect(nearestCurveIndex([{ bands: [[{ freq: 1, amp: 0 }, { freq: 100, amp: 0 }]] }, { bands: [[{ freq: 1, amp: 10 }, { freq: 100, amp: 10 }]] }],
      { x: 10, y: 0 }, log, log)).toBe(1);
  });

  it('ignores what lies outside the visible Y range, also for a curve that is partly visible', () => {
    const view = { top: 0, bottom: 100 };
    const pickInView = (curves: Parameters<typeof nearestCurveIndex>[0], x: number, y: number) =>
      nearestCurveIndex(curves, { x, y }, identity, identity, view);
    expect(pickInView([line(-3), line(60)], 50, 2)).toBe(1);
    expect(pickInView([line(-3), line(130)], 50, 2)).toBeNull();
    // Enters the plot at X 90; at X 50 it is just above the top edge.
    const entering = { bands: [[{ freq: 0, amp: -10 }, { freq: 80, amp: -10 }, { freq: 100, amp: 10 }]] };
    expect(pickInView([entering, line(30)], 50, 2)).toBe(1);
    expect(pickInView([entering, line(60)], 92, 4)).toBe(0);
  });

  it('returns null without a drawable curve', () => {
    expect(pick([], 0, 0)).toBeNull();
    expect(pick([{ bands: [[{ freq: 1, amp: NaN }]] }], 0, 0)).toBeNull();
  });

  it('matches a full scan on random curves and stays fast on a million samples', () => {
    const data = Array.from({ length: 400 }, (_, index) => ({ freq: index, amp: 100 + 90 * Math.sin(index * index * 0.01) }));
    for (let x = -20; x < 420; x += 13) for (const y of [0, 90, 210]) {
      let full = Infinity;
      for (let index = 1; index < data.length; index++) {
        const a = data[index - 1], b = data[index];
        if (!a || !b) continue;
        const dx = b.freq - a.freq, dy = b.amp - a.amp;
        const along = Math.max(0, Math.min(1, ((x - a.freq) * dx + (y - a.amp) * dy) / (dx * dx + dy * dy)));
        full = Math.min(full, Math.hypot(a.freq + dx * along - x, a.amp + dy * along - y));
      }
      expect(distanceToCurve(data, { x, y }, identity, identity)).toBeCloseTo(full, 9);
    }
    const million = Array.from({ length: 1_000_000 }, (_, index) => ({ freq: index, amp: 50 }));
    const visited: number[] = [];
    distanceToCurve(million, { x: 500, y: 60 }, value => { visited.push(1); return value / 1000; }, identity);
    expect(visited.length).toBeLessThan(80_000);
  });
});

describe('nearest marker sample pixel distance', () => {
  const data = [{ freq: 100, amp: 0 }, { freq: 200, amp: 0 }] as const;

  it('measures distance to samples at both plot edges', () => {
    expect(computeNearestPixelDist(data, 100, 100, 200, 200)).toBe(0);
    expect(computeNearestPixelDist(data, 200, 100, 200, 200)).toBe(0);
    expect(computeNearestPixelDist(data, 105, 100, 200, 200)).toBe(10);
    expect(computeNearestPixelDist(data, 195, 100, 200, 200)).toBe(10);
  });

  it('includes samples just outside either plot edge without clamping', () => {
    expect(computeNearestPixelDist(data, 105, 105, 195, 180)).toBe(10);
    expect(computeNearestPixelDist(data, 195, 105, 195, 180)).toBe(10);
  });

  it('disables snapping below 20 pixels of average spacing', () => {
    const threeSamples = [data[0], { freq: 150, amp: 0 }, data[1]];
    expect(computeNearestPixelDist(threeSamples, 125, 100, 200, 39)).toBe(Infinity);
    expect(computeNearestPixelDist(threeSamples, 125, 100, 200, 40)).toBe(10);
  });

  it('preserves degenerate width, domain, and sample handling', () => {
    expect(computeNearestPixelDist(data, 105, 100, 200, 0)).toBe(Infinity);
    expect(computeNearestPixelDist(data, 105, 100, 100, 200)).toBe(Infinity);
    expect(computeNearestPixelDist([], 105, 100, 200, 200)).toBe(Infinity);
    expect(computeNearestPixelDist(data, NaN, 100, 200, 200)).toBe(Infinity);
    expect(computeNearestPixelDist(data, 105, 100, 200, NaN)).toBeNaN();
  });
});
