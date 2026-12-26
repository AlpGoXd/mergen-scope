// Correcting a loaded trace's X or Y unit when the file labelled an axis wrongly. Values are never rescaled.
import type { Trace, TraceDomain } from '../types/trace';
import { xUnitGroup } from './pane-placement';

export type UnitAxis = 'x' | 'y';

export const UNIT_CHOICES: Readonly<Record<UnitAxis, readonly { value: string; label: string }[]>> = {
  x: [
    { value: 's', label: 's (time)' }, { value: 'Hz', label: 'Hz (frequency)' }, { value: '°', label: '° (angle)' },
    { value: 'rad', label: 'rad (angle)' }, { value: 'UI', label: 'UI' }, { value: 'V', label: 'V' }, { value: 'A', label: 'A' },
    { value: 'unitless', label: 'No unit' },
  ],
  y: ['V', 'mV', 'A', 'W', 'dB', 'dBm', 'dBV', 'dBm/Hz', 'Ohm'].map(value => ({ value, label: value }))
    .concat({ value: 'unitless', label: 'No unit' }),
};

/** The domain an X unit states, or null when it states neither time nor frequency. */
export function domainOfXUnit(unit: string | null | undefined): TraceDomain | null {
  const group = xUnitGroup(unit) ?? '';
  if (/^[pnuµμm]?s$/.test(group)) return 'time';
  return /^[kMGT]?hz$/i.test(group) ? 'frequency' : null;
}

export function withTraceUnit<T extends Trace>(trace: T, axis: UnitAxis, unit: string): T {
  const domain = axis === 'x' ? domainOfXUnit(unit) : null;
  return { ...trace, units: { ...trace.units, [axis]: unit }, ...(domain ? { domain } : {}) };
}
