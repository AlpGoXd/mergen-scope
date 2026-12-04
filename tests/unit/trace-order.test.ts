import { describe, expect, it } from 'vitest';
import { groupTracesForList, orderTracesForList, splitPaneBadges, traceListGroups } from '../../src/domain/trace-order';
import { eyeCardNames } from '../../src/domain/analysis/instances';
import { createDerivedTrace } from '../../src/domain/trace-model';
import type { AnalysisInstance } from '../../src/types/analysis-instance';
import { makeTestTrace } from './helpers';

describe('trace list order', () => {
  const a = makeTestTrace({ id: 'a', file: 'first.dat' });
  const b = makeTestTrace({ id: 'b', file: 'second.dat' });
  const child = { ...createDerivedTrace(a, 'smooth', {}, a.data), id: 'child' };
  const math = { ...createDerivedTrace(a, 'add', {}, a.data), id: 'math', sourceTraceIds: ['a', 'b'] };
  const nested = { ...createDerivedTrace(child, 'smooth', {}, child.data), id: 'nested' };
  const orphan = { ...createDerivedTrace(a, 'smooth', {}, a.data), id: 'orphan', sourceTraceIds: ['missing'] };
  it('places children under the first parent, recursively, with orphans last', () => {
    expect(orderTracesForList([a, b, child, math, nested, orphan]).map(trace => trace.id)).toEqual(['a', 'child', 'nested', 'math', 'b', 'orphan']);
  });
  it('preserves order without derived traces', () => {
    expect(orderTracesForList([b, a])).toEqual([b, a]);
  });
  it('preserves manual order and places newly created traces with their source', () => {
    const c = makeTestTrace({ id: 'c' });
    expect(orderTracesForList([a, b, child, nested, c], ['missing', 'b', 'a']).map(trace => trace.id))
      .toEqual(['b', 'a', 'child', 'nested', 'c']);
    expect(orderTracesForList([a, b, child], ['child', 'b', 'a']).map(trace => trace.id))
      .toEqual(['b', 'a', 'child']);
  });
  it('regroups split saved orders and includes descendants in the root block', () => {
    const groups = groupTracesForList([a, b, child, math, nested, orphan], ['a', 'b', 'math', 'nested', 'child']);
    expect(groups.map(group => group.traces.map(trace => trace.id)))
      .toEqual([['a', 'math', 'child', 'nested'], ['b'], ['orphan']]);
  });

  it('puts each card’s view first, then its traces, and keeps frozen traces in saved order', () => {
    const eye: AnalysisInstance = { id: 'eye', toolId: 'eye-diagram', source: { traceId: child.id }, params: {}, collapsed: false, outputTraceId: null };
    const smooth: AnalysisInstance = { ...eye, id: 'smooth', toolId: 'smooth', source: { traceId: a.id }, outputTraceId: child.id };
    const subtract: AnalysisInstance = { ...smooth, id: 'minus', toolId: 'trace-math', source: { traceId: a.id, secondTraceId: b.id }, outputTraceId: math.id };
    const eyeTrace = { ...nested, analysisId: eye.id };
    const frozen1 = { ...child, id: 'frozen1', parameters: { analysisFrozen: true } };
    const frozen2 = { ...child, id: 'frozen2', parameters: { analysisFrozen: true } };
    const groups = traceListGroups([a, b, child, math, eyeTrace, frozen1, frozen2], [eye, subtract, smooth], ['b', 'a', 'frozen2', 'child', 'frozen1']);
    expect(groups.map(group => group.root.id)).toEqual(['b', 'a']);
    expect(groups[1]?.rows.map(row => [row.kind, row.depth, row.kind === 'view' ? row.analysis.id : row.trace.id])).toEqual([
      ['trace', 0, 'a'],
      ['view', 1, 'eye'],
      ['trace-output', 1, 'nested'],
      ['trace-output', 1, 'math'],
      ['trace-output', 1, 'child'],
      ['trace-output', 1, 'frozen2'],
      ['trace-output', 1, 'frozen1'],
    ]);
    expect(groups[1]?.rows[2]).toMatchObject({ trace: { sourceTraceIds: ['child'] } });
    expect(groups[1]?.rows[3]).toMatchObject({ trace: { sourceTraceIds: ['a', 'b'] } });
  });

  it('only folds visible list rows and keeps the groups and output counts', () => {
    const eye: AnalysisInstance = { id: 'eye', toolId: 'eye-diagram', source: { traceId: a.id }, params: {}, collapsed: false, outputTraceId: null };
    const traces = [a, b, child, nested];
    const folded = traceListGroups(traces, [eye], [], ['a']);
    expect(folded[0]?.rows).toEqual([{ kind: 'trace', depth: 0, trace: a, outputCount: 3, folded: true }]);
    expect(folded[0]?.traces).toEqual([a, child, nested]);
    expect(traceListGroups(traces, [eye])[0]?.rows).toHaveLength(4);
    expect(eyeCardNames([eye, { ...eye, id: 'second' }, { ...eye, id: 'custom', name: 'Long capture' }]))
      .toEqual(new Map([['eye', 'Eye diagram'], ['second', 'Eye diagram 2'], ['custom', 'Long capture']]));
  });

  it('reserves one badge slot for overflow and shows the lowest pane numbers first', () => {
    expect(splitPaneBadges([5, 1, 7, 4], 3)).toEqual({ visible: [1, 4], overflow: [5, 7] });
    expect(splitPaneBadges([5, 1, 7, 4], 2)).toEqual({ visible: [1], overflow: [4, 5, 7] });
    expect(splitPaneBadges([5, 1], 2)).toEqual({ visible: [1, 5], overflow: [] });
    expect(splitPaneBadges([], 2)).toEqual({ visible: [], overflow: [] });
  });
});
