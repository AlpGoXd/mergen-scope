import type { AnalysisTool } from '../../../types/registry-contract';
import { alignAndCompute, describeStimulus, mathRefusal, resolvePoints } from '../trace-math-align';
import type { MathFill, MathPoints } from '../trace-math-align';
import { traceMathUnit } from '../../trace-math-units';
import { allowed, anyTrace, denied, derived } from './shared';

const params = { operation: { kind: 'choice', title: 'Operation', defaultValue: 'add', options: ['add', 'subtract', 'multiply', 'divide'] }, points: { kind: 'choice', title: 'Points', defaultValue: '', options: ['', 'a', 'b', 'both'] }, fill: { kind: 'choice', title: 'Fill gaps', defaultValue: 'linear', options: ['', 'linear', 'cubic', 'nearest', 'previous', 'next', 'sinc'] } } as const;
export const traceMathTool: AnalysisTool<typeof params> = {
  kind: 'math', meta: { id: 'trace-math', title: 'Trace math', description: 'Combine two traces.' }, params,
  outputs: [{ type: 'trace' }], appliesTo: anyTrace,
  appliesToInputs: ({ traces }) => {
    const a = traces[0]; const b = traces[1];
    if (!a || !b) return denied('Select two traces.');
    const refusal = mathRefusal(a, b);
    return refusal ? denied(refusal) : allowed;
  },
  compute: ({ traces }, p) => {
    const a = traces[0]; const b = traces[1];
    if (!a || !b) return [];
    const result = alignAndCompute(a, b, p.operation, (p.points || undefined) as MathPoints | undefined, (p.fill || undefined) as MathFill | undefined);
    if (!('data' in result)) return [];
    // The result lives under the trace whose points it uses; the sources stay in A, B order.
    const useB = !describeStimulus(a, b).identical && resolvePoints(a, b, p.points) === 'b';
    const parent = useB ? b : a;
    const trace = derived(parent, result.data, p.operation, { ...p, ...(useB ? { parentTraceId: b.id } : {}) }, [a.id, b.id]);
    return [{ type: 'trace', trace: { ...trace, units: { ...parent.units, y: traceMathUnit(a.units.y, b.units.y, p.operation).unit } } }];
  },
};
