import type { AnalysisTool } from '../../../types/registry-contract';
import { computeBandwidth } from '../bandwidth';
import { computeRangeStats } from '../range-stats';
import { allowed, denied } from './shared';
import type { Trace } from '../../../types/trace';
import { isLogUnit } from '../../units';

/** How a drop in dB reads on this trace: subtracted from dB values, else a factor of 10^(−drop/20 or /10). */
function dropScale(trace: Trace): 'db' | 20 | 10 | null {
  const unit = trace.units.y?.trim() ?? '';
  if (isLogUnit(unit)) return 'db';
  if (/^[pnuµμmkM]?(V|A|Ohm|Ω)$/.test(unit) || unit === 'S' || unit === 'linear (S)') return 20;
  if (/^[pnuµμmkM]?W$/.test(unit)) return 10;
  return !unit && trace.kind === 'raw' && trace.networkSource?.view === 'Mag' ? 20 : null;
}

const params = { drop: { kind: 'number', title: 'Drop', defaultValue: 3, min: 0 } } as const;
export const bandwidthTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'bandwidth', title: 'Bandwidth', description: 'Measure bandwidth at a drop from the peak.' }, params, parameterUnits: { drop: 'dB' },
  outputs: [{ type: 'numbers' }, { type: 'shapes' }],
  appliesTo: trace => dropScale(trace) === null ? denied('A drop in dB needs a trace in dB, V, A, Ω or W.') : allowed,
  compute: ({ traces }, p) => {
    const trace = traces[0];
    const scale = trace ? dropScale(trace) : null;
    if (!trace || scale === null) return [];
    const data = trace.data;
    const peak = computeRangeStats(data)?.max;
    // A linear peak of zero or less has no level "so many dB below" it.
    const drop = !peak || scale === 'db' ? p.drop : peak.amp > 0 ? peak.amp * (1 - 10 ** (-Math.abs(p.drop) / scale)) : NaN;
    const r = peak && computeBandwidth(data, peak.freq, peak.amp, drop);
    return r ? [{ type: 'numbers', values: { bandwidth: r.bandwidth, centre: (r.left + r.right) / 2, left: r.left, right: r.right, refAmp: r.refAmp, refX: r.refFreq } }, { type: 'shapes', shapes: [{ kind: 'band', x1: r.left, x2: r.right }, { kind: 'tick', x: r.left, y: r.level }, { kind: 'tick', x: r.right, y: r.level }] }] : [];
  },
};
