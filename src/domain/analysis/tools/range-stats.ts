import type { AnalysisTool } from '../../../types/registry-contract';
import { computeRangeStats, sliceTraceToRange } from '../range-stats';
import { isLogUnit } from '../../units';
import { powerAverage } from '../assumed-units';
import { anyTrace } from './shared';

const params = { range: { kind: 'choice', title: 'Range', defaultValue: 'visible', options: ['visible', 'all'] }, average: { kind: 'choice', title: 'Average of', defaultValue: 'shown', options: ['shown', 'power'] } } as const;
export const rangeStatsTool: AnalysisTool<typeof params> = {
  kind: 'measure', acceptsEnvelope: 'extremes', meta: { id: 'range-stats', title: 'Range Statistics', description: 'Summarize trace samples.' }, params,
  outputs: [{ type: 'numbers' }], appliesTo: anyTrace,
  compute: (inputs, p) => {
    const view = inputs.visibleRange;
    const range = p.range === 'visible' && view && Number.isFinite(view.left) && Number.isFinite(view.right) && view.left < view.right ? view : null;
    const samples = sliceTraceToRange(inputs.traces[0]?.data ?? [], range);
    const result = computeRangeStats(samples);
    const average = result && p.average === 'power' && isLogUnit(inputs.traces[0]?.units.y) ? powerAverage(samples.map(point => point.amp)) : result?.average ?? NaN;
    return result ? [{ type: 'numbers', values: { max: result.max.amp, maxX: result.max.freq, min: result.min.amp, minX: result.min.freq, average, span: result.spanHz, count: result.count } }] : [];
  },
};
