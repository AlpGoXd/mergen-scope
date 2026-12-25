import { symbolPositions } from './trace-symbols';
import type { Pt } from './trace-symbols';
import { traceBound } from './trace-math';
import type { DataPoint } from '../types/trace';

export const SYMBOL_RADIUS = 3.6;
export const DOT_RADIUS = 2;
export const SYMBOL_STROKE = 1.5;

/** Average spacing across the plot uses the gaps between samples. */
export function sampleDotsVisible(pointsInView: number, plotWidthPx: number, minSpacingPx = 3): boolean {
  return pointsInView > 0 && Number.isFinite(plotWidthPx) && plotWidthPx > 0
    && (pointsInView - 1) * minSpacingPx <= plotWidthPx;
}

/**
 * How many times the X span must shrink before the dots of `pointsInView` samples are spaced far enough apart to draw,
 * rounded up to a whole factor (at least 2). 0 when they already show or there is nothing to show.
 */
export function sampleDotsZoomFactor(pointsInView: number, plotWidthPx: number, minSpacingPx = 3): number {
  if (pointsInView <= 1 || !Number.isFinite(plotWidthPx) || plotWidthPx <= 0) return 0;
  if (sampleDotsVisible(pointsInView, plotWidthPx, minSpacingPx)) return 0;
  return Math.max(2, Math.ceil((pointsInView - 1) * minSpacingPx / plotWidthPx));
}

export function visibleSampleCount(data: readonly DataPoint[], range: readonly [number, number] | null): number {
  if (!range) return 0;
  const [left, right] = range;
  if (!Number.isFinite(left) || !Number.isFinite(right) || right < left) return 0;
  return traceBound(data, right, true) - traceBound(data, left);
}

/** Follows the links to the unclaimed index on that side, shortening the path. -1 or out of range: none left. */
function unclaimed(links: Int32Array, index: number): number {
  let at = index;
  let next = links[at];
  while (next !== undefined && next !== at) {
    const after = links[next] ?? next;
    links[at] = after;
    at = after;
    next = links[at];
  }
  return at;
}

/**
 * Gives each symbol position its own sample: the nearer of the closest unclaimed ones before and after it
 * along the line. Stays near-linear, and works for lines that loop back in x (Smith chart).
 */
function snapToSamples(points: readonly Pt[], spacing: number, limit: number, showDots: boolean): { x: number; y: number; sampleIndex: number }[] {
  const ends: number[] = [];
  const positions = symbolPositions(points, spacing, limit, ends);
  // An unclaimed sample links to itself; a claimed one or a gap links past itself.
  const before = new Int32Array(points.length);
  const after = new Int32Array(points.length);
  const claim = (index: number) => { before[index] = index - 1; after[index] = index + 1; };
  points.forEach((point, index) => {
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) before[index] = after[index] = index;
    else claim(index);
  });
  return positions.flatMap((position, i) => {
    const end = ends[i] ?? 0;
    const distance = (index: number) => {
      const point = points[index];
      return point ? Math.hypot(point.x - position.x, point.y - position.y) : Infinity;
    };
    const low = unclaimed(before, end - 1);
    const high = unclaimed(after, end);
    const sampleIndex = distance(high) < distance(low) ? high : low;
    const point = points[sampleIndex];
    if (!point) return [];
    claim(sampleIndex);
    return [{ ...(showDots ? point : position), sampleIndex }];
  });
}

export function planDotsAndSymbols({ points, showDots, showSymbols, forceHollow = false, spacing = 90 }: { points: readonly Pt[]; showDots: boolean; showSymbols: boolean; forceHollow?: boolean; spacing?: number }): { dots: number[]; symbols: { x: number; y: number; sampleIndex: number }[]; hollow: boolean } {
  const finite = points.flatMap((point, index) => Number.isFinite(point.x) && Number.isFinite(point.y) ? [index] : []);
  const symbols = showSymbols ? snapToSamples(points, spacing, finite.length, showDots) : [];
  if (forceHollow && showSymbols && symbols.length === 0) {
    const sampleIndex = finite[Math.floor(finite.length / 2)];
    const point = sampleIndex === undefined ? undefined : points[sampleIndex];
    if (point && sampleIndex !== undefined) symbols.push({ ...point, sampleIndex });
  }
  return { dots: showDots ? finite : [], symbols, hollow: showDots || forceHollow };
}
