import { afterEach, describe, expect, it, vi } from 'vitest';
import { autoOutputName, createInstance, makeAnalysisOutput, recomputeOutputs } from '../../src/domain/analysis/instances';
import { getAnalysisTool } from '../../src/domain/analysis/tool-registry';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import type { WorkspaceAction, WorkspaceEngine } from '../../src/stores/aggregate-workspace-store';
import type { AnalysisInputs, ParameterValue } from '../../src/types/registry-contract';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

afterEach(() => vi.restoreAllMocks());

const samples = (n: number, amp: (i: number) => number, step = 1) => Array.from({ length: n }, (_, i) => ({ freq: i * step, amp: amp(i) }));
const spyOn = (toolId: string) => {
  const tool = getAnalysisTool(toolId);
  if (!tool) throw new Error(`no ${toolId}`);
  return vi.spyOn(tool as { compute: (...args: never[]) => unknown }, 'compute');
};
const timeTrace = (id: string, amp: (i: number) => number) => makeTestTrace({
  id, name: id, dn: id.toUpperCase(), domain: 'time', family: 'waveform', isUniform: true,
  units: { x: 's', y: 'V' }, data: samples(256, amp, 1e-10),
});

/** A card with its created output, then a spy that counts later computations. */
function created(toolId: string, traces: Trace[], params: Record<string, ParameterValue> = {}, view: Partial<AnalysisInputs> = {}) {
  const card = createInstance('card', toolId, { traceId: traces[0]?.id ?? null, ...(toolId === 'trace-math' ? { secondTraceId: traces[1]?.id } : {}) }, params);
  if (!card) throw new Error('no card');
  const name = autoOutputName(card, traces);
  const output = makeAnalysisOutput(card, { traces, ...view }, 'out', name);
  if (!output) throw new Error('no output');
  const instance = { ...card, outputTraceId: 'out', autoName: name };
  const compute = spyOn(toolId);
  const run = (next: { traces?: Trace[]; params?: Record<string, ParameterValue>; view?: Partial<AnalysisInputs>; output?: Trace } = {}) => recomputeOutputs({
    analyses: [{ ...instance, params: { ...instance.params, ...next.params } }],
    traces: next.traces ?? traces, derivedTraces: [next.output ?? output], view: next.view ?? view,
  });
  return { output, compute, run };
}

describe('created outputs are recomputed only when an input changed', () => {
  const a = makeTestTrace({ id: 'a', name: 'a', dn: 'A', units: { x: 'Hz', y: 'dBm' }, data: samples(64, i => i % 7) });
  const b = makeTestTrace({ id: 'b', name: 'b', dn: 'B', units: { x: 'Hz', y: 'dB' }, data: samples(64, i => i % 5) });

  it('keeps the samples through renames, rebuilt equal arrays and unrelated view changes', () => {
    const { output, compute, run } = created('smooth', [a], { window: 5 });
    expect(run().derivedTraces[0]).toBe(output);
    const renamed = run({ traces: [{ ...a, name: 'x', dn: 'Renamed', file: 'other.dat' }] }).derivedTraces[0];
    expect(renamed?.data).toBe(output.data);
    expect(renamed?.dn).toBe('Renamed · smoothed · MA 5');
    run({ traces: [{ ...a, data: a.data.map(point => ({ ...point })) }, b] });
    run({ view: { tracePaneMap: { a: ['p'] }, paneRanges: { p: { left: 1, right: 2 } } } });
    expect(compute).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Trace>]>([
    ['a sample', { data: a.data.map((point, i) => i === 63 ? { ...point, amp: 100 } : point) }],
    ['the sample count', { data: a.data.slice(0, 40) }],
    ['the unit', { units: { x: 'Hz', y: 'V' } }],
    ['the parameters', { parameters: { sweepFormat: 'multiband' } }],
    ['the RBW', { rbwHz: 10 }],
  ])('recomputes when the source changes %s', (_, patch) => {
    const { compute, run } = created('smooth', [a], { window: 5 });
    run({ traces: [{ ...a, ...patch } as Trace] });
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('recomputes for changed settings, a loaded output and an output changed elsewhere', () => {
    const { output, compute, run } = created('smooth', [a], { window: 5 });
    run({ params: { window: 7 } });
    run({ output: { ...output, data: output.data.map(point => ({ ...point, amp: 999 })) } });
    run({ output: { ...output, units: { x: 'Hz', y: 'W' } } });
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it('recomputes when the second trace changes', () => {
    const { compute, run } = created('trace-math', [a, b]);
    run({ traces: [a, { ...b, dn: 'Renamed' }] });
    expect(compute).not.toHaveBeenCalled();
    const changed = run({ traces: [a, { ...b, data: b.data.map(point => ({ ...point, amp: 1 })) }] });
    expect(changed.derivedTraces[0]?.data[3]?.amp).toBe((a.data[3]?.amp ?? NaN) + 1);
    run({ traces: [a, { ...b, units: { x: 'Hz', y: 'dBm' } }] });
    run({ traces: [a] });
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('recomputes when the Equalizer CTLE trace changes', () => {
    const signal = timeTrace('s', i => (i % 20 < 10 ? 0.5 : -0.5));
    const response = makeTestTrace({ id: 'r', name: 'r', units: { x: 'Hz', y: 'dB' }, data: samples(32, i => -i / 4, 1e8) });
    const { compute, run } = created('equalizer', [signal, response], { bitRateMode: 'manual', bitRateGbps: 1, ctleForm: 'from-trace', ctleTraceId: 'r' });
    run({ traces: [signal, { ...response, dn: 'Renamed' }] });
    expect(compute).not.toHaveBeenCalled();
    run({ traces: [signal, { ...response, data: response.data.map(point => ({ ...point, amp: point.amp - 3 })) }] });
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('follows the visible range of the source pane for Range: Visible only', () => {
    const signal = timeTrace('s', i => Math.sin(i / 4));
    const view = (left: number, right: number, pane = 'p') => ({ tracePaneMap: { s: [pane] }, paneRanges: { [pane]: { left, right } } });
    const visible = created('fft', [signal], {}, view(0, 2e-8));
    visible.run({ view: view(0, 2e-8, 'other') });
    expect(visible.compute).not.toHaveBeenCalled();
    visible.run({ view: view(0, 1e-8) });
    visible.run({ view: {} });
    expect(visible.compute).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
    const all = created('fft', [signal], { range: 'all' }, view(0, 2e-8));
    all.run({ view: view(0, 1e-8) });
    expect(all.compute).not.toHaveBeenCalled();
  });
});

describe('created outputs in the workspace', () => {
  const change = (engine: WorkspaceEngine, command: WorkspaceAction) => workspaceEngineReducer(engine, { type: 'change', command });
  const setup = () => {
    const a = makeTestTrace({ id: 'a', name: 'a', dn: 'A', data: samples(32, i => i % 6) });
    let engine = change(initialWorkspaceEngine(), { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [a] } } } });
    engine = { ...engine, present: { ...engine.present, files: { ...engine.present.files, files: engine.present.files.files.map(file => ({ ...file, traces: [a], datasets: [], displayTraces: [] })) } } };
    engine = change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'smooth', source: { traceId: 'a' }, params: { window: 3 } } } });
    return change(engine, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1' } } });
  };
  const hide = (engine: WorkspaceEngine) => change(engine, { slice: 'traces', action: { type: 'SET_VISIBILITY', name: 'a', visible: false } });
  const window5: WorkspaceAction = { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { window: 5 } } } };

  it('does not compute on a visibility toggle, and stays right across undo and redo', () => {
    let engine = setup();
    const first = engine.present.traces.derivedTraces[0]?.data;
    const compute = spyOn('smooth');
    engine = hide(engine);
    expect(compute).not.toHaveBeenCalled();
    engine = change(engine, window5);
    const second = engine.present.traces.derivedTraces[0]?.data;
    expect(second).not.toEqual(first);
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.traces.derivedTraces[0]?.data).toBe(first);
    engine = change(engine, window5);
    expect(engine.present.traces.derivedTraces[0]?.data).toEqual(second);
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    compute.mockClear();
    engine = change(engine, { slice: 'traces', action: { type: 'SET_VISIBILITY', name: 'a', visible: true } });
    expect(engine.present.traces.derivedTraces[0]?.data).toEqual(second);
    expect(compute).not.toHaveBeenCalled();
  });
});
