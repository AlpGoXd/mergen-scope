// Warn, never block: what a tool assumes when the Y unit does not say what the values are. Every assumption
// comes back as a sentence that stays with the result.
import type { Trace } from '../../types/trace';
import type { AnalysisOutput } from '../../types/registry-contract';
import { isLogUnit } from '../units';

/** What the numbers are: decibels, an amplitude (power ∝ value²) or a power. */
export type ValueKind = 'db' | 'volts' | 'watts';
export const VALUE_KIND_OPTIONS = ['auto', 'db', 'volts', 'watts'] as const;
type KindChoice = (typeof VALUE_KIND_OPTIONS)[number];

const PREFIX: Readonly<Record<string, number>> = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6 };
const PER_HZ = /\s*\/\s*(hz|√hz|rthz|sqrt\(hz\))$/i;

export const warn = (text: string): Extract<AnalysisOutput, { type: 'warning' }> => ({ type: 'warning', text });
export const isDensityUnit = (unit: string | null | undefined): boolean => PER_HZ.test(unit?.trim() ?? '') || /perhz$/i.test(unit?.trim() ?? '');

/** The kind the unit states, or null when it says nothing usable. */
export function knownKind(unit: string | null | undefined): ValueKind | null {
  const text = (unit ?? '').trim().replace(PER_HZ, '');
  if (isLogUnit(text)) return 'db';
  if (/^[pnuµμmkM]?([Vv]|A|Ohm|Ω)$/.test(text) || text === 'S' || text === 'linear (S)') return 'volts';
  if (/^[pnuµμmkM]?W$/i.test(text)) return 'watts';
  return null;
}

/** The kind to read `trace` as: the user's choice, else the unit, else a guess from the values with a warning. */
export function readKind(trace: Trace, choice: KindChoice = 'auto'): { kind: ValueKind; warning: string | null } {
  if (choice !== 'auto') return { kind: choice, warning: null };
  const unit = trace.units.y?.trim() ?? '';
  const known = knownKind(unit) ?? (!unit && trace.kind === 'raw' && trace.networkSource?.view === 'Mag' ? 'volts' : null);
  if (known) return { kind: known, warning: null };
  const what = unit ? `Y unit "${unit}" is not recognised` : 'Y has no unit';
  return trace.data.some(point => point.amp < 0)
    ? { kind: 'db', warning: `${what}. Values read as dB, because some are negative.` }
    : { kind: 'volts', warning: `${what}. Values read as a linear amplitude (20·log10).` };
}

/** SI factor of a prefixed linear unit: "mV" -> 1e-3. */
function prefixFactor(unit: string): number {
  const text = unit.trim().replace(PER_HZ, '');
  return PREFIX[/^([pnuµμmkM])(?=V|v|A|W|w|Ohm|Ω)/.exec(text)?.[1] ?? ''] ?? 1;
}

export interface DbmReading {
  readonly convert: (value: number) => number;
  /** The dB unit the converted values are in: "dBm", or the trace's own relative unit (dBc, dBFS, dB). */
  readonly unit: string;
  readonly warning: string | null;
}

const DB_TO_DBM: Readonly<Record<string, readonly [number, string]>> = {
  dbm: [0, ''], dbw: [30, ''],
  dbv: [10 * Math.log10(1000 / 50), 'across 50 Ω'],
  dbmv: [10 * Math.log10(1000 / 50) - 60, 'across 50 Ω'],
  dbuv: [10 * Math.log10(1000 / 50) - 120, 'across 50 Ω'],
};

/** How to read a level (or density) of `trace` in dBm. A linear zero reads as −3000 dB, never as −∞. */
export function readDbm(trace: Trace, choice: KindChoice = 'auto'): DbmReading {
  const unit = (trace.units.y ?? '').trim();
  const base = unit.replace(PER_HZ, '').replace(/perhz$/i, '');
  const { kind, warning } = readKind({ ...trace, units: { ...trace.units, y: base } }, choice);
  if (kind === 'db') {
    const name = base.toLowerCase().replace(/[µμ]/g, 'u');
    const known = DB_TO_DBM[name];
    if (known) return { convert: value => value + known[0], unit: 'dBm', warning: known[1] ? `${unit} converted to dBm ${known[1]}.` : null };
    if (name === 'dbc' || name === 'dbfs' || name === 'db') return { convert: value => value, unit: base, warning: `${unit} is relative: the result is in ${base}, not dBm.` };
    return { convert: value => value, unit: 'dBm', warning: warning ?? `Y unit "${unit}" read as dBm.` };
  }
  const factor = prefixFactor(base);
  const volts = kind === 'volts';
  return {
    convert: value => Math.max(-3000, volts ? 10 * Math.log10((value * factor) ** 2 / 50 * 1000) : 10 * Math.log10(value * factor * 1000)),
    unit: 'dBm',
    warning: warning ? `${warning.replace(/ \(20·log10\)/, '')} Converted to dBm${volts ? ' as volts across 50 Ω' : ' as watts'}.` : `${unit || (volts ? 'Volts' : 'Watts')} converted to dBm${volts ? ' across 50 Ω' : ''}.`,
  };
}

/** Average of dB values in linear power. */
export function powerAverage(values: readonly number[]): number {
  let sum = 0, count = 0;
  for (const value of values) if (Number.isFinite(value)) { sum += 10 ** (value / 10); count++; }
  return count ? 10 * Math.log10(sum / count) : NaN;
}
