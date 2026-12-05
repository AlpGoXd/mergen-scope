import type { DataPoint } from '../../../types/trace';
import type { EyeFold, EyeTiming } from './types';
import { eyeTimingParams } from './card-view';

const PS_PER_SECOND = 1e12;
const TICK_SPACING = 6;
const PIXEL_TOLERANCE = 1e-7;
export const EYE_GRIP_WIDTH = 8;
export const EYE_GRIP_HEIGHT = 14;

export interface EyeBitParams {
  timing: 'manual' | 'auto';
  offsetPs: number;
  bitLengthPs: number;
}

export interface EyeBitLines {
  id: string;
  name?: string;
  params: EyeBitParams;
  span: readonly [number, number];
  xSpanUI: EyeFold['xSpanUI'];
}

type GripSide = 'left' | 'right';
type EyeBitGrip = { side: GripSide; x: number; timePs: number };
export interface EyeBitGeometry {
  card: EyeBitLines;
  band: readonly [number, number] | null;
  foldSpan: readonly [number, number] | null;
  grips: EyeBitGrip[];
  ticks: number[];
}

export interface EyeBitDrag {
  card: EyeBitLines;
  side: GripSide;
  startClientX: number;
  grabOffset: number;
}

/** Match the eye engine's finite-sample and nondecreasing-time rules. */
export function eyeTraceTimeSpan(data: readonly DataPoint[]): EyeBitLines['span'] | null {
  if (data.length > 10_000_000) return null;
  let first = Infinity;
  let last = -Infinity;
  for (const { freq, amp } of data) {
    if (!Number.isFinite(freq) || !Number.isFinite(amp)) continue;
    if (freq < last) return null;
    if (first === Infinity) first = freq;
    last = freq;
  }
  return last > first && Number.isFinite(first * PS_PER_SECOND) && Number.isFinite(last * PS_PER_SECOND)
    && Number.isFinite((last - first) * PS_PER_SECOND) ? [first, last] : null;
}

export function foundEyeBitParams(timing: EyeTiming | null | undefined): EyeBitParams | null {
  const found = timing?.source === 'auto' ? eyeTimingParams(timing) : undefined;
  return found ? { timing: 'auto', ...found } : null;
}

export function eyeBitGeometry(
  card: EyeBitLines,
  [min, max]: readonly [number, number],
  plot: { left: number; width: number },
  scale: (value: number) => number,
  invert: (pixel: number) => number,
): EyeBitGeometry | null {
  const { offsetPs, bitLengthPs } = card.params;
  const start = offsetPs / PS_PER_SECOND;
  const end = (offsetPs + bitLengthPs) / PS_PER_SECOND;
  const period = bitLengthPs / PS_PER_SECOND;
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start) || !(period > 0)
    || !Number.isFinite(min) || !Number.isFinite(max) || !(max > min)
    || !Number.isFinite(plot.left) || !Number.isFinite(plot.width) || !(plot.width > 0)) return null;

  const grips: EyeBitGrip[] = [];
  const project = (time: number) => Math.max(plot.left, Math.min(plot.left + plot.width, scale(time)));
  if (start >= min && start <= max) grips.push({ side: 'left', x: project(start), timePs: offsetPs });
  if (end >= min && end <= max) grips.push({ side: 'right', x: project(end), timePs: offsetPs + bitLengthPs });
  const band = end > min && start < max ? [project(Math.max(min, start)), project(Math.min(max, end))] as const : null;

  const ticks: number[] = [];
  const first = Math.max(min, card.span[0]);
  const last = Math.min(max, card.span[1]);
  const foldStart = Math.max(first, start + card.xSpanUI[0] * period);
  const foldEnd = Math.min(last, start + card.xSpanUI[1] * period);
  const foldSpan = foldStart < foldEnd ? [project(foldStart), project(foldEnd)] as const : null;
  if (first > last) return { card, band, foldSpan, grips, ticks };
  // Test the boundary at or immediately before the first visible time. Flooring
  // avoids losing a boundary at the view edge to rounding in the time conversion.
  let index = Math.max(2, Math.floor((first - start) / period));
  // Jump directly to the next eligible bit, even when millions fit in the view.
  // Inverting at each step also keeps the pixel spacing on a logarithmic axis.
  const rightGrip = grips.find(grip => grip.side === 'right');
  let nextPixel = Math.max(scale(first), rightGrip ? rightGrip.x + TICK_SPACING : plot.left);
  const lastPixel = scale(last);
  const limit = Math.min(10_000, Math.ceil(plot.width / TICK_SPACING) + 3);
  for (let step = 0; step < limit && Number.isSafeInteger(index); step++) {
    const x = scale(start + index * period);
    if (!Number.isFinite(x) || x > lastPixel + PIXEL_TOLERANCE) break;
    if (x >= nextPixel - PIXEL_TOLERANCE) {
      ticks.push(Math.max(plot.left, Math.min(plot.left + plot.width, x)));
      nextPixel = x + TICK_SPACING;
    }
    if (nextPixel > lastPixel + PIXEL_TOLERANCE) break;
    index = Math.max(index + 1, Math.ceil((invert(nextPixel - PIXEL_TOLERANCE) - start) / period));
  }
  return { card, band, foldSpan, grips, ticks };
}

export function hitEyeBitGrip(lines: readonly EyeBitGeometry[], plotTop: number, x: number, y: number) {
  if (!(y >= plotTop && y <= plotTop + EYE_GRIP_HEIGHT)) return null;
  let hit: { card: EyeBitLines; grip: EyeBitGrip } | null = null;
  let distance = EYE_GRIP_WIDTH / 2;
  for (const { card, grips } of lines) {
    for (const grip of grips) {
      const dx = Math.abs(x - grip.x);
      // Equidistant grips use the SVG drawing order.
      if (dx <= distance) {
        hit = { card, grip };
        distance = dx;
      }
    }
  }
  return hit;
}

export function eyeBitTagPositions(
  tags: readonly { x: number; width: number }[],
  plot: { left: number; width: number },
) {
  const rows: { left: number; right: number }[][] = [];
  return tags.map(({ x, width }) => {
    if (width > plot.width) return null;
    const left = Math.max(plot.left, Math.min(plot.left + plot.width - width, x - width / 2));
    const right = left + width;
    let row = rows.findIndex(placed => placed.every(other => other.right + 2 <= left || right + 2 <= other.left));
    if (row < 0) row = rows.push([]) - 1;
    rows[row]?.push({ left, right });
    return { left, width, row };
  });
}

export function dragEyeBit(
  { card, side }: Pick<EyeBitDrag, 'card' | 'side'>,
  targetS: number,
): EyeBitParams | null {
  const { offsetPs, bitLengthPs } = card.params;
  const min = card.span[0] * PS_PER_SECOND;
  const max = card.span[1] * PS_PER_SECOND;
  const target = targetS * PS_PER_SECOND;
  if (!Number.isFinite(target) || !Number.isFinite(min) || !Number.isFinite(max)
      || !Number.isFinite(offsetPs) || !Number.isFinite(bitLengthPs) || !(bitLengthPs > 0)) return null;
  if (side === 'left') {
    const lastStart = max - bitLengthPs;
    if (lastStart < min) return null;
    return { timing: 'manual', offsetPs: Math.max(min, Math.min(lastStart, target)), bitLengthPs };
  }
  // Keep the endpoint distinct from the start at the precision of the stored time.
  const shortest = Math.max(Number.MIN_VALUE * PS_PER_SECOND, Math.abs(offsetPs) * Number.EPSILON);
  const low = Math.max(shortest, min - offsetPs);
  const high = Math.min(max - min, max - offsetPs);
  if (!(high >= low)) return null;
  return { timing: 'manual', offsetPs, bitLengthPs: Math.max(low, Math.min(high, target - offsetPs)) };
}
