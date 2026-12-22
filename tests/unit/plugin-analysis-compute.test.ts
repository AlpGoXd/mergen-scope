import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginAnalysisCompute } from '../../src/domain/analysis/plugin-compute';
import type { PluginAnalysisPlan } from '../../src/domain/analysis/plugin-compute';
import { buildPluginAnalysisInput, isPluginTraceLive, pluginAnalysisParams, pluginAnalysisReason, pluginAnalysisShapes, pluginSourceMarkers } from '../../src/domain/analysis/plugin-analysis';
import { classifyReadFile } from '../../src/domain/open-file-read';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import type { NormalizedAnalysisResult } from '../../src/domain/plugin-results';
import type { PluginDefinition } from '../../src/types/plugin';
import type { PluginRunner } from '../../src/plugins/plugin-runner';
import { workspaceReducer } from '../../src/stores/workspace/workspace-reducer';
import { initialWorkspaceState } from '../../src/stores/workspace/workspace-state';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { makeTestTrace } from './helpers';

const plugin: PluginDefinition = {
  id: 'bench', name: 'Bench', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Fixture', contributes: {},
};
const source = makeTestTrace();
const input = () => buildPluginAnalysisInput(source, undefined, undefined, [], undefined);
const plan: PluginAnalysisPlan = {
  id: 'analysis-1', plugin, analysisId: 'bench/a', params: {}, live: false,
  controls: 'initial', data: [source.data], view: '[]', input,
};

function fixture(compute: PluginRunner['compute']) {
  const dispose = vi.fn();
  const unused = async () => { throw new Error('Unexpected call'); };
  const open = vi.fn((): PluginRunner => ({ compute, dispose, detect: unused, export: unused, parse: unused }));
  const publish = vi.fn();
  return { ...createPluginAnalysisCompute(open, publish), open, publish, closed: dispose };
}

afterEach(() => vi.useRealTimers());

describe('plugin analysis scheduling', () => {
  it('settles inputs and discards stale progress and results even if the old runner ignores cancellation', async () => {
    vi.useFakeTimers();
    const pending: ((value: NormalizedAnalysisResult) => void)[] = [];
    const compute = vi.fn<PluginRunner['compute']>(() => new Promise(resolve => pending.push(resolve)));
    const engine = fixture(compute);
    engine.sync(undefined, [plan]);
    await vi.advanceTimersByTimeAsync(100);
    engine.sync(undefined, [{ ...plan, view: 'new marker' }]);
    await vi.advanceTimersByTimeAsync(149);
    expect(compute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(compute).toHaveBeenCalledTimes(1);
    const report = compute.mock.calls[0]?.[3]?.onProgress;
    report?.({ fraction: 0.5, text: 'Halfway' });
    expect(engine.publish).toHaveBeenLastCalledWith(plan.id, { busy: true, progress: { fraction: 0.5, text: 'Halfway' } });
    engine.sync(undefined, [{ ...plan, controls: 'new params' }]);
    expect(compute.mock.calls[0]?.[3]?.signal?.aborted).toBe(true);
    report?.({ fraction: 1, text: 'Old progress' });
    pending[0]?.({ note: 'Old result' });
    await vi.advanceTimersByTimeAsync(150);
    pending[1]?.({ note: 'New result' });
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.publish.mock.calls.flatMap(call => call.slice(1))).not.toContainEqual({ note: 'Old result' });
    expect(engine.publish).toHaveBeenLastCalledWith(plan.id, {}, { note: 'New result' });
    expect(engine.open).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  it('coalesces a continuous live stream to the newest sample at most once per second', async () => {
    vi.useFakeTimers();
    const compute = vi.fn<PluginRunner['compute']>(async (_id, _input, params) => ({ values: [{ label: 'Sample', value: Number(params.sample) }] }));
    const engine = fixture(compute);
    const live = { ...plan, live: true };
    engine.sync(undefined, [live]);
    await vi.advanceTimersByTimeAsync(150);
    for (let sample = 1; sample <= 19; sample += 1) {
      engine.sync(undefined, [{ ...live, params: { sample }, data: [sample], view: String(sample) }]);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(compute).toHaveBeenCalledTimes(2);
    expect(compute.mock.calls[1]?.[2]).toEqual({ sample: 10 });
    await vi.advanceTimersByTimeAsync(100);
    expect(compute).toHaveBeenCalledTimes(3);
    expect(compute.mock.calls[2]?.[2]).toEqual({ sample: 19 });
    engine.dispose();
  });

  it('lets a slow live calculation finish, then continues with the newest sample', async () => {
    vi.useFakeTimers();
    const compute = vi.fn<PluginRunner['compute']>((_id, _input, params) => new Promise(resolve => {
      setTimeout(() => resolve({ note: `Sample ${params.sample}` }), 2500);
    }));
    const engine = fixture(compute);
    const live = { ...plan, live: true, params: { sample: 0 } };
    engine.sync(undefined, [live]);
    for (let sample = 1; sample <= 40; sample += 1) {
      await vi.advanceTimersByTimeAsync(100);
      engine.sync(undefined, [{ ...live, params: { sample }, data: [sample] }]);
    }
    expect(compute).toHaveBeenCalledTimes(2);
    expect(compute.mock.calls[0]?.[3]?.signal?.aborted).toBe(false);
    expect(engine.publish.mock.calls.map(call => call[2]).filter(Boolean)).toEqual([{ note: 'Sample 1' }]);
    expect(compute.mock.calls[1]?.[2]).toEqual({ sample: 26 });
    engine.sync(undefined, [{ ...live, controls: 'new settings', params: { sample: 99 } }]);
    expect(compute.mock.calls[1]?.[3]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(compute).toHaveBeenCalledTimes(3);
    expect(engine.publish).toHaveBeenLastCalledWith(plan.id, {}, { note: 'Sample 99' });
    engine.dispose();
  });

  it('shares the runner, stops it after removal, replacement or a new workspace, and waits after an error', async () => {
    vi.useFakeTimers();
    const compute = vi.fn<PluginRunner['compute']>().mockRejectedValue(new Error('Plugin compute timed out after 10000 ms.'));
    const engine = fixture(compute);
    const second = { ...plan, id: 'analysis-2' };
    engine.sync(undefined, [plan, second]);
    await vi.advanceTimersByTimeAsync(150);
    expect(engine.open).toHaveBeenCalledTimes(1);
    expect(engine.publish).toHaveBeenCalledWith(plan.id, { reason: 'Plugin compute timed out after 10000 ms.' });
    engine.sync(undefined, [plan]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(engine.closed).not.toHaveBeenCalled();
    expect(compute).toHaveBeenCalledTimes(2);
    engine.sync(undefined, [{ ...plan, controls: 'retry' }]);
    await vi.advanceTimersByTimeAsync(150);
    expect(compute).toHaveBeenCalledTimes(3);
    const replacement = { ...plan, plugin: { ...plugin, version: '2.0.0' } };
    engine.sync(undefined, [replacement]);
    expect(engine.closed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    engine.sync({}, [replacement]);
    expect(engine.closed).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(150);
    engine.sync(undefined, []);
    expect(engine.closed).toHaveBeenCalledTimes(3);
    expect(engine.open).toHaveBeenCalledTimes(3);
  });
});

describe('plugin analysis data', () => {
  const fileId = 'bench-import';
  function openTouchstone(name: string, text: string) {
    const read = classifyReadFile(name, text, false, fileId);
    if (read.kind !== 'data') throw new Error('Expected a Touchstone data import.');
    const state = workspaceReducer(initialWorkspaceState(), { slice: 'open-data', inputs: [read.input], maxGrid: 4 });
    const network = state.files.files[0]?.touchstoneNetwork;
    if (!network) throw new Error('The Touchstone network was not imported.');
    return { state, network };
  }

  it('passes the trace, network and S11 label from an imported .s1p', () => {
    const { state, network } = openTouchstone('bench.s1p', '# MHz S RI R 50\n100 0.1 0\n200 0.2 0\n');
    const trace = traceView(state.files, state.traces).allKnownTraces[0];
    if (!trace) throw new Error('The S11 trace was not created.');
    const input = buildPluginAnalysisInput(trace, undefined, network, [], undefined);
    expect(input).toMatchObject({
      trace: { id: trace.id, domain: 'frequency', x: new Float64Array([100e6, 200e6]) },
      network: { ports: 1, freqHz: [100e6, 200e6], s: { S11: { re: [0.1, 0.2], im: [0, 0] } } },
      parameter: 'S11',
    });
    expect(input.trace.y[0]).toBeCloseTo(-20);
  });

  it('passes the shown parameter for S21, Y11 and Z11 from an imported .s2p', () => {
    const { state, network } = openTouchstone('bench.s2p', '# Hz S RI R 50\n10 0.1 0 0.2 0 0.3 0 0.4 0\n20 0.2 0 0.3 0 0.4 0 0.5 0\n');
    const projected = (['Y', 'Z'] as const).reduce((current, family) => workspaceReducer(current, {
      slice: 'files',
      action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId, family, row: 1, col: 1, view: 'Real' } },
    }), state);
    const traces = traceView(projected.files, projected.traces).allKnownTraces;
    for (const [family, row, column, parameter] of [['S', 1, 0, 'S21'], ['Y', 0, 0, 'Y11'], ['Z', 0, 0, 'Z11']] as const) {
      const trace = traces.find(item => item.kind === 'raw' && item.networkSource?.family === family
        && item.networkSource.row === row && item.networkSource.col === column);
      if (!trace) throw new Error(`The ${parameter} trace was not created.`);
      const input = buildPluginAnalysisInput(trace, undefined, network, [], undefined);
      expect(input).toMatchObject({
        trace: { id: trace.id, x: new Float64Array([10, 20]), y: Float64Array.from(trace.data, point => point.amp) },
        network: { ports: 2, s: { S21: { re: [0.2, 0.3] }, S12: { re: [0.3, 0.4] } } },
        parameter,
      });
    }
  });

  it('classifies supported traces, includes the network, second trace, source markers and visible range', () => {
    const network = parseTouchstoneFile('# Hz S RI R 50\n10 0.1 0\n20 0.2 0\n', 'one.s1p').touchstoneNetwork;
    const s11 = makeTestTrace({ kind: 'raw', family: 'network', networkSource: { parentFileId: 'live', parameterLabel: 'S11' } });
    expect(pluginAnalysisReason({ accepts: ['waveform'] }, s11)).toBe('Needs a waveform trace.');
    expect(pluginAnalysisReason({ accepts: ['network'] }, s11)).toBeUndefined();
    expect(isPluginTraceLive(s11, new Map(), ['live'])).toBe(true);
    const marker = { id: 'm1', freq: 10, amp: 3, type: 'normal' as const, label: 'M1', refId: null, interpolated: false };
    const markers = pluginSourceMarkers(s11, [{ ...marker, trace: s11.name }, { ...marker, trace: 'other' }]);
    expect(buildPluginAnalysisInput(s11, makeTestTrace({ id: 'reference' }), network, markers, { start: 5, stop: 15 })).toMatchObject({
      trace: { x: new Float64Array([0, 10, 20]), y: new Float64Array([0, 10, 0]) },
      secondTrace: { id: 'reference' }, network: { ports: 1, s: { S11: { re: [0.1, 0.2], im: [0, 0] } } },
      parameter: 'S11', markers: [{ x: 10, y: 3, label: 'M1' }], visibleRange: { start: 5, stop: 15 },
    });
  });

  it('keeps the explicit mixed-mode parameter label', () => {
    const mixedMode = makeTestTrace({ kind: 'raw', family: 'network', networkSource: {
      family: 'S', basis: 'mixed-mode', row: 0, col: 1, parameterLabel: 'SDC11',
    } });
    expect(buildPluginAnalysisInput(mixedMode, undefined, undefined, [], undefined).parameter).toBe('SDC11');
  });

  it('omits out-of-range marks, retains exact edge marks and clips bands to the source', () => {
    expect(pluginAnalysisShapes({
      marks: [{ x: -1, label: 'Below' }, { x: 0, label: 'Start' }, { x: 15 }, { x: 20, label: 'End' }, { x: 25, label: 'Above' }],
      bands: [{ from: -5, to: 15, label: 'Band' }, { from: 18, to: 23 }, { from: 30, to: 40 }],
    }, source)).toEqual([
      { kind: 'band', x1: 0, x2: 15, label: 'Band' },
      { kind: 'band', x1: 18, x2: 20 },
      { kind: 'dot', x: 0, y: 0, label: 'Start' },
      { kind: 'dot', x: 15, y: 5 }, { kind: 'dot', x: 20, y: 0, label: 'End' },
    ]);
  });

  it('replaces only refused parameters', () => {
    expect(pluginAnalysisParams({
      gain: { kind: 'number', title: 'Gain', max: 10, defaultValue: 2 },
      enabled: { kind: 'boolean', title: 'Enabled', defaultValue: false },
    }, { gain: 99, enabled: true, removed: 1 })).toEqual({ values: { gain: 2, enabled: true }, reset: true });
  });
});
