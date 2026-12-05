import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import { canPlaceMembership } from '../../src/domain/pane-placement';
import { paneName } from '../../src/domain/line-view';
import { formatAdaptiveXAxisTickLabels, formatAdaptiveXAxisValue, traceXAxisFormat, uiPicosecondFactor } from '../../src/domain/format';
import { autoExportAxes, exportTick } from '../../src/domain/export-plot';
import { parseAxisValue } from '../../src/domain/chart/axis-range';
import { createdTraceOperationLabel } from '../../src/domain/analysis/instances';
import { traceListGroups } from '../../src/domain/trace-order';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/workspace/workspace-engine';
import type { WorkspaceEngine } from '../../src/stores/workspace/workspace-engine';
import type { WorkspaceAction } from '../../src/stores/workspace/workspace-state';
import type { DataPoint } from '../../src/types/trace';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

const keys = ['level-histogram', 'jitter-histogram', 'pulse-response'] as const;
const period = 1e-10;
const manual = { timing: 'manual', clock: 'constant', bitLengthS: period, levels: 'nrz' } as const;
const total = (data: readonly DataPoint[]) => data.reduce((sum, bin) => sum + bin.amp, 0);

function histogramDeviation(data: readonly DataPoint[]): number {
  const count = total(data);
  const mean = data.reduce((sum, bin) => sum + bin.freq * bin.amp, 0) / count;
  return Math.sqrt(data.reduce((sum, bin) => sum + (bin.freq - mean) ** 2 * bin.amp, 0) / count);
}

describe('eye output math', () => {
  it('uses the actual eye-centre samples and the measured crossing errors of the noisy PRBS7 fixture', () => {
    const name = 'eye-prbs7-nrz-noisy.csv';
    const trace = parseMeasurementFile(readFileSync(`tests/fixtures/${name}`, 'utf8'), name).traces[0];
    if (!trace) throw new Error('Missing fixture trace');
    const eye = computeEye({ time: trace.data.map(p => p.freq), value: trace.data.map(p => p.amp) }, {}, keys);
    const levels = eye.traceData?.['level-histogram']?.data ?? [];
    const jitter = eye.traceData?.['jitter-histogram']?.data ?? [];
    const pulse = eye.traceData?.['pulse-response'];
    expect(total(levels)).toBe(eye.timing?.uiCount);
    expect(levels).toHaveLength(200);
    expect(total(jitter)).toBeGreaterThan(900);
    expect(histogramDeviation(jitter) * 1e12).toBeCloseTo((eye.measurements?.timing.jitterRmsS ?? 0) * 1e12, 1);
    expect(pulse?.data).toHaveLength(113);
    expect(pulse?.cursors?.map(point => point.x)).toEqual([-1, 0, 1, 2]);
  });

  it('resolves Gaussian rail peaks and known injected timing jitter', () => {
    const signal = eyeSignal({ symbols: 4096, noiseV: 0.02, jitterUI: 0.03 });
    const eye = computeEye(signal, { ...manual, offsetS: signal.offsetS }, keys);
    const levels = eye.traceData?.['level-histogram']?.data ?? [];
    for (const expected of [-0.5, 0.5]) {
      const peak = levels.filter(bin => Math.sign(bin.freq) === Math.sign(expected)).sort((a, b) => b.amp - a.amp)[0];
      expect(peak?.freq).toBeCloseTo(expected, 2);
    }
    const jitter = eye.traceData?.['jitter-histogram']?.data ?? [];
    expect(jitter[0]?.freq).toBeCloseTo(-(jitter.at(-1)?.freq ?? NaN), 25);
    expect(histogramDeviation(jitter) * 1e12).toBeCloseTo(3, 0);
  });

  it('averages an isolated pulse with known precursor and postcursors about the high-bit centre', () => {
    const length = 256 * 16;
    const time = Float64Array.from({ length }, (_, i) => period * i / 16);
    // One pulse every 12 UI. Its adjacent centre values are 10%, 25% and 12.5% of h0.
    const response = [0, 0, 0.1, 1, 0.25, 0.125, 0, 0, 0, 0, 0, 0];
    const value = time.map((_, i) => response[Math.floor(i / 16) % response.length] ?? NaN);
    const eye = computeEye({ time, value }, { ...manual, offsetS: 0 }, keys);
    const pulse = eye.traceData?.['pulse-response'];
    expect(pulse?.data[0]?.freq).toBe(-2);
    expect(pulse?.data.at(-1)?.freq).toBe(5);
    expect(pulse?.cursors).toEqual([
      { x: -1, y: expect.closeTo(0.1), label: 'h−1 · 10%' },
      { x: 0, y: expect.closeTo(1), label: 'h0' },
      { x: 1, y: expect.closeTo(0.25), label: 'h+1 · 25%' },
      { x: 2, y: expect.closeTo(0.125), label: 'h+2 · 12.5%' },
    ]);
    const paired = time.map((_, i) => Math.floor(i / 32) % 2);
    expect(computeEye({ time, value: paired }, { ...manual, offsetS: 0 }, keys).traceData?.['pulse-response'])
      .toEqual({ data: [], reason: 'No lone 1 (0 1 0) was found.' });
  });
});

const source = makeTestTrace({
  id: 'eye-source', name: 'eye-source', dn: 'CH1', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' },
  data: (() => {
    const capture = eyeSignal({ symbols: 384, samplesPerUI: 16, jitterUI: 0.03, wanderUI: 0.1, wanderPeriodUI: 75 });
    return Array.from(capture.time, (freq, i) => ({ freq, amp: capture.value[i] ?? NaN }));
  })(),
});

function change(engine: WorkspaceEngine, command: WorkspaceAction): WorkspaceEngine {
  return workspaceEngineReducer(engine, { type: 'change', command });
}

function setup() {
  const imported = change(initialWorkspaceEngine(), { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
    id: 'scope', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [source] },
  } } });
  const engine = change(imported, { slice: 'panes', action: {
    type: 'ADD_MEMBERSHIP', payload: { trace: source, allTraces: [source], targetPaneId: 'pane-1' },
  } });
  return change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: {
    toolId: 'eye-diagram', source: { traceId: source.id },
    params: { timing: 'manual', offsetPs: 31, bitLengthPs: 100, clock: 'constant' },
  } } });
}

function create(engine: WorkspaceEngine, key: typeof keys[number]) {
  return change(engine, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1', key } } });
}

describe('named analysis outputs', () => {
  it('creates one output of each kind, with matching names, child rows, and an Undo toast', () => {
    let engine = setup();
    for (const key of keys) engine = create(engine, key);
    const { analysis, panes, traces } = engine.present;
    const [levels, jitter, pulse] = traces.derivedTraces;
    if (!levels || !jitter || !pulse || levels.kind !== 'derived' || jitter.kind !== 'derived' || pulse.kind !== 'derived') throw new Error('Missing outputs');
    expect(levels.units).toEqual({ x: 'V', y: 'count' });
    expect(jitter.units).toEqual({ x: 's', y: 'count' });
    expect(pulse.units).toEqual({ x: 'UI', y: 'V' });
    expect(panes.tracePaneMap).toMatchObject({ [levels.name]: ['pane-3'], [jitter.name]: ['pane-4'], [pulse.name]: ['pane-5'] });
    expect(engine.toastMessage).toBe(`Pulse response · CH1 added to new ${paneName(panes.panes, 'pane-5')}`);
    expect(traceListGroups([source, levels, jitter, pulse], analysis.analyses)[0]?.rows
      .filter(row => row.kind === 'trace-output').map(row => row.trace.dn))
      .toEqual(['Level histogram · CH1', 'Jitter histogram · CH1', 'Pulse response · CH1']);
    expect(createdTraceOperationLabel(levels)).toBe('Level histogram');
    const ui = traceXAxisFormat(pulse);
    expect(formatAdaptiveXAxisValue(0.25, 2, ui)).toBe('0.25 UI');
    expect(formatAdaptiveXAxisTickLabels([-1, 0, 1], 2, ui)).toEqual(['-1', '0', '1']);
    const ps = traceXAxisFormat(pulse, uiPicosecondFactor([pulse]));
    expect(formatAdaptiveXAxisValue(0.25, 2, ps)).toBe('25 ps');
    expect(formatAdaptiveXAxisValue(3e-12, 8e-12, traceXAxisFormat(jitter))).toBe('3 ps');
    const { x } = autoExportAxes(pulse, [-2, 5], [-0.5, 0.5], [-2, 0, 5], undefined, false, ps.psFactor);
    expect(x.title).toBe('Time (ps)');
    expect(exportTick(x, 5)).toBe('500');
    expect(parseAxisValue('0.25 UI', 'UI')).toEqual({ ok: true, value: 0.25 });
    expect(parseAxisValue('25 ps', 'ps')).toMatchObject({ ok: true, value: expect.closeTo(25) });
    expect(parseAxisValue('0.25 ns', 'UI').ok).toBe(false);
    expect(uiPicosecondFactor([pulse, { ...pulse, parameters: { bitLengthS: 2 * period } }])).toBeUndefined();
    expect(canPlaceMembership({ trace: pulse, paneIds: [] }, 'pane-1', panes.panes, [{ trace: source, paneIds: ['pane-1'] }]).allowed).toBe(false);
    engine = workspaceEngineReducer(engine, { type: 'clear-notice' });
    const history = engine.history;
    engine = create(engine, 'level-histogram');
    expect(engine.history).toBe(history);
    expect(engine.toastMessage).toBeUndefined();
    expect(engine.present.ui.selectedTraceName).toBe(levels.name);
    expect(engine.present.panes.activePaneId).toBe('pane-3');
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.traces.derivedTraces.map(output => output.id)).toEqual([levels.id, jitter.id]);
  });

  it('updates output data in place, preserves a frozen copy and freezes the remaining outputs on removal', () => {
    let engine = setup();
    for (const key of keys) engine = create(engine, key);
    const initial = engine.present.traces.derivedTraces;
    engine = change(engine, { slice: 'analysis', action: { type: 'FREEZE_ANALYSIS_COPY', payload: { id: 'analysis-1', key: 'pulse-response' } } });
    const copy = engine.present.traces.derivedTraces.at(-1);
    expect(copy).toMatchObject({ dn: 'Pulse response · CH1 (copy)', parameters: { analysisFrozen: true, bitLengthS: period } });
    engine = change(engine, { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [2e-9, 20e-9], y: null } } } });
    engine = change(engine, { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { range: 'visible' } } } });
    const updated = engine.present.traces.derivedTraces;
    for (const [index, trace] of initial.entries()) {
      expect(updated[index]?.id).toBe(trace.id);
      expect(updated[index]?.data).not.toEqual(trace.data);
    }
    expect(updated.at(-1)).toBe(copy);
    engine = change(engine, { slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: 'analysis-1' } } });
    expect(engine.present.traces.derivedTraces.map(trace => trace.kind === 'derived' && trace.analysisId)).toEqual([undefined, undefined, undefined, undefined]);
    expect(engine.present.traces.derivedTraces.every(trace => trace.parameters?.['analysisFrozen'] === true)).toBe(true);
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.traces.derivedTraces).toEqual(updated);
  });

  it('shares matching Pulse panes, leaves histograms unplaced at the limit, and detaches deleted outputs', () => {
    let engine = create(setup(), 'pulse-response');
    engine = change(engine, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 4, rows: 4, maxGrid: 4 } });
    engine = change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: {
      toolId: 'eye-diagram', source: { traceId: source.id }, outputKey: 'pulse-response',
    } } });
    const [first, second] = engine.present.traces.derivedTraces;
    if (!first || !second) throw new Error('Missing pulse traces');
    expect(engine.present.panes.tracePaneMap[first.name]).toEqual(['pane-3']);
    expect(engine.present.panes.tracePaneMap[second.name]).toEqual(['pane-3']);
    engine = create(engine, 'level-histogram');
    const histogram = engine.present.traces.derivedTraces.at(-1);
    if (!histogram) throw new Error('Missing histogram');
    expect(engine.present.panes.tracePaneMap[histogram.name]).toEqual([]);
    expect(engine.present.ui.paneAssignmentWarning?.message).toContain('4 × 4 maximum');
    engine = change(engine, { slice: 'deleteTrace', traceId: histogram.id });
    expect(engine.present.analysis.analyses[0]?.outputTraceIds).toEqual({ 'pulse-response': first.id });
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.analysis.analyses[0]?.outputTraceIds?.['level-histogram']).toBe(histogram.id);
  });

  it('keeps an empty output with an explanation when a setting prevents measurement', () => {
    let engine = create(setup(), 'pulse-response');
    const output = engine.present.traces.derivedTraces[0];
    expect(output?.data.length).toBeGreaterThan(0);
    engine = change(engine, { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { levels: 'pam4' } } } });
    expect(engine.present.traces.derivedTraces[0]).toMatchObject({
      id: output?.id, data: [], parameters: { outputReason: 'Pulse response requires two levels.' },
    });
  });
});
