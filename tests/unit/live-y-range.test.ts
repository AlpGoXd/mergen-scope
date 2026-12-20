import { describe, expect, it } from 'vitest';
import { buildLiveYRangeKey, nextLiveYRange } from '../../src/domain/chart/live-y-range';

function baseKey(overrides?: Partial<Parameters<typeof buildLiveYRangeKey>[0]>): string {
  return buildLiveYRangeKey({
    traceIds: ['trace-1'],
    yUnit: 'dB',
    yScale: 'linear',
    phaseMode: 'wrapped',
    xZoom: null,
    fitEpoch: 0,
    ...overrides,
  });
}

describe('live-y-range', () => {
  it('grows monotonically across sweeps and never shrinks when narrower sweeps arrive', () => {
    const key = baseKey();
    const s1 = nextLiveYRange(null, {
      active: true,
      key,
      current: { min: -20, max: -2 },
      scale: 'linear',
    });
    expect(s1).toEqual({ key, domain: { min: -20, max: -2 } });

    // Wider on both sides -> grows
    const s2 = nextLiveYRange(s1, {
      active: true,
      key,
      current: { min: -30, max: 1 },
      scale: 'linear',
    });
    expect(s2).toEqual({ key, domain: { min: -30, max: 1 } });

    // Narrower sweep -> never shrinks and preserves exact state reference
    const s3 = nextLiveYRange(s2, {
      active: true,
      key,
      current: { min: -10, max: 0 },
      scale: 'linear',
    });
    expect(s3).toBe(s2);
    expect(s3?.domain).toEqual({ min: -30, max: 1 });

    // Identical bounds -> preserves exact state reference
    const s4 = nextLiveYRange(s3, {
      active: true,
      key,
      current: { min: -30, max: 1 },
      scale: 'linear',
    });
    expect(s4).toBe(s3);

    // Grows only one bound
    const s5 = nextLiveYRange(s4, {
      active: true,
      key,
      current: { min: -35, max: -5 },
      scale: 'linear',
    });
    expect(s5).toEqual({ key, domain: { min: -35, max: 1 } });
  });

  it('starts again from the current sweep whenever fitEpoch, traceIds, yUnit, yScale, phaseMode, or xZoom changes', () => {
    const initial = nextLiveYRange(null, {
      active: true,
      key: baseKey(),
      current: { min: -80, max: 10 },
      scale: 'linear',
    });
    expect(initial?.domain).toEqual({ min: -80, max: 10 });

    const resets: ReadonlyArray<{ readonly label: string; readonly key: string; readonly scale?: 'linear' | 'log' }> = [
      { label: 'fitEpoch', key: baseKey({ fitEpoch: 1 }) },
      { label: 'traceIds', key: baseKey({ traceIds: ['trace-1', 'trace-2'] }) },
      { label: 'yUnit', key: baseKey({ yUnit: 'Mag' }) },
      { label: 'yScale', key: baseKey({ yScale: 'log' }), scale: 'log' },
      { label: 'phaseMode', key: baseKey({ phaseMode: 'unwrapped' }) },
      { label: 'xZoom set', key: baseKey({ xZoom: { left: 900e6, right: 1100e6 } }) },
    ];

    for (const entry of resets) {
      const resetState = nextLiveYRange(initial, {
        active: true,
        key: entry.key,
        current: { min: 1, max: 3 },
        scale: entry.scale ?? 'linear',
      });
      expect(resetState, entry.label).toEqual({
        key: entry.key,
        domain: { min: 1, max: 3 },
      });
    }

    // Changing xZoom to a different range or back to null also changes key and resets
    const zoomed1 = nextLiveYRange(initial, {
      active: true,
      key: baseKey({ xZoom: { left: 900e6, right: 1100e6 } }),
      current: { min: -40, max: 5 },
      scale: 'linear',
    });
    const zoomed2 = nextLiveYRange(zoomed1, {
      active: true,
      key: baseKey({ xZoom: { left: 950e6, right: 1050e6 } }),
      current: { min: -12, max: -1 },
      scale: 'linear',
    });
    expect(zoomed2?.domain).toEqual({ min: -12, max: -1 });

    const unzoomed = nextLiveYRange(zoomed1, {
      active: true,
      key: baseKey({ xZoom: null }),
      current: { min: -15, max: 0 },
      scale: 'linear',
    });
    expect(unzoomed?.domain).toEqual({ min: -15, max: 0 });
  });

  it('ignores empty, null, non-finite, inverted, and non-positive log sweeps', () => {
    const linKey = baseKey({ yScale: 'linear' });
    const held = nextLiveYRange(null, {
      active: true,
      key: linKey,
      current: { min: -25, max: 2 },
      scale: 'linear',
    });

    expect(nextLiveYRange(held, { active: true, key: linKey, current: null, scale: 'linear' })).toBe(held);
    expect(
      nextLiveYRange(held, { active: true, key: linKey, current: { min: Number.NaN, max: 1 }, scale: 'linear' }),
    ).toBe(held);
    expect(
      nextLiveYRange(held, { active: true, key: linKey, current: { min: 0, max: Number.POSITIVE_INFINITY }, scale: 'linear' }),
    ).toBe(held);
    expect(
      nextLiveYRange(held, { active: true, key: linKey, current: { min: 5, max: 1 }, scale: 'linear' }),
    ).toBe(held);

    // Log scale: starts empty if initial sweep has non-positive min, then seeds on first positive sweep
    const logKey = baseKey({ yScale: 'log' });
    const emptyLog = nextLiveYRange(null, {
      active: true,
      key: logKey,
      current: { min: 0, max: 10 },
      scale: 'log',
    });
    expect(emptyLog).toEqual({ key: logKey, domain: null });

    const negativeLog = nextLiveYRange(emptyLog, {
      active: true,
      key: logKey,
      current: { min: -0.5, max: 10 },
      scale: 'log',
    });
    expect(negativeLog).toBe(emptyLog);

    const seededLog = nextLiveYRange(negativeLog, {
      active: true,
      key: logKey,
      current: { min: 0.01, max: 1 },
      scale: 'log',
    });
    expect(seededLog).toEqual({ key: logKey, domain: { min: 0.01, max: 1 } });

    // Subsequent non-positive log sweep is ignored and never shrinks/corrupts held log range
    const afterBadLog = nextLiveYRange(seededLog, {
      active: true,
      key: logKey,
      current: { min: 0, max: 100 },
      scale: 'log',
    });
    expect(afterBadLog).toBe(seededLog);
    expect(afterBadLog?.domain).toEqual({ min: 0.01, max: 1 });
  });

  it('returns null when active is false and restarts cleanly when active becomes true again', () => {
    const key = baseKey();
    const activeState = nextLiveYRange(null, {
      active: true,
      key,
      current: { min: -50, max: 5 },
      scale: 'linear',
    });
    expect(activeState?.domain).toEqual({ min: -50, max: 5 });

    const inactiveState = nextLiveYRange(activeState, {
      active: false,
      key,
      current: { min: -60, max: 6 },
      scale: 'linear',
    });
    expect(inactiveState).toBeNull();

    const restarted = nextLiveYRange(inactiveState, {
      active: true,
      key,
      current: { min: -10, max: -1 },
      scale: 'linear',
    });
    expect(restarted).toEqual({ key, domain: { min: -10, max: -1 } });
  });
});
