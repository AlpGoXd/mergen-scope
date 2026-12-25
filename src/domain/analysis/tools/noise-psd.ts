import type { AnalysisTool } from '../../../types/registry-contract';
import { normalizeUnitName } from '../../units';
import { noisePSD } from '../noise-psd';
import { computeRangeStats } from '../range-stats';
import { allowed, denied } from './shared';

const params = {
  filter: { kind: 'choice', title: 'Filter', defaultValue: 'gaussian', options: ['gaussian', 'flattop', 'fivepole'] },
  /** 0 = use the RBW in the file header. */
  rbwHz: { kind: 'number', title: 'RBW', defaultValue: 0, min: 0 },
} as const;
export const noisePsdTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'noise-psd', title: 'Noise PSD', description: 'Estimate noise spectral density.' }, params, parameterUnits: { rbwHz: 'Hz' },
  outputs: [{ type: 'numbers' }, { type: 'overlay' }],
  appliesTo: trace => {
    if (trace.family !== 'spectrum') return denied('Select a spectrum trace.');
    const unit = normalizeUnitName(trace.units.y);
    if (unit === 'dbm/hz' || unit === 'dbmperhz') return denied('This trace is already a density (dBm/Hz).');
    return unit === 'dbm' ? allowed : denied('Select a spectrum trace in dBm.');
  },
  // The RBW is never guessed from the point spacing: the sweep step says nothing about it.
  appliesToInputs: ({ traces }, p) => !p || p.rbwHz > 0 || traces[0]?.rbwHz !== undefined ? allowed : denied('Enter the RBW this trace was measured with.'),
  compute: ({ traces }, p) => {
    const trace = traces[0];
    const rbw = p.rbwHz > 0 ? p.rbwHz : trace?.rbwHz;
    if (!trace || rbw === undefined) return [];
    const density = noisePSD(trace.data, rbw, p.filter);
    const stats = computeRangeStats(density);
    return stats ? [{ type: 'numbers', values: { peak: stats.max.amp, avg: stats.average, min: stats.min.amp, rbw } }, { type: 'overlay', points: density.map(point => ({ x: point.freq, y: point.amp })) }] : [];
  },
};
