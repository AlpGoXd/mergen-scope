/** Native wheel and pinch listeners for the plots. React's wheel listeners are passive, so these are attached by hand. */
import { isPinchWheel, pinchSteps, plotWheel } from '../domain/chart/wheel-gesture';
import type { AxisLock, PlotWheelAction } from '../domain/chart/wheel-gesture';
import { wheelZoomFactor } from '../domain/smith/viewport';

/** Safari on macOS reports a pinch with these non-standard events and a cumulative scale. */
interface SafariGestureEvent extends Event {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

const isGestureEvent = (event: Event): event is SafariGestureEvent =>
  'scale' in event && typeof event.scale === 'number' && 'clientX' in event && 'clientY' in event;

/** Follow Safari pinches, and tell a pinch's wheel events from Ctrl+wheel. */
function watchPinch(el: HTMLElement, onPinch: (ratio: number, clientX: number, clientY: number) => void) {
  let scale: number | null = null;
  let ctrlHeld = false;
  const key = (event: KeyboardEvent) => { if (event.key === 'Control') ctrlHeld = event.type === 'keydown'; };
  const blur = () => { ctrlHeld = false; };
  const gesture = (event: Event) => {
    // Always, or Safari zooms the page.
    event.preventDefault();
    if (!isGestureEvent(event)) return;
    if (event.type === 'gesturestart') scale = event.scale;
    else if (event.type === 'gestureend') scale = null;
    else if (scale !== null && scale > 0 && event.scale > 0) {
      onPinch(event.scale / scale, event.clientX, event.clientY);
      scale = event.scale;
    }
  };
  const types = ['gesturestart', 'gesturechange', 'gestureend'];
  types.forEach(type => el.addEventListener(type, gesture, { passive: false }));
  window.addEventListener('keydown', key, true);
  window.addEventListener('keyup', key, true);
  window.addEventListener('blur', blur);
  return {
    ctrlHeld: () => ctrlHeld,
    /** A browser that sends both kinds must not apply one pinch twice. */
    repeats: (event: WheelEvent) => scale !== null && event.ctrlKey,
    stop: () => {
      types.forEach(type => el.removeEventListener(type, gesture));
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key, true);
      window.removeEventListener('blur', blur);
    },
  };
}

/** Wheel and pinch over an X/Y plot, applied at once and then at most once per frame. */
export function listenPlotWheel(
  el: HTMLElement, apply: (actions: readonly PlotWheelAction[]) => void, ignore?: (target: EventTarget | null) => boolean,
): () => void {
  let frame: number | null = null;
  let timer: number | undefined;
  let queued: PlotWheelAction[] = [];
  let lock: AxisLock | null = null;

  // The timeout behind the frame lets React render first: a second apply on the old zoom would drop the first
  // one's deltas.
  const schedule = () => {
    frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        frame = null;
        if (queued.length === 0) return;
        const batch = queued;
        queued = [];
        apply(batch);
        schedule();
      });
    });
  };
  const push = (action: PlotWheelAction) => {
    if (frame === null) {
      apply([action]);
      schedule();
    } else {
      queued.push(action);
    }
  };
  const pinch = watchPinch(el, (ratio, clientX, clientY) => {
    const amount = pinchSteps(ratio);
    if (amount) push({ kind: 'zoom-x', amount, clientX, clientY });
  });
  const wheel = (event: WheelEvent) => {
    // Also keeps a sideways swipe from going back a page.
    event.preventDefault();
    if (pinch.repeats(event) || ignore?.(event.target)) return;
    const next = plotWheel(event, lock, pinch.ctrlHeld());
    lock = next.lock;
    if (next.action) push(next.action);
  };
  el.addEventListener('wheel', wheel, { passive: false });
  return () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    pinch.stop();
    el.removeEventListener('wheel', wheel);
  };
}

/** Wheel and pinch over a Smith or Polar plot: both zoom around the pointer. */
export function listenCircleZoom(el: HTMLElement, zoom: (factor: number, clientX: number, clientY: number) => void): () => void {
  const pinch = watchPinch(el, zoom);
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    if (pinch.repeats(event)) return;
    const factor = wheelZoomFactor(event.deltaY, event.deltaMode, isPinchWheel(event, pinch.ctrlHeld()));
    if (factor !== 1) zoom(factor, event.clientX, event.clientY);
  };
  el.addEventListener('wheel', wheel, { passive: false });
  return () => {
    pinch.stop();
    el.removeEventListener('wheel', wheel);
  };
}
