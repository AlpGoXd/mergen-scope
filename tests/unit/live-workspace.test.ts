import { describe, expect, it } from 'vitest';
import {
  buildNetworkDatasetFromTouchstone,
} from '../../src/domain/dataset-builders';
import {
  metadataFromReading,
  networkFromReading,
} from '../../src/domain/plugin-reading';
import { defaultMixedModeConfig } from '../../src/domain/touchstone/mixed-mode';
import {
  appendTouchstoneDisplayTrace,
  makeDefaultTouchstoneState,
  updateNetworkFile,
} from '../../src/domain/touchstone/selections';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { pluginTracesToFile } from '../../src/domain/plugin-conversion';
import { createDerivedTrace } from '../../src/domain/trace-model';
import {
  initialWorkspaceEngine,
  snapshotFromWorkspace,
  traceView,
  workspaceEngineReducer,
  workspaceFromSnapshot,
} from '../../src/stores/aggregate-workspace-store';
import type { WorkspaceEngine } from '../../src/stores/aggregate-workspace-store';
import type { RawFileRecord } from '../../src/types/file';
import type { PluginNetwork } from '../../src/types/plugin';
import type { TouchstoneFamily, TouchstoneNetwork, TouchstoneView } from '../../src/types/touchstone';
import type { Trace } from '../../src/types/trace';

describe('live scalar files in the workspace engine', () => {
  const fileId = 'live-waveform';
  function waveform(scale: number, length: number, start = 0, reverse = false) {
    const x = Float64Array.from({ length }, (_, i) => start + i / 1000);
    const y = Float64Array.from(x, (_, i) => scale * Math.sin(i * Math.PI / 8));
    const traces = ['ch1', 'ch2'].map(id => ({ id, name: id, domain: 'time' as const, x, y, yUnit: 'V' }));
    return pluginTracesToFile({
      kind: 'traces', name: 'Scope', traces: reverse ? traces.reverse() : traces,
      meta: start ? { Scale: scale } : { Scale: scale, Original: 'yes' },
    }, fileId);
  }

  function change(engine: WorkspaceEngine, command: Parameters<typeof workspaceEngineReducer>[1] & { type: 'change' }) {
    return workspaceEngineReducer(engine, command);
  }

  function open() {
    return change(initialWorkspaceEngine(), { type: 'change',
      command: { slice: 'open-data', inputs: [{ id: fileId, name: 'Scope', text: '', parsed: waveform(1, 128) }], maxGrid: 4 },
    });
  }

  function update(engine: WorkspaceEngine, reading: RawFileRecord) {
    return change(engine, { type: 'change', command: { slice: 'files', action: { type: 'UPDATE_LIVE_TRACES', payload: { fileId, reading } } } });
  }

  function activate(engine: WorkspaceEngine) {
    return change(engine, { type: 'change', command: { slice: 'files', action: { type: 'SET_LIVE_FILE', payload: { fileId, live: true } } } });
  }

  it('retains stable projections and settings across reordered channels, changed axes and point counts', () => {
    const opened = open();
    const original = opened.present.files.files[0];
    const trace = original?.traces[0];
    if (!original || !trace) throw new Error('Scope import failed.');
    let engine = activate(opened);
    engine = change(engine, { type: 'change', command: { slice: 'ui', action: {
      type: 'SET', payload: { key: 'traceColors', value: { [trace.name]: '#123456' } },
    } } });
    engine = change(engine, { type: 'change', command: { slice: 'files', action: {
      type: 'SET_DISPLAY_TRACE_INTERPOLATION', payload: { fileId, displayTraceId: trace.id, interpolation: 'linear' },
    } } });
    const before = engine;
    const reading = waveform(2, 129, 0.01, true);
    engine = update(engine, reading);
    expect(engine.history).toBe(before.history);
    expect(engine.present.revision).toBe(before.present.revision);
    expect(engine.present.panes.tracePaneMap).toEqual(before.present.panes.tracePaneMap);
    expect(engine.present.ui.traceColors).toBe(before.present.ui.traceColors);
    expect(engine.present.ui.traceHueSlots).toBe(before.present.ui.traceHueSlots);
    const updated = engine.present.files.files[0];
    expect(updated?.id).toBe(fileId);
    expect(updated?.traces.map(item => item.id)).toEqual(original.traces.map(item => item.id));
    expect(updated?.datasets?.map(item => item.id)).toEqual(original.datasets?.map(item => item.id));
    expect(updated?.displayTraces?.map(item => item.id)).toEqual(original.displayTraces?.map(item => item.id));
    expect(updated?.traces[0]?.data).toBe(reading.traces[1]?.data);
    expect(updated?.traces[0]?.data[0]?.freq).toBe(0.01);
    expect(updated?.traces[0]?.data).toHaveLength(129);
    expect(updated?.traces[0]?.interpolation).toBe('linear');
    expect(updated?.meta).toEqual({ Scale: '2' });
  });

  it('refreshes legacy derived samples, FFT output and raw and derived markers, including after undo and redo', () => {
    let engine = activate(open());
    const trace = engine.present.files.files[0]?.traces[0];
    if (!trace) throw new Error('Expected an imported scope trace.');
    const legacy = createDerivedTrace(trace, 'scale', { scale: 3 }, []);
    engine = change(engine, { type: 'change', command: { slice: 'traces', action: { type: 'ADD_DERIVED', payload: legacy } } });
    engine = change(engine, { type: 'change', command: { slice: 'analysis', action: {
      type: 'ADD_ANALYSIS', payload: { toolId: 'fft', source: { traceId: trace.id } },
    } } });
    engine = change(engine, { type: 'change', command: { slice: 'analysis', action: {
      type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1' },
    } } });
    const output = engine.present.traces.derivedTraces.find(item => item.id !== legacy.id);
    const scaled = engine.present.traces.derivedTraces.find(item => item.id === legacy.id);
    if (!output || !scaled) throw new Error('Expected FFT output and scaled trace.');
    for (const target of [trace, scaled]) {
      engine = change(engine, { type: 'change', command: { slice: 'markers', action: {
        type: 'PLACE_MARKER', payload: { trace: target, targetFreq: 0.014 },
      } } });
    }
    const beforeMarkers = engine.present.markers.markers;
    engine = update(engine, waveform(2, 128, 0.01));
    expect(engine.present.traces.derivedTraces.find(item => item.id === output.id)?.data).not.toEqual(output.data);
    expect(engine.present.markers.markers.map(item => item.amp)).toEqual([2, 6]);
    expect(engine.present.markers.markers.map(item => item.id)).toEqual(beforeMarkers.map(item => item.id));
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.markers.markers.map(item => item.amp)).toEqual([2]);
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    expect(engine.present.markers.markers.map(item => item.amp)).toEqual([2, 6]);
    expect(engine.present.files.files[0]?.meta).toEqual({ Scale: '2' });
  });

  it('ignores missing and non-live files and never restores the live flag from a saved workspace', () => {
    const empty = initialWorkspaceEngine();
    const reading = waveform(2, 129, 0.01);
    expect(update(empty, reading)).toBe(empty);
    const ordinary = open();
    expect(update(ordinary, reading)).toBe(ordinary);
    const live = update(activate(ordinary), reading);
    const snapshot = snapshotFromWorkspace(live.present);
    if (!snapshot) throw new Error('Expected a valid scope snapshot.');
    const loaded = change(live, { type: 'change', command: { slice: 'load', snapshot, legacy: false } });
    expect(loaded.present.files.liveFileIds).toBeUndefined();
    expect(loaded.present.files.files[0]?.traces[0]?.data).toEqual(reading.traces[0]?.data);
    expect(update(loaded, waveform(3, 128))).toBe(loaded);
  });
});

function findNetworkTrace(
  traces: readonly Trace[],
  family: TouchstoneFamily,
  row: number,
  col: number,
): Trace | undefined {
  return traces.find(
    (t) =>
      t.kind === 'raw'
      && t.networkSource?.family === family
      && t.networkSource.row === row
      && t.networkSource.col === col,
  );
}

function make2PortNetwork(
  freqs: readonly number[],
  valuesAt: (freq: number, index: number) => {
    readonly s11: readonly [number, number];
    readonly s12: readonly [number, number];
    readonly s21: readonly [number, number];
    readonly s22: readonly [number, number];
  },
  z0 = 50,
): TouchstoneNetwork {
  const s11Re: number[] = [];
  const s11Im: number[] = [];
  const s12Re: number[] = [];
  const s12Im: number[] = [];
  const s21Re: number[] = [];
  const s21Im: number[] = [];
  const s22Re: number[] = [];
  const s22Im: number[] = [];

  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i] ?? 0;
    const v = valuesAt(f, i);
    s11Re.push(v.s11[0]);
    s11Im.push(v.s11[1]);
    s12Re.push(v.s12[0]);
    s12Im.push(v.s12[1]);
    s21Re.push(v.s21[0]);
    s21Im.push(v.s21[1]);
    s22Re.push(v.s22[0]);
    s22Im.push(v.s22[1]);
  }

  const pluginNetwork: PluginNetwork = {
    name: 'DUT',
    ports: 2,
    z0,
    freqHz: freqs,
    s: {
      S11: { re: s11Re, im: s11Im },
      S12: { re: s12Re, im: s12Im },
      S21: { re: s21Re, im: s21Im },
      S22: { re: s22Re, im: s22Im },
    },
  };
  return networkFromReading(pluginNetwork);
}

function make1PortNetwork(freqs: readonly number[]): TouchstoneNetwork {
  return networkFromReading({
    name: 'OnePort',
    ports: 1,
    z0: 50,
    freqHz: freqs,
    s: {
      S11: {
        re: freqs.map((_, i) => 0.1 * (i + 1)),
        im: freqs.map(() => -0.05),
      },
    },
  });
}

function sweepNetwork(offset: number, freqs: readonly number[] = [1e9, 2e9, 3e9]): TouchstoneNetwork {
  return make2PortNetwork(freqs, (_f, i) => ({
    s11: [0.15 + offset * 0.05 + i * 0.02, -0.1 - i * 0.01],
    s12: [0.04 + offset * 0.01, 0.02 + i * 0.01],
    s21: [0.65 + offset * 0.04 - i * 0.03, 0.12 + i * 0.02],
    s22: [0.18 + offset * 0.03, -0.08 + i * 0.015],
  }));
}

function singularNetwork(freqs: readonly number[] = [1e9, 2e9, 3e9]): TouchstoneNetwork {
  // S21 = S12 = 0 makes ABCD impossible; S11 = S22 = -1 makes (I + S) singular for Y conversion.
  return make2PortNetwork(freqs, () => ({
    s11: [-1, 0],
    s12: [0, 0],
    s21: [0, 0],
    s22: [-1, 0],
  }));
}

interface TraceSpec {
  readonly family: TouchstoneFamily;
  readonly row: number;
  readonly col: number;
  readonly view: TouchstoneView;
}

const MULTI_FAMILY_SPECS: readonly TraceSpec[] = [
  { family: 'S', row: 1, col: 1, view: 'dB' },
  { family: 'S', row: 2, col: 1, view: 'Phase' },
  { family: 'S', row: 1, col: 1, view: 'VSWR' },
  { family: 'S', row: 2, col: 1, view: 'Group delay' },
  { family: 'Y', row: 1, col: 1, view: 'Mag' },
  { family: 'ABCD', row: 2, col: 1, view: 'Mag' },
  { family: 'MM', row: 2, col: 1, view: 'dB' },
];

function buildMultiFamilyFile(network: TouchstoneNetwork, fileId = 'dut-1', fileName = 'dut.s2p'): RawFileRecord {
  const sourceDataset = buildNetworkDatasetFromTouchstone(network, fileName, fileId);
  let file: RawFileRecord = {
    id: fileId,
    fileName,
    meta: { Source: 'Bench VNA', Format: 'Live device' },
    traces: [],
    datasets: [sourceDataset],
    displayTraces: [],
    format: 'touchstone',
    touchstoneNetwork: network,
    mixedModeConfig: defaultMixedModeConfig(network.portCount, 'adjacent'),
    matrixOpen: false,
    touchstoneControls: {
      activeFamily: 'S',
      activeViewByFamily: { S: 'dB', MM: 'dB', Y: 'Mag', Z: 'Mag', ABCD: 'Mag' },
    },
  };
  const selection = makeDefaultTouchstoneState(file);
  for (const spec of MULTI_FAMILY_SPECS) {
    file = appendTouchstoneDisplayTrace(file, selection, spec.family, spec.row, spec.col, spec.view);
  }
  return file;
}

function openLiveFileInEngine(
  network: TouchstoneNetwork,
  fileId = 'live-1',
  fileName = 'live-dut.s2p',
): WorkspaceEngine {
  const pluginMeta = metadataFromReading({
    name: 'Live DUT',
    ports: network.portCount,
    z0: network.referenceOhms[0] ?? 50,
    freqHz: network.samples.map((s) => s.freq),
    s: { S11: { re: [], im: [] }, S21: { re: [], im: [] }, S12: { re: [], im: [] }, S22: { re: [], im: [] } },
  });
  const parsed = {
    format: 'touchstone' as const,
    meta: pluginMeta,
    touchstoneNetwork: network,
    traces: [],
    datasets: [buildNetworkDatasetFromTouchstone(network, fileName)],
    displayTraces: [],
  };
  let engine = workspaceEngineReducer(initialWorkspaceEngine(), {
    type: 'change',
    command: {
      slice: 'open-data',
      inputs: [{ id: fileId, name: fileName, text: '', parsed }],
      maxGrid: 4,
    },
  });
  engine = workspaceEngineReducer(engine, {
    type: 'change',
    command: {
      slice: 'files',
      action: { type: 'SET_LIVE_FILE', payload: { fileId, live: true } },
    },
  });
  return engine;
}

describe('updateNetworkFile (Section 7 #3)', () => {
  it('preserves trace metadata/order across dB, Phase, VSWR, Group delay, Y, ABCD, and mixed-mode and matches a fresh import on a new frequency grid', () => {
    const net1 = sweepNetwork(0, [1e9, 2e9, 3e9]);
    let file = buildMultiFamilyFile(net1);

    // Customize display trace metadata: rename label+compat, hide one trace, set interpolation
    const initialDisplays = file.displayTraces ?? [];
    expect(initialDisplays).toHaveLength(MULTI_FAMILY_SPECS.length);

    const customizedDisplays = initialDisplays.map((display, idx) => {
      if (idx === 0) {
        return {
          ...display,
          label: 'Input Match (renamed)',
          interpolation: 'linear' as const,
          compat: {
            ...display.compat,
            automaticDisplayName: display.compat?.legacyDisplayName ?? display.label,
            legacyDisplayName: 'Input Match (renamed)',
          },
        };
      }
      if (idx === 1) {
        return { ...display, hidden: true };
      }
      return display;
    });
    file = { ...file, displayTraces: customizedDisplays };

    const net2 = sweepNetwork(3, [500e6, 750e6, 1e9, 1.25e9, 1.5e9]);
    const updated = updateNetworkFile(file, net2);

    // File-level properties preserved
    expect(updated.fileName).toBe(file.fileName);
    expect(updated.meta).toEqual(file.meta);
    expect(updated.touchstoneControls).toEqual(file.touchstoneControls);
    expect(updated.mixedModeConfig).toEqual(file.mixedModeConfig);
    expect(updated.matrixOpen).toBe(false);
    expect(updated.touchstoneNetwork).toBe(net2);

    // Display trace IDs, kinds, order, hidden flags, interpolation, labels, and compat preserved
    const updatedDisplays = updated.displayTraces ?? [];
    expect(updatedDisplays).toHaveLength(customizedDisplays.length);
    for (let i = 0; i < customizedDisplays.length; i++) {
      const before = customizedDisplays[i];
      const after = updatedDisplays[i];
      expect(after?.id).toBe(before?.id);
      expect(after?.kind).toBe(before?.kind);
      expect(after?.hidden).toBe(before?.hidden);
      expect(after?.interpolation).toBe(before?.interpolation);
      expect(after?.label).toBe(before?.label);
      expect(after?.compat).toEqual(before?.compat);
    }

    // Hidden trace excluded from legacy traces; visible traces stay in order
    expect(updated.traces).toHaveLength(MULTI_FAMILY_SPECS.length - 1);
    expect(updated.traces[0]?.dn).toBe('Input Match (renamed)');

    // Values match a fresh import of net2 across all 7 trace types
    const freshImport = buildMultiFamilyFile(net2, String(file.id), file.fileName);
    const freshDisplays = freshImport.displayTraces ?? [];
    expect(updatedDisplays).toHaveLength(freshDisplays.length);
    for (let i = 0; i < freshDisplays.length; i++) {
      expect(updatedDisplays[i]?.points).toEqual(freshDisplays[i]?.points);
      expect(updatedDisplays[i]?.points.length).toBeGreaterThan(0);
    }
  });

  it('returns the exact same file reference when port count differs', () => {
    const file = buildMultiFamilyFile(sweepNetwork(0));
    const onePort = make1PortNetwork([1e9, 2e9]);
    const result = updateNetworkFile(file, onePort);
    expect(result).toBe(file);
  });

  it('keeps traces with 0 points on an impossible conversion and recovers on the next good sweep', () => {
    const net1 = sweepNetwork(0, [1e9, 2e9, 3e9]);
    const file = buildMultiFamilyFile(net1);

    // Singular sweep: Y and ABCD cannot be converted; S-parameters still have points
    const bad = updateNetworkFile(file, singularNetwork([1e9, 2e9, 3e9]));
    const badDisplays = bad.displayTraces ?? [];
    expect(badDisplays).toHaveLength(MULTI_FAMILY_SPECS.length);
    expect(badDisplays.map((d) => d.id)).toEqual((file.displayTraces ?? []).map((d) => d.id));

    const yDisplay = badDisplays[4];
    const abcdDisplay = badDisplays[5];
    const s11Display = badDisplays[0];
    expect(yDisplay?.points).toEqual([]);
    expect(abcdDisplay?.points).toEqual([]);
    expect(s11Display?.points.length).toBe(3);

    // Group delay with < 2 points returns null -> kept with 0 points
    const singlePoint = updateNetworkFile(bad, sweepNetwork(1, [1.5e9]));
    const gdDisplay = singlePoint.displayTraces?.[3];
    expect(singlePoint.displayTraces).toHaveLength(MULTI_FAMILY_SPECS.length);
    expect(gdDisplay?.points).toEqual([]);

    // Next good sweep restores points for Y, ABCD, and Group delay with original trace IDs intact
    const netGood = sweepNetwork(2, [1e9, 2e9, 3e9]);
    const recovered = updateNetworkFile(singlePoint, netGood);
    const fresh = buildMultiFamilyFile(netGood, String(file.id), file.fileName);
    expect(recovered.displayTraces?.map((d) => d.id)).toEqual((file.displayTraces ?? []).map((d) => d.id));
    expect(recovered.displayTraces?.[3]?.points).toEqual(fresh.displayTraces?.[3]?.points);
    expect(recovered.displayTraces?.[4]?.points).toEqual(fresh.displayTraces?.[4]?.points);
    expect(recovered.displayTraces?.[5]?.points).toEqual(fresh.displayTraces?.[5]?.points);
  });
});

describe('Engine live updates and revision (Section 7 #4)', () => {
  it('applies 50 UPDATE_LIVE_NETWORK updates without undo entries or revision bumps, keeping prior expectedRevision valid', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } },
    });
    expect(engine.present.panes.panes).toHaveLength(2);

    const historyLenBefore = engine.history.past.length;
    const expectedRevision = engine.present.revision;

    for (let i = 1; i <= 50; i++) {
      engine = workspaceEngineReducer(engine, {
        type: 'change',
        record: true, // Even if record: true is passed, live updates must never be recorded
        command: {
          slice: 'files',
          action: {
            type: 'UPDATE_LIVE_NETWORK',
            payload: { fileId: 'live-1', network: sweepNetwork(i) },
          },
        },
      });
    }

    expect(engine.history.past).toHaveLength(historyLenBefore);
    expect(engine.present.revision).toBe(expectedRevision);

    // Confirmation-gated remove-pane using expectedRevision captured BEFORE the 50 live updates succeeds
    const closed = workspaceEngineReducer(engine, {
      type: 'change',
      command: {
        slice: 'remove-pane',
        targetPaneId: 'pane-2',
        expectedRevision,
        confirmed: true,
      },
    });
    expect(closed.present.panes.panes).toHaveLength(1);
    expect(closed.present.revision).toBe(expectedRevision + 1);
  });

  it('ignores UPDATE_LIVE_NETWORK for non-live or missing files and toggles SET_LIVE_FILE without undo entries', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const historyLen = engine.history.past.length;

    // Unknown fileId is a no-op
    const ignoredMissing = workspaceEngineReducer(engine, {
      type: 'change',
      command: {
        slice: 'files',
        action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'does-not-exist', network: sweepNetwork(1) } },
      },
    });
    expect(ignoredMissing.present).toBe(engine.present);

    // Unmark live
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: {
        slice: 'files',
        action: { type: 'SET_LIVE_FILE', payload: { fileId: 'live-1', live: false } },
      },
    });
    expect(engine.history.past).toHaveLength(historyLen);
    expect(engine.present.files.liveFileIds).toEqual([]);

    // Update after unmarking is a no-op
    const ignoredNonLive = workspaceEngineReducer(engine, {
      type: 'change',
      command: {
        slice: 'files',
        action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNetwork(2) } },
      },
    });
    expect(ignoredNonLive.present).toBe(engine.present);
  });
});

describe('Undo/redo with markers, math outputs, and opening (Section 7 #5)', () => {
  it('keeps the newest live sweep across undo/redo of markers (including derived Y trace markers) and updates marker values', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: {
        slice: 'files',
        action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId: 'live-1', family: 'Y', row: 1, col: 1, view: 'Mag' } },
      },
    });
    const traces0 = traceView(engine.present.files, engine.present.traces).allKnownTraces;
    const s21Trace0 = findNetworkTrace(traces0, 'S', 1, 0);
    const y11Trace0 = findNetworkTrace(traces0, 'Y', 0, 0);
    if (!s21Trace0 || !y11Trace0) throw new Error('expected S21 and Y11 traces');

    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace: s21Trace0, targetFreq: 2e9 } } },
    });
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace: y11Trace0, targetFreq: 2e9 } } },
    });
    expect(engine.present.markers.markers).toHaveLength(2);
    const oldS21Amp = engine.present.markers.markers[0]?.amp;
    const oldY11Amp = engine.present.markers.markers[1]?.amp;

    // Live update arrives
    const sweepNew = sweepNetwork(5);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNew } } },
    });

    const tracesNew = traceView(engine.present.files, engine.present.traces).allKnownTraces;
    const s21TraceNew = tracesNew.find((t) => t.id === s21Trace0.id);
    const y11TraceNew = tracesNew.find((t) => t.id === y11Trace0.id);
    const expectedNewS21Amp = s21TraceNew?.data.find((p) => p.freq === 2e9)?.amp;
    const expectedNewY11Amp = y11TraceNew?.data.find((p) => p.freq === 2e9)?.amp;
    expect(expectedNewS21Amp).toBeDefined();
    expect(expectedNewY11Amp).toBeDefined();
    expect(expectedNewS21Amp).not.toBeCloseTo(oldS21Amp ?? 0, 6);
    expect(expectedNewY11Amp).not.toBeCloseTo(oldY11Amp ?? 0, 6);
    expect(engine.present.markers.markers[0]?.amp).toBeCloseTo(expectedNewS21Amp ?? 0, 10);
    expect(engine.present.markers.markers[1]?.amp).toBeCloseTo(expectedNewY11Amp ?? 0, 10);

    // Undo Y11 marker then S21 marker -> markers gone, new sweep STAYS
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.markers.markers).toHaveLength(0);
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweepNew);

    // Redo both markers -> markers return with values from sweepNew (NOT sweep0)
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    expect(engine.present.markers.markers).toHaveLength(2);
    expect(engine.present.markers.markers[0]?.amp).toBeCloseTo(expectedNewS21Amp ?? 0, 10);
    expect(engine.present.markers.markers[1]?.amp).toBeCloseTo(expectedNewY11Amp ?? 0, 10);
  });

  it('keeps the newest live sweep across undo/redo of a trace-math card and updates math output data', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const traces = traceView(engine.present.files, engine.present.traces).allKnownTraces;
    const s21 = findNetworkTrace(traces, 'S', 1, 0);
    const s11 = findNetworkTrace(traces, 'S', 0, 0);
    if (!s21 || !s11) throw new Error('expected S21 and S11 traces');

    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'trace-math', source: { traceId: s21.id, secondTraceId: s11.id } } } },
    });
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1' } } },
    });
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'analysis', action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { operation: 'subtract' } } } },
    });

    const sweepNew = sweepNetwork(4);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNew } } },
    });

    const currentTraces = traceView(engine.present.files, engine.present.traces).allKnownTraces;
    const s21New = currentTraces.find((t) => t.id === s21.id);
    const s11New = currentTraces.find((t) => t.id === s11.id);
    const mathSubtract = engine.present.traces.derivedTraces[0];
    expect(mathSubtract?.data.map((p) => p.amp)).toEqual(
      s21New?.data.map((p, i) => p.amp - (s11New?.data[i]?.amp ?? 0)),
    );

    // Undo operation change (subtract -> add): new sweep stays, math output matches s21New + s11New
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweepNew);
    const mathAdd = engine.present.traces.derivedTraces[0];
    expect(mathAdd?.data.map((p) => p.amp)).toEqual(
      s21New?.data.map((p, i) => p.amp + (s11New?.data[i]?.amp ?? 0)),
    );

    // Redo operation change (add -> subtract): new sweep stays, math output matches s21New - s11New
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweepNew);
    expect(engine.present.traces.derivedTraces[0]?.data.map((p) => p.amp)).toEqual(
      s21New?.data.map((p, i) => p.amp - (s11New?.data[i]?.amp ?? 0)),
    );
  });

  describe('after the device let go of the file', () => {
    const files = (engine: WorkspaceEngine, action: Extract<Parameters<typeof workspaceEngineReducer>[1], { type: 'change' }>['command']) =>
      workspaceEngineReducer(engine, { type: 'change', command: action });
    const setLive = (engine: WorkspaceEngine, live: boolean) =>
      files(engine, { slice: 'files', action: { type: 'SET_LIVE_FILE', payload: { fileId: 'live-1', live } } });
    const sweep = (engine: WorkspaceEngine, network: TouchstoneNetwork, meta?: Record<string, string>) =>
      files(engine, { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network, ...(meta ? { meta } : {}) } } });
    const mark = (engine: WorkspaceEngine) => {
      const trace = findNetworkTrace(traceView(engine.present.files, engine.present.traces).allKnownTraces, 'S', 1, 0);
      if (!trace) throw new Error('expected S21');
      return files(engine, { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: 2e9 } } });
    };
    const network = (engine: WorkspaceEngine) => engine.present.files.files.find(file => file.id === 'live-1')?.touchstoneNetwork;

    it('keeps the last sweep across undo and redo, also when the change was made before it', () => {
      const last = sweepNetwork(6);
      let engine = mark(openLiveFileInEngine(sweepNetwork(0)));
      engine = setLive(sweep(engine, last, { Format: 'Live device', Sweep: '3' }), false);
      const amp = engine.present.markers.markers[0]?.amp;
      engine = workspaceEngineReducer(engine, { type: 'undo' });
      expect(engine.present.markers.markers).toHaveLength(0);
      expect(network(engine)).toBe(last);
      expect(engine.present.files.files[0]?.meta).toMatchObject({ Sweep: '3' });
      engine = workspaceEngineReducer(engine, { type: 'redo' });
      expect(engine.present.markers.markers[0]?.amp).toBeCloseTo(amp ?? NaN, 10);
      expect(network(engine)).toBe(last);
      expect(engine.present.files.liveFileIds ?? []).toEqual([]);
    });

    it('brings back the last sweep when opening the file is undone and redone, live or not', () => {
      for (const live of [true, false]) {
        const last = sweepNetwork(7);
        let engine = sweep(openLiveFileInEngine(sweepNetwork(0)), last);
        if (!live) engine = setLive(engine, false);
        engine = workspaceEngineReducer(engine, { type: 'undo' });
        expect(network(engine)).toBeUndefined();
        engine = workspaceEngineReducer(engine, { type: 'redo' });
        expect(network(engine)).toBe(last);
      }
    });

    it('keeps the last sweep when a gesture runs across the disconnect', () => {
      const last = sweepNetwork(8);
      let engine = workspaceEngineReducer(openLiveFileInEngine(sweepNetwork(0)), { type: 'begin-gesture' });
      const past = engine.history.past.length;
      engine = setLive(sweep(engine, last), false);
      expect(network(workspaceEngineReducer(engine, { type: 'cancel-gesture' }))).toBe(last);
      engine = workspaceEngineReducer(engine, { type: 'commit-gesture' });
      expect(engine.history.past).toHaveLength(past);
    });

    it('does not carry a reading into another workspace that uses the same file ID', () => {
      const saved = JSON.parse(JSON.stringify(snapshotFromWorkspace(openLiveFileInEngine(sweepNetwork(1)).present))) as unknown;
      const migrated = migrateWorkspaceV5(saved);
      if (!migrated) throw new Error('expected a valid workspace');
      const last = sweepNetwork(9);
      let engine = mark(openLiveFileInEngine(sweepNetwork(0)));
      engine = sweep(engine, last);
      engine = files(engine, { slice: 'load', snapshot: migrated, legacy: false });
      const loaded = network(engine);
      expect(loaded).toEqual(sweepNetwork(1));
      engine = workspaceEngineReducer(engine, { type: 'undo' });
      expect(network(engine)).toBe(last);
      engine = workspaceEngineReducer(engine, { type: 'undo' });
      expect(network(engine)).toBe(last);
      engine = workspaceEngineReducer(engine, { type: 'redo' });
      engine = workspaceEngineReducer(engine, { type: 'redo' });
      expect(network(engine)).toEqual(sweepNetwork(1));
    });

    it('ends the live mark when undo goes back to another workspace', () => {
      const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(openLiveFileInEngine(sweepNetwork(1)).present))));
      if (!saved) throw new Error('expected a valid workspace');
      const before = sweepNetwork(2);
      let engine = sweep(openLiveFileInEngine(sweepNetwork(0)), before);
      engine = setLive(files(engine, { slice: 'load', snapshot: saved, legacy: false }), true);
      engine = sweep(engine, sweepNetwork(3));
      engine = workspaceEngineReducer(engine, { type: 'undo' });
      expect(network(engine)).toBe(before);
      expect(engine.present.files.liveFileIds ?? []).toEqual([]);
    });

    it('forgets readings that no undo step can bring back', () => {
      let engine = sweep(openLiveFileInEngine(sweepNetwork(0)), sweepNetwork(2));
      engine = setLive(engine, false);
      expect(engine.deviceData).toHaveLength(1);
      engine = workspaceEngineReducer(engine, { type: 'undo' });
      engine = files(engine, { slice: 'ui', action: { type: 'SET', payload: { key: 'traceColors', value: { a: '#123456' } } } });
      expect(engine.deviceData).toBeUndefined();
    });
  });

  it('removes the live file and clears its liveFileId when undoing open-data', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNetwork(2) } } },
    });
    expect(engine.present.files.files).toHaveLength(1);
    expect(engine.present.files.liveFileIds).toEqual(['live-1']);

    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.files.files).toHaveLength(0);
    expect(engine.present.files.liveFileIds ?? []).toEqual([]);
  });
});

describe('Gestures and active-gesture undo/redo with live updates (Section 7 #6)', () => {
  it('cancel-gesture keeps the new live sweep while reverting uncommitted user edits', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const s21 = findNetworkTrace(traceView(engine.present.files, engine.present.traces).allKnownTraces, 'S', 1, 0);
    if (!s21) throw new Error('expected S21 trace');

    engine = workspaceEngineReducer(engine, { type: 'begin-gesture' });
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace: s21, targetFreq: 2e9 } } },
    });
    const sweepNew = sweepNetwork(6);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNew } } },
    });

    engine = workspaceEngineReducer(engine, { type: 'cancel-gesture' });
    expect(engine.gesture).toBeNull();
    expect(engine.present.markers.markers).toHaveLength(0);
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweepNew);
  });

  it('commit-gesture with no user change adds 0 undo steps even when a live update arrived during the gesture', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const historyLen = engine.history.past.length;

    engine = workspaceEngineReducer(engine, { type: 'begin-gesture' });
    const sweepNew = sweepNetwork(3);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNew } } },
    });
    engine = workspaceEngineReducer(engine, { type: 'commit-gesture', toastMessage: 'Ignored noop' });

    expect(engine.gesture).toBeNull();
    expect(engine.history.past).toHaveLength(historyLen);
    expect(engine.toastMessage).toBeUndefined();
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweepNew);
  });

  it('preserves the newest live sweep on undo and redo while a gesture is active', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const s21 = findNetworkTrace(traceView(engine.present.files, engine.present.traces).allKnownTraces, 'S', 1, 0);
    if (!s21) throw new Error('expected S21 trace');

    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace: s21, targetFreq: 2e9 } } },
    });

    // Active gesture + live update + undo
    engine = workspaceEngineReducer(engine, { type: 'begin-gesture' });
    const sweep4 = sweepNetwork(4);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweep4 } } },
    });
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.gesture).toBeNull();
    expect(engine.present.markers.markers).toHaveLength(0);
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweep4);

    // Active gesture + live update + redo
    engine = workspaceEngineReducer(engine, { type: 'begin-gesture' });
    const sweep5 = sweepNetwork(5);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweep5 } } },
    });
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    expect(engine.gesture).toBeNull();
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(sweep5);
    const expectedAmp = traceView(engine.present.files, engine.present.traces)
      .allKnownTraces.find((t) => t.id === s21.id)
      ?.data.find((p) => p.freq === 2e9)?.amp;
    expect(engine.present.markers.markers[0]?.amp).toBeCloseTo(expectedAmp ?? 0, 10);
  });
});

describe('Workspace save and load with a live file (Section 7 #7)', () => {
  it('saves a valid v5 snapshot without liveFileIds (even with an impossible-conversion trace) and loads back as an ordinary non-live file', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: {
        slice: 'files',
        action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId: 'live-1', family: 'ABCD', row: 2, col: 1, view: 'Mag' } },
      },
    });
    // Singular live sweep produces a kept 0-point ABCD display trace with an empty derived dataset
    const singular = singularNetwork();
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: singular } } },
    });

    const snapshot = snapshotFromWorkspace(engine.present);
    if (!snapshot) throw new Error('expected valid snapshot');
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('liveFileIds');

    const migrated = migrateWorkspaceV5(JSON.parse(serialized));
    if (!migrated) throw new Error('expected v5 migration to accept saved snapshot');

    // Loading into current live workspace clears liveFileIds
    const directRestored = workspaceFromSnapshot(engine.present, migrated);
    if (!directRestored) throw new Error('expected workspaceFromSnapshot to succeed');
    expect(directRestored.files.liveFileIds).toBeUndefined();

    // Loading via engine load command produces an ordinary non-live file
    const loadedEngine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'load', snapshot: migrated, legacy: false, maxGrid: 4 },
    });
    expect(loadedEngine.present.files.liveFileIds).toBeUndefined();
    expect(loadedEngine.present.files.files).toHaveLength(1);
    expect(loadedEngine.present.files.files[0]?.touchstoneNetwork).toEqual(singular);

    // Loaded file is ordinary: UPDATE_LIVE_NETWORK is ignored
    const afterLiveAttempt = workspaceEngineReducer(loadedEngine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: sweepNetwork(1) } } },
    });
    expect(afterLiveAttempt.present).toBe(loadedEngine.present);
  });
});

describe('Live metadata stays with its network', () => {
  const metaFor = (network: TouchstoneNetwork, extra: Record<string, string | number>) => metadataFromReading({
    name: 'Live DUT',
    ports: network.portCount,
    z0: network.referenceOhms[0] ?? 50,
    freqHz: network.samples.map((s) => s.freq),
    s: { S11: { re: [], im: [] }, S21: { re: [], im: [] }, S12: { re: [], im: [] }, S22: { re: [], im: [] } },
    meta: extra,
  });
  const at75 = (network: TouchstoneNetwork): TouchstoneNetwork => ({ ...network, referenceOhms: [75, 75] });

  it('replaces metadata with the network in one live step, without undo entries, and leaves it alone when no metadata is sent', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const history = engine.history.past.length;
    const network = at75(sweepNetwork(1));
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network, meta: metaFor(network, { Temperature: 29 }) } } },
    });
    const file = engine.present.files.files[0];
    expect(file?.touchstoneNetwork).toBe(network);
    expect(file?.meta).toMatchObject({ Reference: '75', Temperature: '29' });
    expect(engine.history.past).toHaveLength(history);

    const plain = sweepNetwork(2);
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: plain } } },
    });
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(plain);
    expect(engine.present.files.files[0]?.meta).toBe(file?.meta);
  });

  it('ignores metadata together with a network whose port count does not fit the live file', () => {
    const engine = openLiveFileInEngine(sweepNetwork(0));
    const onePort = make1PortNetwork([1e9, 2e9, 3e9]);
    const next = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network: onePort, meta: { Reference: '1' } } } },
    });
    expect(next.present).toBe(engine.present);
  });

  it('keeps the newest network and metadata together across undo and redo', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const s21 = findNetworkTrace(traceView(engine.present.files, engine.present.traces).allKnownTraces, 'S', 1, 0);
    if (!s21) throw new Error('expected S21');
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace: s21, targetFreq: 2e9 } } },
    });
    const network = at75(sweepNetwork(3));
    const meta = metaFor(network, { Temperature: 31 });
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network, meta } } },
    });
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.markers.markers).toHaveLength(0);
    expect(engine.present.files.files[0]?.touchstoneNetwork).toBe(network);
    expect(engine.present.files.files[0]?.meta).toBe(meta);
    engine = workspaceEngineReducer(engine, { type: 'redo' });
    expect(engine.present.markers.markers).toHaveLength(1);
    expect(engine.present.files.files[0]?.meta).toBe(meta);
  });

  it('saves the latest live metadata in the workspace and loads it back', () => {
    let engine = openLiveFileInEngine(sweepNetwork(0));
    const network = at75(sweepNetwork(4));
    engine = workspaceEngineReducer(engine, {
      type: 'change',
      command: { slice: 'files', action: { type: 'UPDATE_LIVE_NETWORK', payload: { fileId: 'live-1', network, meta: metaFor(network, { Temperature: 33 }) } } },
    });
    const snapshot = snapshotFromWorkspace(engine.present);
    if (!snapshot) throw new Error('expected snapshot');
    const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshot)));
    if (!migrated) throw new Error('expected migration');
    const loaded = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'load', snapshot: migrated, legacy: false, maxGrid: 4 } });
    const file = loaded.present.files.files[0];
    expect(file?.meta).toMatchObject({ Reference: '75', Temperature: '33' });
    expect(file?.touchstoneNetwork?.referenceOhms).toEqual([75, 75]);
  });
});
