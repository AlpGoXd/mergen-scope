import { sweepBreaks } from '../../sweep-bands';
import type { AnalysisTool } from '../../../types/registry-contract';
import { normalizeUnitName } from '../../units';
import { computeChannelPower } from '../channel-power';
import { allowed, denied } from './shared';

const params = { bandwidthHz: { kind: 'number', title: 'Bandwidth', defaultValue: 0, min: 0 } } as const;
export const channelPowerTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'channel-power', title: 'Channel power', description: 'Integrate spectral power density.' }, params, parameterUnits: { bandwidthHz: 'Hz' },
  outputs: [{ type: 'numbers' }, { type: 'shapes' }], appliesTo: trace => ['dbm/hz', 'dbmperhz', 'dbw/hz', 'dbwperhz'].includes(normalizeUnitName(trace.units.y)) ? allowed : denied('Select a trace with spectral density units (dBm/Hz or dBW/Hz).'),
  appliesToInputs: ({ traces }, p) => {
    const first = traces[0]?.data[0];
    const last = traces[0]?.data[traces[0].data.length - 1];
    const bandwidth = Number(p?.['bandwidthHz']);
    return !first || !last || !(bandwidth > (last.freq - first.freq) * (1 + 1e-9)) ? allowed : denied('Bandwidth is wider than the trace. Reduce it, or set 0 for the whole trace.');
  },
  compute: ({ traces }, p) => { const t = traces[0]; if (!t) return []; const first = t.data[0]; const last = t.data[t.data.length - 1]; const centre = first && last ? (first.freq + last.freq) / 2 : 0; const range = p.bandwidthHz > 0 ? { left: centre - p.bandwidthHz / 2, right: centre + p.bandwidthHz / 2 } : null; const r = computeChannelPower(t.data, t.units.y ?? '', sweepBreaks(t), range); return first && last && r.powerDbm !== undefined && r.powerDbw !== undefined ? [{ type: 'numbers', values: { powerDbm: r.powerDbm, powerDbw: r.powerDbw } }, { type: 'shapes', shapes: [{ kind: 'band', x1: Math.max(first.freq, range?.left ?? first.freq), x2: Math.min(last.freq, range?.right ?? last.freq) }] }] : []; },
};
