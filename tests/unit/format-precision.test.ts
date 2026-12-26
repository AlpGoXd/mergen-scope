import { describe, expect, it } from 'vitest';
import {
  formatAdaptiveXAxisValue, formatScalarWithUnit, formatWithUnit, makeYAxisTickFormatter,
} from '../../src/domain/format';
import { makeNiceTicks } from '../../src/domain/trace-math';
import { formatSmithFrequency } from '../../src/domain/smith/readout';

describe('measured values are never rounded away', () => {
  it.each([
    [0.0004, 'V', '400.000 uV'], [2.3e-6, 'A', '2.300 uA'], [1e-9, 'W', '1.000 nW'],
    [1.2e-12, 'F', '1.200 pF'], [2e-9, 'H', '2.000 nH'], [4e-15, 's', '4.000 fs'],
    [0.000123, 'V/√Hz', '123.000 uV/√Hz'], [0.9999999, 'V', '1.000 V'], [1.5, 'V', '1.500 V'],
    [0.0004, 'Unitless', '0.000400 Unitless'], [0, 'V', '0.000 V'], [-10, 'dBm', '-10.000 dBm'],
  ])('%s %s', (value, unit, text) => {
    expect(formatScalarWithUnit(value, unit)).toBe(text);
  });

  it('keeps an X value exact on a wide span', () => {
    const hz = { unit: 'Hz' };
    expect(formatAdaptiveXAxisValue(200e3, 6e9, hz)).toBe('200 kHz');
    expect(formatAdaptiveXAxisValue(2400200000, 6e9, hz)).toBe('2.4002 GHz');
    expect(formatAdaptiveXAxisValue(2400000123, 6e9, hz)).toBe('2.400000123 GHz');
    expect(formatAdaptiveXAxisValue(4e-10, 1e-3, { unit: 's' })).toBe('400 ps');
    expect(formatAdaptiveXAxisValue(0, 6e9, hz)).toBe('0 GHz');
    expect(formatWithUnit(2400000123, 'Hz')).toBe('2.400000123 GHz');
    expect(formatSmithFrequency(2400000123)).toBe('2.400000123 GHz');
    expect(formatSmithFrequency(2.45e9)).toBe('2.4500 GHz');
  });

  it('keeps sub-picofarad-step ticks apart', () => {
    const ticks = makeNiceTicks({ min: 1e-12, max: 2e-12 }) ?? [];
    const labels = ticks.map(makeYAxisTickFormatter({ min: 1e-12, max: 2e-12 }, 'F'));
    expect(ticks.length).toBeGreaterThan(2);
    expect(new Set(labels).size).toBe(ticks.length);
  });
});
