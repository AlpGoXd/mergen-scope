import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import { jitterSpectrumTrace } from '../../src/domain/analysis/eye/outputs';
import { bathtubReference } from '../../src/domain/analysis/eye/statistics';
import { canPlaceMembership } from '../../src/domain/pane-placement';
import { paneName } from '../../src/domain/line-view';
import { formatAdaptiveXAxisTickLabels, formatAdaptiveXAxisValue, makeYAxisTickFormatter, traceXAxisFormat, uiPicosecondFactor } from '../../src/domain/format';
import { autoExportAxes, exportTick } from '../../src/domain/export-plot';
import { parseAxisValue } from '../../src/domain/chart/axis-range';
import { BUILDING_EYE_REASON, computeInstance, createdTraceOperationLabel } from '../../src/domain/analysis/instances';
import { EYE_WORKER_MIN_SAMPLES } from '../../src/domain/analysis/tools/eye-diagram';
import { traceListGroups } from '../../src/domain/trace-order';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/workspace/workspace-engine';
import { traceView } from '../../src/domain/workspace/workspace-trace-view';
import { analysisView } from '../../src/stores/workspace/workspace-analysis';
import { snapshotFromWorkspace } from '../../src/stores/workspace/workspace-snapshot';
import type { WorkspaceEngine } from '../../src/stores/workspace/workspace-engine';
import type { WorkspaceAction } from '../../src/stores/workspace/workspace-state';
import type { DataPoint } from '../../src/types/trace';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

const keys = ['level-histogram', 'jitter-histogram', 'pulse-response'] as const;
const noisyFixture = 'eye-prbs7-nrz-noisy.csv';
const period = 1e-10;
const manual = { timing: 'manual', clock: 'constant', bitLengthS: period, levels: 'nrz' } as const;
const total = (data: readonly DataPoint[]) => data.reduce((sum, bin) => sum + bin.amp, 0);

function histogramDeviation(data: readonly DataPoint[]): number {
  const count = total(data);
  const mean = data.reduce((sum, bin) => sum + bin.freq * bin.amp, 0) / count;
  return Math.sqrt(data.reduce((sum, bin) => sum + (bin.freq - mean) ** 2 * bin.amp, 0) / count);
}

describe('eye output math', () => {
  it('reports each measured edge and recovers sinusoidal jitter with the Constant clock', () => {
    const toneUI = 128;
    const frequency = 1 / (period * toneUI);
    const amplitudeUI = 0.06;
    const signal = eyeSignal({ symbols: 4096, irregular: true, wanderUI: amplitudeUI, wanderPeriodUI: toneUI });
    const eye = computeEye(signal, { ...manual, offsetS: signal.offsetS }, ['tie', 'jitter-spectrum']);
    const tie = eye.traceData?.tie?.data ?? [];
    expect(tie).toHaveLength(eye.timing?.edgeCount ?? 0);
    expect(tie.length).toBeGreaterThan(2000);
    for (const { freq, amp } of tie) {
      const ui = Math.round((freq - signal.offsetS) / period);
      expect(amp * 1e12).toBeCloseTo((freq - (signal.offsetS + ui * period)) * 1e12, 7);
      expect(Math.abs(amp / period - amplitudeUI * Math.sin(2 * Math.PI * ui / toneUI))).toBeLessThan(0.001);
    }
    const spectrum = eye.traceData?.['jitter-spectrum']?.data ?? [];
    const peak = spectrum.reduce((best, bin) => bin.amp > best.amp ? bin : best, { freq: 0, amp: 0 });
    expect(peak.freq / frequency).toBeCloseTo(1, 5);
    expect(spectrum.at(-1)?.freq).toBe(1 / (2 * period));
    // Integrate the tone across the Hann lobe and account for its mean-square gain (3/8).
    const tonePower = spectrum.filter(bin => Math.abs(bin.freq / frequency - 1) < 0.07)
      .reduce((sum, bin) => sum + bin.amp ** 2, 0);
    expect(Math.sqrt(tonePower / (3 / 8)) * 1e12).toBeCloseTo(amplitudeUI * period * 1e12 / Math.SQRT2, 1);
  });

  it.each([[0, 1, 3], [2, 3, 0]])('counts PAM4 crossings between levels %i and %i without middle-eye edges', (low, high, rangeEndpoint) => {
    const time = Float64Array.from({ length: 128 * 8 }, (_, i) => i * period / 8);
    const value = time.map((_, i) => Math.floor(i / 8) % 2 === 0 ? low : high);
    // Set the capture range before the edge detector establishes its initial rail.
    value[0] = rangeEndpoint;
    const settings = { ...manual, offsetS: 0, levels: 'custom', customLevels: '0, 1, 2, 3' } as const;
    const eye = computeEye({ time, value }, settings, ['tie']);
    expect(eye.timing?.edgeCount).toBe(0);
    const tie = eye.traceData?.tie?.data ?? [];
    expect(tie).toHaveLength(127);
    for (const [i, { freq, amp }] of tie.entries()) {
      expect(freq / period).toBeCloseTo(i + 1 - 1 / 16, 10);
      expect(amp / period).toBeCloseTo(-1 / 16, 10);
    }
    const spectrum = computeEye({ time, value }, settings, ['jitter-spectrum']).traceData?.['jitter-spectrum'];
    expect(spectrum?.data.length).toBeGreaterThan(0);
  });

  it('counts each threshold crossing in PAM4 PRBS with the same recovered clock', () => {
    const signal = eyeSignal({ pam4: true });
    const eye = computeEye(signal, {}, ['tie']);
    expect(eye.timing).toEqual(computeEye(signal).timing);
    const tie = eye.traceData?.tie?.data ?? [];
    expect(tie.length).toBeGreaterThan(eye.timing?.edgeCount ?? Infinity);
    // The capture starts with a bottom-to-top transition, crossing all three eyes.
    const firstTransition = tie.filter(({ freq }) => freq < signal.offsetS + signal.rampS / 2);
    expect(firstTransition).toHaveLength(3);
    expect(firstTransition.map(({ freq }) => freq)).toEqual(firstTransition.map(({ freq }) => freq).sort((a, b) => a - b));
  });

  it.each(['first', 'second'] as const)('keeps the jitter above the %s-order PLL bandwidth and removes it below the bandwidth', pllOrder => {
    const toneUI = 128;
    const frequency = 1 / (period * toneUI);
    const signal = eyeSignal({ symbols: 4096, wanderUI: 0.06, wanderPeriodUI: toneUI });
    function rmsAtBandwidth(pllBandwidthHz: number) {
      const eye = computeEye(signal, {
        ...manual, offsetS: signal.offsetS, clock: 'pll', pllPreset: 'custom', pllOrder, pllBandwidthHz,
      }, ['tie']);
      const samples = eye.traceData?.tie?.data ?? [];
      expect(samples).toHaveLength(eye.timing?.edgeCount ?? 0);
      const settled = samples.slice(256);
      return Math.sqrt(settled.reduce((sum, bin) => sum + (bin.amp * 1e12) ** 2, 0) / settled.length);
    }
    expect(Math.abs(rmsAtBandwidth(frequency / 10) / (6 / Math.SQRT2) - 1)).toBeLessThan(0.03);
    expect(rmsAtBandwidth(frequency * 15)).toBeLessThan(0.45);
  });

  it('conserves windowed power after linear resampling, including with FFT zero padding', () => {
    const samples = Array.from({ length: 33 }, (_, i) => 1e-12 * i / 8);
    const data = samples.map((amp, i) => ({ freq: i * period, amp })).filter((_, i) => i % 4 !== 1);
    const spectrum = jitterSpectrumTrace({ data }, period).data;
    expect(spectrum).toHaveLength(33);
    const varianceAfterWindow = samples.reduce((sum, value, i) => {
      const hann = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length);
      return sum + ((value * 1e12 - 2) * hann) ** 2;
    }, 0) / samples.length;
    expect(spectrum.reduce((sum, bin) => sum + (bin.amp * 1e12) ** 2, 0)).toBeCloseTo(varianceAfterWindow, 12);
  });

  it('uses the actual eye-centre samples and the measured crossing errors of the noisy PRBS7 fixture', () => {
    const name = noisyFixture;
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

  it.each([3, 4])('imports the generated PAM%i fixture with an opening for each eye', count => {
    const name = `eye-pam${count}.csv`;
    const trace = parseMeasurementFile(readFileSync(`tests/fixtures/${name}`, 'utf8'), name).traces[0];
    if (!trace) throw new Error('Missing fixture trace');
    const result = computeEye({ time: trace.data.map(point => point.freq), value: trace.data.map(point => point.amp) });
    expect(result.levels?.count).toBe(count);
    expect(result.overlay?.openings).toHaveLength(count - 1);
    for (const opening of result.overlay?.openings ?? []) {
      expect(opening?.crossings).toHaveLength(2);
    }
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

  it.each([0, -0.5])('averages an isolated pulse with known ISI from a %s V low rail', low => {
    const length = 256 * 16;
    const time = Float64Array.from({ length }, (_, i) => period * i / 16);
    // One pulse every 12 UI. Its adjacent centre values are 10%, 25% and 12.5% of h0.
    const response = [0, 0, 0.1, 1, 0.25, 0.125, 0, 0, 0, 0, 0, 0];
    const value = time.map((_, i) => low + (response[Math.floor(i / 16) % response.length] ?? NaN));
    const eye = computeEye({ time, value }, { ...manual, offsetS: 0, levels: 'custom', customLevels: `${low}, ${low + 1}` }, keys);
    const pulse = eye.traceData?.['pulse-response'];
    expect(pulse?.data[0]?.freq).toBe(-2);
    expect(pulse?.data.at(-1)?.freq).toBe(5);
    expect(pulse?.cursors).toEqual([
      { x: -1, y: expect.closeTo(low + 0.1), label: 'h−1 · 10%' },
      { x: 0, y: expect.closeTo(low + 1), label: 'h0' },
      { x: 1, y: expect.closeTo(low + 0.25), label: 'h+1 · 25%' },
      { x: 2, y: expect.closeTo(low + 0.125), label: 'h+2 · 12.5%' },
    ]);
  });

  it('reports zero side cursors for an ideal bipolar pulse and preserves its voltages', () => {
    const time = Float64Array.from({ length: 128 * 16 }, (_, i) => period * i / 16);
    const value = time.map((_, i) => Math.floor(i / 16) % 12 === 3 ? 0.5 : -0.5);
    const pulse = computeEye({ time, value }, { ...manual, offsetS: 0 }, ['pulse-response']).traceData?.['pulse-response'];
    expect(pulse?.cursors).toEqual([
      { x: -1, y: -0.5, label: 'h−1 · 0%' },
      { x: 0, y: 0.5, label: 'h0' },
      { x: 1, y: -0.5, label: 'h+1 · 0%' },
      { x: 2, y: -0.5, label: 'h+2 · 0%' },
    ]);
  });

  it('reports when no isolated pulse is found', () => {
    const time = Float64Array.from({ length: 256 * 16 }, (_, i) => period * i / 16);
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

function setup(input = source, initial = initialWorkspaceEngine()) {
  const imported = change(initial, { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
    id: 'scope', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [input] },
  } } });
  const engine = change(imported, { slice: 'panes', action: {
    type: 'ADD_MEMBERSHIP', payload: { trace: input, allTraces: [input], targetPaneId: 'pane-1' },
  } });
  const added = change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: {
    toolId: 'eye-diagram', source: { traceId: input.id },
    params: { timing: 'manual', offsetPs: 31, bitLengthPs: 100, clock: 'constant' },
  } } });
  return selectPane(added, 'pane-2');
}

function selectPane(engine: WorkspaceEngine, paneId: string) {
  return change(engine, { slice: 'panes', action: { type: 'SET_ACTIVE_PANE', payload: paneId } });
}

function create(engine: WorkspaceEngine, key: typeof keys[number] | 'tie' | 'jitter-spectrum' | 'bathtub') {
  return change(engine, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1', key } } });
}

describe('named analysis outputs', () => {
  it('uses the selected empty chart for Bathtub, enables log Y, and undoes both together', () => {
    const empty = change(setup(), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 3, maxGrid: 4 } });
    const before = selectPane(empty, 'pane-3');
    const created = create(before, 'bathtub');
    const output = created.present.traces.derivedTraces[0];
    expect(output && created.present.panes.tracePaneMap[output.name]).toEqual(['pane-3']);
    expect(created.present.panes.panes).toHaveLength(3);
    expect(created.present.panes.panes.find(pane => pane.id === 'pane-3')?.settings.axes?.y).toBe('log');
    expect(created.history.past).toHaveLength(before.history.past.length + 1);
    const undone = workspaceEngineReducer(created, { type: 'undo' });
    expect(undone.present.panes.panes.find(pane => pane.id === 'pane-3')).toEqual(before.present.panes.panes.find(pane => pane.id === 'pane-3'));
    expect(undone.present.traces.derivedTraces).toHaveLength(0);
  });

  it('places Bathtub in the selected UI pane and keeps its linear Y axis', () => {
    const pulse = create(setup(), 'pulse-response');
    const before = selectPane(pulse, 'pane-3');
    const after = create(before, 'bathtub');
    const output = after.present.traces.derivedTraces[1];
    expect(output && after.present.panes.tracePaneMap[output.name]).toEqual(['pane-3']);
    expect(after.present.panes.panes).toHaveLength(3);
    expect(after.present.panes.panes[2]?.settings.axes?.y ?? 'linear').toBe('linear');
  });

  it('places TIE in its source pane without adding an X link or a pane', () => {
    const after = create(selectPane(setup(), 'pane-1'), 'tie');
    const output = after.present.traces.derivedTraces[0];
    expect(output && after.present.panes.tracePaneMap[output.name]).toEqual(['pane-1']);
    expect(after.present.panes.panes).toHaveLength(2);
    expect(after.present.panes.panes.every(pane => !pane.xLinkGroup)).toBe(true);
  });

  it('X-links TIE in a different selected chart with its source pane', () => {
    const zoom = { left: 2e-9, right: 12e-9 };
    const other = change(setup(), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 3, maxGrid: 4 } });
    const time = { ...source, id: 'ch2', name: 'ch2' };
    const imported = change(other, { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
      id: 'other', fileName: 'other.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [time] },
    } } });
    const assigned = change(imported, { slice: 'panes', action: {
      type: 'ADD_MEMBERSHIP', payload: { trace: time, allTraces: [time], targetPaneId: 'pane-3' },
    } });
    const before = change(selectPane(assigned, 'pane-3'), { slice: 'panes', action: {
      type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-1', zoom },
    } });
    const after = create(before, 'tie');
    const output = after.present.traces.derivedTraces[0];
    const sourceGroup = after.present.panes.panes[0]?.xLinkGroup;
    expect(output && after.present.panes.tracePaneMap[output.name]).toEqual(['pane-3']);
    expect(sourceGroup).toBeTruthy();
    expect(after.present.panes.panes.find(pane => pane.id === 'pane-3')?.xLinkGroup).toBe(sourceGroup);
    expect(after.present.panes.paneXZooms['pane-3']).toEqual(zoom);
  });

  it('opens a linked time pane when the selected chart shows frequency', () => {
    const spectrum = create(setup(), 'jitter-spectrum');
    const after = create(selectPane(spectrum, 'pane-3'), 'tie');
    const tie = after.present.traces.derivedTraces[1];
    expect(tie && after.present.panes.tracePaneMap[tie.name]).toEqual(['pane-4']);
    expect(after.present.panes.panes[2]?.xLinkGroup).toBeNull();
    expect(after.present.panes.panes[3]?.xLinkGroup).toBeTruthy();
  });

  it('fills a deferred live output in place and discards responses for older settings', () => {
    const initial = initialWorkspaceEngine();
    const large = { ...source, data: Array.from({ length: EYE_WORKER_MIN_SAMPLES }, (_, i) => ({ freq: i * 5e-12, amp: 0 })) };
    let engine = create(setup(large, { ...initial, present: { ...initial.present, deferLargeEyes: true } }), 'level-histogram');
    const placeholder = engine.present.traces.derivedTraces[0];
    const requested = engine.present.analysis.analyses[0];
    const actualSource = traceView(engine.present.files, engine.present.traces).allKnownTraces.find(trace => trace.id === source.id);
    if (!requested || !placeholder || !actualSource) throw new Error('Missing deferred Eye output');
    expect(placeholder.data).toEqual([]);
    expect(placeholder.parameters?.['outputReason']).toMatch(/^Building eye/);
    engine = change(engine, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: requested.id, params: { uiShown: 3 } },
    } });
    const current = engine.present.analysis.analyses[0];
    if (!current) throw new Error('Missing updated Eye card');
    const response = (instance: typeof current): WorkspaceAction => ({
      slice: 'eye-output-result', instance, source: actualSource, range: null,
      result: computeInstance(instance, { traces: [source], traceOutputKeys: ['level-histogram'] }),
    });
    expect(change(engine, response(requested))).toBe(engine);
    const ready = change(engine, response(current));
    const completed = ready.present.traces.derivedTraces[0];
    expect(completed?.id).toBe(placeholder.id);
    expect(completed?.data.length).toBeGreaterThan(0);
    expect(ready.history).toBe(engine.history);

    engine = change(ready, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: current.id, params: { shading: 'grey' } },
    } });
    expect(engine.present.traces.derivedTraces[0]).toBe(completed);
    engine = change(engine, { slice: 'lines', action: {
      type: 'SET_PANE_VIEW', payload: { paneId: 'pane-3', view: { x: [-1, 1], y: null } },
    } });
    expect(engine.present.traces.derivedTraces[0]).toBe(completed);
    engine = change(engine, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: current.id, params: { uiShown: 4 } },
    } });
    const pending = { id: placeholder.id, data: [], parameters: { outputReason: BUILDING_EYE_REASON } };
    expect(engine.present.traces.derivedTraces[0]).toMatchObject(pending);
    expect(snapshotFromWorkspace(engine.present)?.derivedTraces[0]).toMatchObject(pending);
    expect(change(engine, response(current))).toBe(engine);

    const updated = engine.present.analysis.analyses[0];
    if (!updated) throw new Error('Missing updated Eye card');
    const restored = change(engine, response(updated));
    expect(restored.present.traces.derivedTraces[0]?.data.length).toBeGreaterThan(0);
    expect(restored.present.traces.derivedTraces[0]?.parameters?.['outputReason']).toBeUndefined();

    const reason = 'The eye could not be built. Try a smaller range.';
    const failed = change(engine, { ...response(updated), result: { reason } });
    expect(failed.present.traces.derivedTraces[0]).toMatchObject({ ...pending, parameters: { outputReason: reason } });
  });

  it('clears a TIE output and its Trace math output when the visible range or source samples change', () => {
    const initial = initialWorkspaceEngine();
    const { time, value } = eyeSignal({ symbols: 12_000, samplesPerUI: 20, jitterUI: 0.03 });
    const large = { ...source, data: Array.from(time, (freq, i) => ({ freq, amp: value[i] ?? NaN })) };
    let engine = create(setup(large, { ...initial, present: { ...initial.present, deferLargeEyes: true } }), 'tie');
    engine = change(engine, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { range: 'visible' } },
    } });
    const card = engine.present.analysis.analyses[0];
    const tie = engine.present.traces.derivedTraces[0];
    const capture = traceView(engine.present.files, engine.present.traces).allKnownTraces.find(trace => trace.id === source.id);
    if (!card || !tie || !capture) throw new Error('Missing TIE inputs');
    const deliver = (range: { left: number; right: number } | null) => ({
      slice: 'eye-output-result' as const, instance: card, source: capture, range,
      result: computeInstance(card, { ...analysisView(engine.present), traces: [capture], traceOutputKeys: ['tie'] }),
    });
    const initialResult = deliver(null);
    engine = change(engine, initialResult);
    engine = change(engine, { slice: 'analysis', action: {
      type: 'ADD_ANALYSIS', payload: { toolId: 'trace-math', source: { traceId: tie.id, secondTraceId: tie.id } },
    } });
    engine = change(engine, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-2' } } });
    const [readyTie, readyMath] = engine.present.traces.derivedTraces;
    expect(readyTie?.data.length).toBeGreaterThan(0);
    expect(readyMath?.data.length).toBeGreaterThan(0);
    engine = change(engine, { slice: 'lines', action: {
      type: 'SET_PANE_VIEW', payload: { paneId: 'pane-3', view: { x: [0, 1e-7], y: null } },
    } });
    expect(engine.present.traces.derivedTraces[0]).toBe(readyTie);
    expect(engine.present.traces.derivedTraces[1]).toBe(readyMath);

    const range = { left: 5e-8, right: 1.1e-6 };
    engine = change(engine, { slice: 'lines', action: {
      type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [range.left, range.right], y: null } },
    } });
    const [pendingTie, pendingMath] = engine.present.traces.derivedTraces;
    const pending = { data: [], parameters: { outputReason: BUILDING_EYE_REASON } };
    expect(pendingTie).toMatchObject(pending);
    expect(pendingMath).toMatchObject(pending);
    const mathCard = engine.present.analysis.analyses[1];
    if (!mathCard || !pendingTie) throw new Error('Missing Trace math inputs');
    expect(computeInstance(mathCard, { traces: [pendingTie] })).toEqual({ reason: BUILDING_EYE_REASON });
    expect(change(engine, initialResult)).toBe(engine);
    const ranged = deliver(range);
    engine = change(engine, ranged);
    expect(engine.present.traces.derivedTraces[0]?.data.length).toBeGreaterThan(0);
    expect(engine.present.traces.derivedTraces[1]?.data.length).toBeGreaterThan(0);

    const files = engine.present.files;
    engine = change(engine, { slice: 'files', action: {
      type: 'RESTORE_FILES', payload: { ...files, files: files.files.map(file => ({
        ...file, traces: file.traces.map(trace => ({ ...trace, data: trace.data.map(point => ({ ...point, amp: point.amp * 2 })) })),
      })) },
    } });
    expect(engine.present.traces.derivedTraces[0]).toMatchObject(pending);
    expect(engine.present.traces.derivedTraces[1]).toMatchObject(pending);
    expect(change(engine, ranged)).toBe(engine);
  });

  it('uses a log BER pane, reuses it across cards and freezes the reference on removal', () => {
    const trace = parseMeasurementFile(readFileSync(`tests/fixtures/${noisyFixture}`, 'utf8'), noisyFixture).traces[0];
    if (!trace) throw new Error('Missing noisy capture');
    const eye = computeEye({ time: trace.data.map(p => p.freq), value: trace.data.map(p => p.amp) });
    expect(eye.statistics?.contours[0]?.points.length).toBeGreaterThan(0);
    let engine = change(initialWorkspaceEngine(), { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
      id: 'noisy', fileName: noisyFixture, text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] },
    } } });
    engine = change(engine, { slice: 'panes', action: {
      type: 'ADD_MEMBERSHIP', payload: { trace, allTraces: [trace], targetPaneId: 'pane-1' },
    } });
    const add = () => change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: {
      toolId: 'eye-diagram', source: { traceId: trace.id }, outputKey: 'bathtub',
    } } });
    engine = add();
    const first = engine.present.traces.derivedTraces[0];
    if (!first) throw new Error('Missing Bathtub');
    const paneId = engine.present.panes.tracePaneMap[first.name]?.[0];
    expect(paneId).toBe('pane-3');
    expect(engine.present.panes.panes.find(pane => pane.id === paneId)?.settings.axes?.y).toBe('log');
    expect(bathtubReference(first)).toMatchObject({ ber: 1e-12, opening: expect.any(Array) });
    engine = create(engine, 'bathtub');
    expect(engine.present.traces.derivedTraces).toHaveLength(1);
    engine = add();
    const other = engine.present.traces.derivedTraces[1];
    if (!other) throw new Error('Missing second Bathtub');
    expect(engine.present.panes.tracePaneMap[other.name]).toEqual([paneId]);
    engine = change(engine, { slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: 'analysis-1' } } });
    const frozen = engine.present.traces.derivedTraces[0];
    expect(frozen?.parameters?.['analysisFrozen']).toBe(true);
    expect(frozen && bathtubReference(frozen)).toEqual(bathtubReference(first));
    expect(frozen?.data).toEqual(first.data);
  });

  it('creates a new time pane for TIE, extends the source group, and reuses a matching Hz pane', () => {
    let engine = setup();
    engine = change(engine, { slice: 'panes', action: {
      type: 'CREATE_PANE_WITH_TRACE', payload: { trace: source, allTraces: [source] },
    } });
    engine = change(engine, { slice: 'panes', action: {
      type: 'SET_X_LINK_GROUP', payload: { paneIds: ['pane-1', 'pane-3'], units: {} },
    } });
    const sourceGroup = engine.present.panes.panes[0]?.xLinkGroup;
    expect(sourceGroup).toBeTruthy();
    const zoom = { left: 2e-9, right: 12e-9 };
    engine = change(engine, { slice: 'panes', action: { type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-1', zoom } } });
    engine = create(engine, 'tie');
    const tie = engine.present.traces.derivedTraces[0];
    expect(tie?.units).toEqual({ x: 's', y: 's' });
    expect(tie && engine.present.panes.tracePaneMap[tie.name]).toEqual(['pane-4']);
    expect(engine.present.panes.panes.find(pane => pane.id === 'pane-4')?.xLinkGroup).toBe(sourceGroup);
    expect(engine.present.panes.paneXZooms['pane-4']).toEqual(zoom);
    engine = create(engine, 'jitter-spectrum');
    const spectrum = engine.present.traces.derivedTraces[1];
    expect(spectrum?.units).toEqual({ x: 'Hz', y: 's' });
    expect(spectrum && engine.present.panes.tracePaneMap[spectrum.name]).toEqual(['pane-5']);
    const { y } = autoExportAxes(spectrum, [0, 5e9], [0, 5e-13]);
    expect(y.title).toBe('RMS jitter (ps)');
    expect(exportTick(y, 5e-13)).toBe('0.5');
    expect(makeYAxisTickFormatter({ min: 0, max: 5e-13 }, spectrum?.units.y, y.factor)(5e-13)).toBe('0.5');
    engine = change(engine, { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: {
      toolId: 'eye-diagram', source: { traceId: source.id }, outputKey: 'jitter-spectrum',
    } } });
    const second = engine.present.traces.derivedTraces[2];
    expect(second && engine.present.panes.tracePaneMap[second.name]).toEqual(['pane-5']);
  });

  it('updates both jitter traces in place and freezes their last data when the card is removed', () => {
    let engine = create(create(setup(), 'tie'), 'jitter-spectrum');
    const original = engine.present.traces.derivedTraces;
    engine = change(engine, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { clock: 'pll', pllPreset: 'custom', pllBandwidthMHz: 600 } },
    } });
    const live = engine.present.traces.derivedTraces;
    expect(live.map(trace => trace.id)).toEqual(original.map(trace => trace.id));
    for (const [index, trace] of live.entries()) {
      expect(trace.data.length).toBeGreaterThan(0);
      expect(trace.data).not.toEqual(original[index]?.data);
    }
    engine = change(engine, { slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: 'analysis-1' } } });
    for (const [index, trace] of engine.present.traces.derivedTraces.entries()) {
      expect(trace).toMatchObject({ data: live[index]?.data, parameters: { analysisFrozen: true } });
      expect(trace.kind === 'derived' && trace.analysisId).toBeUndefined();
    }
  });

  it('keeps TIE unplaced at the pane limit and explains missing edge data for both outputs', () => {
    let engine = setup();
    engine = change(engine, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 4, rows: 4, maxGrid: 4 } });
    engine = create(engine, 'tie');
    const tie = engine.present.traces.derivedTraces[0];
    expect(tie && engine.present.panes.tracePaneMap[tie.name]).toEqual([]);
    expect(engine.present.ui.paneAssignmentWarning?.message).toContain('4 × 4 maximum');
    expect(engine.present.panes.panes.every(pane => !pane.xLinkGroup)).toBe(true);
    engine = create(engine, 'jitter-spectrum');
    engine = change(engine, { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 1.2e-9], y: null } } } });
    engine = change(engine, { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { range: 'visible' } } } });
    expect(engine.present.traces.derivedTraces).toHaveLength(2);
    for (const output of engine.present.traces.derivedTraces) {
      expect(output).toMatchObject({ data: [], parameters: { outputReason: 'At least 16 edges are needed.' } });
    }
  });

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
    engine = change(engine, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { levels: 'custom', customLevels: '0, 100' } },
    } });
    expect(engine.present.traces.derivedTraces[0]).toMatchObject({
      id: output?.id, data: [], parameters: { outputReason: 'Enter voltages within the capture range, allowing 5% at either end.' },
    });
  });
});
