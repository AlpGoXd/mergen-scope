import { describe, expect, it } from 'vitest';
import { differenceUnit, traceMathUnit } from '../../src/domain/trace-math-units';
import type { TraceMathOp } from '../../src/domain/trace-math-units';
import { isLogUnit } from '../../src/domain/units';
import { describeNumbers } from '../../src/domain/analysis/card-view';
import { bandwidthTool } from '../../src/domain/analysis/tools/bandwidth';
import { ip3Tool } from '../../src/domain/analysis/tools/ip3';
import { computeInstance, createInstance } from '../../src/domain/analysis/instances';
import { makeTestTrace } from './helpers';

// Physics. A value in dB is 10·log10 of a power ratio (20·log10 of an amplitude ratio).
// Adding dB values multiplies the linear quantities; subtracting divides them.
//   dB          a gain or loss. level ± dB stays the same kind of level.
//   dBm, dBV …  a level over a fixed reference. level − level (same reference) cancels it: dB.
//               level + level would multiply two powers (mW²): not a level. Powers add in linear units.
//   X/Hz        a density. gain keeps it; density − density (same) cancels reference and Hz: dB.
//               level − density is a bandwidth (dB-Hz), not a plain ratio.
//   dBc, dBFS   relative to a carrier or full scale that the trace does not carry. ± dB keeps them,
//               a difference is dB, and they cannot be turned into dBm without that reference.
//   dBi, dBd    antenna power gain over two different reference antennas. dBm + dBi is EIRP and
//               dBm + dBd is ERP, both in dBm.
//   dB/m …      per length: nothing is assumed.

const LEVELS = ['dBm', 'dBW', 'dBV', 'dBuV', 'dBmV', 'dBc', 'dBFS', 'dBm/Hz', 'dBc/Hz', 'dBV/Hz', 'dBi', 'dBd', 'dBA'];
const ALL = ['dB', ...LEVELS, 'dB/m', 'V'];

/** Every pair and operation that has a unit; anything not listed must warn and give none. */
function expected(a: string, b: string, op: TraceMathOp): string | null {
  if (a === 'V' && b === 'V') return { add: 'V', subtract: 'V', multiply: 'V²', divide: '' }[op];
  if (a === 'V' || b === 'V' || a === 'dB/m' || b === 'dB/m' || op === 'multiply' || op === 'divide') return null;
  if (a === 'dB' && b === 'dB') return 'dB';
  if (b === 'dB') return a;
  const power = (u: string) => ['dBm', 'dBW', 'dBm/Hz'].includes(u);
  const gain = (u: string) => u === 'dBi' || u === 'dBd';
  if (op === 'add') {
    if (a === 'dB') return b;
    if (a === 'dBi' && b === 'dBi') return 'dB';
    if (gain(b) && power(a)) return a;
    if (gain(a) && power(b)) return b;
    return null;
  }
  if (a === 'dB') return null;
  if (gain(b) && power(a)) return a;
  return a === b ? 'dB' : null;
}

describe('dB units in trace math', () => {
  it.each(['add', 'subtract', 'multiply', 'divide'] as const)('%s: every unit pair', (op) => {
    for (const a of ALL) for (const b of ALL) {
      const result = traceMathUnit(a, b, op);
      expect(result.unit, `${a} ${op} ${b}`).toBe(expected(a, b, op));
      expect(result.warning === undefined, `${a} ${op} ${b}`).toBe(result.unit !== null);
    }
  });

  it('reads every dB spelling as logarithmic', () => {
    for (const unit of [...LEVELS, 'dB', 'dB (S)', 'dBµV', 'dBμV', 'dBsm', 'dBW/Hz']) expect(isLogUnit(unit), unit).toBe(true);
    expect(traceMathUnit('dBµV', 'dBuV', 'subtract').unit).toBe('dB');
    expect(traceMathUnit('dB (S)', 'dB', 'add').unit).toBe('dB');
  });

  it('says why', () => {
    expect(traceMathUnit('dBm/Hz', 'dBm/Hz', 'add').warning).toContain('convert to linear');
    expect(traceMathUnit('dBm', 'dBc', 'add').warning).toContain('dBc is relative');
    expect(traceMathUnit('dBm', 'dBm/Hz', 'subtract').warning).toContain('bandwidth');
  });
});

describe('dB units in readouts', () => {
  it('gives a difference of levels in dB', () => {
    for (const unit of ['dBm', 'dBc', 'dBm/Hz', 'dBuV', 'dB']) expect(differenceUnit(unit), unit).toBe('dB');
    for (const unit of ['V', '°', 'dB/m', '']) expect(differenceUnit(unit), unit).toBe(unit);
    const view = describeNumbers('ripple', [{ type: 'numbers', values: { ripple: 3, max: -10, min: -13, span: 1 } }], { x: 'Hz', y: 'dBm' });
    expect(view?.summary).toBe('3 dB');
    expect(view?.rows[0]?.value).toBe('−10 dBm');
  });

  const data = [0, 0.5, 1, 0.5, 0].map((amp, freq) => ({ freq, amp }));
  const trace = (y: string | null, points = data) => makeTestTrace({ units: { x: 'Hz', y }, data: points });
  const bandwidth = (y: string) => bandwidthTool.compute({ traces: [trace(y)] }, { drop: 6.020599913279624, scale: 'auto' })[0];

  it('applies a dB drop to linear amplitude and power as a factor', () => {
    // 6.02 dB down is half the amplitude (V) and a quarter of the power (W).
    expect(bandwidth('V')).toMatchObject({ values: { left: 1, right: 3 } });
    expect(bandwidth('W')).toMatchObject({ values: { left: 0.5, right: 3.5 } });
  });

  it('warns where the unit does not say how to apply a dB drop', () => {
    for (const unit of [null, 'Degrees', 'VSWR', 'Unitless']) {
      expect(bandwidthTool.compute({ traces: [trace(unit)] }, { drop: 3, scale: 'auto' }).some(out => out.type === 'warning'), String(unit)).toBe(true);
    }
  });

  it('computes IP3 from any level unit and labels it', () => {
    for (const unit of ['V', 'dB', 'dBc', 'dBm/Hz', null]) expect(ip3Tool.appliesTo(trace(unit)).allowed, String(unit)).toBe(true);
    const view = describeNumbers('ip3', [{ type: 'numbers', values: { oip3_avg: 90, oip3_l: 90, oip3_u: 90, deltaL: 40, deltaU: 40 }, unit: 'dBuV' }], { x: 'Hz', y: 'dBuV' });
    expect(view?.summary).toContain('dBuV');
    const markers = ['F1', 'F2', 'IM3L', 'IM3U'].map((label, i) => ({ id: label, freq: i, amp: -i, trace: 't', type: 'normal' as const, label, refId: null, interpolated: false }));
    const card = createInstance('a', 'ip3', { traceId: null });
    if (!card) throw new Error('missing instance');
    const numbers = computeInstance(card, { traces: [{ ...trace('dBW'), name: 't' }], markers }).outputs?.find(out => out.type === 'numbers');
    expect(numbers).toMatchObject({ unit: 'dBW' });
  });
});
