import type { Complex, TouchstoneNetwork } from '../types/touchstone';
import { passiveMetrics } from './smith/numerics';

export interface SweepPoint {
  readonly hz: number;
  readonly swr: number | null;
  readonly returnLoss: number | null;
  readonly transmissionDb: number | null;
  readonly phaseDeg: number | null;
}

function magnitude(cell: Complex | undefined): number | null {
  if (!cell) return null;
  const value = Math.hypot(cell.re, cell.im);
  return Number.isFinite(value) ? value : null;
}

/** Inspect the imported S matrix. Tabular imports identify zero-filled cells in their "Not in file" metadata. */
export function inspectSweep(network: TouchstoneNetwork, missingCells = '') {
  const missing = new Set(missingCells.split(',').map(cell => cell.trim()));
  const hasReflection = network.portCount >= 1 && !missing.has('S11');
  const hasTransmission = network.portCount >= 2 && !missing.has('S21');
  const points: SweepPoint[] = [];
  let best: SweepPoint | null = null;

  for (const sample of network.samples) {
    if (!Number.isFinite(sample.freq)) continue;
    const reflection = hasReflection ? sample.sMatrix[0]?.[0] : undefined;
    const gamma = magnitude(reflection);
    const gain = hasTransmission ? magnitude(sample.sMatrix[1]?.[0]) : null;
    const vswr = reflection && passiveMetrics(reflection).vswr;
    const point: SweepPoint = {
      hz: sample.freq,
      swr: vswr?.kind === 'value' ? vswr.value : vswr?.reason === 'singular' ? Infinity : null,
      returnLoss: gamma === null ? null : 0 - 20 * Math.log10(gamma),
      transmissionDb: gain === null ? null : 20 * Math.log10(gain),
      phaseDeg: reflection && gamma !== null && gamma !== 0 ? Math.atan2(reflection.im, reflection.re) * 180 / Math.PI : null,
    };
    points.push(point);
    if (point.swr !== null && (best?.swr == null || point.swr < best.swr || (point.swr === best.swr && point.hz < best.hz))) {
      best = point;
    }
  }
  points.sort((left, right) => left.hz - right.hz);
  return { points, best };
}

/** Return the nearest measured point from inspectSweep. Midpoint ties choose the lower frequency. */
export function nearestSample(points: readonly SweepPoint[], hz: number): SweepPoint | null {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || !Number.isFinite(hz) || hz < first.hz || hz > last.hz) return null;
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    const sample = points[mid];
    if (!sample) return null;
    if (sample.hz < hz) low = mid + 1;
    else high = mid;
  }
  const upper = points[low];
  const lower = points[low - 1];
  if (!upper) return null;
  return lower && hz - lower.hz <= upper.hz - hz ? lower : upper;
}
