import { describe, expect, it } from 'vitest';
import {
  countTraceListRows, frozenSiblingsById, groupTracesForList, newOutputsInFoldedGroups, orderTracesForList, secondarySourceOutputs, splitPaneBadges, traceListGroups, visibleTraceListRows,
} from '../../src/domain/trace-order';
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

  it('offers only frozen siblings with the same first source as reorder targets', () => {
    const eye: AnalysisInstance = { id: 'eye', toolId: 'eye-diagram', source: { traceId: a.id }, params: {}, collapsed: false, outputTraceId: child.id };
    const frozen = { ...child, id: 'frozen', analysisId: eye.id, parameters: { analysisFrozen: true } };
    const secondGroup = { ...math, id: 'other', sourceTraceIds: [b.id, a.id] };
    const groups = traceListGroups([a, b, child, math, nested, frozen, secondGroup], [eye], [frozen.id, math.id]);
    expect(frozenSiblingsById(groups)).toEqual(new Map([
      [frozen.id, [frozen.id, math.id]],
      [math.id, [frozen.id, math.id]],
    ]));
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

  it('counts traces and views separately even if they are folded', () => {
    const eye: AnalysisInstance = { id: 'eye', toolId: 'eye-diagram', source: { traceId: a.id }, params: {}, collapsed: false, outputTraceId: null };
    expect(countTraceListRows(traceListGroups([a, b, child], [eye], [], ['a']))).toEqual({ traces: 3, views: 1 });
    expect(countTraceListRows(traceListGroups([a], [eye, { ...eye, id: 'second' }]))).toEqual({ traces: 1, views: 2 });
    expect(countTraceListRows(traceListGroups([], [eye]))).toEqual({ traces: 0, views: 0 });
  });

  it('reports visible keyboard order and each output’s parent', () => {
    const eye: AnalysisInstance = { id: 'eye', toolId: 'eye-diagram', source: { traceId: a.id }, params: {}, collapsed: false, outputTraceId: null };
    const rows = (folded: string[]) => visibleTraceListRows(traceListGroups([a, b, child], [eye], ['b', 'a'], folded))
      .map(({ key, parentKey }) => [key, parentKey]);
    expect(rows([])).toEqual([['trace:b', 'trace:b'], ['trace:a', 'trace:a'], ['view:eye', 'trace:a'], ['trace:child', 'trace:a']]);
    expect(rows(['a'])).toEqual([['trace:b', 'trace:b'], ['trace:a', 'trace:a']]);
  });

  it('links secondary sources to folded outputs in card order and ignores repeated sources', () => {
    const extra = { ...math, id: 'extra', sourceTraceIds: ['a', 'b', 'b', 'a', 'c'] };
    const first: AnalysisInstance = { id: 'first', toolId: 'trace-math', source: { traceId: a.id, secondTraceId: b.id }, params: {}, collapsed: false, outputTraceId: extra.id };
    const second = { ...first, id: 'second', outputTraceId: math.id };
    const links = secondarySourceOutputs(traceListGroups([a, b, math, extra], [first, second], [], ['a']));
    expect(links.get(a.id)).toBeUndefined();
    expect(links.get(b.id)).toEqual([
      { trace: extra, parent: a, key: 'trace:extra' },
      { trace: math, parent: a, key: 'trace:math' },
    ]);
    expect(links.get('c')).toEqual([{ trace: extra, parent: a, key: 'trace:extra' }]);
  });

  it('reveals folded parents only for new output identities', () => {
    const eye: AnalysisInstance = { id: 'eye', toolId: 'eye-diagram', source: { traceId: a.id }, params: {}, collapsed: false, outputTraceId: null };
    const otherEye = { ...eye, id: 'second', source: { traceId: b.id } };
    const previous = [a, b, child];
    const current = traceListGroups([...previous, math], [eye, otherEye], [], ['a']);
    expect(newOutputsInFoldedGroups(current, previous, [eye])).toEqual([{ parentId: 'a', keys: ['trace:math'] }]);
    expect(newOutputsInFoldedGroups(current, [...previous, math], [])).toEqual([{ parentId: 'a', keys: ['view:eye'] }]);
  });

  it('reserves one badge slot for overflow and shows the lowest pane numbers first', () => {
    expect(splitPaneBadges([5, 1, 7, 4], 3)).toEqual({ visible: [1, 4], overflow: [5, 7] });
    expect(splitPaneBadges([5, 1, 7, 4], 2)).toEqual({ visible: [1], overflow: [4, 5, 7] });
    expect(splitPaneBadges([5, 1], 2)).toEqual({ visible: [1, 5], overflow: [] });
    expect(splitPaneBadges([], 2)).toEqual({ visible: [], overflow: [] });
  });
});
