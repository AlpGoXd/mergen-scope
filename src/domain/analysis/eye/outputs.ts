import type { DataPoint, Trace } from '../../../types/trace';
import { nearestLevel } from './signal';
import type { Centre } from './signal';
import type { EyeFold } from './types';

export interface EyeTraceData {
  readonly data: readonly DataPoint[];
  readonly reason?: string;
  readonly cursors?: readonly { readonly x: number; readonly y: number; readonly label: string }[];
}

export function pulseCursors(trace: Trace): NonNullable<EyeTraceData['cursors']> {
  const cursors: unknown = trace.parameters?.['pulseCursors'];
  if (trace.parameters?.['transform'] !== 'pulse-response' || !Array.isArray(cursors) || cursors.length !== 4) return [];
  const values: readonly unknown[] = cursors;
  return values.flatMap(cursor => {
    if (cursor === null || typeof cursor !== 'object' || !('x' in cursor) || !('y' in cursor) || !('label' in cursor)) return [];
    const { x, y, label } = cursor;
    return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
      && typeof label === 'string' && label.length <= 40 ? [{ x, y, label }] : [];
  });
}

// A fixed 200 equal-width bins lets changes to the capture change the count and span
// without also changing the bin resolution. The X values are the bin centres.
const HISTOGRAM_BINS = 200;

function histogram(values: readonly number[], min: number, max: number, reason: string): EyeTraceData {
  if (!values.length || !Number.isFinite(max - min)) return { data: [], reason };
  const width = (max - min) / HISTOGRAM_BINS;
  if (width === 0) return { data: [{ freq: min, amp: values.length }] };
  const counts = new Uint32Array(HISTOGRAM_BINS);
  for (const value of values) {
    const index = Math.min(HISTOGRAM_BINS - 1, Math.max(0, Math.floor((value - min) / width)));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return { data: Array.from(counts, (amp, i) => ({ freq: min + (i + 0.5) * width, amp })) };
}

export function levelHistogramTrace(centres: readonly Centre[]): EyeTraceData {
  const values: number[] = [];
  let min = Infinity;
  let max = -Infinity;
  for (const { value } of centres) {
    if (!Number.isFinite(value)) continue;
    values.push(value);
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return histogram(values, min, max, 'No eye-centre samples are available.');
}

export function jitterHistogramTrace(crossingErrorsS: readonly number[]): EyeTraceData {
  const values: number[] = [];
  let range = 0;
  for (const error of crossingErrorsS) {
    if (!Number.isFinite(error)) continue;
    values.push(error);
    range = Math.max(range, Math.abs(error));
  }
  if (values.length < 2) return { data: [], reason: 'Too few crossings to measure jitter.' };
  return histogram(values, -range || 0, range, 'The crossing-time span is too large.');
}

const SAMPLES_PER_UI = 16;
const PULSE_START = -2;
const PULSE_END = 5;

export function pulseResponseTrace(fold: EyeFold, centres: readonly Centre[], levels: readonly number[]): EyeTraceData {
  if (levels.length !== 2) return { data: [], reason: 'Pulse response requires two levels.' };
  const { phaseUI, value } = fold;
  const sums = new Float64Array((PULSE_END - PULSE_START) * SAMPLES_PER_UI + 1);
  const window = new Float64Array(sums.length);
  const start = phaseUI[0] ?? Infinity;
  const end = phaseUI.at(-1) ?? -Infinity;
  let isolated = 0;
  let complete = 0;
  let firstSample = 0;
  for (let i = 1; i + 1 < centres.length; i++) {
    const previous = centres[i - 1];
    const bit = centres[i];
    const next = centres[i + 1];
    if (!previous || !bit || !next || previous.ui !== bit.ui - 1 || next.ui !== bit.ui + 1
      || nearestLevel(previous.value, levels) !== 0 || nearestLevel(bit.value, levels) !== 1
      || nearestLevel(next.value, levels) !== 0) continue;
    isolated++;
    // Put h0 at the centre of the high bit. Follow the recovered clock even if
    // its phase changed across this window, then interpolate to a shared grid.
    const left = bit.ui + 0.5 + PULSE_START;
    const right = bit.ui + 0.5 + PULSE_END;
    if (left < start || right > end) continue;
    while ((phaseUI[firstSample + 1] ?? Infinity) <= left) firstSample++;
    let sample = firstSample;
    let bin = 0;
    for (; bin < window.length; bin++) {
      const x = left + bin / SAMPLES_PER_UI;
      while ((phaseUI[sample + 1] ?? Infinity) <= x) sample++;
      const lo = phaseUI[sample] ?? NaN;
      const hi = phaseUI[sample + 1] ?? NaN;
      const low = value[sample] ?? NaN;
      const high = value[sample + 1] ?? NaN;
      const y = x === lo ? low : hi > lo && hi - lo <= 1 ? low + (high - low) * ((x - lo) / (hi - lo)) : NaN;
      if (!Number.isFinite(y)) break;
      window[bin] = y;
    }
    if (bin !== window.length) continue;
    complete++;
    for (let j = 0; j < sums.length; j++) {
      const mean = sums[j] ?? 0;
      sums[j] = mean + ((window[j] ?? 0) - mean) / complete;
    }
  }
  if (!complete) return { data: [], reason: isolated ? 'No complete window surrounds a lone 1.' : 'No lone 1 (0 1 0) was found.' };
  const data = Array.from(sums, (amp, i) => ({ freq: PULSE_START + i / SAMPLES_PER_UI, amp }));
  const main = data[-PULSE_START * SAMPLES_PER_UI]?.amp ?? 0;
  const cursors = ([[-1, 'h−1'], [0, 'h0'], [1, 'h+1'], [2, 'h+2']] as const).flatMap(([x, label]) => {
    const point = data[(x - PULSE_START) * SAMPLES_PER_UI];
    if (!point) return [];
    const percent = main !== 0 ? 100 * (point.amp / main) : NaN;
    return [{ x, y: point.amp, label: x === 0 ? label : `${label} · ${Number.isFinite(percent) ? `${Number(percent.toFixed(1))}%` : '—'}` }];
  });
  return { data, cursors };
}
