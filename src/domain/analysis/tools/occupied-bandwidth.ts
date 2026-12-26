import { sweepBreaks } from '../../sweep-bands';
import type { AnalysisTool } from '../../../types/registry-contract';
import { computeOccupiedBandwidth } from '../channel-power';
import { readKind, warn } from '../assumed-units';
import { spectrumCapability, xAssumption } from '../x-rules';

const params = { percent: { kind: 'number', title: 'Percent', defaultValue: 99, min: 0, max: 100 } } as const;
export const occupiedBandwidthTool: AnalysisTool<typeof params> = {
  kind: 'measure', acceptsEnvelope: 'mid', meta: { id: 'occupied-bandwidth', title: 'Occupied bandwidth', description: 'Measure power containment bandwidth.' }, params, parameterUnits: { percent: '%' },
  outputs: [{ type: 'numbers' }, { type: 'shapes' }],
  appliesTo: trace => spectrumCapability(trace, 'Occupied bandwidth'),
  compute: ({ traces }, p) => {
    const t = traces[0];
    if (!t) return [];
    const { kind, warning } = readKind(t);
    // The reference of a dB unit cancels out of a share of total power, so any dB unit reads exactly.
    const data = kind === 'db' ? t.data : t.data.map(point => ({ freq: point.freq, amp: Math.max(-3000, (kind === 'volts' ? 20 : 10) * Math.log10(Math.abs(point.amp))) }));
    const assumption = xAssumption(t, 'frequency');
    const r = computeOccupiedBandwidth(data, p.percent, 'dBm', sweepBreaks(t));
    return r.bandwidth !== undefined && r.lower !== undefined && r.upper !== undefined && r.percent !== undefined
      ? [{ type: 'numbers', values: { bandwidth: r.bandwidth, lower: r.lower, upper: r.upper, percent: r.percent } }, { type: 'shapes', shapes: [{ kind: 'band', x1: r.lower, x2: r.upper }] }, ...(warning ? [warn(warning)] : []), ...(assumption ? [warn(assumption)] : [])]
      : [];
  },
};
