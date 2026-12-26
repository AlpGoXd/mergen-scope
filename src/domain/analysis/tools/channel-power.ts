import { sweepBreaks } from '../../sweep-bands';
import type { AnalysisTool } from '../../../types/registry-contract';
import { computeChannelPower } from '../channel-power';
import { isDensityUnit, readDbm, warn } from '../assumed-units';
import { ENBW } from '../noise-psd';
import { resolveRbw } from '../resolve-rbw';
import { formatCrossingValue, significantStep } from '../crossing-rows';
import { spectrumCapability, xAssumption } from '../x-rules';

const params = {
  bandwidthHz: { kind: 'number', title: 'Bandwidth', defaultValue: 0, min: 0 },
  /** Used only on a trace that is not a density; 0 = the file's RBW. */
  rbwHz: { kind: 'number', title: 'RBW', defaultValue: 0, min: 0 },
} as const;
const hz = (value: number) => formatCrossingValue(value, 'Hz', significantStep(value, 4));
export const channelPowerTool: AnalysisTool<typeof params> = {
  kind: 'measure', acceptsEnvelope: 'mid', meta: { id: 'channel-power', title: 'Channel power', description: 'Integrate spectral power density.' }, params, parameterUnits: { bandwidthHz: 'Hz', rbwHz: 'Hz' },
  outputs: [{ type: 'numbers' }, { type: 'shapes' }],
  appliesTo: trace => spectrumCapability(trace, 'Channel power'),
  compute: ({ traces }, p) => {
    const t = traces[0];
    const first = t?.data[0], last = t?.data[t.data.length - 1];
    if (!t || !first || !last) return [];
    const read = readDbm(t);
    const density = isDensityUnit(t.units.y);
    const k = ENBW['gaussian']?.k ?? 1;
    const resolved = density ? null : resolveRbw(t, p.rbwHz, k);
    if (!density && !resolved) return [];
    const correction = resolved ? 10 * Math.log10(k * resolved.rbw) : 0;
    const data = t.data.map(point => ({ freq: point.freq, amp: read.convert(point.amp) - correction }));
    const centre = (first.freq + last.freq) / 2;
    const range = p.bandwidthHz > 0 ? { left: centre - p.bandwidthHz / 2, right: centre + p.bandwidthHz / 2 } : null;
    const r = computeChannelPower(data, 'dBm/Hz', sweepBreaks(t), range);
    if (r.powerDbm === undefined || r.powerDbw === undefined) return [];
    const span = last.freq - first.freq;
    const assumption = xAssumption(t, 'frequency');
    const warnings = [
      ...(assumption ? [assumption] : []),
      ...(p.bandwidthHz > span * (1 + 1e-9) ? [`Bandwidth ${hz(p.bandwidthHz)} is wider than the trace (${hz(span)}): only the measured part is included.`] : []),
      ...(density ? [] : ['This trace is not a density: each level is divided by the RBW noise bandwidth first.']),
      ...(read.warning ? [read.warning] : []),
      ...(resolved?.warning ? [resolved.warning] : []),
    ];
    return [
      { type: 'numbers', values: { powerDbm: r.powerDbm, powerDbw: read.unit === 'dBm' ? r.powerDbw : NaN }, unit: read.unit },
      { type: 'shapes', shapes: [{ kind: 'band', x1: Math.max(first.freq, range?.left ?? first.freq), x2: Math.min(last.freq, range?.right ?? last.freq) }] },
      ...warnings.map(warn),
    ];
  },
};
