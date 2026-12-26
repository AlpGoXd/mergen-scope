// Result unit of A ± B, A × B, A ÷ B (design decisions 2026-11-10, "Trace math units").
// Nothing is blocked: combinations without a meaningful unit still compute, with a warning and
// no unit on the output.
import { normalizeUnitName, isDbRatioUnit, isLogUnit } from './units';

export type TraceMathOp = 'add' | 'subtract' | 'multiply' | 'divide';

export interface TraceMathUnitResult {
  /** The output unit, or null when there is none ("–" on its axis). '' means a plain number (unitless). */
  readonly unit: string | null;
  /** A short sentence for the card, shown as a warning message. */
  readonly warning?: string;
}

const SYMBOL: Record<TraceMathOp, string> = { add: '+', subtract: '−', multiply: '×', divide: '÷' };

/** The unit as the user wrote it, trimmed (keeps "dBm", "GHz", "V" casing for display). */
const display = (u: string | null | undefined): string => (u ?? '').trim();

/**
 * What a dB unit is relative to decides what may be done with it:
 * ratio    dB: a gain or loss, no reference.
 * gain     dBi, dBd: antenna power gain over a reference antenna.
 * relative dBc, dBFS: over a carrier or full scale whose power the trace does not carry.
 * level    dBm, dBV, dBµV …: over a fixed quantity.
 * density  level or relative per Hz (dBm/Hz, dBc/Hz).
 * other    per something else (dB/m, dB/div): nothing is assumed about it.
 */
type DbKind = 'ratio' | 'gain' | 'relative' | 'level' | 'density' | 'other';

const PER_HZ = /\/(√?[kmg]?hz|rthz|sqrt\(hz\))$/;

function dbKind(name: string): DbKind {
  if (isDbRatioUnit(name)) return 'ratio';
  if (name === 'dbi' || name === 'dbd') return 'gain';
  if (name === 'dbc' || name === 'dbfs') return 'relative';
  if (PER_HZ.test(name)) return name.replace(PER_HZ, '') === 'db' ? 'other' : 'density';
  return name.includes('/') && name !== 'dbuv/m' ? 'other' : 'level';
}

/** Antenna gain may be applied to power, not to voltage, current or relative levels. */
const takesAntennaGain = (name: string): boolean => /^db[mw]($|\/)/.test(name);

function logUnit(a: string, b: string, an: string, bn: string, op: 'add' | 'subtract'): { unit: string } | { why?: string } {
  const ak = dbKind(an), bk = dbKind(bn);
  if (ak === 'other' || bk === 'other') return { why: 'a dB value per length or division cannot be combined here.' };
  if (ak === 'ratio' && bk === 'ratio') return { unit: 'dB' };
  if (bk === 'ratio') return { unit: a };                        // level ± gain
  if (op === 'add') {
    if (ak === 'ratio') return { unit: b };                      // gain + level
    if (ak === 'gain' && bk === 'gain') return an === 'dbi' && bn === 'dbi' ? { unit: 'dB' } : { why: 'the antenna gain references differ.' };
    if (bk === 'gain') return takesAntennaGain(an) ? { unit: a } : {};  // EIRP
    if (ak === 'gain') return takesAntennaGain(bn) ? { unit: b } : {};
    if ((ak === 'relative') !== (bk === 'relative')) return { why: `${ak === 'relative' ? a : b} is relative, and the app cannot check that the other trace is its reference.` };
    return { why: 'convert to linear (W) first to add powers.' };
  }
  if (ak === 'ratio') return {};                                 // dB − dBm
  if (bk === 'gain' && ak !== 'gain') return takesAntennaGain(an) ? { unit: a } : {};
  if (an === bn) return { unit: 'dB' };                          // the reference (and any /Hz) cancels
  if ((ak === 'density') !== (bk === 'density')) return { why: 'a level and a density differ by a bandwidth.' };
  return { why: `${a} and ${b} have different references.` };
}

/** The unit of a difference of two values in `unit`, such as a ripple or a ΔY readout (dBm − dBm is dB). */
export function differenceUnit(unit: string): string {
  return traceMathUnit(unit, unit, 'subtract').unit ?? unit;
}

export function traceMathUnit(aUnit: string | null | undefined, bUnit: string | null | undefined, op: TraceMathOp): TraceMathUnitResult {
  const a = display(aUnit), b = display(bUnit);
  // Both micro signs and "u" spell the same unit.
  const an = normalizeUnitName(a).replace(/[µμ]/g, 'u'), bn = normalizeUnitName(b).replace(/[µμ]/g, 'u');
  const noMeaning = (why?: string): TraceMathUnitResult => ({
    unit: null,
    warning: `${a || 'no unit'} ${SYMBOL[op]} ${b || 'no unit'} has no meaningful unit${why ? `: ${why}` : '.'}`,
  });

  // Plain numbers on both sides.
  if (!an && !bn) return { unit: '' };
  if (!an || !bn) {
    // Assume the likely unit: the same one for + and −, a plain factor for × and ÷.
    const known = a || b, missing = an ? 'B' : 'A';
    const factor = op === 'multiply' || op === 'divide';
    if (factor && (isLogUnit(known) || (op === 'divide' && !an))) return noMeaning('one trace has no unit.');
    const unit = factor ? known : traceMathUnit(known, known, op).unit;
    return { unit, warning: `${missing} has no unit: assumed ${factor ? 'to be a plain factor' : known}${unit ? `, so the result is in ${unit}` : ', and the result has no unit'}.` };
  }

  const aLog = isLogUnit(a), bLog = isLogUnit(b);
  if (aLog || bLog) {
    if (op === 'multiply' || op === 'divide') return noMeaning('values in dB are added and subtracted, not multiplied or divided.');
    if (!aLog || !bLog) return noMeaning();                       // dB with linear
    const result = logUnit(a, b, an, bn, op);
    return 'unit' in result ? { unit: result.unit } : noMeaning(result.why);
  }

  // Linear units.
  if (an !== bn) return noMeaning();
  if (op === 'add' || op === 'subtract') return { unit: a };
  if (op === 'multiply') return { unit: `${a}²` };
  return { unit: '' };
}
