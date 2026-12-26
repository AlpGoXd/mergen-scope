import type { AnalysisTool } from '../../../types/registry-contract';
import { ENBW, noisePSD } from '../noise-psd';
import { computeRangeStats } from '../range-stats';
import { isDensityUnit, powerAverage, readDbm, warn } from '../assumed-units';
import { resolveRbw } from '../resolve-rbw';
import { spectrumCapability, xAssumption } from '../x-rules';

const params = {
  filter: { kind: 'choice', title: 'Filter', defaultValue: 'gaussian', options: ['gaussian', 'flattop', 'fivepole'] },
  /** 0 = use the RBW in the file header. */
  rbwHz: { kind: 'number', title: 'RBW', defaultValue: 0, min: 0 },
  average: { kind: 'choice', title: 'Average of', defaultValue: 'shown', options: ['shown', 'power'] },
} as const;
export const noisePsdTool: AnalysisTool<typeof params> = {
  kind: 'measure', acceptsEnvelope: 'mid', meta: { id: 'noise-psd', title: 'Noise PSD', description: 'Estimate noise spectral density.' }, params, parameterUnits: { rbwHz: 'Hz' },
  outputs: [{ type: 'numbers' }, { type: 'overlay' }],
  appliesTo: trace => spectrumCapability(trace, 'Noise PSD'),
  compute: ({ traces }, p) => {
    const trace = traces[0];
    if (!trace) return [];
    const read = readDbm(trace);
    const levels = trace.data.map(point => ({ freq: point.freq, amp: read.convert(point.amp) }));
    const already = isDensityUnit(trace.units.y);
    const resolved = already ? null : resolveRbw(trace, p.rbwHz, ENBW[p.filter]?.k ?? 1);
    if (!already && !resolved) return [];
    const density = resolved ? noisePSD(levels, resolved.rbw, p.filter) : levels;
    const stats = computeRangeStats(density);
    if (!stats) return [];
    const assumption = xAssumption(trace, 'frequency');
    const warnings = [
      ...(assumption ? [assumption] : []),
      ...(trace.family === 'spectrum' ? [] : ['This trace is not marked as a spectrum.']),
      ...(already ? [`${trace.units.y} is already a density: no RBW correction applied.`] : []),
      ...(read.warning ? [read.warning] : []),
      ...(resolved?.warning ? [resolved.warning] : []),
    ];
    const average = p.average === 'power' ? powerAverage(density.map(point => point.amp)) : stats.average;
    return [
      { type: 'numbers', values: { peak: stats.max.amp, avg: average, min: stats.min.amp, rbw: resolved?.rbw ?? NaN }, unit: `${read.unit}/Hz` },
      { type: 'overlay', points: density.map(point => ({ x: point.freq, y: point.amp })) },
      ...warnings.map(warn),
    ];
  },
};
