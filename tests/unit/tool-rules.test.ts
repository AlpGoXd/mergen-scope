import { describe, expect, it } from 'vitest';
import { computeInstance, createInstance } from '../../src/domain/analysis/instances';
import { listAddableTools } from '../../src/domain/analysis/tool-registry';
import { xKind } from '../../src/domain/analysis/x-rules';
import { adaptDisplayTracesToLegacyTraces } from '../../src/domain/display-trace-adapter';
import { buildScalarDisplayTraceFromSeriesDataset, buildSeriesDatasetFromTrace } from '../../src/domain/dataset-builders';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/workspace/workspace-engine';
import type { AnalysisOutput } from '../../src/types/registry-contract';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

const sine = (step: number) => Array.from({ length: 256 }, (_, i) => ({ freq: i * step, amp: Math.sin(2 * Math.PI * i / 16) }));
const run = (toolId: string, trace: Trace) => {
  const instance = createInstance('a', toolId, { traceId: trace.id }, toolId === 'fft' || toolId === 'waveform' ? { range: 'all' } : {});
  if (!instance) throw new Error('no instance');
  return computeInstance(instance, { traces: [trace] });
};
const warnings = (outputs: readonly AnalysisOutput[] | undefined) => (outputs ?? []).flatMap(output => output.type === 'warning' ? [output.text] : []);

describe('warn, never block: tool rules on the X axis', () => {
  const guessed = makeTestTrace({ family: 'spectrum', domain: 'frequency', units: { x: null, y: 'V' }, data: sine(1e-6) });

  it('runs FFT and Waveform on a trace with no X unit, and says what it assumed', () => {
    expect(xKind(guessed)).toBe('unknown');
    for (const tool of ['fft', 'waveform']) expect(warnings(run(tool, guessed).outputs)).toContain('X has no unit: read as seconds.');
  });

  it('runs spectrum tools on a time-domain guess with an unrecognised X unit', () => {
    const odd = makeTestTrace({ family: 'waveform', domain: 'time', units: { x: 'foo', y: 'dBm' }, data: sine(1) });
    expect(warnings(run('occupied-bandwidth', odd).outputs)).toContain('X unit "foo" is not recognised: read as Hz.');
  });

  it('refuses a stated frequency trace for FFT with the reason and the unit fix, also from the Add menu', () => {
    const spectrum = makeTestTrace({ units: { x: 'Hz', y: 'dBm' } });
    expect(run('fft', spectrum).reason).toContain('change its X unit');
    expect(listAddableTools({ trace: spectrum, inputs: { traces: [spectrum] }, analyses: [] }).find(item => item.id === 'fft')).toMatchObject({ fixable: true });
  });

  it('scales a time axis in ms to seconds', () => {
    const ms = makeTestTrace({ family: 'waveform', domain: 'time', units: { x: 'ms', y: 'V' }, data: sine(1) });
    const numbers = run('waveform', ms).outputs?.find(output => output.type === 'numbers');
    expect(numbers?.type === 'numbers' && numbers.values['frequency']).toBeCloseTo(1000 / 16, 6);
  });

  it('reads the upper envelope for bandwidth and the middle for noise, and says which', () => {
    const data = Array.from({ length: 40 }, (_, i) => ({ freq: i * 1e6, amp: i % 2 ? -10 - Math.abs(i - 21) : -40 }));
    const envelope = makeTestTrace({ units: { x: 'Hz', y: 'dBm' }, data, envelopeOf: 4000 });
    const bandwidth = run('bandwidth', envelope);
    expect(warnings(bandwidth.outputs)[0]).toContain('max (upper) envelope');
    const numbers = bandwidth.outputs?.find(output => output.type === 'numbers');
    expect(numbers?.type === 'numbers' && numbers.values['bandwidth']).toBeCloseTo(6e6, -5);
    expect(warnings(run('noise-psd', envelope).outputs).join(' ')).toContain('middle between min and max');
    expect(run('smooth', envelope).reason).toContain('Re-import');
  });
});

describe('correcting an X unit', () => {
  const trace = makeTestTrace({ id: 't', name: 't', family: 'spectrum', domain: 'frequency', units: { x: 'Hz', y: 'V' }, data: sine(1e-6) });

  it('unlocks the tool, is kept on the display trace, and can be undone', () => {
    const dataset = buildSeriesDatasetFromTrace(trace, 'spectrum');
    const series = dataset.series[0];
    if (!series) throw new Error('no series');
    const display = buildScalarDisplayTraceFromSeriesDataset(dataset, series, trace);
    const [adapted] = adaptDisplayTracesToLegacyTraces([dataset], [display], null);
    if (!adapted) throw new Error('no trace');
    let engine = workspaceEngineReducer(initialWorkspaceEngine(), { type: 'change', command: { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'f', fileName: 'f.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [adapted], datasets: [dataset], displayTraces: [display] } } } } });
    const current = () => {
      const found = traceView(engine.present.files, engine.present.traces).allKnownTraces[0];
      if (!found) throw new Error('no trace');
      return found;
    };
    expect(run('fft', current()).reason).toBeDefined();
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', action: { type: 'SET_TRACE_UNIT', payload: { traceId: current().id, axis: 'x', unit: 's' } } } });
    expect(current()).toMatchObject({ units: { x: 's', y: 'V' }, domain: 'time' });
    expect(engine.present.files.files[0]?.displayTraces?.[0]).toMatchObject({ xUnit: 's' });
    expect(run('fft', current()).reason).toBeUndefined();
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(current()).toMatchObject({ units: { x: 'Hz' }, domain: 'frequency' });
  });
});
