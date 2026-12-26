import type { AnalysisTool } from '../../../types/registry-contract';
import { computeBandwidth } from '../bandwidth';
import { computeRangeStats } from '../range-stats';
import { spectrumUnit } from './harmonics';
import { allowed, denied } from './shared';

/** "dB" is 20·log10 of an amplitude and 10·log10 of a power. Null when the unit does not say which the data is. */
function dropKind(unit: string | null | undefined) {
  return /^\s*[uµμm]?a\s*$/i.test(unit ?? '') ? 'volts' : spectrumUnit(unit)?.kind ?? null;
}

const params = { drop: { kind: 'number', title: 'Drop', defaultValue: 3, min: 0 } } as const;
export const bandwidthTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'bandwidth', title: 'Bandwidth', description: 'Measure bandwidth at a drop from the peak.' }, params, parameterUnits: { drop: 'dB' },
  outputs: [{ type: 'numbers' }, { type: 'shapes' }],
  appliesTo: trace => dropKind(trace.units.y) ? allowed : denied('A drop in dB needs a Y unit that is dB, V, A or W.'),
  compute: ({ traces }, p) => {
    const data = traces[0]?.data ?? [];
    const peak = computeRangeStats(data)?.max;
    const kind = dropKind(traces[0]?.units.y);
    // Linear data is lowered by the ratio the drop stands for, as a subtraction in the trace's own unit.
    const drop = !peak || !kind ? NaN : kind === 'log' ? p.drop : peak.amp > 0 ? peak.amp * (1 - 10 ** (-Math.abs(p.drop) / (kind === 'volts' ? 20 : 10))) : NaN;
    const r = peak && computeBandwidth(data, peak.freq, peak.amp, drop);
    return r ? [{ type: 'numbers', values: { bandwidth: r.bandwidth, centre: (r.left + r.right) / 2, left: r.left, right: r.right, refAmp: r.refAmp, refX: r.refFreq } }, { type: 'shapes', shapes: [{ kind: 'band', x1: r.left, x2: r.right }, { kind: 'tick', x: r.left, y: r.level }, { kind: 'tick', x: r.right, y: r.level }] }] : [];
  },
};
