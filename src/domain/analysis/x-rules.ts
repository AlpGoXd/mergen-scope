// What a trace's X axis is, for the tool rules: a stated unit decides; no unit or an unknown one means the
// app is only guessing, so tools compute and say what they assumed (warn, never block).
import type { Capability } from '../../types/registry-contract';
import type { Trace } from '../../types/trace';
import { traceXGroup } from '../pane-placement';
import { isLogUnit, isUnitlessAxisUnit } from '../units';

export type XKind = 'time' | 'frequency' | 'other' | 'unknown';

const TIME = /^([pnuµμm]?)s$/;
const FREQUENCY = /^[kMGT]?hz$/i;
const OTHER = /^(ui|°|rad|[pnuµμmkM]?(v|a|w)|ohm|Ω|°c)$/i;
const SECONDS: Readonly<Record<string, number>> = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, '': 1 };

export function xKind(trace: Pick<Trace, 'units'>): XKind {
  const unit = traceXGroup(trace as Trace);
  if (!unit || isUnitlessAxisUnit(unit)) return 'unknown';
  if (TIME.test(unit)) return 'time';
  if (FREQUENCY.test(unit)) return 'frequency';
  return OTHER.test(unit) || isLogUnit(unit) ? 'other' : 'unknown';
}

/** Seconds per X step of one: 1e-3 for "ms", 1 for anything that is not a prefixed second. */
export function secondsPer(trace: Pick<Trace, 'units'>): number {
  const match = TIME.exec(traceXGroup(trace as Trace) ?? '');
  return match ? SECONDS[match[1] ?? ''] ?? 1 : 1;
}

/** The sentence to keep with a result when X is not stated to be what the tool reads; null when it is. */
export function xAssumption(trace: Pick<Trace, 'units'>, wanted: 'time' | 'frequency'): string | null {
  const kind = xKind(trace);
  if (kind === wanted) return null;
  const unit = trace.units.x?.trim() ?? '';
  const as = wanted === 'time' ? 'seconds' : 'Hz';
  if (kind === 'unknown') return `X ${unit && !isUnitlessAxisUnit(unit) ? `unit "${unit}" is not recognised` : 'has no unit'}: read as ${as}.`;
  return `X is in ${unit}, not ${wanted}: read as ${as}, so ${wanted === 'time' ? 'times and frequencies' : 'frequencies'} are only right if X is ${wanted}.`;
}

/** A refusal whose way out is correcting the X unit (and, on a time signal, running FFT). */
export const xDenied = (reason: string, suggestFft = false): Capability =>
  ({ allowed: false, reason, fix: { xUnit: true, ...(suggestFft ? { fft: true } : {}) } });

export function fftCapability(trace: Trace): Capability {
  const kind = xKind(trace);
  if (kind === 'frequency') return xDenied(`This trace is already a spectrum (X in ${trace.units.x}), so an FFT of it has no meaning. If X is really time, change its X unit.`);
  if (kind === 'other' && trace.domain !== 'time') return xDenied(`X is in ${trace.units.x}, not time, so an FFT of it has no frequency axis. If X is really time, change its X unit.`);
  return { allowed: true };
}

export function waveformCapability(trace: Trace): Capability {
  return xKind(trace) === 'frequency'
    ? xDenied(`This is a frequency trace (X in ${trace.units.x}): Waveform measures a time signal. If X is really time, change its X unit.`)
    : { allowed: true };
}

/** Noise PSD, Occupied bandwidth, Channel power and Harmonics read a spectrum. */
export function spectrumCapability(trace: Trace, title: string): Capability {
  return xKind(trace) === 'time'
    ? xDenied(`This is a time signal (X in ${trace.units.x}): ${title} reads a spectrum. Run FFT first and use its trace, or change the X unit if X is really frequency.`, true)
    : { allowed: true };
}
