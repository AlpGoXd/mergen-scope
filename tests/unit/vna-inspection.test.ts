import { describe, expect, it } from 'vitest';
import { inspectSweep, nearestSample } from '../../src/domain/vna-inspection';
import type { TouchstoneNetwork, TouchstoneSample } from '../../src/types/touchstone';

const sample = (freq: number, re: number, im = 0): TouchstoneSample => ({
  freq, sMatrix: [[{ re, im }]],
});

function network(samples: TouchstoneSample[], portCount = 1): TouchstoneNetwork {
  return {
    portCount, samples, parameterType: 'S', freqUnit: 'Hz', dataFormat: 'RI',
    referenceOhms: Array.from({ length: portCount }, () => 50), comments: [],
    matrixFormat: 'full', version: 1,
  };
}

describe('VNA sweep inspection', () => {
  it('sorts actual samples and finds the lowest-frequency tied minimum without mutating the source', () => {
    const samples = [sample(30, 0.5), sample(20, 0, -0.25), sample(10, 0.25)];
    const { points, best } = inspectSweep(network(samples));
    expect(samples.map(point => point.freq)).toEqual([30, 20, 10]);
    expect(points.map(point => point.hz)).toEqual([10, 20, 30]);
    expect(best).toBe(points[0]);
    expect(best?.swr).toBeCloseTo(5 / 3);
    expect(best?.returnLoss).toBeCloseTo(12.0412);
    expect(points[1]?.phaseDeg).toBe(-90);
    expect(points[0]?.transmissionDb).toBeNull();
  });

  it('handles perfect match, full reflection, and reflection gain explicitly', () => {
    const { points, best } = inspectSweep(network([sample(1, 0), sample(2, 1), sample(3, 2)]));
    expect(best).toMatchObject({ hz: 1, swr: 1, returnLoss: Infinity, phaseDeg: null });
    expect(points[1]).toMatchObject({ swr: Infinity, returnLoss: 0 });
    expect(points[2]?.swr).toBeNull();
    expect(points[2]?.returnLoss).toBeCloseTo(-6.0206);
    expect(inspectSweep(network([sample(2, -1)])).best?.swr).toBe(Infinity);
    expect(inspectSweep(network([sample(3, 2)])).best).toBeNull();
  });

  it('reads S21 from output port two, retaining a measured zero as minus infinity dB', () => {
    const twoPort = (freq: number, s21: number): TouchstoneSample => ({
      freq,
      sMatrix: [[{ re: 0.2, im: 0 }, { re: 0.9, im: 0 }], [{ re: s21, im: 0 }, { re: 0, im: 0 }]],
    });
    const source = network([twoPort(1, 0.5), twoPort(2, 0)], 2);
    const { points } = inspectSweep(source);
    expect(points[0]?.transmissionDb).toBeCloseTo(-6.0206);
    expect(points[1]?.transmissionDb).toBe(-Infinity);
    expect(inspectSweep(source, 'S12, S21').points[0]?.transmissionDb).toBeNull();
    const transmissionOnly = inspectSweep(source, 'S11, S22');
    expect(transmissionOnly.best).toBeNull();
    expect(transmissionOnly.points[0]).toMatchObject({ swr: null, returnLoss: null, phaseDeg: null });
    expect(transmissionOnly.points[0]?.transmissionDb).toBeCloseTo(-6.0206);
  });

  it('drops invalid frequencies and leaves invalid or absent cells unavailable', () => {
    const result = inspectSweep(network([
      sample(NaN, 0), sample(Infinity, 0), sample(1, NaN), { freq: 2, sMatrix: [] }, sample(3, 0.5, Infinity),
    ], 2));
    expect(result.points.map(point => point.hz)).toEqual([1, 2, 3]);
    expect(result.best).toBeNull();
    for (const point of result.points) {
      expect(point).toMatchObject({ swr: null, returnLoss: null, transmissionDb: null, phaseDeg: null });
    }
    expect(inspectSweep(network([]))).toEqual({ points: [], best: null });
  });
});

describe('nearest measured frequency', () => {
  const { points } = inspectSweep(network([sample(40, 0.5), sample(10, 0.2), sample(20, 0.3)]));
  it('includes endpoints and snaps interior targets, preferring the lower frequency on a tie', () => {
    expect(nearestSample(points, 10)).toBe(points[0]);
    expect(nearestSample(points, 19)).toBe(points[1]);
    expect(nearestSample(points, 30)).toBe(points[1]);
    expect(nearestSample(points, 40)).toBe(points[2]);
    expect(nearestSample(points.slice(0, 1), 10)).toBe(points[0]);
  });
  it('leaves out-of-span and invalid requests unmeasured', () => {
    for (const hz of [9, 41, NaN, Infinity]) expect(nearestSample(points, hz)).toBeNull();
    expect(nearestSample([], 10)).toBeNull();
  });
});
