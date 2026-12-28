/**
 * What a wheel event or a pinch asks a plot to do. A mouse notch is one step; a trackpad's small deltas are the
 * matching fraction of one, so a swipe zooms by its distance and not by how many events carried it.
 */
import { isZoomXModifier, wheelDelta } from '../platform-keys';

/** Scroll distance of one mouse-wheel notch, in pixels. */
export const WHEEL_NOTCH_PX = 100;
/** One zoom step: the span grows or shrinks by this factor. */
export const ZOOM_STEP = 1.08;
/** A pinch arrives in small deltas; from here on a Ctrl+wheel event is a wheel. */
const PINCH_MAX_PX = 50;
/** A pause this long ends a swipe and frees its axis. */
export const AXIS_LOCK_MS = 150;
/** Travel before a swipe's direction is trusted. */
const AXIS_DECIDE_PX = 3;
const LINE_PX = 33;

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  /** Non-standard but widely sent: ±120 per notch for a wheel, -3 × delta for a precise device. */
  readonly wheelDeltaX?: number;
  readonly wheelDeltaY?: number;
}

/**
 * A pinch is a wheel event with Ctrl that no Ctrl key stands behind. A notch is far larger than a pinch's deltas,
 * which also covers a Ctrl key pressed while the window did not have the keyboard.
 */
export function isPinchWheel(event: WheelInput, ctrlHeld: boolean): boolean {
  const mode = event.deltaMode;
  return mode === 0 && event.ctrlKey && !event.metaKey && !ctrlHeld
    && event.deltaY !== 0 && Math.abs(event.deltaY) < PINCH_MAX_PX;
}

/** A wheel's legacy delta is a multiple of 120; a precise device's is -3 × its pixels. */
function isLegacyNotch(legacy: number | undefined, delta: number): boolean {
  const size = Math.abs(legacy ?? 0);
  return size > 0 && size % 120 === 0 && Math.abs(size - 3 * Math.abs(delta)) > 3;
}

/** What sent a scroll, or null when this event does not tell. A mouse with a free-spinning wheel reads as a trackpad. */
export function scrollDevice(event: WheelInput): 'mouse' | 'trackpad' | null {
  const mode = event.deltaMode;
  if (mode !== 0) return 'mouse';
  const [delta, legacy] = event.deltaY ? [event.deltaY, event.wheelDeltaY] : [event.deltaX, event.wheelDeltaX];
  if (!delta || !legacy) return null;
  if (isLegacyNotch(legacy, delta)) return 'mouse';
  return legacy % 120 === 0 ? null : 'trackpad';
}

/** Zoom steps that scale a span by 1 / ratio: a pinch that spreads the fingers by `ratio` magnifies as much. */
export function pinchSteps(ratio: number): number {
  return ratio > 0 && Number.isFinite(ratio) ? -Math.log(ratio) / Math.log(ZOOM_STEP) : 0;
}

/** Signed steps of a scroll (positive is out / down), never more than one per event. */
export function wheelSteps(event: WheelInput): number {
  // deltaMode is read first: Firefox then reports a mouse wheel in lines rather than in a few dozen pixels.
  const mode = event.deltaMode;
  const delta = wheelDelta(event);
  if (!delta) return 0;
  if (mode !== 0) return Math.sign(delta);
  // A wheel notch can be well under 100 px (page zoom, macOS), but its legacy delta stays a multiple of 120.
  if (isLegacyNotch(event.deltaY ? event.wheelDeltaY : event.wheelDeltaX, delta)) return Math.sign(delta);
  return Math.max(-1, Math.min(1, delta / WHEEL_NOTCH_PX));
}

export interface AxisLock {
  /** null while the swipe is too short to tell. */
  readonly axis: 'x' | 'y' | null;
  readonly x: number;
  readonly y: number;
  readonly at: number;
}

/** Fix a swipe to its dominant direction. `delta` is what to apply now, the held-back start included. */
export function lockAxis(previous: AxisLock | null, deltaX: number, deltaY: number, time: number): { lock: AxisLock; delta: number } {
  const live = previous && time - previous.at < AXIS_LOCK_MS ? previous : null;
  if (live?.axis) return { lock: { ...live, at: time }, delta: live.axis === 'x' ? deltaX : deltaY };
  const x = (live?.x ?? 0) + deltaX;
  const y = (live?.y ?? 0) + deltaY;
  const axis = Math.max(Math.abs(x), Math.abs(y)) < AXIS_DECIDE_PX ? null : Math.abs(x) > Math.abs(y) ? 'x' : 'y';
  return { lock: { axis, x, y, at: time }, delta: axis === 'x' ? x : axis === 'y' ? y : 0 };
}

export type PlotWheelKind = 'zoom-x' | 'zoom-y' | 'offset-y' | 'pan-x';

export interface PlotWheelAction {
  readonly kind: PlotWheelKind;
  /** Zoom and offset steps; for a pan, pixels of sideways scroll. */
  readonly amount: number;
  readonly clientX: number;
  readonly clientY: number;
}

/** Read one wheel event over an X/Y plot. */
export function plotWheel(
  event: WheelInput & { readonly clientX: number; readonly clientY: number; readonly timeStamp: number },
  previous: AxisLock | null, ctrlHeld: boolean,
): { action: PlotWheelAction | null; lock: AxisLock | null } {
  const mode = event.deltaMode;
  const at = { clientX: event.clientX, clientY: event.clientY };
  const act = (kind: PlotWheelKind, amount: number) => amount ? { kind, amount, ...at } : null;
  if (isZoomXModifier(event)) {
    const amount = isPinchWheel(event, ctrlHeld) ? pinchSteps(Math.exp(-event.deltaY / 100)) : wheelSteps(event);
    return { action: act('zoom-x', amount), lock: null };
  }
  if (event.shiftKey) return { action: act('offset-y', wheelSteps(event)), lock: null };
  const { lock, delta } = lockAxis(previous, event.deltaX, event.deltaY, event.timeStamp);
  if (lock.axis === 'x') return { action: act('pan-x', delta * (mode === 0 ? 1 : LINE_PX)), lock };
  if (lock.axis === null) return { action: null, lock };
  // The legacy delta belongs to this event alone, so it is dropped when a held-back start is added.
  const whole = delta === event.deltaY;
  const amount = wheelSteps({
    deltaX: 0, deltaY: delta, deltaMode: mode, ctrlKey: false, metaKey: false, shiftKey: false,
    ...(whole && event.wheelDeltaY !== undefined ? { wheelDeltaY: event.wheelDeltaY } : {}),
  });
  return { action: act('zoom-y', amount), lock };
}
