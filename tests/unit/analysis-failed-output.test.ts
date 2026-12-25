import { describe, expect, it } from 'vitest';
import { computeInstance, recomputeOutputs } from '../../src/domain/analysis/instances';
import { EYE_WORKER_MIN_SAMPLES } from '../../src/domain/analysis/tools/eye-diagram';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/workspace/workspace-engine';
import { snapshotFromWorkspace } from '../../src/stores/workspace/workspace-snapshot';
import type { WorkspaceEngine } from '../../src/stores/workspace/workspace-engine';
import type { WorkspaceAction } from '../../src/stores/workspace/workspace-state';
import type { ParameterValue } from '../../src/types/registry-contract';
import type { Trace } from '../../src/types/trace';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

const change = (engine: WorkspaceEngine, command: WorkspaceAction) => workspaceEngineReducer(engine, { type: 'change', command });
function capture(symbols: number): Trace {
  const signal = eyeSignal({ symbols, samplesPerUI: 20, jitterUI: 0.03 });
  return makeTestTrace({
    id: 'a', name: 'a', dn: 'A', domain: 'time', family: 'waveform', isUniform: true, units: { x: 's', y: 'V' },
    data: Array.from(signal.time, (freq, i) => ({ freq, amp: signal.value[i] ?? NaN })),
  });
}
const source = capture(512);
// An unreadable zero list is refused.
const BAD: Record<string, ParameterValue> = { ctleForm: 'pz-list', ctleZerosText: 'x' };
const GOOD: Record<string, ParameterValue> = { ctleForm: 'peaking' };

const add = (engine: WorkspaceEngine, toolId: string, traceId: string, params: Record<string, ParameterValue> = {}) =>
  change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId, source: { traceId }, params } } });
const set = (engine: WorkspaceEngine, params: Record<string, ParameterValue>) =>
  change(engine, { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params } } });
const create = (engine: WorkspaceEngine, id: string, key?: string) =>
  change(engine, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id, ...(key ? { key } : {}) } } });
const outputs = (engine: WorkspaceEngine) => engine.present.traces.derivedTraces;

function load(traces: Trace[]): WorkspaceEngine {
  const engine = change(initialWorkspaceEngine(), { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.csv', text: '', parsed: { format: 'tabular', meta: {}, traces } } } });
  return { ...engine, present: { ...engine.present, files: { ...engine.present.files, files: engine.present.files.files.map(file => ({ ...file, traces, datasets: [], displayTraces: [] })) } } };
}
/** An Equalizer output with a Smooth card reading it. */
function chain(input = source): WorkspaceEngine {
  const engine = create(add(load([input]), 'equalizer', 'a'), 'analysis-1');
  const eq = outputs(engine)[0]?.id ?? '';
  return create(add(engine, 'smooth', eq), 'analysis-2');
}

describe('a single output that can no longer be computed', () => {
  it('is emptied with the reason, feeds that on, and recovers', () => {
    const before = chain();
    expect(outputs(before).map(trace => trace.data.length > 0)).toEqual([true, true]);
    const failed = set(before, BAD);
    const [eq, smooth] = outputs(failed);
    const reason = eq?.parameters?.['outputReason'];
    expect(typeof reason).toBe('string');
    expect(eq?.data).toEqual([]);
    expect(smooth).toMatchObject({ data: [], parameters: { outputReason: reason } });

    const undone = workspaceEngineReducer(failed, { type: 'undo' });
    expect(outputs(undone)).toEqual(outputs(before));
    const redone = workspaceEngineReducer(undone, { type: 'redo' });
    expect(outputs(redone)).toEqual(outputs(failed));
    const recovered = set(redone, GOOD);
    expect(outputs(recovered).map(trace => trace.data)).toEqual(outputs(before).map(trace => trace.data));
    expect(outputs(recovered).map(trace => trace.parameters?.['outputReason'])).toEqual([undefined, undefined]);
  });

  it('survives a save and reload as empty', () => {
    const failed = set(chain(), BAD);
    const snapshot = snapshotFromWorkspace(failed.present);
    const loaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshot)));
    expect(loaded?.derivedTraces.map(trace => trace.data)).toEqual([[], []]);
    const derivedTraces = outputs(failed).map(trace => ({ ...trace, data: [] }));
    const again = recomputeOutputs({
      analyses: failed.present.analysis.analyses,
      traces: traceView(failed.present.files, failed.present.traces).allKnownTraces.filter(trace => trace.kind !== 'derived'),
      derivedTraces,
    });
    expect(again.derivedTraces.map(trace => [trace.data, trace.parameters?.['outputReason']]))
      .toEqual(outputs(failed).map(trace => [[], trace.parameters?.['outputReason']]));
  });

  it('empties a deferred Eye output built on it, and rebuilds it afterwards', () => {
    const start = chain(capture(Math.ceil(EYE_WORKER_MIN_SAMPLES / 20) + 100));
    let engine: WorkspaceEngine = { ...start, present: { ...start.present, deferLargeEyes: true } };
    engine = create(add(engine, 'eye-diagram', outputs(engine)[0]?.id ?? ''), 'analysis-3', 'tie');
    const build = (state: WorkspaceEngine) => {
      const instance = state.present.analysis.analyses[2];
      const eq = outputs(state)[0];
      if (!instance || !eq) throw new Error('missing eye');
      return change(state, { slice: 'eye-output-result', instance, source: eq, range: null, result: computeInstance(instance, { traces: [eq], traceOutputKeys: ['tie'] }) });
    };
    engine = build(engine);
    expect(outputs(engine)[2]?.data.length).toBeGreaterThan(0);
    engine = set(engine, BAD);
    expect(outputs(engine)[2]?.data).toEqual([]);
    expect(typeof outputs(engine)[2]?.parameters?.['outputReason']).toBe('string');
    engine = build(set(engine, GOOD));
    expect(outputs(engine)[2]?.data.length).toBeGreaterThan(0);
  }, 60_000);

  it('keeps its samples when the CTLE trace it reads is removed', () => {
    const response = makeTestTrace({ id: 'r', name: 'r', units: { x: 'Hz', y: 'dB' }, data: Array.from({ length: 32 }, (_, i) => ({ freq: i * 1e9, amp: -i / 4 })) });
    const engine = create(add(load([source, response]), 'equalizer', 'a', { ctleForm: 'from-trace', ctleTraceId: 'r' }), 'analysis-1');
    const output = outputs(engine)[0];
    expect(output?.data.length).toBeGreaterThan(0);
    const next = recomputeOutputs({ analyses: engine.present.analysis.analyses, traces: [source], derivedTraces: outputs(engine) });
    expect(next.derivedTraces[0]).toBe(output);
  });
});
