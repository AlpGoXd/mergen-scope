import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadPluginSource } from '../../plugin-sdk/test-kit.mjs';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import { defaultFormValues } from '../../src/domain/plugin-form';
import { pluginTracesToFile } from '../../src/domain/plugin-conversion';
import { createDerivedTrace } from '../../src/domain/trace-model';
import { applyWorkspacePreset, presetCandidates } from '../../src/domain/workspace/workspace-preset';
import { initialWorkspaceEngine, snapshotFromWorkspace, traceView, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import { fullWorkspaceState } from '../../src/stores/workspace/workspace-mode';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import type { PluginManifest, PresetDefinition } from '../../src/types/plugin';

const source = readFileSync(new URL('../fixtures/plugins/antenna-check.plugin.js', import.meta.url), 'utf8');
const loadExample = () => loadPluginSource(source) as PluginManifest;
const sweep = '# MHz S RI R 50\n27 0.5 0\n28 0.1 0\n29 0.3 0\n';

function examplePreset() {
  const preset = loadExample().contributes.presets?.[0];
  if (!preset) throw new Error('Expected the example preset.');
  return preset;
}

function addSweep(engine: ReturnType<typeof initialWorkspaceEngine>, id: string) {
  return workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'files', action: {
      type: 'ADD_PARSED_FILE', payload: { id, fileName: `${id}.s1p`, parsed: parseTouchstoneFile(sweep, `${id}.s1p`), text: sweep },
    } },
  });
}

const apply = (preset: PresetDefinition, bindings: Readonly<Record<string, string>> = {}) => ({
  preset, bindings, values: defaultFormValues(preset.inputs ?? {}), key: 'test', maxGrid: 4 as const,
});

describe('preset and mode manifests', () => {
  it('accepts the example through the test kit and validates the stored manifest again', () => {
    const manifest = loadExample();
    expect(manifest.contributes.modes?.[0]?.preset).toBe('antenna-check');
    expect(validatePluginManifest(manifest)).toEqual({ ok: true, manifest });
  });

  it('rejects unsupported fields, conditions, pane cells and ambiguous labels', () => {
    const manifest = loadExample();
    const preset = examplePreset();
    const pane = preset.layout.panes[0];
    const marker = preset.markers?.[0];
    for (const bad of [
      { ...preset, callback: () => 0 },
      { ...preset, inputs: { x: { kind: 'action', title: 'Run' } } },
      { ...preset, layout: { ...preset.layout, panes: [pane, pane] } },
      { ...preset, layout: { ...preset.layout, panes: [{ ...pane, cell: [2, 0] }] } },
      ...[[0, 1], [1, 3], [1.5, 1], [1], '2,2'].map(span =>
        ({ ...preset, layout: { ...preset.layout, panes: [{ ...pane, span }] } })),
      { ...preset, layout: { ...preset.layout, panes: [{ ...pane, span: [2, 1] }, preset.layout.panes[2]] } },
      { ...preset, layout: { ...preset.layout, panes: [{ ...pane, view: 'custom' }] } },
      { ...preset, markers: [marker, marker] },
      { ...preset, markers: [{ ...marker, at: { input: 'missing' } }] },
    ]) {
      expect(validatePluginManifest({ ...manifest, contributes: { presets: [bad] } })).toMatchObject({
        ok: false, reason: expect.stringContaining('Preset "antenna-check"'),
      });
    }
  });

  it('rejects unsafe mode toolbar values and unresolved preset and readout references', () => {
    const manifest = loadExample();
    const mode = manifest.contributes.modes?.[0];
    for (const bad of [
      { ...mode, preset: 'another-plugin/antenna-check' },
      { ...mode, show: { ...mode?.show, toolbar: ['script'] } },
      { ...mode, guide: { ...mode?.guide, readouts: ['Unknown'] } },
    ]) {
      expect(validatePluginManifest({ ...manifest, contributes: { ...manifest.contributes, modes: [bad] } })).toMatchObject({
        ok: false, reason: expect.stringContaining('Mode "antenna-simple"'),
      });
    }
  });
});

describe('applying a workspace preset', () => {
  it('warns about unavailable traces and still lays out the panes', () => {
    const engine = initialWorkspaceEngine();
    const result = applyWorkspacePreset(engine.present, apply(examplePreset()));
    expect(result.warnings).toEqual(['Missing trace s11.']);
    expect(result.state.panes.panes.map(pane => pane.renderMode)).toEqual(['cartesian', 'smith', 'cartesian']);
    expect(result.state.layout.grid.merges).toEqual([{ r0: 1, r1: 1, c0: 0, c1: 1 }]);
    expect(result.state.markers.markers).toEqual([]);
  });

  it('adds panes and measured markers as one undo step while keeping both original files', () => {
    const preset = examplePreset();
    const engine = addSweep(addSweep(initialWorkspaceEngine(), 'sweep-a'), 'sweep-b');
    expect(presetCandidates(engine.present, preset).s11).toHaveLength(2);
    const application = apply(preset, { s11: 'sweep-b' });
    const next = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'plugin-preset', application } });
    expect(next.history.past).toHaveLength(engine.history.past.length + 1);
    expect(next.present.files.files.map(file => file.id)).toEqual(['sweep-a', 'sweep-b']);
    expect(next.present.markers.markers).toMatchObject([
      { label: 'Best match', freq: 28e6, amp: 1.2222222222222223, interpolated: false },
      { label: 'Planned', freq: 28e6, interpolated: false },
    ]);
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.files.files).toEqual(engine.present.files.files);
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.panes.panes).toEqual(engine.present.panes.panes);
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.markers.markers).toEqual([]);

    const edited = applyWorkspacePreset(next.present, { ...application, values: { planned: 28.8e6 }, updateInputs: true });
    expect(edited.state.markers.markers).toMatchObject([{ freq: 28e6 }, { freq: 29e6, interpolated: false }]);
    const retried = applyWorkspacePreset(next.present, application);
    expect(retried.state.layout.paneOrder).toEqual(next.present.layout.paneOrder);
    expect(retried.state.markers.markers).toHaveLength(2);
  });
});

describe('mode screens', () => {
  const application = apply(examplePreset());
  const enter = (engine: ReturnType<typeof initialWorkspaceEngine>) =>
    workspaceEngineReducer(engine, { type: 'enter-mode', application });
  const leave = (engine: ReturnType<typeof initialWorkspaceEngine>) =>
    workspaceEngineReducer(engine, { type: 'leave-mode' });
  const marker = (engine: ReturnType<typeof initialWorkspaceEngine>) => {
    const { files, traces, markers } = engine.present;
    return traceView(files, traces).allKnownTraces.find(trace => trace.name === markers.markers[0]?.trace);
  };

  it('restores grid, links, zooms, active pane and memberships across repeated mode visits', () => {
    let engine = addSweep(initialWorkspaceEngine(), 'original');
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'plugin-preset', application } });
    const pane = engine.present.panes.panes[2];
    const peer = engine.present.panes.panes[0];
    if (!pane || !peer) throw new Error('Expected two cartesian panes.');
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'panes', action: {
      type: 'SET_ACTIVE_PANE', payload: pane.id,
    } } });
    engine = { ...engine, present: {
      ...engine.present,
      layout: { ...engine.present.layout, grid: { ...engine.present.layout.grid, rowWeights: [0.7, 0.3] } },
      panes: { ...engine.present.panes, panes: engine.present.panes.panes.map(item =>
        item === pane || item === peer ? { ...item, xLinkGroup: 'group' } : item),
        paneXZooms: { [pane.id]: { left: 27e6, right: 28e6 }, [peer.id]: { left: 27e6, right: 28e6 } },
        paneYZooms: { [pane.id]: { min: -40, max: 0 } },
      },
    } };
    const full = engine.present;
    const modeApp = { ...application, key: 'mode/test' };
    for (let index = 0; index < 2; index++) {
      engine = workspaceEngineReducer(engine, { type: 'enter-mode', application: modeApp });
      expect(engine.present.panes.panes).toHaveLength(3);
      expect(engine.present.panes.activePaneId).not.toBe(full.panes.activePaneId);
      engine = addSweep(engine, `new-${index}`);
      engine = leave(engine);
      expect(engine.present.layout).toBe(full.layout);
      expect(engine.present.panes).toEqual(full.panes);
      expect(engine.present.markers.markers).toEqual(full.markers.markers);
      expect(engine.present.files.files.map(file => file.id)).toEqual(['original', ...Array.from({ length: index + 1 }, (_, i) => `new-${i}`)]);
    }
    expect(new Set(traceView(engine.present.files, engine.present.traces).allKnownTraces.map(trace => trace.id)).size)
      .toBe(traceView(engine.present.files, engine.present.traces).allKnownTraces.length);
    const undone = workspaceEngineReducer(engine, { type: 'undo' });
    expect(undone.present.layout).toEqual(full.layout);
    expect(undone.present.files.files).toHaveLength(2);
    expect(workspaceEngineReducer(undone, { type: 'redo' }).present.files.files).toHaveLength(3);
  });

  it('fills on data changes and updates inputs and bindings without recording history', () => {
    let engine = enter(initialWorkspaceEngine());
    expect(engine.present.markers.markers).toHaveLength(0);
    engine = addSweep(engine, 'first');
    engine = addSweep(engine, 'second');
    expect(marker(engine)?.file).toBe('second.s1p');
    expect(Object.values(engine.present.panes.tracePaneMap).filter(ids => ids.length).flat()).toHaveLength(3);
    const undo = workspaceEngineReducer(engine, { type: 'undo' });
    expect(undo.present.panes.panes).toHaveLength(3);
    expect(marker(undo)?.file).toBe('first.s1p');
    engine = workspaceEngineReducer(undo, { type: 'redo' });
    expect(marker(engine)?.file).toBe('second.s1p');
    const history = engine.history;
    engine = workspaceEngineReducer(engine, { type: 'update-mode', application: { ...application, bindings: { s11: 'first' } } });
    expect(marker(engine)?.file).toBe('first.s1p');
    engine = workspaceEngineReducer(engine, { type: 'update-mode', application: {
      ...application, bindings: { s11: 'first' }, values: { planned: 29e6 }, updateInputs: true,
    } });
    expect(engine.present.markers.markers[1]?.freq).toBe(29e6);
    expect(engine.history).toBe(history);
  });

  it('fills and refreshes an incoming live device network without an extra history entry', () => {
    const parsed = parseTouchstoneFile(sweep, 'live.s1p');
    const newer = parseTouchstoneFile(sweep.replace('28 0.1', '28 0.8'), 'live.s1p').touchstoneNetwork;
    if (!newer) throw new Error('Expected a network.');
    let engine = workspaceEngineReducer(enter(initialWorkspaceEngine()), { type: 'change', command: {
      slice: 'open-data', source: 'device', maxGrid: 4, inputs: [{ id: 'live', name: 'live.s1p', text: '', parsed }],
    } });
    const fileId = String(engine.present.files.files[0]?.id);
    expect(engine.present.markers.markers[0]?.freq).toBe(28e6);
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', action: {
      type: 'SET_LIVE_FILE', payload: { fileId, live: true },
    } } });
    const history = engine.history;
    engine = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'files', action: {
      type: 'UPDATE_LIVE_NETWORK', payload: { fileId, network: newer, meta: {} },
    } } });
    expect(engine.present.markers.markers[0]?.freq).toBe(29e6);
    expect(engine.history).toBe(history);
    expect(leave(engine).present.files.liveFileIds).toContain(fileId);
  });

  it('prefers a new device trace over an older matching derived trace', () => {
    const preset: PresetDefinition = {
      id: 'spectrum', name: 'Spectrum', description: 'Show the newest spectrum.',
      requires: { input: { kind: 'spectrum' } },
      layout: { grid: { rows: 1, cols: 1 }, panes: [{ type: 'chart', cell: [0, 0], traces: ['input'] }] },
      markers: [{ trace: 'input', label: 'Peak', at: 'max' }],
    };
    const derived = createDerivedTrace(null, 'derived', { analysisFrozen: true }, [{ freq: 1e6, amp: 1 }]);
    let engine = workspaceEngineReducer(initialWorkspaceEngine(), { type: 'change', command: {
      slice: 'traces', action: { type: 'ADD_DERIVED', payload: derived },
    } });
    engine = workspaceEngineReducer(engine, { type: 'enter-mode', application: apply(preset) });
    expect(marker(engine)?.id).toBe(derived.id);
    const parsed = pluginTracesToFile({ kind: 'traces', name: 'Spectrum',
      traces: [{ id: 'sweep', name: 'Sweep', domain: 'frequency', x: [1e6, 2e6], y: [2, 3], yUnit: 'dBm' }],
    }, 'device');
    engine = workspaceEngineReducer(engine, { type: 'change', command: {
      slice: 'open-data', source: 'device', maxGrid: 4, inputs: [{ id: 'device', name: 'Device', text: '', parsed }],
    } });
    expect(marker(engine)?.kind).toBe('raw');
    expect(marker(workspaceEngineReducer(engine, { type: 'undo' }))?.id).toBe(derived.id);
  });

  it('saves the full layout and opens a replacement workspace behind the mode', () => {
    const mode = addSweep(enter(initialWorkspaceEngine()), 'opened-in-mode');
    const loaded = addSweep(initialWorkspaceEngine(), 'replacement').present;
    const snapshot = snapshotFromWorkspace(loaded);
    if (!snapshot || !mode.mode) throw new Error('Expected a workspace and an active mode.');
    const portable = fullWorkspaceState(mode.present, mode.mode.full, application);
    expect(portable.layout.grid.rows).toBe(1);
    expect(portable.files.files).toHaveLength(1);
    expect(portable.markers.markers).toHaveLength(0);
    const next = workspaceEngineReducer(mode, { type: 'change', command: { slice: 'load', snapshot, legacy: false } });
    expect(next.present.panes.panes).toHaveLength(3);
    expect(marker(next)?.file).toBe('replacement.s1p');
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.files.files).toEqual(next.present.files.files);
    expect(leave(next).present.layout.grid).toEqual(loaded.layout.grid);
    expect(leave(next).present.files.files.map(file => file.fileName)).toEqual(['replacement.s1p']);
    const restored = workspaceEngineReducer(leave(next), { type: 'undo' });
    expect(restored.present.files.files.map(file => file.fileName)).toEqual(['opened-in-mode.s1p']);
  });
});

describe('preset on a just-opened file', () => {
  it('takes over the only pane instead of adding the grid beside it, and returns the trace for each card', () => {
    const preset: PresetDefinition = {
      id: 'one', name: 'One', description: 'One pane', requires: { s11: { kind: 'network', parameter: 'S11' } },
      layout: { grid: { rows: 2, cols: 1 }, panes: [{ cell: [0, 0], type: 'chart', traces: ['s11'] }] },
    };
    const loaded = addSweep(initialWorkspaceEngine(), 'ant').present;
    const trace = traceView(loaded.files, loaded.traces).allTraces[0];
    const pane = loaded.panes.panes[0];
    if (!trace || !pane) throw new Error('Expected a trace and a pane.');
    // A pane that received a trace is marked typed, as after a real open.
    const opened = { ...loaded, panes: { ...loaded.panes, panes: [{ ...pane, typed: true }], tracePaneMap: { [trace.name]: [pane.id] } } };
    expect(Object.values(opened.panes.tracePaneMap).flat()).toHaveLength(1);
    const result = applyWorkspacePreset(opened, {
      ...apply(preset), cards: [{ slot: 's11', toolId: 'p/a', title: 'A', pluginName: 'P', params: {} }],
    });
    expect(result.state.layout.grid).toMatchObject({ rows: 2, cols: 1 });
    expect(result.cardTraces?.s11).toBeDefined();
  });
});

describe('mode cards', () => {
  it('adds one card for the mode screen, follows the newest source and drops it on leaving', () => {
    const application = {
      ...apply(examplePreset()), cards: [{ slot: 's11', toolId: 'p/a', title: 'A', pluginName: 'P', params: {} }],
    };
    let engine = workspaceEngineReducer(addSweep(initialWorkspaceEngine(), 'first'), { type: 'enter-mode', application });
    const first = engine.present.analysis.analyses;
    expect(first).toMatchObject([{ toolId: 'p/a', modeCard: true }]);
    engine = addSweep(engine, 'second');
    expect(engine.present.analysis.analyses).toHaveLength(1);
    expect(engine.present.analysis.analyses[0]?.source.traceId).not.toBe(first[0]?.source.traceId);
    engine = workspaceEngineReducer(engine, { type: 'leave-mode' });
    expect(engine.present.analysis.analyses).toEqual([]);
  });
});
