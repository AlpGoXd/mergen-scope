import type { AxisRange } from '../../chart/axis-range';
import { formatAxisBound } from '../../chart/axis-range';
import { getAdaptiveDecimalsForSpan } from '../../format';
import type { EyePaneSettings } from '../../../types/pane';
import { EYE_RAMP_SIZE } from './colour-maps';
import type { EyeHistogram } from './types';

export interface EyeViewport {
  readonly x: AxisRange;
  readonly y: AxisRange;
}

export const EYE_OPENING_TICK_HALF = 4;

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

  return openings.map(({ height, width }, index) => {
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
}

export function validEyeRange(range: AxisRange): boolean {
  const span = range.max - range.min;
  return span > 0 && Number.isFinite(span);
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

// Sample the nearest bin when magnifying. When shrinking, keep the strongest bin
// covered by each pixel so narrow, sparse paths survive even in a small pane.
function pixelBins(range: AxisRange, [min, max]: readonly [number, number], bins: number, pixels: number, reverse = false) {
  const step = (range.max - range.min) / (max - min) * bins / pixels;
  const start = (range.min - min) / (max - min) * bins;
  return Array.from({ length: pixels }, (_, i) => {
    const left = start + (reverse ? pixels - 1 - i : i) * step;
    const nearest = Math.floor(left + step / 2);
    return step <= 1
      ? { first: nearest, last: nearest }
      : { first: Math.max(0, Math.ceil(left - 0.5)), last: Math.min(bins - 1, Math.ceil(left + step - 0.5) - 1) };
  });
}

export function paintEyeDensity(
  pixels: Uint8ClampedArray, width: number, height: number, histogram: EyeHistogram,
  view: EyeViewport, ramp: Uint8ClampedArray, density: EyePaneSettings['density'],
) {
  const { xBins, yBins, counts, maxCount } = histogram;
  const columns = pixelBins(view.x, histogram.xSpanUI, xBins, width);
  const rows = pixelBins(view.y, histogram.ySpanV, yBins, height, true);
  const lookup = new Uint32Array(Math.min(maxCount, 65_535) + 1);
  for (let count = 1; count < lookup.length; count += 1) {
    lookup[count] = Math.round(eyeDensity(count, maxCount, density) * (EYE_RAMP_SIZE - 1)) * 4;
  }
  let dest = 0;
  for (const row of rows) {
    for (const col of columns) {
      let strongest = 0;
      if (row.first >= 0 && row.last < yBins && col.first >= 0 && col.last < xBins) {
        for (let y = row.first; y <= row.last; y += 1) {
          for (let x = col.first; x <= col.last; x += 1) {
            strongest = Math.max(strongest, counts[y * xBins + x] ?? 0);
          }
        }
      }
      if (strongest > 0) {
        const colour = lookup[strongest] ?? Math.round(eyeDensity(strongest, maxCount, density) * (EYE_RAMP_SIZE - 1)) * 4;
        pixels[dest] = ramp[colour] ?? 0;
        pixels[dest + 1] = ramp[colour + 1] ?? 0;
        pixels[dest + 2] = ramp[colour + 2] ?? 0;
        pixels[dest + 3] = 255;
      }
      dest += 4;
    }
  }
}
