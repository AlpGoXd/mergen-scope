import type { DataPoint, Trace } from '../../../types/trace';
import { fftInPlace, windowCoefficients } from '../fft';
import { hasClockEdges, MAX_UI, MIN_EDGES, phaseBetween } from './clock';
import type { ClockAnchor, ClockFit } from './clock';
import { nearestLevel } from './signal';
import type { Centre } from './signal';
import type { EyeFold } from './types';
import type { BathtubReference } from './statistics';

export interface EyeTraceData {
  readonly data: readonly DataPoint[];
  readonly reason?: string;
  readonly cursors?: readonly { readonly x: number; readonly y: number; readonly label: string }[];
  readonly bathtub?: BathtubReference;
}

export const TOO_FEW_TIE_EDGES = `At least ${MIN_EDGES} edges are needed.`;
const INVALID_TIE_TIMING = 'The edge times do not fit the recovered clock.';

/** Crossings are relative to the capture start, like the clock anchors. */
export function tieTrace(edges: readonly number[], start: number, fit: ClockFit, anchors: readonly ClockAnchor[]): EyeTraceData {
  if (!hasClockEdges(edges)) return { data: [], reason: TOO_FEW_TIE_EDGES };
  const data: DataPoint[] = [];
  let rightIndex = 0;
  let previous = -Infinity;
  for (const edge of edges) {
    while ((anchors[rightIndex]?.time ?? Infinity) < edge && rightIndex < anchors.length) rightIndex++;
    const left = anchors[rightIndex - 1];
    const right = anchors[rightIndex];
    const phase = phaseBetween(edge, fit, left, right);
    const period = left && right ? (right.time - left.time) / (right.ui - left.ui) : fit.period;
    // Invert the same piecewise clock used to fold the eye, in seconds.
    const amp = (phase - Math.round(phase)) * period;
    const freq = start + edge;
    if (!Number.isFinite(freq) || freq <= previous || !Number.isFinite(amp)) return { data: [], reason: INVALID_TIE_TIMING };
    data.push({ freq, amp });
    previous = freq;
  }
  return { data };
}

/** Resample measured TIE onto nominal bit-clock times, aligned to the first
 * ideal crossing. Use linear interpolation between edges and no extrapolation.
 * A nominal grid keeps the FFT sample rate uniform for both clock modes.
 */
export function jitterSpectrumTrace(tie: EyeTraceData, bitLengthS: number): EyeTraceData {
  if (tie.reason) return { data: [], reason: tie.reason };
  const points = tie.data;
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.length < MIN_EDGES) return { data: [], reason: TOO_FEW_TIE_EDGES };
  const spanUI = (last.freq - first.freq) / bitLengthS;
  const bitRate = 1 / bitLengthS;
  if (!(bitLengthS > 0 && spanUI > 0 && spanUI <= MAX_UI) || !Number.isFinite(bitRate)) {
    return { data: [], reason: INVALID_TIE_TIMING };
  }
  // The first ideal crossing is first.freq - first.amp. Advance to the first
  // grid sample within the measured span, relative to first.freq.
  const phaseOffset = -first.amp % bitLengthS;
  const start = phaseOffset < 0 ? phaseOffset + bitLengthS : phaseOffset;
  const count = Math.floor(spanUI - start / bitLengthS) + 1;
  if (!Number.isFinite(count)) return { data: [], reason: INVALID_TIE_TIMING };
  if (count < MIN_EDGES) return { data: [], reason: `At least ${MIN_EDGES} UI are needed for the jitter spectrum.` };
  const size = 2 ** Math.ceil(Math.log2(count));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let next = 1;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const elapsed = start + i * bitLengthS;
    while (next < points.length - 1 && (points[next]?.freq ?? Infinity) - first.freq < elapsed) next++;
    const left = points[next - 1];
    const right = points[next];
    if (!left || !right || !(right.freq > left.freq)) return { data: [], reason: INVALID_TIE_TIMING };
    const fraction = Math.min(1, (elapsed - (left.freq - first.freq)) / (right.freq - left.freq));
    const sample = left.amp + fraction * (right.amp - left.amp);
    if (!Number.isFinite(sample)) return { data: [], reason: INVALID_TIE_TIMING };
    re[i] = sample;
    sum += sample;
  }
  const mean = sum / count;
  if (!Number.isFinite(mean)) return { data: [], reason: INVALID_TIE_TIMING };
  const hann = windowCoefficients('hann', count);
  for (let i = 0; i < count; i++) re[i] = ((re[i] ?? 0) - mean) * (hann[i] ?? 0);
  fftInPlace(re, im);
  const half = size / 2;
  const rmsScale = 1 / Math.sqrt(size * count);
  // Parseval: sum of squared one-sided bins is the mean square after
  // windowing. The Hann window's loss remains in the spectrum.
  return { data: Array.from({ length: half + 1 }, (_, k) => ({
    freq: k / size * bitRate,
    amp: Math.hypot(re[k] ?? 0, im[k] ?? 0) * rmsScale * (k === 0 || k === half ? 1 : Math.SQRT2),
  })) };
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
  const top = levels.length - 1;
  const pulse = top === 1 ? 'a lone 1' : 'a lone top-level symbol between two bottom-level symbols';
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
      || nearestLevel(previous.value, levels) !== 0 || nearestLevel(bit.value, levels) !== top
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
  if (!complete) return { data: [], reason: isolated ? `No complete window surrounds ${pulse}.`
    : top === 1 ? 'No lone 1 (0 1 0) was found.' : 'No isolated top-level symbol was found between two bottom-level symbols.' };
  const data = Array.from(sums, (amp, i) => ({ freq: PULSE_START + i / SAMPLES_PER_UI, amp }));
  // Use the estimated bottom rail that identifies the symbols around the pulse.
  const baseline = levels[0] ?? NaN;
  const main = (data[-PULSE_START * SAMPLES_PER_UI]?.amp ?? NaN) - baseline;
  const cursors = ([[-1, 'h−1'], [0, 'h0'], [1, 'h+1'], [2, 'h+2']] as const).flatMap(([x, label]) => {
    const point = data[(x - PULSE_START) * SAMPLES_PER_UI];
    if (!point) return [];
    const percent = main !== 0 ? 100 * ((point.amp - baseline) / main) : NaN;
    return [{ x, y: point.amp, label: x === 0 ? label : `${label} · ${Number.isFinite(percent) ? `${Number(percent.toFixed(1))}%` : '—'}` }];
  });
  return { data, cursors };
}
