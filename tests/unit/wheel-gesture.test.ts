import { describe, expect, it } from 'vitest';
import { scrollPanXDomain, wheelAxisDomain, zoomYDomain } from '../../src/domain/chart/plot-coords';
import { AXIS_LOCK_MS, ZOOM_STEP, isPinchWheel, pinchSteps, plotWheel, scrollDevice, wheelSteps } from '../../src/domain/chart/wheel-gesture';
import type { AxisLock, PlotWheelAction, WheelInput } from '../../src/domain/chart/wheel-gesture';
import { wheelZoomFactor } from '../../src/domain/smith/viewport';

const wheel = (patch: Partial<WheelInput> = {}): WheelInput =>
  ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...patch });

/** Feed a swipe of equal events through the reader, `gap` ms apart. */
function swipe(events: readonly Partial<WheelInput>[], gap = 16, ctrlHeld = false) {
  let lock: AxisLock | null = null;
  const actions: PlotWheelAction[] = [];
  events.forEach((patch, index) => {
    const next = plotWheel({ ...wheel(patch), clientX: 0, clientY: 0, timeStamp: index * gap }, lock, ctrlHeld);
    lock = next.lock;
    if (next.action) actions.push(next.action);
  });
  return actions;
}
const total = (actions: readonly PlotWheelAction[], kind: PlotWheelAction['kind']) =>
  actions.filter(action => action.kind === kind).reduce((sum, action) => sum + action.amount, 0);
const repeat = (count: number, patch: Partial<WheelInput>) => Array.from({ length: count }, () => patch);

describe('wheel steps', () => {
  it('gives a notch exactly one step, however the browser sizes it', () => {
    for (const deltaY of [100, 120, 400]) expect(wheelSteps(wheel({ deltaY }))).toBe(1);
    expect(wheelSteps(wheel({ deltaY: -100 }))).toBe(-1);
    expect(wheelSteps(wheel({ deltaY: 3, deltaMode: 1 }))).toBe(1);
    expect(wheelSteps(wheel({ deltaY: -1, deltaMode: 2 }))).toBe(-1);
    // Page zoom and macOS shrink a notch's delta; the legacy delta stays at 120.
    expect(wheelSteps(wheel({ deltaY: 66.7, wheelDeltaY: -120 }))).toBe(1);
    expect(wheelSteps(wheel({ deltaY: -4, wheelDeltaY: 120 }))).toBe(-1);
  });

  it('takes a precise delta as its fraction, also where 3 × delta is a multiple of 120', () => {
    expect(wheelSteps(wheel({ deltaY: 25 }))).toBe(0.25);
    expect(wheelSteps(wheel({ deltaY: 40, wheelDeltaY: -120 }))).toBe(0.4);
  });

  it('zooms the same for 100 px in 1, 10 or 50 events', () => {
    const cursor = 3;
    const one = zoomYDomain({ min: 0, max: 10 }, 1, cursor);
    expect(one).toEqual({ min: cursor - 0.3 * 10 * ZOOM_STEP, max: cursor - 0.3 * 10 * ZOOM_STEP + 10 * ZOOM_STEP });
    for (const count of [1, 10, 50]) {
      let domain = { min: 0, max: 10 };
      for (const action of swipe(repeat(count, { deltaY: 100 / count }))) {
        domain = wheelAxisDomain(domain, action.amount, cursor, false, 'linear') ?? domain;
      }
      expect(domain.min).toBeCloseTo(one?.min ?? NaN, 10);
      expect(domain.max).toBeCloseTo(one?.max ?? NaN, 10);
    }
  });

  it('keeps Shift+scroll an offset by distance, also as a Mac sends it', () => {
    expect(total(swipe(repeat(4, { deltaY: 25, shiftKey: true })), 'offset-y')).toBe(1);
    const mac = swipe(repeat(4, { deltaX: 25, shiftKey: true }));
    expect(total(mac, 'offset-y')).toBe(1);
    expect(total(mac, 'pan-x')).toBe(0);
    expect(wheelAxisDomain({ min: 0, max: 10 }, 0.5, null, true, 'linear')).toEqual({ min: 0.75, max: 10.75 });
  });
});

describe('pinch', () => {
  it('scales the span by exp(deltaY / 100), without the one-step limit', () => {
    const [action] = swipe([{ deltaY: -20, ctrlKey: true }]);
    expect(action?.kind).toBe('zoom-x');
    expect(ZOOM_STEP ** (action?.amount ?? 0)).toBeCloseTo(Math.exp(-0.2), 12);
    expect(ZOOM_STEP ** pinchSteps(2)).toBeCloseTo(0.5, 12);
    expect(pinchSteps(0)).toBe(0);
  });

  it('leaves Ctrl+wheel alone: a notch, a held key or ⌘', () => {
    expect(swipe([{ deltaY: -100, ctrlKey: true }])[0]?.amount).toBe(-1);
    expect(swipe([{ deltaY: -20, ctrlKey: true }], 16, true)[0]?.amount).toBe(-0.2);
    expect(swipe([{ deltaY: -20, metaKey: true }])[0]?.amount).toBe(-0.2);
    expect(isPinchWheel(wheel({ deltaY: 3, deltaMode: 1, ctrlKey: true }), false)).toBe(false);
  });

  it('tells a trackpad from a wheel', () => {
    // Recorded from Firefox on a Windows precision touchpad, scrolling and pinching.
    expect(scrollDevice(wheel({ deltaX: -8.8, deltaY: 93.6, wheelDeltaY: -281 }))).toBe('trackpad');
    expect(scrollDevice(wheel({ deltaY: 6.45, wheelDeltaY: -19, ctrlKey: true }))).toBe('trackpad');
    expect(scrollDevice(wheel({ deltaY: 100, wheelDeltaY: -120 }))).toBe('mouse');
    expect(scrollDevice(wheel({ deltaY: 3, deltaMode: 1 }))).toBe('mouse');
    expect(scrollDevice(wheel({ deltaY: 40, wheelDeltaY: -120 }))).toBeNull();
    expect(scrollDevice(wheel())).toBeNull();
  });

  it('gives Smith and Polar the same scale', () => {
    expect(wheelZoomFactor(-20, 0, true)).toBeCloseTo(Math.exp(0.2), 12);
    expect(wheelZoomFactor(-100, 0)).toBeCloseTo(Math.exp(0.15), 12);
  });
});

describe('axis lock', () => {
  it('never pans during a vertical swipe that wobbles', () => {
    const actions = swipe([{ deltaY: 30, deltaX: 2 }, { deltaY: 4, deltaX: 9 }, { deltaY: 20, deltaX: -3 }]);
    expect(actions.map(action => action.kind)).toEqual(['zoom-y', 'zoom-y', 'zoom-y']);
  });

  it('never scales Y during a sideways swipe, and loses none of its start', () => {
    const actions = swipe([{ deltaY: 1 }, ...repeat(10, { deltaX: 5, deltaY: 1 }), { deltaY: 8 }]);
    expect(actions.every(action => action.kind === 'pan-x')).toBe(true);
    expect(total(actions, 'pan-x')).toBe(50);
  });

  it('frees the axis after a pause', () => {
    const events = [{ deltaX: 40 }, { deltaY: 40 }];
    expect(swipe(events, AXIS_LOCK_MS - 1).map(action => action.kind)).toEqual(['pan-x']);
    expect(swipe(events, AXIS_LOCK_MS).map(action => action.kind)).toEqual(['pan-x', 'zoom-y']);
  });
});

describe('sideways pan', () => {
  const bounds = { min: 0, max: 100 };

  it('moves by the fraction of the visible span, toward larger X for a positive delta', () => {
    expect(scrollPanXDomain({ left: 20, right: 40 }, 0.5, bounds)).toEqual({ left: 30, right: 50 });
    expect(scrollPanXDomain({ left: 20, right: 40 }, -0.5, bounds)).toEqual({ left: 10, right: 30 });
  });

  it('stops at the data and does nothing when there is nothing to pan', () => {
    expect(scrollPanXDomain({ left: 20, right: 40 }, 9, bounds)).toEqual({ left: 80, right: 100 });
    expect(scrollPanXDomain({ left: 80, right: 100 }, 0.5, bounds)).toBeNull();
    expect(scrollPanXDomain({ left: 0, right: 100 }, 0.5, bounds)).toBeNull();
    expect(scrollPanXDomain({ left: -10, right: 110 }, 0.5, bounds)).toBeNull();
  });

  it('moves a log axis by decades', () => {
    const next = scrollPanXDomain({ left: 10, right: 100 }, 1, { min: 1, max: 10000 }, 'log');
    expect(next?.left).toBeCloseTo(100, 8);
    expect(next?.right).toBeCloseTo(1000, 8);
  });
});
