import { nearestIndexByFreq } from '../markers';
import { countInXRange } from '../trace-math';
import type { DataPoint } from '../../types/trace';
import type { AxisScale, YDomain } from '../../types/pane';
import { mapAxisDomain, toAxisSpace } from './axis-scale';

export function computeMarkerHitTolerance(
  plotWidth: number, visibleXSpan: number, dataBounds: { min: number; max: number } | null,
): number {
  if (plotWidth <= 0 || !Number.isFinite(plotWidth)) return visibleXSpan * 0.006;

  const fullSpan = dataBounds ? Math.max(dataBounds.max - dataBounds.min, visibleXSpan) : visibleXSpan;
  const zoomRatio = fullSpan > 0 ? Math.max(0, Math.min(1, visibleXSpan / fullSpan)) : 1;
  const hitRadiusPx = 3 + zoomRatio * 4;
  return Math.max((visibleXSpan / plotWidth) * hitRadiusPx, visibleXSpan * 1e-6);
}

/** Calculate the same screen hit radius in decades for a logarithmic X axis. */
export function computeLogMarkerHitTolerance(plotWidth: number, view: YDomain | null, bounds: YDomain | null): number {
  if (!view || !(view.min > 0) || !Number.isFinite(view.max) || view.max <= view.min) return 0;
  const axis = mapAxisDomain(view, 'log');
  const data = bounds && bounds.min > 0 && Number.isFinite(bounds.max) ? mapAxisDomain(bounds, 'log') : null;
  return computeMarkerHitTolerance(plotWidth, axis.max - axis.min, data);
}

export function withinXAxisTolerance(value: number, target: number, tolerance: number, scale: AxisScale): boolean {
  return Math.abs(toAxisSpace(value, scale) - toAxisSpace(target, scale)) < tolerance;
}

export interface PixelPoint { readonly x: number; readonly y: number }

/** Maps an axis value to a pixel; null when the axis cannot show it (such as 0 on a log axis). */
export type AxisProjection = (value: number) => number | null;

/** How far from a marker's centre a press still takes it. The selection ring has a radius of 9. */
export const MARKER_GRAB_RADIUS_PX = 12;
/** Curves this close to each other at the pointer count as lying on top of each other. */
const OVERLAP_PX = 1;

/** Where a marker's tag is drawn on screen. Keep in step with the label pill in `ChartPanePlot`. */
export function markerTagBox(label: string, centre: PixelPoint): { left: number; top: number; width: number; height: number } {
  const below = centre.y < 30;
  const width = label.length * 6.5 + 10;
  return { left: centre.x - width / 2, top: centre.y + (below ? 18 : -14) - 16, width, height: 19 };
}

/** The marker whose glyph is nearest to the pointer, or else the one whose tag is under it. */
export function findMarkerAt<T extends { readonly centre: PixelPoint | null; readonly tag?: string | null }>(
  markers: readonly T[], pointer: PixelPoint,
): T | undefined {
  let best: T | undefined;
  let bestDistance = MARKER_GRAB_RADIUS_PX;
  for (const marker of markers) {
    if (!marker.centre) continue;
    const distance = Math.hypot(marker.centre.x - pointer.x, marker.centre.y - pointer.y);
    // On a tie the later marker wins, because it is drawn on top.
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = marker;
    }
  }
  if (best) return best;
  for (const marker of markers) {
    if (!marker.centre || !marker.tag) continue;
    const box = markerTagBox(marker.tag, marker.centre);
    if (pointer.x >= box.left && pointer.x <= box.left + box.width && pointer.y >= box.top && pointer.y <= box.top + box.height) best = marker;
  }
  return best;
}

/** The visible part of the Y axis in pixels. */
export interface PixelSpan { readonly top: number; readonly bottom: number }

const UNLIMITED: PixelSpan = { top: -Infinity, bottom: Infinity };

/**
 * Distance from the pointer to the visible part of a drawn curve; `limit` if nothing visible is closer than that.
 * Samples must be in X order; a sample the axes cannot show leaves a gap.
 */
export function distanceToCurve(
  data: readonly DataPoint[], pointer: PixelPoint, toX: AxisProjection, toY: AxisProjection, view: PixelSpan = UNLIMITED, limit = Infinity,
): number {
  const project = (point: DataPoint | undefined): PixelPoint | null => {
    if (!point) return null;
    const x = toX(point.freq);
    const y = Number.isFinite(point.amp) ? toY(point.amp) : null;
    return x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y) ? null : { x, y };
  };
  // First sample at or right of the pointer. X values the axis cannot show are left of everything.
  let low = 0;
  let high = data.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const x = toX(data[middle]?.freq ?? NaN);
    if (x === null || x < pointer.x) low = middle + 1;
    else high = middle;
  }
  let best = limit;
  const measure = (a: PixelPoint | null, b: PixelPoint | null): void => {
    const start = a ?? b;
    if (!start) return;
    const end = b ?? start;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    // The part of the segment between the top and bottom of the plot, as fractions of its length.
    let from = 0;
    let to = 1;
    if (dy === 0) {
      if (start.y < view.top || start.y > view.bottom) return;
    } else {
      const atTop = (view.top - start.y) / dy;
      const atBottom = (view.bottom - start.y) / dy;
      from = Math.max(0, Math.min(atTop, atBottom));
      to = Math.min(1, Math.max(atTop, atBottom));
      if (from > to) return;
    }
    const lengthSquared = dx * dx + dy * dy;
    const along = lengthSquared === 0 ? 0 : Math.max(from, Math.min(to, ((pointer.x - start.x) * dx + (pointer.y - start.y) * dy) / lengthSquared));
    best = Math.min(best, Math.hypot(start.x + dx * along - pointer.x, start.y + dy * along - pointer.y));
  };
  // Walk outwards, and stop once the samples are further away sideways than the best distance.
  let previous = project(data[low - 1]);
  for (let index = low; index < data.length; index++) {
    const point = project(data[index]);
    measure(previous, point);
    const x = toX(data[index]?.freq ?? NaN);
    if (x !== null && x - pointer.x > best) break;
    previous = point;
  }
  previous = project(data[low - 1]);
  measure(previous, null);
  for (let index = low - 2; index >= 0; index--) {
    const point = project(data[index]);
    measure(point, previous);
    const x = toX(data[index]?.freq ?? NaN);
    if (x === null || pointer.x - x > best) break;
    previous = point;
  }
  return best;
}

/** Index of the visible curve nearest to the pointer. Where curves lie on top of each other, `preferred` wins. */
export function nearestCurveIndex(
  curves: readonly { readonly bands: readonly (readonly DataPoint[])[] }[], pointer: PixelPoint, toX: AxisProjection, toY: AxisProjection, view: PixelSpan = UNLIMITED, preferred = -1,
): number | null {
  const distances = curves.map(({ bands }) => bands.reduce((best, band) => distanceToCurve(band, pointer, toX, toY, view, best), Infinity));
  const best = Math.min(...distances);
  if (!Number.isFinite(best)) return null;
  const favourite = distances[preferred];
  return favourite !== undefined && favourite <= best + OVERLAP_PX ? preferred : distances.indexOf(best);
}

export function computeNearestPixelDist(
  data: readonly DataPoint[], targetFreq: number, domainLeft: number, domainRight: number, plotWidth: number, scale: AxisScale = 'linear',
): number {
  const nearest = data[nearestIndexByFreq(data, targetFreq)];
  if (!nearest || domainRight <= domainLeft || plotWidth <= 0) return Infinity;

  const pxPerUnit = plotWidth / (toAxisSpace(domainRight, scale) - toAxisSpace(domainLeft, scale));
  const pointsInView = countInXRange(data, domainLeft, domainRight);
  // At less than 20px average spacing, a 10px snap threshold would hide interpolation.
  const avgSpacingPx = pointsInView > 1 ? plotWidth / (pointsInView - 1) : Infinity;
  if (avgSpacingPx < 20) return Infinity;
  return Math.abs(toAxisSpace(nearest.freq, scale) - toAxisSpace(targetFreq, scale)) * pxPerUnit;
}
