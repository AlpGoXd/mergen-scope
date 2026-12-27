import { describe, expect, it } from 'vitest';

import { alignAndCompute, resolvePoints } from '../../src/domain/analysis/trace-math-align';
import { traceMathTool } from '../../src/domain/analysis/tools/trace-math';
import { orderTracesForList } from '../../src/domain/trace-order';
import { makeTestTrace } from './helpers';

// A wide, coarse sweep against a narrow capture that falls between two of its points.
const wide = makeTestTrace({ id: 'wide', units: { x: 'Hz', y: 'dB' }, data: [{ freq: 1e9, amp: -1 }, { freq: 2e9, amp: -2 }, { freq: 3e9, amp: -3 }] });
const narrow = makeTestTrace({ id: 'narrow', data: [{ freq: 1.4e9, amp: -80 }, { freq: 1.4005e9, amp: -70 }, { freq: 1.401e9, amp: -60 }] });
const run = (points: string) => traceMathTool.compute({ traces: [wide, narrow] }, { operation: 'add', points: points as '', fill: 'linear' });

describe('trace math on a wide and a narrow trace', () => {
  it("uses B's points when A has none in the shared range, and lists the result under B", () => {
    expect(resolvePoints(wide, narrow)).toBe('b');
    const [output] = run('');
    if (output?.type !== 'trace') throw new Error('no trace');
    expect(output.trace.data.map(p => p.freq)).toEqual([1.4e9, 1.4005e9, 1.401e9]);
    expect(output.trace.sourceTraceIds).toEqual(['wide', 'narrow']);
    const listed = orderTracesForList([wide, narrow, { ...output.trace, id: 'sum' }]).map(t => t.id);
    expect(listed).toEqual(['wide', 'narrow', 'sum']);
  });

  it("says to set Points to B's when A's points are chosen", () => {
    expect(alignAndCompute(wide, narrow, 'add', 'a', 'linear')).toEqual({ reason: "A has no points in the range the two traces share. Set Points to B's." });
  });

  it("keeps A's points and A as the parent when both have samples", () => {
    expect(resolvePoints(narrow, wide)).toBe('a');
    const [output] = traceMathTool.compute({ traces: [narrow, wide] }, { operation: 'add', points: '', fill: 'linear' });
    expect(output?.type === 'trace' && output.trace.parameters?.['parentTraceId']).toBeFalsy();
  });
});
