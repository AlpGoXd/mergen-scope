import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import {
  BATHTUB_FLOOR, bathtubTrace, eyeBerContour, fitDualDirac, inverseQ, jitterAtBer,
} from '../../src/domain/analysis/eye/statistics';
import { eyeSignal, gaussianNoise } from './eye-signal';

const ps = 1e-12;
const period = 100 * ps;
const model = { earlyS: -5 * ps, lateS: 5 * ps, rjS: ps };
const target = 1e-12;

describe('estimated eye statistics', () => {
  it.each([[1e-3, 3.090232], [1e-6, 4.753424], [1e-9, 5.997807], [1e-12, 7.034484], [1e-15, 7.941345]])(
    'evaluates inverse Q at %s', (p, q) => expect(inverseQ(p)).toBeCloseTo(q, 5),
  );

  it('recovers RJ and DJ from the two tails and preserves a crossing-time offset', () => {
    const noise = gaussianNoise(0x31df);
    const samples = Array.from({ length: 400_000 }, (_, i) => (2 + (i % 2 ? 5 : -5) + noise()) * ps);
    const fit = fitDualDirac([NaN, ...samples, Infinity]);
    if (!fit) throw new Error('Missing fit');
    expect(Math.abs(fit.rjS / ps - 1)).toBeLessThan(0.04);
    expect(Math.abs((fit.lateS - fit.earlyS) / ps - 10)).toBeLessThan(0.3);
    expect((fit.lateS + fit.earlyS) / (2 * ps)).toBeCloseTo(2, 1);
    expect(fitDualDirac(samples.slice(0, 100))).toBeNull();
    expect(fitDualDirac(Array<number>(2000).fill(0))).toBeNull();
  });

  it.each([1e-9, 1e-12, 1e-15])('uses the Bathtub opening to compute TJ at BER %s', ber => {
    const values = jitterAtBer(model, period, ber);
    const opening = bathtubTrace([model], period, ber).bathtub?.opening;
    if (!opening) throw new Error('Missing bathtub opening');
    const width = opening[1] - opening[0];
    expect(values.rjS).toBe(model.rjS);
    expect(values.djS / ps).toBeCloseTo(10, 9);
    expect(values.widthUI).toBe(width);
    expect(values.widthS).toBe(width * period);
    expect(values.tjS).toBe((1 - width) * period);
    expect(values.tjS).toBeLessThan(values.djS + 2 * inverseQ(ber) * model.rjS);
  });

  it('reports a zero width and one UI of TJ when the Bathtub is closed', () => {
    const closed = { ...model, rjS: 20 * ps };
    expect(bathtubTrace([closed], period, target).bathtub?.opening).toBeNull();
    expect(jitterAtBer(closed, period, target)).toMatchObject({ widthUI: 0, widthS: 0, tjS: period });
  });

  it('plots monotone walls, floors the BER, and includes the exact target crossings', () => {
    const output = bathtubTrace([model], period, target);
    const opening = output.bathtub?.opening;
    if (!opening) throw new Error('Missing bathtub opening');
    const [left, right] = opening;
    // Near the opening the earliest Dirac contributes negligibly to the left
    // wall and the latest contributes negligibly to the right. Each wall is
    // therefore a quarter of its dominant Gaussian tail.
    expect(left).toBeCloseTo(0.05 + inverseQ(4 * target) / 100, 7);
    expect(right).toBeCloseTo(1 - left, 12);
    expect(output.data.filter(point => point.amp === target).map(point => point.freq)).toEqual([left, right]);
    expect(output.data[0]?.freq).toBe(0);
    expect(output.data.at(-1)?.freq).toBe(1);
    expect(Math.min(...output.data.map(point => point.amp))).toBe(BATHTUB_FLOOR);
    for (let i = 1; i < output.data.length; i++) {
      const current = output.data[i];
      const previous = output.data[i - 1];
      if (!current || !previous) throw new Error('Missing bathtub point');
      expect(current.freq).toBeGreaterThan(previous.freq);
      if (current.freq <= 0.5) expect(current.amp).toBeLessThanOrEqual(previous.amp);
      else expect(current.amp).toBeGreaterThanOrEqual(previous.amp);
    }
    const shifted = { ...model, earlyS: model.earlyS + 10 * ps, lateS: model.lateS + 10 * ps };
    const pam = bathtubTrace([model, shifted], period, target).bathtub?.opening;
    if (!pam) throw new Error('Missing shared opening');
    expect(pam[1] - pam[0]).toBeCloseTo(right - left - 0.1, 7);
    expect(bathtubTrace([model, null], period, target).reason).toMatch(/Too few/);
  });

  it('narrows the contour with Gaussian rail noise and closes when the noise is too high', () => {
    const contour = eyeBerContour(model, period, target, 0, 1, 0.02, 0.03);
    if (!contour) throw new Error('Missing contour');
    const centre = contour.points.filter(point => Math.abs(point.x - 0.5) < 1e-9);
    const expectedQ = inverseQ(2 * target);
    expect(centre).toHaveLength(2);
    expect(centre[0]?.y).toBeCloseTo(0.02 * expectedQ, 7);
    expect(centre[1]?.y).toBeCloseTo(1 - 0.03 * expectedQ, 7);
    expect(Math.min(...contour.points.map(point => point.x))).toBeCloseTo(0.05 + inverseQ(4 * target) / 100, 7);
    expect(eyeBerContour(model, period, target, 0, 1, 0.09, 0.09)).toBeNull();
  });

  it('uses independent crossings and rail pairs for a multilevel eye', () => {
    const signal = eyeSignal({ symbols: 5500, samplesPerUI: 12, pam4: true, noiseV: 0.01, jitterUI: 0.015, fallDelayUI: 0.05 });
    const eye = computeEye(signal, { levels: 'pam4', timing: 'manual', offsetS: signal.offsetS, bitLengthS: period, clock: 'constant' });
    const stats = eye.statistics;
    expect(stats?.eyes).toHaveLength(3);
    expect(stats?.eyes.every(Boolean)).toBe(true);
    expect(new Set(stats?.eyes.map(eye => eye?.tjS)).size).toBe(3);
    expect(stats?.contours.every(Boolean)).toBe(true);
    expect(stats?.contours.map(contour => Math.sign(contour?.points[0]?.y ?? NaN))).toEqual([-1, -1, 1]);
  });
});
