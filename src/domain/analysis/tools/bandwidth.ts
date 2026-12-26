import type { AnalysisTool } from '../../../types/registry-contract';
import { computeBandwidth } from '../bandwidth';
import { computeRangeStats } from '../range-stats';
import { readKind, VALUE_KIND_OPTIONS, warn } from '../assumed-units';
import { anyTrace } from './shared';

const params = {
  drop: { kind: 'number', title: 'Drop', defaultValue: 3, min: 0 },
  /** How Y reads; "auto" follows the unit. */
  scale: { kind: 'choice', title: 'Y is', defaultValue: 'auto', options: VALUE_KIND_OPTIONS },
} as const;
export const bandwidthTool: AnalysisTool<typeof params> = {
  kind: 'measure', acceptsEnvelope: 'max', meta: { id: 'bandwidth', title: 'Bandwidth', description: 'Measure bandwidth at a drop from the peak.' }, params, parameterUnits: { drop: 'dB' },
  outputs: [{ type: 'numbers' }, { type: 'shapes' }], appliesTo: anyTrace,
  compute: ({ traces }, p) => {
    const trace = traces[0];
    if (!trace) return [];
    const data = trace.data;
    const { kind, warning } = readKind(trace, p.scale);
    const peak = computeRangeStats(data)?.max;
    // A linear peak of zero or less has no level "so many dB below" it.
    const drop = !peak || kind === 'db' ? p.drop : peak.amp > 0 ? peak.amp * (1 - 10 ** (-Math.abs(p.drop) / (kind === 'volts' ? 20 : 10))) : NaN;
    const r = peak && computeBandwidth(data, peak.freq, peak.amp, drop);
    return r ? [{ type: 'numbers', values: { bandwidth: r.bandwidth, centre: (r.left + r.right) / 2, left: r.left, right: r.right, refAmp: r.refAmp, refX: r.refFreq } }, { type: 'shapes', shapes: [{ kind: 'band', x1: r.left, x2: r.right }, { kind: 'tick', x: r.left, y: r.level }, { kind: 'tick', x: r.right, y: r.level }] }, ...(warning ? [warn(warning)] : [])] : [];
  },
};
