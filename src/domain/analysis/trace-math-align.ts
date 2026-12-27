import { nearestBand, traceBands } from '../sweep-bands';
import { xKind } from './x-rules';
import type { Trace, DataPoint } from '../../types/trace';
import type { BinaryOp } from '../trace-ops';
import { isUniformDataPoints, isUniformScalarPoints, resolveComplex, resolveValue } from '../interpolation';

export type MathPoints = 'a' | 'b' | 'both';
export type MathFill = 'linear' | 'cubic' | 'nearest' | 'previous' | 'next' | 'sinc';

export const DEFAULT_FILL: MathFill = 'linear';

/** Why two traces cannot be combined at all, and the way out. */
export function mathRefusal(a: Trace, b: Trace): string | null {
  const description = describeStimulus(a, b);
  if (description.domainMismatch) return `A has X in ${a.units.x} and B in ${b.units.x}: time and frequency have no common axis. Pick two of a kind, or change an X unit if it is wrong.`;
  if (!a.data.length || !b.data.length || (!description.overlap && !description.identical)) return 'The traces do not overlap in X, nothing to combine (values are never extrapolated). Pick traces that share an X range, or change an X unit if it is wrong.';
  return null;
}

/**
 * Whose X samples a result uses. An explicit choice wins. Otherwise A's, unless A has at most one sample
 * where the traces overlap and B has more (a wide, coarse sweep against a narrow capture).
 */
export function resolvePoints(a: Trace, b: Trace, chosen?: unknown): MathPoints {
  if (chosen === 'a' || chosen === 'b' || chosen === 'both') return chosen;
  const { overlap, identical } = describeStimulus(a, b);
  if (identical || !overlap) return 'a';
  const inside = (trace: Trace) => trace.data.reduce((n, p) => n + (p.freq >= overlap[0] && p.freq <= overlap[1] ? 1 : 0), 0);
  const aCount = inside(a);
  return aCount < 2 && inside(b) > aCount ? 'b' : 'a';
}

export function describeStimulus(a: Trace, b: Trace) {
  const range = (trace: Trace): [number, number] => [trace.data[0]?.freq ?? NaN, trace.data[trace.data.length - 1]?.freq ?? NaN];
  const aRange = range(a), bRange = range(b);
  const lo = Math.max(aRange[0], bRange[0]), hi = Math.min(aRange[1], bRange[1]);
  return {
    identical: a.data.length === b.data.length && a.data.every((point, i) => {
      const x = b.data[i]?.freq;
      return x !== undefined && Math.abs(point.freq - x) <= 1e-9 * Math.max(Math.abs(point.freq), Math.abs(x));
    }),
    aCount: a.data.length, bCount: b.data.length, aRange, bRange,
    overlap: Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi ? [lo, hi] as [number, number] : null,
    // Only two stated units that disagree make the traces incompatible; a guessed domain never does.
    domainMismatch: [xKind(a), xKind(b)].includes('time') && [xKind(a), xKind(b)].includes('frequency'),
  };
}

const NO_POINTS = 'No valid points to combine: every result is undefined (for example a divide by zero), or the traces share no sample. Check trace B, or choose other Points and Fill gaps.';

function sampler(trace: Trace, fill: MathFill): (x: number) => number {
  if (trace.kind === 'raw' && trace.touchstoneNetwork && trace.networkSource && !trace.networkSource.metric) {
    const source = trace.networkSource;
    const views = ['complex', 'magnitude-db', 'magnitude-linear', 'phase', 'real', 'imag', 'vswr', 'return-loss'];
    const samples = trace.touchstoneNetwork.samples.flatMap(sample => {
      const value = sample.sMatrix[source.row ?? 0]?.[source.col ?? 0];
      return value ? [{ x: sample.freq, re: value.re, im: value.im }] : [];
    });
    if (samples.length === trace.data.length && samples.every((sample, i) => sample.x === trace.data[i]?.freq) && views.includes(source.view ?? '')) {
      const uniform = isUniformScalarPoints(samples);
      return x => {
        const value = resolveComplex(samples, x, fill, uniform);
        const mag = Math.hypot(value.re, value.im);
        switch (source.view) {
          case 'magnitude-db': return mag > 0 ? 20 * Math.log10(mag) : -300;
          case 'return-loss': return mag > 0 ? -20 * Math.log10(mag) : 300;
          case 'phase': return Math.atan2(value.im, value.re) * 180 / Math.PI;
          case 'real': return value.re;
          case 'imag': return value.im;
          case 'vswr': return mag < 1 ? (1 + mag) / (1 - mag) : NaN;
          default: return mag;
        }
      };
    }
  }
  // Unsupported network projections and missing complex samples use their scalar data.
  const uniform = isUniformDataPoints(trace.data);
  const bands = traceBands(trace);
  if (bands.length === 1) return x => resolveValue(trace.data, x, fill, uniform).y;
  return x => {
    const band = nearestBand(bands, x);
    if (x < (band[0]?.freq ?? Infinity) || x > (band.at(-1)?.freq ?? -Infinity)) return NaN;
    return resolveValue(band, x, fill, uniform).y;
  };
}

export function alignAndCompute(a: Trace, b: Trace, operation: BinaryOp, chosen?: MathPoints, fill: MathFill = DEFAULT_FILL): { data: DataPoint[] } | { reason: string } {
  try {
  const refusal = mathRefusal(a, b);
  if (refusal) return { reason: refusal };
  const description = describeStimulus(a, b);
  const [lo, hi] = description.overlap ?? description.aRange;
  const points = resolvePoints(a, b, chosen);
  if (!description.identical && points !== 'both' && !(points === 'a' ? a : b).data.some(p => p.freq >= lo && p.freq <= hi)) {
    const [empty, other] = points === 'a' ? ['A', 'B'] : ['B', 'A'];
    return { reason: `${empty} has no points in the range the two traces share. Set Points to ${other}'s.` };
  }
  const xs = description.identical || points === 'a' ? a.data.map(p => p.freq) : points === 'b' ? b.data.map(p => p.freq) : [...new Set([...a.data, ...b.data].map(p => p.freq))].sort((x, y) => x - y);
  const getA = sampler(a, fill), getB = sampler(b, fill);
  const data: DataPoint[] = [];
  for (const [index, x] of xs.entries()) {
    if (!description.identical && (x < lo || x > hi)) continue;
    const av = description.identical ? a.data[index]?.amp : getA(x);
    const bv = description.identical ? b.data[index]?.amp : getB(x);
    if (av === undefined || bv === undefined || (operation === 'divide' && bv === 0)) continue;
    const amp = operation === 'add' ? av + bv : operation === 'subtract' ? av - bv : operation === 'multiply' ? av * bv : av / bv;
    if (Number.isFinite(amp)) data.push({ freq: x, amp });
  }
  return data.length ? { data } : { reason: NO_POINTS };
  } catch {
    return { reason: NO_POINTS };
  }
}
