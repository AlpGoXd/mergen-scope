import type { AxisRange } from '../../chart/axis-range';
import { formatAxisBound } from '../../chart/axis-range';
import { getAdaptiveDecimalsForSpan } from '../../format';
import type { EyePaneSettings } from '../../../types/pane';
import { EYE_RAMP_SIZE } from './colour-maps';
import type { EyeMaskResult, MaskPoint } from './masks';
import { MAX_EYE_DIMENSION, MAX_EYE_PIXELS } from './signal';
import type { EyeHistogram, EyeOverlay } from './types';

export interface EyeViewport {
  readonly x: AxisRange;
  readonly y: AxisRange;
}

export const EYE_OPENING_TICK_HALF = 4;
export const EYE_CROSSING_RADIUS = 3.5;
export const EYE_OVERLAY_HALO_WIDTH = 4.5;

export function visibleEyeCrossings(overlay: EyeOverlay, view: EyeViewport, size: { width: number; height: number }) {
  if (!(size.width > 0 && size.height > 0)) return [];
  const radius = EYE_CROSSING_RADIUS + EYE_OVERLAY_HALO_WIDTH / 2;
  const xInset = radius * (view.x.max - view.x.min) / size.width;
  const yInset = radius * (view.y.max - view.y.min) / size.height;
  return overlay.openings.flatMap(eye => eye?.crossings.filter(({ x, y }) =>
    x >= view.x.min + xInset && x <= view.x.max - xInset
    && y >= view.y.min + yInset && y <= view.y.max - yInset) ?? []);
}

export function visibleEyeMask(mask: EyeMaskResult, view: EyeViewport) {
  const polygons: MaskPoint[][] = [];
  const bars: { limit: number; top: number; bottom: number }[] = [];
  for (const region of mask.regions) {
    if (region.kind === 'polygon') {
      if (region.points.some(([, y]) => !Number.isFinite(y))) continue;
      const first = Math.floor(view.x.min - mask.phaseUI);
      const end = Math.ceil(view.x.max - mask.phaseUI);
      for (let i = first; i < end; i++) {
        polygons.push(region.points.map(([x, y]) => [x + mask.phaseUI + i, y]));
      }
    } else {
      const top = region.kind === 'upper' ? view.y.max : Math.min(view.y.max, region.limit);
      const bottom = region.kind === 'lower' ? view.y.min : Math.max(view.y.min, region.limit);
      if (top > bottom) bars.push({ limit: region.limit, top, bottom });
    }
  }
  const marks = mask.marks.filter(([x, y]) => x >= view.x.min && x <= view.x.max && y >= view.y.min && y <= view.y.max);
  return { polygons, bars, marks };
}

interface EyePlotBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface EyeOpeningPixels {
  readonly height: { readonly x: number; readonly top: number; readonly bottom: number };
  readonly width: { readonly left: number; readonly right: number; readonly y: number };
}

interface EyeTagSize {
  readonly width: number;
  readonly height: number;
}

export function eyeOpeningTagPositions(
  openings: readonly EyeOpeningPixels[],
  sizes: readonly { readonly height: EyeTagSize; readonly width: EyeTagSize }[],
  plot: EyePlotBox,
  contours: readonly (EyePlotBox & { readonly tag?: EyeTagSize })[] = [],
  crossings: readonly { readonly x: number; readonly y: number }[] = [],
) {
  // The clearance covers both the 2.25 px bar stroke radius and the 1.5 px text halo.
  const gap = 4;
  const widthTagInset = 6;
  const tick = EYE_OPENING_TICK_HALF;
  const occupied: EyePlotBox[] = openings.flatMap(({ height, width }) => [
    { left: height.x, right: height.x, top: height.top, bottom: height.bottom },
    { left: height.x - tick, right: height.x + tick, top: height.top, bottom: height.top },
    { left: height.x - tick, right: height.x + tick, top: height.bottom, bottom: height.bottom },
    { left: width.left, right: width.right, top: width.y - tick, bottom: width.y + tick },
  ]);
  const overlaps = (a: EyePlotBox, b: EyePlotBox) =>
    a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;

  function place(left: number, top: number, size: EyeTagSize) {
    const box = { left, top, right: left + size.width, bottom: top + size.height };
    const halo = 1.5;
    if (!(left >= plot.left + halo && top >= plot.top + halo && box.right <= plot.right - halo && box.bottom <= plot.bottom - halo)
        || occupied.some(other => overlaps(box, other))) return null;
    occupied.push(box);
    return { x: left, y: top };
  }

  const openingTags = openings.map(({ height, width }, index) => {
    const size = sizes[index];
    if (!size) return { height: null, width: null };
    const heightTag = height.bottom - height.top >= size.height.height + gap
      ? place(height.x + tick + gap, height.top + gap, size.height) : null;
    const top = width.y + tick + gap;
    const left = height.x - widthTagInset - size.width.width;
    const right = height.x + widthTagInset;
    const leftTag = left >= width.left ? place(left, top, size.width) : null;
    const widthTag = leftTag ?? (right + size.width.width <= width.right ? place(right, top, size.width) : null);
    return { height: heightTag, width: widthTag };
  });
  const radius = EYE_CROSSING_RADIUS + EYE_OVERLAY_HALO_WIDTH / 2;
  for (const { x, y } of crossings) {
    occupied.push({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius });
  }
  const contourTags = contours.map(({ left, top, right, bottom, tag }) => {
    if (!tag) return null;
    const inset = 6;
    const start = Math.max(left, plot.left) + inset;
    const end = Math.min(right, plot.right) - inset - tag.width;
    const upper = Math.max(top, plot.top) + inset;
    const lower = Math.min(bottom, plot.bottom) - inset - tag.height;
    if (start > end || upper > lower) return null;
    const middle = (start + end) / 2;
    return place(start, upper, tag) ?? place(end, upper, tag) ?? place(middle, upper, tag)
      ?? place(start, lower, tag) ?? place(end, lower, tag) ?? place(middle, lower, tag);
  });
  return { openingTags, contourTags };
}

export function validEyeRange(range: AxisRange): boolean {
  const span = range.max - range.min;
  return span > 0 && Number.isFinite(span);
}

export function zoomEyeRange(range: AxisRange, direction: -1 | 1, anchor: number, minSpan: number, maxSpan: number): AxisRange {
  const span = range.max - range.min;
  const nextSpan = Math.max(minSpan, Math.min(maxSpan, span * (direction > 0 ? 1.08 : 1 / 1.08)));
  if (nextSpan === span) return range;
  const min = anchor - (anchor - range.min) / span * nextSpan;
  return { min, max: min + nextSpan };
}

export function eyeRasterSize(width: number, height: number, ratio: number) {
  const scale = Math.min(ratio, Math.sqrt(MAX_EYE_PIXELS / (width * height)), MAX_EYE_DIMENSION / Math.max(width, height));
  return { xBins: Math.max(1, Math.floor(width * scale)), yBins: Math.max(1, Math.floor(height * scale)) };
}

export function eyeXTicks(range: AxisRange, axis: EyePaneSettings['xAxis'], bitLengthS: number) {
  if (!validEyeRange(range)) return { step: 0.5, unit: 'UI', ticks: [] };
  const span = range.max - range.min;
  const step = Math.min(0.5, 2 ** Math.floor(Math.log2(span / 2)));
  const first = Math.ceil(range.min / step);
  const last = Math.floor(range.max / step);
  const periodPs = bitLengthS * 1e12;
  const time = axis === 'time' && periodPs > 0 && Number.isFinite(periodPs * Math.max(1, Math.abs(range.min), Math.abs(range.max)));
  const multiplier = time ? periodPs : 1;
  const unit = time ? 'ps' : 'UI';
  const ticks = [];
  if (Number.isSafeInteger(first) && Number.isSafeInteger(last) && last - first < 32) {
    const digits = getAdaptiveDecimalsForSpan(step * multiplier);
    for (let i = first; i <= last; i += 1) {
      const value = i * step;
      const shown = value * multiplier;
      ticks.push({ value, label: formatAxisBound(shown, null, digits).replace(/^-/, '−') });
    }
  }
  return { step: step * multiplier, unit, ticks };
}

function binAt(value: number, [min, max]: readonly [number, number], bins: number) {
  if (!Number.isFinite(value) || value < min || value > max || !(max > min) || bins < 1) return -1;
  return Math.min(bins - 1, Math.floor((value - min) / (max - min) * bins));
}

export function eyeCountAt(histogram: EyeHistogram, ui: number, y: number): number {
  const col = binAt(ui, histogram.xSpanUI, histogram.xBins);
  const row = binAt(y, histogram.ySpanV, histogram.yBins);
  return col < 0 || row < 0 ? 0 : histogram.counts[row * histogram.xBins + col] ?? 0;
}

export function eyeDensity(count: number, max: number, density: EyePaneSettings['density']) {
  if (!(count > 0) || !(max > 0)) return 0;
  return Math.min(1, density === 'log' ? Math.log1p(count) / Math.log1p(max) : count / max);
}

export function paintEyeDensity(
  pixels: Uint8ClampedArray, histogram: EyeHistogram, ramp: Uint8ClampedArray, density: EyePaneSettings['density'],
) {
  const { xBins, yBins, counts, maxCount } = histogram;
  const lookup = new Uint32Array(Math.min(maxCount, 65_535) + 1);
  for (let count = 1; count < lookup.length; count += 1) {
    lookup[count] = Math.round(eyeDensity(count, maxCount, density) * (EYE_RAMP_SIZE - 1)) * 4;
  }
  let dest = 0;
  for (let row = yBins - 1; row >= 0; row--) {
    for (let col = 0; col < xBins; col++) {
      const count = counts[row * xBins + col] ?? 0;
      if (count > 0) {
        const colour = lookup[count] ?? Math.round(eyeDensity(count, maxCount, density) * (EYE_RAMP_SIZE - 1)) * 4;
        pixels[dest] = ramp[colour] ?? 0;
        pixels[dest + 1] = ramp[colour + 1] ?? 0;
        pixels[dest + 2] = ramp[colour + 2] ?? 0;
        pixels[dest + 3] = 255;
      }
      dest += 4;
    }
  }
}
