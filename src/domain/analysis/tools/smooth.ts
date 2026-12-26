import type { AnalysisTool } from '../../../types/registry-contract';
import { smoothTraceData } from '../../trace-ops';
import { isLogUnit } from '../../units';
import { anyTrace, derived } from './shared';

const params = { method: { kind: 'choice', title: 'Method', defaultValue: 'moving-average', options: ['none', 'moving-average', 'median-filter', 'savitzky-golay'] }, window: { kind: 'number', title: 'Window', defaultValue: 11, min: 1 }, sgOrder: { kind: 'number', title: 'SG order', defaultValue: 2, min: 1 }, average: { kind: 'choice', title: 'Average of', defaultValue: 'shown', options: ['shown', 'power'], shownWhen: { key: 'method', values: ['moving-average'] } } } as const;
export const smoothTool: AnalysisTool<typeof params> = {
  kind: 'math', meta: { id: 'smooth', title: 'Smooth', description: 'Smooth trace samples.' }, params,
  outputs: [{ type: 'trace' }], appliesTo: anyTrace,
  compute: ({ traces }, p) => {
    const t = traces[0];
    if (!t) return [];
    // Power average of a dB trace: average 10^(dB/10), then back to dB.
    const power = p.average === 'power' && p.method === 'moving-average' && isLogUnit(t.units.y);
    const input = power ? t.data.map(point => ({ freq: point.freq, amp: 10 ** (point.amp / 10) })) : t.data;
    const smoothed = smoothTraceData(input, p.method, p.window, p.sgOrder).data;
    const data = power ? smoothed.map(point => ({ freq: point.freq, amp: 10 * Math.log10(point.amp) })) : smoothed;
    return [{ type: 'trace', trace: derived(t, data, 'smooth', { ...p }) }];
  },
};
