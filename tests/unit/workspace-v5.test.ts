import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { initialWorkspaceState, workspaceReducer, snapshotFromWorkspace, workspaceFromSnapshot, traceView } from '../../src/stores/aggregate-workspace-store';
import { parseTabularFile } from '../../src/domain/parsers/tabular';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import { defaultBinaryConfig, parseBinaryWithConfig } from '../../src/domain/parsers/raw-binary';
import { isEnvelopeTrace } from '../../src/domain/trace-model';
import { migrateWorkspaceV5 } from '../../src/domain/workspace-migrate-v5';
import { parseForImport } from '../../src/domain/parsers/parse-file';
import type { WizardConfig } from '../../src/types/file';
import type { PaneGrid } from '../../src/types/pane-grid';
import type { WorkspaceSnapshotV5 } from '../../src/types/workspace-v5';
import { makeTestTrace } from './helpers';
import { DEFAULT_CHART_AXES, DEFAULT_EYE_SETTINGS } from '../../src/types/pane';
import { EYE_SHADINGS } from '../../src/domain/analysis/eye/colour-maps';
import { defaultMaskTemplate } from '../../src/domain/analysis/eye/mask-templates';
import { resolveEyeMask } from '../../src/domain/analysis/eye/masks';
import type { DataPoint } from '../../src/types/trace';
import { eyeSignal } from './eye-signal';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import type { WorkspaceAction } from '../../src/stores/aggregate-workspace-store';

describe('plugin analysis workspace cards', () => {
  const result = {
    values: [{ label: 'Peak', value: 7, unit: 'dB' }],
    checks: [{ label: 'Within limit', status: 'pass' as const }],
    traces: [{ id: 'curve', name: 'Independent curve', domain: 'frequency' as const, yUnit: 'dBm',
      x: new Float64Array([1, 2]), y: new Float64Array([4, 5]) }],
  };
  const addPluginCard: WorkspaceAction = { slice: 'analysis', action: {
    type: 'ADD_PLUGIN_ANALYSIS', payload: {
      toolId: 'lab/peak', plugin: { name: 'Lab tools', title: 'Bench peak', result },
      source: { traceId: 'missing-source', secondTraceId: 'missing-reference' },
      params: { gain: 7, label: 'Bench', checked: true },
    },
  } };

  it('round-trips card order, metadata and the result independently of missing sources and plugins', () => {
    let state = workspaceReducer(initialWorkspaceState(), addPluginCard);
    state = workspaceReducer(state, { slice: 'analysis', action: {
      type: 'ADD_ANALYSIS', payload: { toolId: 'peak-table', source: { traceId: null } },
    } });
    state = workspaceReducer(state, { slice: 'analysis', action: { type: 'MOVE_ANALYSIS', payload: { id: 'analysis-1', index: 1 } } });
    state = workspaceReducer(state, { slice: 'analysis', action: { type: 'RENAME_PLUGIN_ANALYSIS', payload: { id: 'analysis-1', name: 'Lab reference' } } });
    state = workspaceReducer(state, { slice: 'analysis', action: { type: 'SET_ANALYSIS_COLLAPSED', payload: { id: 'analysis-1', collapsed: true } } });
    state = workspaceReducer(state, { slice: 'analysis', action: { type: 'SET_ANALYSIS_OVERLAY', payload: { id: 'analysis-1', overlay: false } } });
    const saved = snapshotFromWorkspace(state);
    expect(saved?.analyses?.map(card => card.toolId)).toEqual(['peak-table']);
    expect(saved?.pluginAnalyses?.[0]).toMatchObject({ position: 1, analysisId: 'lab/peak', result: { traces: [{ x: [1, 2] }] } });
    const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
    const restored = migrated && workspaceFromSnapshot(initialWorkspaceState(), migrated);
    expect(restored?.analysis.analyses).toEqual(state.analysis.analyses);
    expect(restored && snapshotFromWorkspace(restored)?.pluginAnalyses).toEqual(saved?.pluginAnalyses);
  });

  it('drops malformed plugin cards individually and omits the optional field in older workspaces', () => {
    const old = snapshotFromWorkspace(initialWorkspaceState());
    expect(JSON.stringify(old)).not.toContain('pluginAnalyses');
    expect(migrateWorkspaceV5(old)?.pluginAnalyses).toBeUndefined();
    const saved = snapshotFromWorkspace(workspaceReducer(initialWorkspaceState(), addPluginCard));
    const good = saved?.pluginAnalyses?.[0];
    if (!saved || !good) throw new Error('Missing saved plugin card');
    const broken = [
      { ...good, id: 'analysis-2', position: 1, result: { checks: [{ label: 'Overlong'.repeat(40), status: 'pass' }] } },
      { ...good, id: 'analysis-3', position: 2, params: { gain: ['invalid'] } },
      { ...good, id: 'analysis-4', position: 3, analysisId: 'not-namespaced' },
      { ...good, id: 'analysis-5', position: 4, result: { traces: [{ ...good.result?.traces?.[0], y: [9] }] } },
    ];
    expect(migrateWorkspaceV5({ ...saved, pluginAnalyses: [good, ...broken] })?.pluginAnalyses).toEqual([good]);
    expect(migrateWorkspaceV5({ ...saved, pluginAnalyses: { invalid: true } })?.pluginAnalyses).toBeUndefined();
    expect(migrateWorkspaceV5({ ...saved, analyses: [{ id: 'analysis-1', toolId: 'lab/peak' }] })).toBeNull();
  });

  it('excludes oversized curves from saved results and keeps compact values', () => {
    let state = workspaceReducer(initialWorkspaceState(), addPluginCard);
    const x = Float64Array.from({ length: 20_000 }, (_, index) => index);
    const traces = [{ id: 'big', name: 'Big', domain: 'frequency' as const, yUnit: 'dB', x, y: x }];
    state = workspaceReducer(state, { slice: 'analysis', action: {
      type: 'SET_PLUGIN_ANALYSIS_RUN', payload: { id: 'analysis-1', status: {}, result: { ...result, traces } },
    } });
    expect(snapshotFromWorkspace(state)?.pluginAnalyses?.[0]?.result).toEqual({ values: result.values, checks: result.checks });
    expect(state.analysis.analyses[0]?.plugin?.result?.traces).toEqual(traces);
  });

  it('captures ordinary independent data in a single undo step and restores removed cards', () => {
    let engine = initialWorkspaceEngine();
    const change = (command: WorkspaceAction) => { engine = workspaceEngineReducer(engine, { type: 'change', command }); };
    change(addPluginCard);
    change({ slice: 'analysis', action: { type: 'ADD_PLUGIN_ANALYSIS_TRACES', payload: { id: 'analysis-1' } } });
    expect(engine.history.past).toHaveLength(2);
    expect(engine.present.files.files).toHaveLength(1);
    const traces = traceView(engine.present.files, engine.present.traces).allKnownTraces;
    expect(traces[0]).toMatchObject({ dn: 'Independent curve', kind: 'raw', data: [{ freq: 1, amp: 4 }, { freq: 2, amp: 5 }] });
    expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(engine.present))))?.files).toHaveLength(1);
    change({ slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: 'analysis-1' } } });
    expect(engine.present.files.files).toHaveLength(1);
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.analysis.analyses[0]?.plugin?.result).toEqual(result);
    engine = workspaceEngineReducer(engine, { type: 'undo' });
    expect(engine.present.files.files).toHaveLength(0);
    expect(engine.present.analysis.analyses).toHaveLength(1);
  });
});

function savedEyeWorkspace(shading = 'grey', data?: readonly DataPoint[]): WorkspaceSnapshotV5 {
  const trace = makeTestTrace({ id: 'scope', name: 'scope', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' }, ...(data ? { data } : {}) });
  const imported = workspaceReducer(initialWorkspaceState(), { slice: 'files', action: {
    type: 'ADD_PARSED_FILE', payload: { id: 'scope-file', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] } },
  } });
  const withEye = workspaceReducer(imported, { slice: 'analysis', action: {
    type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: trace.id }, params: { shading } },
  } });
  const configured = workspaceReducer(withEye, { slice: 'panes', action: {
    type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-2', patch: {
      eye: { ...DEFAULT_EYE_SETTINGS, density: 'linear', xAxis: 'time', yRange: { min: -1, max: 2 } },
    } },
  } });
  const snapshot = snapshotFromWorkspace(configured);
  if (!snapshot) throw new Error('Missing Eye workspace snapshot');
  return snapshot;
}

describe('Eye workspace ownership', () => {
  it.each([0, 12.5])('preserves the PLL in older v5 cards with %s MHz saved', pllBandwidthMHz => {
    const snapshot = savedEyeWorkspace();
    const old = {
      ...snapshot,
      analyses: snapshot.analyses?.map(({ params: { pllPreset: _preset, pllOrder: _order, pllDamping: _damping, ...params }, ...card }) =>
        ({ ...card, params: { ...params, pllBandwidthMHz } })),
    };
    const migrated = migrateWorkspaceV5(old);
    expect(migrated?.analyses?.[0]?.params).toMatchObject({
      pllPreset: pllBandwidthMHz ? 'custom' : 'default', pllOrder: 'second',
      pllDamping: pllBandwidthMHz ? Math.SQRT1_2 : 0.707, pllBandwidthMHz,
    });
    expect(migrateWorkspaceV5(migrated)).toEqual(migrated);
  });

  it.each(['usb-gen2', 'custom'])('round-trips the %s PLL and its saved Custom controls', pllPreset => {
    const snapshot = savedEyeWorkspace();
    const pll = { pllPreset, pllOrder: 'first', pllBandwidthMHz: 18, pllDamping: 1.2 };
    const saved = {
      ...snapshot, analyses: snapshot.analyses?.map(card => ({ ...card, params: { ...card.params, ...pll } })),
    };
    const migrated = migrateWorkspaceV5(saved);
    const restored = migrated && workspaceFromSnapshot(initialWorkspaceState(), migrated);
    expect(restored?.analysis.analyses[0]?.params).toMatchObject(pll);
  });

  it('migrates older Eye cards and round-trips named live traces and the ps display setting', () => {
    const signal = eyeSignal({ symbols: 256, samplesPerUI: 16 });
    const snapshot = savedEyeWorkspace('grey', Array.from(signal.time, (freq, i) => ({ freq, amp: signal.value[i] ?? NaN })));
    const old = migrateWorkspaceV5({
      ...snapshot, analyses: snapshot.analyses?.map(({ outputTraceIds: _ids, ...card }) => card),
    });
    expect(old?.analyses?.[0]?.outputTraceIds).toEqual({});
    let state = old && workspaceFromSnapshot(initialWorkspaceState(), old);
    if (!state) throw new Error('Missing workspace');
    const source = traceView(state.files, state.traces).allKnownTraces.find(trace => trace.id === 'scope');
    if (!source) throw new Error('Missing source');
    state = workspaceReducer(state, { slice: 'panes', action: {
      type: 'ADD_MEMBERSHIP', payload: { trace: source, allTraces: [source], targetPaneId: 'pane-1' },
    } });
    state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_ACTIVE_PANE', payload: 'pane-2' } });
    for (const key of ['level-histogram', 'jitter-histogram', 'pulse-response', 'tie', 'jitter-spectrum']) {
      state = workspaceReducer(state, { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1', key } } });
    }
    const pulse = state.traces.derivedTraces[2];
    const paneId = pulse && state.panes.tracePaneMap[pulse.name]?.[0];
    if (!pulse || !paneId || !pulse.data.length) throw new Error('Missing pulse response');
    state = workspaceReducer(state, { slice: 'panes', action: {
      type: 'SET_PANE_SETTINGS', payload: { paneId, patch: { axes: { ...DEFAULT_CHART_AXES, uiDisplay: 'ps' } } },
    } });
    const saved = snapshotFromWorkspace(state);
    if (!saved) throw new Error('Missing saved workspace');
    const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify({ kind: 'mergen-scope-workspace', version: 5, snapshot: saved })));
    const restored = migrated && workspaceFromSnapshot(initialWorkspaceState(), migrated);
    expect(restored?.analysis.analyses[0]?.outputTraceIds).toEqual(state.analysis.analyses[0]?.outputTraceIds);
    expect(restored?.traces.derivedTraces).toEqual(state.traces.derivedTraces);
    expect(restored?.panes.panes.find(pane => pane.id === paneId)?.settings.axes?.uiDisplay).toBe('ps');
    expect(restored?.traces.derivedTraces[2]).toMatchObject({
      units: { x: 'UI', y: 'V' }, parameters: { bitLengthS: expect.any(Number), pulseCursors: expect.any(Array) },
    });
    const tie = restored?.traces.derivedTraces[3];
    const tiePaneId = tie && restored?.panes.tracePaneMap[tie.name]?.[0];
    const group = restored?.panes.panes.find(pane => pane.id === 'pane-1')?.xLinkGroup;
    expect(group).toBeTruthy();
    expect(restored?.panes.panes.find(pane => pane.id === tiePaneId)?.xLinkGroup).toBe(group);
    expect(tie?.units).toEqual({ x: 's', y: 's' });
    expect(restored?.traces.derivedTraces[4]?.units).toEqual({ x: 'Hz', y: 's' });
    expect(migrateWorkspaceV5({
      ...saved, analyses: saved.analyses?.map(card => ({ ...card, outputTraceIds: { 'pulse-response': 'missing' } })),
    })).toBeNull();
    expect(migrateWorkspaceV5({
      ...saved, analyses: saved.analyses?.map(card => ({ ...card, outputTraceIds: { unknown: pulse.id } })),
    })).toBeNull();
  });

  it('round trips a renamed Eye card and accepts older cards without a name', () => {
    const snapshot = savedEyeWorkspace();
    const state = workspaceFromSnapshot(initialWorkspaceState(), snapshot);
    if (!state) throw new Error('Missing workspace');
    expect(state.analysis.analyses[0]?.name).toBeUndefined();
    const renamed = workspaceReducer(state, { slice: 'analysis', action: {
      type: 'SET_EYE_CARD_NAME', payload: { id: 'analysis-1', name: 'Reference capture' },
    } });
    const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(renamed))));
    if (!saved) throw new Error('Missing saved workspace');
    expect(workspaceFromSnapshot(initialWorkspaceState(), saved)?.analysis.analyses[0]?.name).toBe('Reference capture');
    expect(migrateWorkspaceV5({ ...saved, analyses: saved.analyses?.map(card => ({ ...card, name: 42 })) })).toBeNull();
  });

  it.each(EYE_SHADINGS)('round trips $label with the Eye pane display settings', ({ value: shading }) => {
    const snapshot = savedEyeWorkspace(shading);
    const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify({ kind: 'mergen-scope-workspace', version: 5, snapshot })));
    if (!migrated) throw new Error('Missing migrated workspace');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    expect(restored?.analysis.analyses[0]).toMatchObject({ toolId: 'eye-diagram', ownedPaneId: 'pane-2', params: { shading } });
    expect(restored?.panes.panes[1]).toMatchObject({
      renderMode: 'eye', xLinkGroup: null,
      settings: { eye: { ...DEFAULT_EYE_SETTINGS, density: 'linear', xAxis: 'time', yRange: { min: -1, max: 2 } } },
    });
    expect(Object.values(restored?.panes.tracePaneMap ?? {}).flat()).not.toContain('pane-2');
  });

  it('restores the Eye pane zoom and overlay state using the existing workspace fields', () => {
    const snapshot = savedEyeWorkspace();
    const yZoom = { min: -0.25, max: 0.5 };
    const xZoom = { left: -0.2, right: 0.8 };
    const overlays = { ...DEFAULT_EYE_SETTINGS.overlays, crossings: false };
    const saved = migrateWorkspaceV5({
      ...snapshot,
      xZoomState: { ...snapshot.xZoomState, paneXZooms: { 'pane-2': xZoom } },
      yZoomState: { paneYZooms: { 'pane-2': yZoom } },
      panes: snapshot.panes.map(pane => pane.settings.eye
        ? { ...pane, settings: { ...pane.settings, eye: { ...pane.settings.eye, overlays } } } : pane),
    });
    if (!saved) throw new Error('Missing migrated workspace');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), saved);
    expect(restored?.panes.paneXZooms['pane-2']).toEqual(xZoom);
    expect(restored?.panes.paneYZooms['pane-2']).toEqual(yZoom);
    expect(restored?.panes.panes[1]?.settings.eye?.overlays).toEqual(overlays);
  });

  it('clamps an older odd-UI zoom to the new fold window without dropping its span', () => {
    const snapshot = savedEyeWorkspace();
    const legacy = {
      ...snapshot,
      analyses: snapshot.analyses?.map(card => ({ ...card, params: { ...card.params, uiShown: 3 } })),
      xZoomState: { ...snapshot.xZoomState, paneXZooms: {
        'pane-1': { left: -0.5, right: -0.25 }, 'pane-2': { left: -0.5, right: -0.25 },
      } },
    };
    const migrated = migrateWorkspaceV5(legacy);
    if (!migrated) throw new Error('Missing migrated workspace');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    if (!restored) throw new Error('Missing restored workspace');
    expect(restored.panes.paneXZooms).toEqual({
      'pane-1': { left: -0.5, right: -0.25 }, 'pane-2': { left: 0, right: 0.25 },
    });
    expect(snapshotFromWorkspace(restored)?.xZoomState.paneXZooms['pane-2']).toEqual({ left: 0, right: 0.25 });
  });

  it('turns an orphan Eye into an empty Chart and clears a card\'s unknown pane ID', () => {
    const snapshot = savedEyeWorkspace();
    expect(migrateWorkspaceV5({ ...snapshot, analyses: [] })?.panes[1]).toMatchObject({ renderMode: 'cartesian', typed: false });
    const analyses = snapshot.analyses?.map(item => ({ ...item, ownedPaneId: 'unknown-pane' }));
    const repaired = migrateWorkspaceV5({ ...snapshot, analyses });
    expect(repaired?.analyses?.[0]?.ownedPaneId).toBeNull();
    expect(repaired?.panes[1]?.renderMode).toBe('cartesian');
  });

  it('defaults missing Eye settings and rejects invalid saved ranges', () => {
    const snapshot = savedEyeWorkspace();
    const panes = snapshot.panes.map(pane => pane.renderMode === 'eye' ? {
      ...pane, settings: { ...pane.settings, eye: undefined }, xLinkGroup: 'x1',
    } : pane);
    expect(migrateWorkspaceV5({ ...snapshot, panes })?.panes[1]).toMatchObject({
      renderMode: 'eye', xLinkGroup: null, settings: { eye: DEFAULT_EYE_SETTINGS },
    });
    const invalid = panes.map(pane => pane.renderMode === 'eye' ? {
      ...pane, settings: { ...pane.settings, eye: { ...DEFAULT_EYE_SETTINGS, yRange: { min: 2, max: 1 } } },
    } : pane);
    expect(migrateWorkspaceV5({ ...snapshot, panes: invalid })).toBeNull();
  });

  it('round trips collapsed Eye groups and older cards keep no saved groups (the card opens only its first group)', () => {
    const snapshot = savedEyeWorkspace();
    const oldAnalyses = snapshot.analyses?.map(({ closedEyeGroups: _groups, ...instance }) => instance);
    const migrated = migrateWorkspaceV5({ ...snapshot, analyses: oldAnalyses });
    expect(migrated?.analyses?.[0]?.closedEyeGroups).toBeUndefined();
    if (!migrated) throw new Error('Missing migrated workspace');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    if (!restored) throw new Error('Missing restored workspace');
    const untouched = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(restored))));
    expect(untouched?.analyses?.[0]?.closedEyeGroups).toBeUndefined();
    const collapsed = workspaceReducer(restored, { slice: 'analysis', action: {
      type: 'SET_CLOSED_EYE_GROUPS', payload: { id: 'analysis-1', groups: ['timing', 'eyes'] },
    } });
    const saved = snapshotFromWorkspace(collapsed);
    const roundTrip = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
    expect(roundTrip?.analyses?.[0]?.closedEyeGroups).toEqual(['timing', 'eyes']);
    expect(migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(instance => ({
      ...instance, closedEyeGroups: ['unknown'],
    })) })).toBeNull();
  });

  it('round trips sorted Custom levels and migrates the legacy collapsed PAM4 group', () => {
    const snapshot = savedEyeWorkspace();
    const migrated = migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(card => ({
      ...card, closedEyeGroups: ['pam4'], params: { ...card.params, levels: 'custom', customLevels: '0.5, -0.5, 0' },
    })) });
    if (!migrated) throw new Error('Missing migrated workspace');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    if (!restored) throw new Error('Missing restored workspace');
    const saved = snapshotFromWorkspace(restored);
    expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)))?.analyses?.[0]).toMatchObject({
      params: { levels: 'custom', customLevels: '-0.5, 0, 0.5' }, closedEyeGroups: ['pam'],
    });
    expect(migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(card => ({
      ...card, params: { ...card.params, customLevels: '0, 0' },
    })) })).toBeNull();
  });

  it('migrates the Mask overlay default and round trips imported masks', () => {
    const snapshot = savedEyeWorkspace();
    const old = migrateWorkspaceV5({
      ...snapshot,
      analyses: snapshot.analyses?.map(card => ({ ...card, params: { shading: 'grey' } })),
      panes: snapshot.panes.map(pane => pane.settings.eye ? {
        ...pane, settings: { ...pane.settings, eye: {
          ...pane.settings.eye, overlays: { opening: false, crossings: true, legend: false },
        } },
      } : pane),
    });
    expect(old?.panes[1]?.settings.eye).toMatchObject({
      density: 'linear', xAxis: 'time', overlays: { opening: false, crossings: true, mask: true, legend: false, berContour: false },
    });
    const restored = old && workspaceFromSnapshot(initialWorkspaceState(), old);
    if (!restored) throw new Error('Missing restored workspace');
    expect(restored.analysis.analyses[0]?.params['mask']).toBe('none');
    expect(restored.analysis.analyses[0]?.params['userMask']).toBe('');
    expect(restored.analysis.analyses[0]?.params['targetBer']).toBe('1e-12');
    const importedMask = '# amplitude: volts\npolygon,time_ui,amplitude\n1,0.4,0.2\n1,0.6,0.2\n1,0.5,0.8';
    const edited = workspaceReducer(restored, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { mask: 'imported', importedMask } },
    } });
    const eye = edited.panes.panes[1]?.settings.eye;
    if (!eye) throw new Error('Missing Eye pane settings');
    const hidden = workspaceReducer(edited, { slice: 'panes', action: {
      type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-2', patch: { eye: { ...eye, overlays: { ...eye.overlays, mask: false } } } },
    } });
    const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(hidden))));
    expect(saved?.analyses?.[0]?.params).toMatchObject({ mask: 'imported', importedMask });
    expect(saved?.panes[1]?.settings.eye?.overlays.mask).toBe(false);
    expect(migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(card => ({
      ...card, params: { ...card.params, importedMask: 'untrusted broken CSV' },
    })) })).toBeNull();
  });

  it('migrates a valid legacy custom mask to an imported mask with the same polygons', () => {
    const snapshot = savedEyeWorkspace();
    const customMask = '# amplitude: volts\npolygon,time_ui,amplitude\n1,0.4,-0.2\n1,0.6,-0.2\n1,0.5,0.8'
      + '\n2,0,-0.5\n2,0.2,-0.5\n2,0.1,-0.3';
    const migrated = migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(card => ({
      ...card, params: { ...card.params, mask: 'custom', customMask, importedMask: 'stale CSV' },
    })) });
    const params = migrated?.analyses?.[0]?.params;
    expect(params).toMatchObject({ mask: 'imported', importedMask: customMask });
    expect(params).not.toHaveProperty('customMask');
    const { mask, importedMask } = params ?? {};
    expect(resolveEyeMask(String(mask), 'tx', String(importedMask))).toMatchObject({
      amplitude: 'volts',
      test: { regions: [
        { kind: 'polygon', points: [[0.4, -0.2], [0.6, -0.2], [0.5, 0.8]] },
        { kind: 'polygon', points: [[0, -0.5], [0.2, -0.5], [0.1, -0.3]] },
      ] },
    });
    expect(migrateWorkspaceV5(migrated)).toEqual(migrated);
  });

  it.each([
    { description: 'empty', customMask: '' },
    { description: 'invalid', customMask: 'polygon,time_ui,amplitude\n1,0.5,NaN' },
  ])('loads the workspace with no mask when the legacy custom mask is $description', ({ customMask }) => {
    const snapshot = savedEyeWorkspace();
    const migrated = migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(card => ({
      ...card, params: { ...card.params, mask: 'custom', customMask },
    })) });
    if (!migrated) throw new Error('Missing migrated workspace');
    expect(migrated.analyses?.[0]?.params).toMatchObject({ mask: 'none', importedMask: '' });
    expect(migrated.analyses?.[0]?.params).not.toHaveProperty('customMask');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    expect(restored.analysis.analyses[0]).toMatchObject({
      source: { traceId: 'scope' }, ownedPaneId: 'pane-2', params: { mask: 'none', shading: 'grey' },
    });
    expect(restored.panes.panes[1]?.renderMode).toBe('eye');
    expect(traceView(restored.files, restored.traces).allKnownTraces.map(trace => trace.id)).toContain('scope');
  });

  it('drops a stray legacy custom mask without changing the selected preset', () => {
    const snapshot = savedEyeWorkspace();
    const migrated = migrateWorkspaceV5({ ...snapshot, analyses: snapshot.analyses?.map(card => ({
      ...card, params: { ...card.params, mask: 'pcie-1', maskTestPoint: 'rx', customMask: 'invalid CSV' },
    })) });
    expect(migrated?.analyses?.[0]?.params).toMatchObject({ mask: 'pcie-1', maskTestPoint: 'rx' });
    expect(migrated?.analyses?.[0]?.params).not.toHaveProperty('customMask');
  });

  it('validates and round trips a saved mask copy without access to My masks', () => {
    const snapshot = savedEyeWorkspace();
    const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot);
    const userMask = JSON.stringify({ id: 'lab', name: 'Lab limit', ...defaultMaskTemplate('hexagon', 'normalized') });
    const edited = workspaceReducer(restored, { slice: 'analysis', action: {
      type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { mask: 'user:lab', userMask } },
    } });
    const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(edited))));
    expect(saved?.analyses?.[0]?.params).toMatchObject({ mask: 'user:lab', userMask });
    expect(migrateWorkspaceV5({ ...saved, analyses: saved?.analyses?.map(card => ({
      ...card, params: { ...card.params, mask: 'user:different-mask' },
    })) })).toBeNull();
  });
});

it('round trips the target BER, contour setting and live Bathtub', () => {
  const signal = eyeSignal({ symbols: 2300, samplesPerUI: 12, jitterUI: 0.025 });
  const snapshot = savedEyeWorkspace('grey', Array.from(signal.time, (freq, i) => ({ freq, amp: signal.value[i] ?? NaN })));
  const restored = workspaceFromSnapshot(initialWorkspaceState(), snapshot);
  const eye = restored?.panes.panes[1]?.settings.eye;
  if (!restored || !eye) throw new Error('Missing restored Eye workspace');
  let state = workspaceReducer(restored, { slice: 'panes', action: {
    type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-2', patch: { eye: { ...eye, overlays: { ...eye.overlays, berContour: true } } } },
  } });
  state = workspaceReducer(state, { slice: 'analysis', action: {
    type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { targetBer: '1e-9' } },
  } });
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_ACTIVE_PANE', payload: 'pane-2' } });
  state = workspaceReducer(state, { slice: 'analysis', action: {
    type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: 'analysis-1', key: 'bathtub' },
  } });
  const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(state))));
  const reopened = saved && workspaceFromSnapshot(initialWorkspaceState(), saved);
  expect(reopened?.analysis.analyses[0]?.params['targetBer']).toBe('1e-9');
  expect(reopened?.panes.panes[1]?.settings.eye?.overlays.berContour).toBe(true);
  expect(reopened?.panes.panes[2]?.settings.axes?.y).toBe('log');
  const output = reopened?.traces.derivedTraces[0];
  expect(output).toMatchObject({ units: { x: 'UI', y: 'BER' }, parameters: { bathtub: { ber: 1e-9, opening: expect.any(Array) } } });
  expect(reopened?.analysis.analyses[0]?.outputTraceIds?.['bathtub']).toBe(output?.id);
});

it('accepts optional trace math alignment choices and rejects unknown choices', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');
  const instance = { id: 'analysis-1', toolId: 'trace-math', source: { traceId: null, secondTraceId: null }, params: { operation: 'add' }, collapsed: false, outputTraceId: null };
  expect(migrateWorkspaceV5({ ...base, analyses: [instance] })?.analyses?.[0]?.params).toEqual(instance.params);
  expect(migrateWorkspaceV5({ ...base, analyses: [{ ...instance, params: { ...instance.params, points: 'both', fill: 'linear' } }] })).not.toBeNull();
  expect(migrateWorkspaceV5({ ...base, analyses: [{ ...instance, params: { ...instance.params, fill: 'unknown' } }] })).toBeNull();
  const output = { ...makeTestTrace({ id: 'math-output', name: 'math-output' }), kind: 'derived', operationType: 'add', analysisId: instance.id };
  const saved = migrateWorkspaceV5({ ...base, derivedTraces: [...base.derivedTraces, output], analyses: [{ ...instance, outputTraceId: output.id }] });
  expect(saved?.analyses?.[0]?.outputTraceId).toBe(output.id);
  const renamed = migrateWorkspaceV5({ ...base, derivedTraces: [...base.derivedTraces, { ...output, dn: 'Manual', automaticDisplayName: 'Automatic' }], analyses: [{ ...instance, outputTraceId: output.id, autoName: 'Automatic' }] });
  expect(renamed?.analyses?.[0]?.autoName).toBe('Automatic');
  expect(renamed?.derivedTraces.find(trace => trace.id === output.id)?.dn).toBe('Manual');
  expect(migrateWorkspaceV5(renamed)?.analyses?.[0]?.autoName).toBe('Automatic');
});

const fixture = (name: string): unknown => JSON.parse(readFileSync(`tests/fixtures/phase3-preservation/${name}.json`, 'utf8'));

describe('pane grid persistence', () => {
  function legacyWorkspace(count: number, preset: WorkspaceSnapshotV5['layout']['preset'], sizes: Readonly<Record<string, number>>): WorkspaceSnapshotV5 {
    const base = snapshotFromWorkspace(initialWorkspaceState());
    const first = base?.panes[0];
    if (!base || !first) throw new Error('Missing initial workspace');
    const panes = Array.from({ length: count }, (_, index) => ({ ...first, id: `pane-${index + 1}` }));
    const paneOrder = panes.map(pane => pane.id).reverse();
    return {
      ...base,
      panes,
      activePaneId: `pane-${count}`,
      paneActiveTraceMap: Object.fromEntries(paneOrder.map(id => [id, null])),
      layout: { preset, sizes, paneOrder },
    };
  }

  const leftStack = { c0: 0, c1: 0, r0: 0, r1: 1 };
  const sideGrid = { cols: 2, rows: 2, merges: [leftStack], colWeights: [0.75, 0.25], rowWeights: [0.25, 0.75] };
  const rowsGrid = { cols: 1, rows: 3, merges: [], colWeights: [1], rowWeights: [0.25, 0.5, 0.25] };

  it.each([
    { preset: 'rows', count: 3, sizes: { 'rows:0': 0.25, 'rows:1': 0.5, 'rows:2': 0.25 }, grid: rowsGrid },
    { preset: 'columns', count: 2, sizes: { 'columns:0': 0.25, 'columns:1': 0.75 },
      grid: { cols: 2, rows: 1, merges: [], colWeights: [0.25, 0.75], rowWeights: [1] } },
    { preset: 'grid', count: 4, sizes: { 'grid:c0': 0.75, 'grid:c1': 0.25, 'grid:r0': 0.25, 'grid:r1': 0.75 },
      grid: { ...sideGrid, merges: [] } },
    { preset: 'one-side', count: 3, sizes: { 'side:main': 0.75, 'side:s0': 0.25, 'side:s1': 0.75 }, grid: sideGrid },
    { preset: 'one-side', count: 4, sizes: { 'side:main': 0.75, 'side:s0': 0.25, 'side:s1': 0.5, 'side:s2': 0.25 },
      grid: { ...sideGrid, rows: 3, merges: [{ ...leftStack, r1: 2 }], rowWeights: [0.25, 0.5, 0.25] } },
  ] as const)('migrates $preset with $count panes and writes the corresponding legacy fields', ({ preset, count, sizes, grid }) => {
    const legacy = legacyWorkspace(count, preset, sizes);
    const migrated = migrateWorkspaceV5(legacy);
    expect(migrated?.layout.grid).toEqual(grid);
    if (!migrated) throw new Error('Migration failed');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    if (!restored) throw new Error('Restore failed');
    expect(restored.panes.panes.map(pane => pane.id)).toEqual(legacy.layout.paneOrder);
    expect(snapshotFromWorkspace(restored)?.layout).toEqual({ ...legacy.layout, grid });
  });

  it('keeps the valid legacy preset when its size map is empty', () => {
    const legacy = legacyWorkspace(4, 'grid', {});
    expect(migrateWorkspaceV5(legacy)?.layout).toMatchObject({
      preset: 'grid', grid: { cols: 2, rows: 2, colWeights: [0.5, 0.5], rowWeights: [0.5, 0.5] },
    });
  });

  it.each([
    { name: 'bad dimensions', grid: { ...sideGrid, cols: 9 } },
    { name: 'overlapping merges', grid: { ...sideGrid, merges: [leftStack, leftStack] } },
    { name: 'one-cell merge', grid: { ...sideGrid, merges: [leftStack, { c0: 1, c1: 1, r0: 0, r1: 0 }] } },
    { name: 'out-of-bounds merge', grid: { ...sideGrid, merges: [leftStack, { c0: 1, c1: 2, r0: 0, r1: 0 }] } },
    { name: 'malformed merge list', grid: { ...sideGrid, cols: 1, rows: 3, merges: null } },
    { name: 'wrong pane count', grid: { ...sideGrid, merges: [] } },
  ])('uses legacy geometry for a saved grid with $name', ({ grid }) => {
    const legacy = legacyWorkspace(3, 'rows', { 'rows:0': 1, 'rows:1': 2, 'rows:2': 1 });
    expect(migrateWorkspaceV5({ ...legacy, layout: { ...legacy.layout, grid } })?.layout.grid).toEqual(rowsGrid);
  });

  it('uses the saved geometry when only weights need repair', () => {
    const legacy = legacyWorkspace(3, 'rows', {});
    const grid = { ...sideGrid, colWeights: [3, 1], rowWeights: [0, 1] };
    expect(migrateWorkspaceV5({ ...legacy, layout: { ...legacy.layout, grid } })?.layout.grid).toEqual({
      ...sideGrid, rowWeights: [0.5, 0.5],
    });
  });

  it('round-trips an irregular grid through live state and writes equal legacy Rows sizes', () => {
    const legacy = legacyWorkspace(3, 'rows', { 'rows:0': 0.25, 'rows:1': 0.5, 'rows:2': 0.25 });
    const grid = { ...sideGrid, merges: [{ ...leftStack, c0: 1, c1: 1 }] };
    const migrated = migrateWorkspaceV5({ ...legacy, layout: { ...legacy.layout, grid } });
    if (!migrated) throw new Error('Migration failed');
    const restored = workspaceReducer(initialWorkspaceState(), { slice: 'load', snapshot: migrated, legacy: false });
    expect(restored.layout.grid).toEqual(grid);

    const saved = snapshotFromWorkspace(restored);
    expect(saved?.layout).toEqual({
      grid, preset: 'rows', paneOrder: legacy.layout.paneOrder,
      sizes: { 'rows:0': 1 / 3, 'rows:1': 1 / 3, 'rows:2': 1 / 3 },
    });
    expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)))?.layout).toEqual(saved?.layout);
  });

  it('saves grid edits, weights and reordered pane IDs', () => {
    const legacy = legacyWorkspace(3, 'rows', {});
    const restored = workspaceFromSnapshot(initialWorkspaceState(), { ...legacy, layout: { ...legacy.layout, grid: sideGrid } });
    if (!restored) throw new Error('Restore failed');
    const resized = workspaceReducer(restored, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 3, rows: 1, maxGrid: 4 } });
    expect(snapshotFromWorkspace(resized)?.layout.grid).toMatchObject({ cols: 3, rows: 1, merges: [] });

    const withSizes = workspaceReducer(restored, { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: [3, 1], rowWeights: [1, 1] } });
    expect(snapshotFromWorkspace(withSizes)?.layout.grid).toEqual({ ...sideGrid, colWeights: [0.75, 0.25], rowWeights: [0.5, 0.5] });

    const appended = workspaceReducer(restored, { slice: 'layout', action: { type: 'APPEND_PANE', maxGrid: 4 } });
    expect(snapshotFromWorkspace(appended)?.layout.grid).toMatchObject({ cols: 2, rows: 3, merges: [...sideGrid.merges, { c0: 0, c1: 1, r0: 2, r1: 2 }] });
    const swapped = workspaceReducer(restored, { slice: 'layout', action: { type: 'SWAP_PANES', sourcePaneId: 'pane-1', targetPaneId: 'pane-3' } });
    expect(snapshotFromWorkspace(swapped)?.layout).toMatchObject({ grid: sideGrid, paneOrder: ['pane-1', 'pane-2', 'pane-3'] });
  });

  it('opens and re-saves a grid above the current maximum without dropping panes or reordering IDs', () => {
    const legacy = legacyWorkspace(64, 'rows', {});
    const grid: PaneGrid = { cols: 8, rows: 8, merges: [], colWeights: Array(8).fill(1 / 8), rowWeights: Array(8).fill(1 / 8) };
    const migrated = migrateWorkspaceV5({ ...legacy, layout: { ...legacy.layout, grid } });
    if (!migrated) throw new Error('Migration failed');
    const loaded = workspaceReducer(initialWorkspaceState(), { slice: 'load', snapshot: migrated, legacy: false, maxGrid: 4 });
    expect(loaded.panes.panes.map(pane => pane.id)).toEqual(legacy.layout.paneOrder);
    expect(loaded.panes.activePaneId).toBe('pane-64');
    expect(loaded.layout.grid).toEqual(grid);
    const saved = snapshotFromWorkspace(loaded);
    expect(saved?.layout.grid).toEqual(grid);
    expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)))?.layout).toEqual(saved?.layout);
  });

  it('packs oversized legacy workspaces and still validates the order and pane count', () => {
    const legacy = legacyWorkspace(11, 'rows', {});
    const packed = migrateWorkspaceV5(legacy);
    expect(packed?.layout).toMatchObject({ paneOrder: legacy.layout.paneOrder, grid: {
      cols: 4, rows: 3, merges: [{ c0: 2, c1: 3, r0: 2, r1: 2 }],
    } });
    expect(migrateWorkspaceV5(legacyWorkspace(65, 'rows', {}))).toBeNull();
    const badOrder = legacy.layout.paneOrder.map(id => id === 'pane-11' ? 'pane-1' : id);
    expect(migrateWorkspaceV5({ ...legacy, layout: { ...legacy.layout, paneOrder: badOrder } })).toBeNull();
  });
});

it('preserves Polar pane settings through the live save path and rejects invalid rings', () => {
  let state = initialWorkspaceState();
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_RENDER_MODE', payload: { paneId: 'pane-1', mode: 'polar' } } });
  const polar = { radius: 'db', zero: 'top', direction: 'cw', manual: { linearMax: 2, dbTop: -10, dbRange: 60 },
    range: { startHz: 1e6, stopHz: 2e6 } } as const;
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { polar } } } });
  const saved = snapshotFromWorkspace(state);
  if (!saved) throw new Error('snapshot');
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)))?.panes[0]).toMatchObject({ renderMode: 'polar', settings: { polar } });
  const withRadius = (radius: unknown) => ({ ...saved, panes: saved.panes.map(pane => ({
    ...pane, settings: { ...pane.settings, polar: { ...polar, radius } },
  })) });
  expect(migrateWorkspaceV5(withRadius('auto'))?.panes[0]?.settings.polar?.radius).toBe('auto');
  expect(migrateWorkspaceV5(withRadius('linear'))?.panes[0]?.settings.polar?.radius).toBe('linear');
  expect(migrateWorkspaceV5(withRadius('invalid'))).toBeNull();
  expect(migrateWorkspaceV5({ ...saved, panes: saved.panes.map(pane => ({ ...pane,
    settings: { ...pane.settings, polar: { ...polar, manual: { ...polar.manual, dbRange: 0 } } },
  })) })).toBeNull();
});
it('defaults old chart axes and round-trips the saved scales and phase mode', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  expect(base?.panes[0]?.settings.axes).toEqual({ x: 'linear', y: 'linear', phase: 'wrapped' });
  if (!base) throw new Error('fixture');
  const withAxes = (axes: unknown) => ({ ...base, panes: base.panes.map(pane => ({ ...pane, settings: { ...pane.settings, axes } })) });
  const axes = { x: 'log', y: 'log', phase: 'unwrapped' } as const;
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(withAxes(axes))))?.panes[0]?.settings.axes).toEqual(axes);
  expect(migrateWorkspaceV5(withAxes(undefined))?.panes[0]?.settings.axes).toEqual({ x: 'linear', y: 'linear', phase: 'wrapped' });
  expect(migrateWorkspaceV5(withAxes({ ...axes, x: 'Other' }))).toBeNull();
  expect(migrateWorkspaceV5(withAxes({ ...axes, gain: 'linear' }))?.panes[0]?.settings.axes?.gain).toBe('linear');
  expect(migrateWorkspaceV5(withAxes({ ...axes, gain: 'db' }))?.panes[0]?.settings.axes?.gain).toBe('db');
  expect(migrateWorkspaceV5(withAxes({ ...axes, gain: 'volts' }))).toBeNull();
  const state = workspaceReducer(initialWorkspaceState(), { slice: 'panes',
    action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { axes } } } });
  expect(snapshotFromWorkspace(state)?.panes[0]?.settings.axes).toEqual(axes);
});
it('round-trips a manual trace list order and keeps it optional for older workspaces', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');
  expect(base.traceListOrder).toBeUndefined();
  const state = workspaceFromSnapshot(initialWorkspaceState(), base, true);
  if (!state) throw new Error('workspace');
  const order = traceView(state.files, state.traces).allTraces.map(trace => trace.id).reverse();
  expect(order.length).toBeGreaterThan(1);
  const reordered = workspaceReducer(state, { slice: 'traces', action: { type: 'SET_LIST_ORDER', payload: order } });
  const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(reordered))));
  if (!saved) throw new Error('saved workspace');
  expect(saved.traceListOrder).toEqual(order);
  expect(workspaceFromSnapshot(initialWorkspaceState(), saved)?.traces.listOrder).toEqual(order);
  expect(migrateWorkspaceV5({ ...base, traceListOrder: ['trace', 42] })).toBeNull();
  expect(migrateWorkspaceV5({ ...base, traceListOrder: ['trace', 'trace'] })).toBeNull();
});
it('round-trips folded trace IDs and unfolds traces in older workspaces', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');
  const state = workspaceFromSnapshot(initialWorkspaceState(), base, true);
  if (!state) throw new Error('workspace');
  expect(state.traces.foldedTraceIds ?? []).toEqual([]);
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(base)))?.foldedTraceIds ?? []).toEqual([]);
  const trace = traceView(state.files, state.traces).allTraces[0];
  if (!trace) throw new Error('Missing source trace');
  const command = { slice: 'traces', action: { type: 'TOGGLE_TRACE_OUTPUTS', payload: trace.id } } as const;
  const folded = workspaceReducer(state, command);
  expect(folded.panes).toBe(state.panes);
  expect(folded.analysis).toBe(state.analysis);
  expect(folded.traces.derivedTraces).toBe(state.traces.derivedTraces);
  expect(folded.traces.vis).toBe(state.traces.vis);
  const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(folded))));
  if (!saved) throw new Error('saved workspace');
  expect(saved.foldedTraceIds).toEqual([trace.id]);
  expect(workspaceFromSnapshot(initialWorkspaceState(), saved, true)?.traces.foldedTraceIds).toEqual([trace.id]);
  expect(snapshotFromWorkspace(workspaceReducer(folded, command))?.foldedTraceIds).toEqual([]);
  expect(migrateWorkspaceV5({ ...base, foldedTraceIds: [trace.id, 42] })).toBeNull();
  expect(migrateWorkspaceV5({ ...base, foldedTraceIds: [trace.id, trace.id] })).toBeNull();
});

it('validates per-preset layout size keys', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');
  const sizes = { 'rows:0': 0.6, 'columns:0': 0.4, 'grid:c0': 0.5, 'side:main': 0.7 };
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, sizes } })?.layout.sizes).toEqual(sizes);
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, sizes: { bad: 1 } } })).toBeNull();
  const legacySizes = Object.fromEntries(base.panes.map((pane, index) => [pane.id, index + 1]));
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, sizes: legacySizes } })?.layout).toMatchObject({ preset: 'rows', sizes: {} });
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, sizes: { ...legacySizes, bad: 1 } } })).toBeNull();
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, sizes: { 'rows:0': Infinity } } })).toBeNull();
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, sizes: { 'rows:0': 1e308, 'rows:1': 1e308 } } })).toBeNull();
  expect(migrateWorkspaceV5({ ...base, layout: { ...base.layout, preset: 'grid', sizes: {} } })?.layout).toMatchObject({ preset: 'rows', sizes: {} });
  expect(migrateWorkspaceV5({ ...base, layout: { paneOrder: base.layout.paneOrder } })?.layout).toMatchObject({ preset: 'rows', sizes: {} });
});
it('restores incompatible saved presets as Rows', () => {
  for (const [count, preset] of [[3, 'grid'], [1, 'one-side']] as const) {
    let state = initialWorkspaceState();
    if (count > 1) state = workspaceReducer(state, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: count, maxGrid: 4 } });
    const snapshot = snapshotFromWorkspace(state); if (!snapshot) throw new Error('snapshot');
    const saved = migrateWorkspaceV5({ ...snapshot, layout: { ...snapshot.layout, preset, sizes: { 'rows:0': 1 } } });
    if (!saved) throw new Error('migration');
    expect(workspaceFromSnapshot(initialWorkspaceState(), saved)?.layout.grid).toMatchObject({ cols: 1, rows: count });
  }
});
it('preserves and validates Smith ranges', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');
  const withRange = (range: unknown, outside: unknown) => ({ ...base, panes: base.panes.map(p => ({ ...p, settings: { ...p.settings, smith: { ...p.settings.smith, range, outside } } })) });
  const range = { startHz: 2, stopHz: 5 };
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(withRange(range, 'faint'))))?.panes[0]?.settings.smith).toMatchObject({ range, outside: 'faint' });
  expect(migrateWorkspaceV5(withRange(undefined, undefined))?.panes[0]?.settings.smith).toMatchObject({ range: null, outside: 'hidden' });
  expect(migrateWorkspaceV5(withRange({ startHz: 5, stopHz: 2 }, 'hidden'))).toBeNull();
  expect(migrateWorkspaceV5(withRange({ startHz: '2', stopHz: 5 }, 'hidden'))).toBeNull();
  expect(migrateWorkspaceV5(withRange({ startHz: 2 }, 'hidden'))).toBeNull();
  expect(migrateWorkspaceV5(withRange(range, 'invalid'))).toBeNull();
  let state = initialWorkspaceState();
  const pane = state.panes.panes[0];
  if (!pane) throw new Error('pane');
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: pane.id, patch: { smith: { ...pane.settings.smith, range, outside: 'faint' } } } } });
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(state))))?.panes[0]?.settings.smith).toMatchObject({ range, outside: 'faint' });
});
it('migrates Smith labels and inverted panes and validates current settings', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base || !base.panes[0]) throw new Error('fixture');
  const first = base.panes[0];
  const withSmith = (labels: unknown, renderMode = first.renderMode) => ({ ...base, panes: base.panes.map((pane, index) => index ? pane : { ...pane, renderMode, typed: renderMode === 'smith-inverted' ? true : pane.typed, settings: { ...pane.settings, smith: { ...pane.settings.smith, labels } } }) });
  expect(migrateWorkspaceV5(withSmith(true))?.panes[0]?.settings.smith.labels).toBe('normalised');
  expect(migrateWorkspaceV5(withSmith(false))?.panes[0]?.settings.smith.labels).toBe('off');
  expect(migrateWorkspaceV5(withSmith(undefined))?.panes[0]?.settings.smith.labels).toBe('normalised');
  expect(migrateWorkspaceV5(withSmith('ohms'))?.panes[0]?.settings.smith.labels).toBe('ohms');
  let state = initialWorkspaceState();
  const smith = { ...state.panes.panes[0]?.settings.smith, grid: 'z' as const, labels: 'ohms' as const, direction: 'ends' as const, readout: ['z' as const] };
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { smith } } } });
  const saved = snapshotFromWorkspace(state);
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)))?.panes[0]?.settings.smith).toEqual(smith);
  expect(migrateWorkspaceV5(withSmith('invalid'))).toBeNull();
  const inverted = migrateWorkspaceV5(withSmith(true, 'smith-inverted'))?.panes[0];
  expect(inverted?.renderMode).toBe('smith');
  expect(inverted?.settings.smith.grid).toBe('y');
  expect(inverted?.settings.smith.readout[0]).toBe('y');
});
it('persists typed panes and derives missing types in older workspaces', () => {
  let state = initialWorkspaceState();
  state = workspaceReducer(state, { slice: 'panes', action: { type: 'SET_RENDER_MODE', payload: { paneId: 'pane-1', mode: 'cartesian' } } });
  const written = snapshotFromWorkspace(state);
  if (!written) throw new Error('snapshot');
  expect(written.panes[0]?.typed).toBe(true);
  const reloaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(written)));
  if (!reloaded) throw new Error('reload');
  expect(workspaceFromSnapshot(initialWorkspaceState(), reloaded)?.panes.panes[0]).toMatchObject({ typed: true, renderMode: 'cartesian' });
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base || base.panes.length < 2) throw new Error('fixture');
  const empty = { ...base, traceAssignments: Object.fromEntries(Object.keys(base.traceAssignments).map(name => [name, []])), paneActiveTraceMap: Object.fromEntries(base.panes.map(p => [p.id, null])) };
  const panes = empty.panes.map((p, i) => ({ ...p, renderMode: i === 1 ? 'smith' as const : 'cartesian' as const, typed: true }));
  const saved = migrateWorkspaceV5({ ...empty, panes });
  expect(saved?.panes[0]?.typed).toBe(true);
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)))?.panes[1]).toMatchObject({ typed: true, renderMode: 'smith' });
  const oldPanes = panes.map(({ typed: _typed, ...pane }) => pane);
  const old = migrateWorkspaceV5({ ...empty, panes: oldPanes });
  expect(old?.panes[0]?.typed).toBe(false);
  expect(old?.panes[1]?.typed).toBe(true);
  const assigned = migrateWorkspaceV5({ ...base, panes: base.panes.map(({ typed: _typed, ...pane }) => pane) });
  for (const ids of Object.values(base.traceAssignments)) for (const id of ids) expect(assigned?.panes.find(p => p.id === id)?.typed).toBe(true);
  expect(migrateWorkspaceV5({ ...empty, panes: panes.map((p, i) => i === 0 ? { ...p, typed: 'yes' } : p) })).toBeNull();
  for (const renderMode of ['smith', 'smith-inverted', 'table']) {
    expect(migrateWorkspaceV5({ ...empty, panes: panes.map((p, i) => i === 0 ? { ...p, renderMode, typed: false } : p) })).toBeNull();
  }
});
it('preserves optional hue slots and accepts older snapshots', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');
  expect(migrateWorkspaceV5(base)).not.toBeNull();
  const slot = { palette: 'source', index: 0, round: 0, hue: 270 };
  expect(migrateWorkspaceV5({ ...base, ui: { ...base.ui, traceHueSlots: { a: slot } } })?.ui.traceHueSlots).toEqual({ a: slot });
  expect(migrateWorkspaceV5({ ...base, ui: { ...base.ui, traceHueSlots: { a: 270 } } })?.ui.traceHueSlots).toBeUndefined();
  expect(migrateWorkspaceV5({ ...base, ui: { ...base.ui, traceHueSlots: { a: { ...slot, index: 9 } } } })).toBeNull();
  const created = { palette: 'created', index: 0, round: 0, hue: 22.5, cbIndex: 7 };
  expect(migrateWorkspaceV5({ ...base, ui: { ...base.ui, traceHueSlots: { a: created } } })?.ui.traceHueSlots).toEqual({ a: created });
  expect(migrateWorkspaceV5({ ...base, ui: { ...base.ui, traceHueSlots: { a: { ...created, cbIndex: 8 } } } })).toBeNull();
  expect(migrateWorkspaceV5({ ...base, ui: { ...base.ui, traceHueSlots: { a: { ...slot, cbIndex: 1 } } } })).toBeNull();
});
type LegacyTrace = { id: string; name: string; domain: string };
type LegacyPane = {
  id: string; title: string; renderMode: string;
  settings: {
    gridMajor: boolean; gridMinor: boolean; gridMajorThickness: number; gridMinorThickness: number;
    gridMajorOpacity: number; gridMinorOpacity: number; gridDashStyle: string; showMarkers: boolean;
    showReferenceLines: boolean; showLineLabels: boolean; showMarkerLabels: boolean;
  };
};
type LegacyMarker = {
  trace: string; freq: number; requestedFreq: number; amp: number;
  type: string; label: string | null; interpolated: boolean;
};
type LegacyEnvelope = {
  kind: string; version: number;
  snapshot: {
    files: { fileName: string; traces: LegacyTrace[] }[];
    panes: LegacyPane[];
    traceAssignments: Record<string, string | string[]>;
    markers: LegacyMarker[];
  };
};
type LegacyGoldenSnapshot = {
  version: number;
  files: { fileName: string; traces: { id: string; name: string; domain: string; data: { freq: number; amp: number }[] }[] }[];
  panes: { id: string }[];
  traceAssignments: Record<string, string | string[]>;
  markers: { trace: string; requestedFreq: number; freq: number; amp: number; type: string; label: string | null; refIdx: number | null }[];
  refLines: { id: number; type: string; value: number; paneId: string; groupId: string | null; label: string | null }[];
  ui: { showDots: boolean; theme?: string };
};
describe('v5 migration boundary', () => {
  it.each([
    ['legacy grid disabled', { showGrid: false }, {}, false],
    ['explicit major grid enabled', { showGrid: false }, { gridMajor: true }, true],
    ['grid defaults', {}, {}, true],
  ])('loads %s in v4 and v5 snapshots', (_label, legacy, gridSettings, expected) => {
    const v4 = fixture('workspace-v4-eight-pane-extension');
    const v5 = migrateWorkspaceV5(v4);
    const pane = v5?.panes.at(-1);
    if (!v4 || typeof v4 !== 'object' || !v5 || !pane) throw new Error('Expected a pane in the migrated fixture');
    const { gridMajor: _gridMajor, ...settings } = pane.settings;
    const oldPane = { ...pane, ...legacy, settings: { ...settings, ...gridSettings } };
    const panes = v5.panes.map(candidate => candidate.id === pane.id ? oldPane : candidate);

    for (const snapshot of [v4, v5]) {
      const loaded = migrateWorkspaceV5({ ...snapshot, panes })?.panes.find(candidate => candidate.id === pane.id);
      expect(loaded?.settings.gridMajor).toBe(expected);
      expect(loaded).not.toHaveProperty('showGrid');
    }
  });

  it('preserves files, legacy traces, pane configuration, memberships and markers from a real v4 export', () => {
    const raw = fixture('workspace-v4-live-legacy') as LegacyEnvelope;
    const source = raw.snapshot;
    const migrated = migrateWorkspaceV5(raw);
    if (!migrated) throw Error('legacy fixture migration failed');

    expect(migrated.files.map(file => file.fileName)).toEqual(source.files.map(file => file.fileName));
    expect(migrated.files).toHaveLength(source.files.length);
    const sourceTraces = source.files.flatMap(file => file.traces);
    const migratedTraces = migrated.files.flatMap(file => file.traces);
    expect(migratedTraces).toHaveLength(sourceTraces.length);
    expect(migratedTraces.map(trace => ({ id: trace.id, name: trace.name }))).toEqual(sourceTraces.map(trace => ({ id: trace.id, name: trace.name })));

    expect(migrated.panes.map(pane => pane.id)).toEqual(source.panes.map(pane => pane.id));
    expect(migrated.panes.map(pane => ({ id: pane.id, title: pane.title, renderMode: pane.renderMode, settings: {
      gridMajor: pane.settings.gridMajor, gridMinor: pane.settings.gridMinor,
      gridMajorThickness: pane.settings.gridMajorThickness, gridMinorThickness: pane.settings.gridMinorThickness,
      gridMajorOpacity: pane.settings.gridMajorOpacity, gridMinorOpacity: pane.settings.gridMinorOpacity,
      gridDashStyle: pane.settings.gridDashStyle, showMarkers: pane.settings.showMarkers,
      showReferenceLines: pane.settings.showReferenceLines, showLineLabels: pane.settings.showLineLabels,
      showMarkerLabels: pane.settings.showMarkerLabels,
    } }))).toEqual(source.panes.map(pane => ({ ...pane })));
    expect(migrated.layout.paneOrder).toEqual(source.panes.map(pane => pane.id));
    expect(migrated.traceAssignments).toEqual(Object.fromEntries(Object.entries(source.traceAssignments).map(([name, pane]) => [name, Array.isArray(pane) ? pane : [pane]])));
    const traceDomains = Object.fromEntries(sourceTraces.map(trace => [trace.name, trace.domain]));
    expect(Object.entries(migrated.traceAssignments).filter(([name, panes]) => panes.includes('pane-1') && traceDomains[name] === 'frequency')).toHaveLength(2);
    expect(Object.entries(migrated.traceAssignments).filter(([name, panes]) => panes.includes('pane-2') && traceDomains[name] === 'time')).toHaveLength(2);

    expect(migrated.markers).toHaveLength(source.markers.length);
    expect(migrated.markers.map(marker => ({ trace: marker.trace, freq: marker.freq, requestedFreq: marker.requestedFreq, amp: marker.amp, type: marker.type, label: marker.label, interpolated: marker.interpolated }))).toEqual(source.markers.map(marker => ({ trace: marker.trace, freq: marker.freq, requestedFreq: marker.requestedFreq, amp: marker.amp, type: marker.type, label: marker.label, interpolated: marker.interpolated })));
    expect(new Set(migrated.markers.map(marker => marker.id)).size).toBe(source.markers.length);
    expect(migrated.markers.every(marker => migratedTraces.some(trace => trace.name === marker.trace))).toBe(true);
    const reloaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(migrated)));
    expect(reloaded?.markers.map(marker => marker.id)).toEqual(migrated.markers.map(marker => marker.id));
  });

  it('preserves supported v4 golden files, panes, markers, grouped lines and legacy UI semantics', () => {
    const source = fixture('workspace-v4-legacy-golden') as LegacyGoldenSnapshot;
    const migrated = migrateWorkspaceV5(source);
    if (!migrated) throw Error('supported legacy fixture migration failed');

    expect(migrated.files.map(file => file.fileName)).toEqual(source.files.map(file => file.fileName));
    expect(migrated.files).toHaveLength(source.files.length);
    const sourceTraces = source.files.flatMap(file => file.traces);
    const migratedTraces = migrated.files.flatMap(file => file.traces);
    expect(migratedTraces.map(trace => ({ id: trace.id, name: trace.name, domain: trace.domain, data: trace.data }))).toEqual(sourceTraces.map(trace => ({ id: trace.id, name: trace.name, domain: trace.domain, data: trace.data })));
    expect(migrated.panes.map(pane => pane.id)).toEqual(source.panes.map(pane => pane.id));
    expect(migrated.layout.paneOrder).toEqual(source.panes.map(pane => pane.id));

    expect(migrated.traceAssignments.RF_Main_1).toEqual(['pane-a']);
    expect(migrated.traceAssignments.RF_Spur_1).toEqual(['pane-k']);
    expect(migrated.traceAssignments.CH1_1).toEqual([]);
    expect(migrated.markers).toHaveLength(source.markers.length);
    expect(migrated.markers.map(marker => ({ trace: marker.trace, requestedFreq: marker.requestedFreq, freq: marker.freq, amp: marker.amp, type: marker.type, label: marker.label }))).toEqual(source.markers.map(marker => ({ trace: marker.trace, requestedFreq: marker.requestedFreq, freq: marker.freq, amp: marker.amp, type: marker.type, label: marker.label })));
    const normal = migrated.markers.find(marker => marker.type === 'normal');
    const delta = migrated.markers.find(marker => marker.type === 'delta');
    expect(normal).toBeDefined();
    expect(delta?.refId).toBe(normal?.id);
    expect(delta?.requestedFreq).toBe(source.markers.find(marker => marker.refIdx === 0)?.requestedFreq);
    expect(delta?.freq).toBe(source.markers.find(marker => marker.refIdx === 0)?.freq);

    expect(migrated.refLines).toEqual([{ id: 101, type: 'v', value: 1500000000, paneIds: ['pane-a', 'pane-k'], label: 'V1' }]);
    expect(migrated.panes.every(pane => pane.settings.showSampleDots === source.ui.showDots)).toBe(true);
    expect(migrated.ui).not.toHaveProperty('theme');
  });

  it('preserves eight legacy pane IDs, memberships, target and per-pane dots', () => {
    const result = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
    expect(result?.panes.map(p => p.id)).toEqual(['pane-a','pane-b','pane-c','pane-d','pane-e','pane-f','pane-g','pane-h']);
    expect(result?.traceAssignments.CH1_1).toEqual(['pane-h']);
    expect(result?.activePaneId).toBe('pane-h');
    expect(result?.panes.every(p => p.settings.showSampleDots)).toBe(true);
    expect(result?.markers[1]?.refId).toBe(result?.markers[0]?.id);
    expect(result?.ui).not.toHaveProperty('theme');
  });
  it('rejects malformed, future and mismatched envelopes before migration', () => {
    expect(migrateWorkspaceV5(fixture('workspace-future-version'))).toBeNull();
    expect(migrateWorkspaceV5(fixture('workspace-v4-malformed-shape'))).toBeNull();
    expect(migrateWorkspaceV5({kind:'mergen-scope-workspace', version:5, snapshot:{version:4,files:[]}})).toBeNull();
  });
  it('preserves copies and filters invalid pane IDs without inventing membership', () => {
    const source = fixture('workspace-v4-eight-pane-extension') as Record<string, unknown>;
    const result = migrateWorkspaceV5({...source, traceAssignments:{RF_Main_1:['pane-b','pane-h','missing','pane-b'], RF_Spur_1:[]}});
    expect(result?.traceAssignments.RF_Main_1).toEqual(['pane-b','pane-h']);
    expect(result?.traceAssignments.RF_Spur_1).toEqual([]);
    expect(result?.traceAssignments.CH1_1).toEqual([]);
  });
  it('requires stable unique marker IDs and array memberships in v5', () => {
    const legacy = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!legacy) throw Error('fixture');
    expect(migrateWorkspaceV5({...legacy, traceAssignments: {RF_Main_1: 'pane-a'}})).toBeNull();
    expect(migrateWorkspaceV5({...legacy, markers: [legacy.markers[0], legacy.markers[0]]})).toBeNull();
    expect(migrateWorkspaceV5({...legacy, markers: [{...legacy.markers[0], id: undefined}]})).toBeNull();
    expect(migrateWorkspaceV5(legacy)?.traceAssignments).toEqual(legacy.traceAssignments);
  });
  it('keeps the saved active choice in an eighth pane and filters invalid choices', () => {
    const source = fixture('workspace-v4-eight-pane-extension') as Record<string, unknown>;
    const result = migrateWorkspaceV5({...source, traceAssignments:{RF_Main_1:['pane-h'], RF_Spur_1:['pane-h'], CH1_1:[]}, paneActiveTraceMap:{'pane-h':'RF_Spur_1','pane-a':'CH1_1'}});
    expect(result?.paneActiveTraceMap['pane-h']).toBe('RF_Spur_1');
    expect(result?.paneActiveTraceMap['pane-a']).toBeNull();
  });
  it('preserves analysis controls and result maps through v5 migration', () => {
    const source = fixture('workspace-v4-eight-pane-extension') as Record<string, unknown>;
    const legacyUi = source.ui as Record<string, unknown>;
    const first = migrateWorkspaceV5({...source, ui:{...legacyUi,noiseFilter:'median',noiseSource:'RF_Main_1',ip3Gain:'12'}}); if (!first) throw Error('fixture');
    const results = {...first.analysisResults, noiseResults:{'RF_Main_1':[{freq:1,amp:2}]}};
    const result = migrateWorkspaceV5({...first, analysisResults:results});
    expect(result?.ui).toMatchObject({noiseFilter:'median',noiseSource:'RF_Main_1',ip3Gain:'12'});
    expect(result?.analysisResults).toEqual(results);
  });
  it('rejects malformed current envelope and nested data', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    expect(migrateWorkspaceV5({kind:'mergen-scope-workspace',version:5,snapshot:{files:[]}})).toBeNull();
    expect(migrateWorkspaceV5({...valid,datasets:[{}]})).toBeNull();
    expect(migrateWorkspaceV5({...valid,displayTraces:[{}]})).toBeNull();
    expect(migrateWorkspaceV5({...valid,xZoomState:{}})).toBeNull();
    expect(migrateWorkspaceV5({...valid,analysisResults:{...valid.analysisResults,noiseResults:{x:[{}]}}})).toBeNull();
    expect(migrateWorkspaceV5({...valid,files:valid.files.map((file,index)=>index ? file : {...file,wizardConfig:{delimiter:4}})})).toBeNull();
    const withNull = {...valid, paneActiveTraceMap:{...valid.paneActiveTraceMap,'pane-a':null}};
    expect(migrateWorkspaceV5(withNull)?.paneActiveTraceMap['pane-a']).toBeNull();
  });
  it('preserves an intentionally empty active-trace selection through save and restore', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    const paneId = 'pane-a';
    expect(Object.values(valid.traceAssignments).some(paneIds => paneIds.includes(paneId))).toBe(true);
    const withNull = migrateWorkspaceV5({ ...valid, paneActiveTraceMap: { ...valid.paneActiveTraceMap, [paneId]: null } });
    if (!withNull) throw Error('fixture with null active trace');
    expect(withNull.paneActiveTraceMap[paneId]).toBeNull();

    const restored = workspaceFromSnapshot(initialWorkspaceState(), withNull);
    if (!restored) throw Error('snapshot restore failed');
    expect(restored.panes.paneActiveTraceMap[paneId]).toBeNull();
    const saved = snapshotFromWorkspace(restored);
    expect(saved?.paneActiveTraceMap[paneId]).toBeNull();
    expect(migrateWorkspaceV5(saved)?.paneActiveTraceMap[paneId]).toBeNull();
    expect(saved?.ui.traceHueSlots).toEqual(restored.ui.traceHueSlots);
    if (!saved) throw Error('snapshot save failed');
    expect(workspaceFromSnapshot(initialWorkspaceState(), saved)?.ui.traceHueSlots).toEqual(restored.ui.traceHueSlots);
  });
  it('rejects broken discriminated trace, dataset and display data', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    expect(valid.datasets.length).toBeGreaterThan(0); expect(valid.displayTraces.length).toBeGreaterThan(0);
    expect(migrateWorkspaceV5({...valid,datasets:valid.datasets.map((d,i)=>i ? d : {...d,capabilities:{}})})).toBeNull();
    expect(migrateWorkspaceV5({...valid,displayTraces:valid.displayTraces.map((d,i)=>i ? d : {...d,source:{}})})).toBeNull();
    expect(migrateWorkspaceV5({...valid,displayTraces:valid.displayTraces.map((d,i)=>i ? d : {...d,provenance:{}})})).toBeNull();
    expect(migrateWorkspaceV5({...valid,files:valid.files.map((file,i)=>i ? file : {...file,traces:file.traces.map((t,j)=>j ? t : {...t,units:undefined})})})).toBeNull();
    expect(migrateWorkspaceV5({...valid,files:valid.files.map((file,i)=>i ? file : {...file,touchstoneNetwork:{}})})).toBeNull();
  });
  it('round-trips hidden projections, markers, memberships and derived ancestry', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    const file = valid.files[0]; const trace = file?.traces[0]; const display = valid.displayTraces.find(d => d.id === trace?.id);
    if (!file || !trace || !display) throw Error('fixture lacks projection');
    const hidden = { ...display, hidden: true, compat: { ...display.compat, legacyTraceName: trace.name } };
    const derived = { ...trace, id: 'derived-hidden', name: 'derived-hidden', kind: 'derived' as const, operationType: 'scale' as const, sourceTraceIds: [trace.id] };
    const marker = { id: 'hidden-marker', trace: trace.name, freq: 1, amp: 2, type: 'normal' as const, label: null, interpolated: false, refId: null };
    const source = { ...valid, files: valid.files.map(f => f.id === file.id ? { ...f, traces: f.traces.filter(t => t.id !== trace.id), displayTraces: f.displayTraces?.map(d => d.id === display.id ? hidden : d) } : f), displayTraces: valid.displayTraces.map(d => d.id === display.id ? hidden : d), derivedTraces: [...valid.derivedTraces, derived], markers: [...valid.markers, marker], traceAssignments: { ...valid.traceAssignments, [trace.name]: ['pane-a', 'pane-h'], [derived.name]: [] } };
    const savedFromLive = migrateWorkspaceV5({ ...source, version: 4 });
    expect(savedFromLive?.traceAssignments[trace.name]).toEqual(['pane-a', 'pane-h']);
    expect(savedFromLive?.traceAssignments[derived.name]).toEqual([]);
    expect(savedFromLive?.markers).toContainEqual(marker);
    const loaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(savedFromLive)));
    expect(loaded).not.toBeNull();
    expect(loaded?.traceAssignments[trace.name]).toEqual(['pane-a', 'pane-h']);
    expect(loaded?.traceAssignments[derived.name]).toEqual([]);
    expect(loaded?.markers).toContainEqual(marker);
    expect(loaded?.derivedTraces.at(-1)?.sourceTraceIds).toEqual([trace.id]);
    expect(loaded?.files[0]?.displayTraces?.[0]?.hidden).toBe(true);
    expect(migrateWorkspaceV5(loaded)).toEqual(loaded);
  });
  it('rejects duplicate, dangling, inconsistent graph records and invalid optional fields', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    const dataset = valid.datasets[0]; const display = valid.displayTraces[0]; if (!dataset || !display) throw Error('fixture');
    expect(migrateWorkspaceV5({ ...valid, datasets: [...valid.datasets, dataset] })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, derivedTraces: [{ ...valid.files[0]?.traces[0], id: 'derived-bad', name: 'derived-bad', kind: 'derived', operationType: 'scale', sourceTraceIds: ['missing'] }] })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, displayTraces: valid.displayTraces.map((d, i) => i ? d : { ...d, provenance: { ...d.provenance, parentDisplayTraceIds: ['missing'] } }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, displayTraces: [...valid.displayTraces, display] })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, displayTraces: valid.displayTraces.map((d, i) => i ? d : { ...d, datasetId: 'missing' }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, datasets: valid.datasets.map((d, i) => i ? d : { ...d, provenance: { ...d.provenance, rootDatasetIds: ['missing'] } }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, files: valid.files.map((f, i) => i ? f : { ...f, datasets: [{ ...dataset, label: 'different' }] }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, files: valid.files.map((f, i) => i ? f : { ...f, datasets: [] }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, files: valid.files.map((f, i) => i ? f : { ...f, error: 3 }) })).toBeNull();
    const failed = { ...valid, files: valid.files.map((f, i) => i ? f : { ...f, error: 'read failed' }) };
    expect(migrateWorkspaceV5(failed)?.files[0]).toHaveProperty('error', 'read failed');
    expect(migrateWorkspaceV5({ ...valid, datasets: valid.datasets.map((d, i) => i ? d : { ...d, hidden: 'yes' }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, displayTraces: valid.displayTraces.map((d, i) => i ? d : { ...d, interpolation: 'cubic' }) })).toBeNull();
    expect(migrateWorkspaceV5({ ...valid, ui: { ...valid.ui, traceInterpolations: { x: 'unsupported' } } })).toBeNull();
    const badSeries = { ...display, source: { sourceType: 'series', datasetFamily: display.family, seriesId: 'missing' } };
    expect(migrateWorkspaceV5({ ...valid, displayTraces: valid.displayTraces.map((d, i) => i ? d : badSeries) })).toBeNull();
  });

  it('does not fabricate displays when explicit canonical collections are empty', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    const source = { ...valid, version: 4, files: valid.files.map(f => ({ ...f, traces: [], datasets: [], displayTraces: [] })), datasets: [], displayTraces: [], derivedTraces: [], markers: [], traceAssignments: {}, paneActiveTraceMap: {}, selectedTraceName: null };
    const result = migrateWorkspaceV5(source);
    expect(result?.datasets).toEqual([]); expect(result?.displayTraces).toEqual([]);
    expect(result?.traceAssignments).toEqual({});
  });

  it('strips extra browser preferences from current workspace UI', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    const loaded = migrateWorkspaceV5({ ...valid, ui: { ...valid.ui, theme: 'glass', paneLimit: 8, customBrowserSetting: true } });
    expect(loaded?.ui).toEqual(valid.ui);
    expect(loaded?.ui).not.toHaveProperty('theme');
    expect(loaded?.ui).not.toHaveProperty('paneLimit');
  });
  it('migrates legacy derived trace ancestry into a valid v5 round trip', () => {
    const raw = fixture('workspace-v4-eight-pane-extension') as Record<string, unknown>;
    const first = migrateWorkspaceV5(raw); if (!first) throw Error('fixture');
    const parent = first.files[0]?.traces[0]; if (!parent) throw Error('missing parent');
    const derived = { ...parent, id: 'legacy-derived', name: 'legacy-derived', kind: 'derived' as const, operationType: 'scale' as const, sourceTraceIds: [parent.id] };
    const migrated = migrateWorkspaceV5({ ...raw, derivedTraces: [derived], traceAssignments: { ...raw.traceAssignments as object, 'legacy-derived': [] } });
    if (!migrated) throw Error('legacy migration failed');
    const loaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(migrated)));
    expect(loaded).not.toBeNull();
    expect(loaded?.derivedTraces).toContainEqual(derived);
    expect(loaded?.traceAssignments['legacy-derived']).toEqual([]);
  });

  it('requires network matrices and normalized references to match port count', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension')); if (!valid) throw Error('fixture');
    const parsed = parseTouchstoneFile('# Hz S RI R 50\n1 0.1 0 0.2 0 0.3 0 0.4 0\n2 0.2 0 0.3 0 0.4 0 0.5 0\n', 'x.s2p');
    const network = parsed.touchstoneNetwork; if (!network) throw Error('network');
    const withNetwork = (value: unknown) => ({ ...valid, files: valid.files.map((f, i) => i ? f : { ...f, touchstoneNetwork: value }) });
    expect(migrateWorkspaceV5(withNetwork(network))).not.toBeNull();
    expect(migrateWorkspaceV5(withNetwork({ ...network, samples: [{ ...network.samples[0], sMatrix: [[{ re: 1, im: 0 }]] }] }))).toBeNull();
    expect(migrateWorkspaceV5(withNetwork({ ...network, referenceOhms: [50] }))).toBeNull();
    expect(migrateWorkspaceV5(withNetwork({ ...network, referenceOhms: [50, 0] }))).toBeNull();
  });

  it('round-trips real parser source and canonical display IDs, including a hidden marker', () => {
    const text = 'time,a,b\n0,1,2\n1,3,4\n';
    const config = { delimiter: ',', skipRows: 1, xCol: 0, yCols: [1, 2], xMult: 1, yMult: 1, domain: 'time' as const, confidence: 1, headers: ['time', 'a', 'b'] };
    const parsed = parseTabularFile(text, 'x.csv', config);
    let state = initialWorkspaceState();
    state = workspaceReducer(state, { slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: { id: 'csv', fileName: 'x.csv', text, parsed } } });
    const raw = state.files.files[0]?.traces[0]; const display = state.files.files[0]?.displayTraces?.[0];
    const trace = traceView(state.files, state.traces).allKnownTraces[0]; if (!raw || !display || !trace) throw Error('missing parsed records');
    expect(raw.id).not.toBe(display.id); expect(trace.id).toBe(display.id);
    state = workspaceReducer(state, { slice: 'panes', action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } } });
    state = workspaceReducer(state, { slice: 'markers', action: { type: 'PLACE_MARKER', payload: { trace, targetFreq: 0 } } });
    const save = () => { const snapshot = snapshotFromWorkspace(state); if (!snapshot) throw Error('snapshot'); return migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshot))); };
    const visible = save(); expect(visible).not.toBeNull();
    expect(visible?.traceAssignments[trace.name]).toEqual(['pane-1']);
    const restored = visible && workspaceFromSnapshot(initialWorkspaceState(), visible); expect(restored && traceView(restored.files, restored.traces).allKnownTraces[0]?.id).toBe(display.id);
    state = workspaceReducer(state, { slice: 'files', action: { type: 'SET_DISPLAY_TRACE_HIDDEN', payload: { fileId: 'csv', displayTraceId: display.id, hidden: true } } });
    const hidden = save(); expect(hidden).not.toBeNull();
    expect(hidden?.traceAssignments[trace.name]).toEqual(['pane-1']); expect(hidden?.markers[0]?.trace).toBe(trace.name);
    const hiddenState = hidden && workspaceFromSnapshot(initialWorkspaceState(), hidden); expect(hiddenState && traceView(hiddenState.files, hiddenState.traces).allKnownTraces[0]?.id).toBe(display.id);
    if (!hidden) throw Error('hidden');
    const derived = { ...raw, id: 'derived-from-raw', name: 'derived-from-raw', kind: 'derived' as const, operationType: 'scale' as const, sourceTraceIds: [raw.id] };
    const hiddenWithDerived = { ...hidden, derivedTraces: [...hidden.derivedTraces, derived], traceAssignments: { ...hidden.traceAssignments, [derived.name]: [] } };
    expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(hiddenWithDerived)))?.derivedTraces.at(-1)?.sourceTraceIds).toEqual([raw.id]);
    const secondView = { ...display, id: 'second-projection', compat: { ...display.compat, legacyTraceName: 'second-projection' } };
    const sharedSeries = { ...hiddenWithDerived, displayTraces: [...hiddenWithDerived.displayTraces, secondView], files: hiddenWithDerived.files.map(f => f.id === 'csv' ? { ...f, displayTraces: [...(f.displayTraces ?? []), secondView], columnIdentities: undefined } : f) };
    expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(sharedSeries)))).not.toBeNull();
    if (!visible) throw Error('visible');
    const tamperedFiles = visible.files.map(f => ({ ...f, traces: f.traces.map((t, i) => i ? t : { ...t, data: [{ freq: 0, amp: 999 }] }) }));
    expect(migrateWorkspaceV5({ ...visible, files: tamperedFiles })).toBeNull();
  });

});


it('restores legacy packed-trace separators and round-trips mixed separators', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base?.files.length) throw new Error('Missing fixture files');
  const config = { delimiter: 'tinySA', skipRows: 0, xCol: 0, yCols: [1, 2], xMult: 1, yMult: 1,
    domain: 'frequency', confidence: 1, headers: ['Frequency', 'A', 'B'], xUnit: 'Hz', yUnit: 'dBm' };
  const withConfig = (wizardConfig: unknown) => ({ ...base, files: base.files.map(file => ({ ...file, wizardConfig })) });
  const saved = migrateWorkspaceV5(withConfig(config));
  expect(saved?.files[0]?.wizardConfig).toEqual({ ...config, delimiter: ',', valueDelimiter: ' ', breakSweepGaps: true });
  expect(migrateWorkspaceV5(saved)?.files[0]?.wizardConfig).toEqual(saved?.files[0]?.wizardConfig);
  expect(migrateWorkspaceV5(withConfig({ ...config, delimiter: ';', valueDelimiter: ',' }))?.files[0]?.wizardConfig?.valueDelimiter).toBe(',');
  expect(migrateWorkspaceV5(withConfig({ ...config, valueDelimiter: 'invalid' }))).toBeNull();
});

it('round-trips envelopeOf in v5 workspaces and rejects invalid or mismatched envelopeOf values', () => {
  const base = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
  if (!base) throw new Error('fixture');

  // Absent envelopeOf means not an envelope trace.
  const plainTrace = base.files[0]?.traces[0];
  expect(plainTrace?.envelopeOf).toBeUndefined();
  expect(isEnvelopeTrace(plainTrace)).toBe(false);

  // Build a real envelope trace via binary workflow and round-trip through v5 save/restore.
  let state = initialWorkspaceState();
  const sampleCount = 1000;
  const rawBuf = new ArrayBuffer(sampleCount * 4);
  const view = new DataView(rawBuf);
  for (let i = 0; i < sampleCount; i++) view.setFloat32(i * 4, Math.sin(i * 0.1), true);
  const binRes = parseBinaryWithConfig(rawBuf, 'env.bin', {
    ...defaultBinaryConfig('env.bin', rawBuf.byteLength, null),
    reduction: { mode: 'envelope', targetPoints: 100 },
  });
  if (!binRes.ok) throw new Error(binRes.error);
  state = workspaceReducer(state, {
    slice: 'files',
    action: { type: 'ADD_PARSED_FILE', payload: { id: 'bin-env', fileName: 'env.bin', text: binRes.summaryText, parsed: binRes.parsed } },
  });
  const saved = snapshotFromWorkspace(state);
  if (!saved) throw new Error('snapshot');
  const reloaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
  expect(reloaded).not.toBeNull();
  if (!reloaded) return;

  expect(reloaded.files[0]?.traces[0]?.envelopeOf).toBe(sampleCount);
  expect(reloaded.files[0]?.datasets?.[0]?.envelopeOf).toBe(sampleCount);
  expect(reloaded.files[0]?.displayTraces?.[0]?.envelopeOf).toBe(sampleCount);
  expect(reloaded.datasets[0]?.envelopeOf).toBe(sampleCount);
  expect(reloaded.displayTraces[0]?.envelopeOf).toBe(sampleCount);

  const restored = workspaceFromSnapshot(initialWorkspaceState(), reloaded);
  expect(restored).not.toBeNull();
  if (!restored) return;
  const viewTrace = traceView(restored.files, restored.traces).allKnownTraces[0];
  expect(viewTrace?.envelopeOf).toBe(sampleCount);
  expect(isEnvelopeTrace(viewTrace)).toBe(true);
  expect(viewTrace?.isUniform).toBe(false);

  // Invalid envelopeOf rejected on dataset, displayTrace, and trace.
  for (const bad of [0, -5, 1.5, '100', null]) {
    expect(migrateWorkspaceV5({
      ...reloaded,
      datasets: reloaded.datasets.map((d) => ({ ...d, envelopeOf: bad })),
      files: reloaded.files.map((f) => ({ ...f, datasets: f.datasets?.map((d) => ({ ...d, envelopeOf: bad })) })),
    })).toBeNull();
    expect(migrateWorkspaceV5({
      ...reloaded,
      displayTraces: reloaded.displayTraces.map((d) => ({ ...d, envelopeOf: bad })),
      files: reloaded.files.map((f) => ({ ...f, displayTraces: f.displayTraces?.map((d) => ({ ...d, envelopeOf: bad })) })),
    })).toBeNull();
    expect(migrateWorkspaceV5({
      ...reloaded,
      files: reloaded.files.map((f) => ({ ...f, traces: f.traces.map((t) => ({ ...t, envelopeOf: bad })) })),
    })).toBeNull();
  }

  // Mismatch between file-owned dataset and top-level dataset fails sameValue.
  expect(migrateWorkspaceV5({
    ...reloaded,
    datasets: reloaded.datasets.map((d) => ({ ...d, envelopeOf: sampleCount + 1 })),
  })).toBeNull();

  // Legacy (< 5) payloads with invalid envelopeOf must also be rejected rather than passed through.
  expect(migrateWorkspaceV5({ ...reloaded, version: 4 })).not.toBeNull();
  expect(migrateWorkspaceV5({
    ...reloaded,
    version: 4,
    files: reloaded.files.map((f) => ({ ...f, traces: f.traces.map((t) => ({ ...t, envelopeOf: -10 })) })),
  })).toBeNull();
  expect(migrateWorkspaceV5({
    ...reloaded,
    version: 4,
    datasets: reloaded.datasets.map((d) => ({ ...d, envelopeOf: -10 })),
    files: reloaded.files.map((f) => ({ ...f, datasets: f.datasets?.map((d) => ({ ...d, envelopeOf: -10 })) })),
  })).toBeNull();
  expect(migrateWorkspaceV5({
    ...reloaded,
    version: 4,
    displayTraces: reloaded.displayTraces.map((d) => ({ ...d, envelopeOf: -10 })),
    files: reloaded.files.map((f) => ({ ...f, displayTraces: f.displayTraces?.map((d) => ({ ...d, envelopeOf: -10 })) })),
  })).toBeNull();

  // Mismatched valid envelopeOf between top-level and file-owned collections in v4 must be rejected.
  expect(migrateWorkspaceV5({
    ...reloaded,
    version: 4,
    datasets: reloaded.datasets.map((d) => ({ ...d, envelopeOf: sampleCount * 2 })),
  })).toBeNull();
  expect(migrateWorkspaceV5({
    ...reloaded,
    version: 4,
    displayTraces: reloaded.displayTraces.map((d) => ({ ...d, envelopeOf: sampleCount * 2 })),
  })).toBeNull();

  // Even when explicitCollections is false (e.g. displayTraces omitted), invalid or mismatched file-level envelopeOf is rejected.
  const { displayTraces: _omitDisplays, ...v4NoDisplays } = reloaded;
  expect(migrateWorkspaceV5({
    ...v4NoDisplays,
    version: 4,
    files: reloaded.files.map((f) => ({ ...f, datasets: f.datasets?.map((d) => ({ ...d, envelopeOf: -10 })) })),
  })).toBeNull();
  expect(migrateWorkspaceV5({
    ...v4NoDisplays,
    version: 4,
    files: reloaded.files.map((f) => ({ ...f, datasets: f.datasets?.map((d) => ({ ...d, envelopeOf: sampleCount * 2 })) })),
  })).toBeNull();

  // Any migrated v4 envelope snapshot (explicit collections or trace-only) round-trips cleanly through v5 validation.
  const upgradedExplicit = migrateWorkspaceV5({ ...reloaded, version: 4 });
  expect(upgradedExplicit).not.toBeNull();
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(upgradedExplicit)))).toEqual(upgradedExplicit);

  const { datasets: _omitTopDatasets, displayTraces: _omitTopDisplays, ...v4TraceOnlyBase } = reloaded;
  const upgradedTraceOnly = migrateWorkspaceV5({
    ...v4TraceOnlyBase,
    version: 4,
    files: reloaded.files.map(({ datasets: _d, displayTraces: _dt, ...f }) => f),
  });
  expect(upgradedTraceOnly).not.toBeNull();
  expect(upgradedTraceOnly?.datasets[0]?.envelopeOf).toBe(sampleCount);
  expect(upgradedTraceOnly?.displayTraces[0]?.envelopeOf).toBe(sampleCount);
  expect(migrateWorkspaceV5(JSON.parse(JSON.stringify(upgradedTraceOnly)))).toEqual(upgradedTraceOnly);
});

it('round-trips WizardConfig.network in v5 workspaces and rejects invalid network configs', () => {
  const csv = [
    'Frequency (GHz),S11 dB,S11 ang,S21 dB,S21 ang',
    '1.0,-15,45,-1.2,-30',
    '2.0,-18,20,-1.5,-60',
  ].join('\n');
  const openParsed = parseForImport(csv, 'amp.csv');
  const networkConfig: WizardConfig = {
    ...(openParsed.suggestedConfig ?? {
      delimiter: ',',
      skipRows: 1,
      xCol: 0,
      yCols: [1, 2, 3, 4],
      xMult: 1e9,
      yMult: 1,
      xUnit: 'GHz',
      domain: 'frequency',
      confidence: 1,
      headers: ['Frequency (GHz)', 'S11 dB', 'S11 ang', 'S21 dB', 'S21 ang'],
    }),
    network: {
      portCount: 2,
      format: 'DB',
      angleUnit: 'deg',
      referenceOhms: 50,
      cells: [
        { row: 0, col: 0, first: 1, second: 2 },
        { row: 1, col: 0, first: 3, second: 4 },
      ],
    },
  };

  const state = initialWorkspaceState();
  let resolved = workspaceReducer(state, {
    slice: 'open-data',
    inputs: [{ id: 'csv-net', name: 'amp.csv', text: csv, parsed: openParsed }],
    maxGrid: 4,
  });
  resolved = workspaceReducer(resolved, {
    slice: 'files',
    maxGrid: 4,
    action: { type: 'RESOLVE_WIZARD', payload: { id: 'csv-net', config: networkConfig } },
  });

  const saved = snapshotFromWorkspace(resolved);
  if (!saved) throw new Error('expected snapshot');
  const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
  expect(migrated).not.toBeNull();
  expect(migrated?.files[0]?.wizardConfig?.network).toEqual(networkConfig.network);
  expect(migrated?.files[0]?.touchstoneNetwork?.cellOrder).toBe('spec');

  const withNetwork = (network: unknown) => JSON.parse(JSON.stringify({
    ...migrated,
    files: migrated?.files.map((file, idx) => (idx === 0 ? {
      ...file,
      wizardConfig: file.wizardConfig ? { ...file.wizardConfig, network } : undefined,
    } : file)),
  }));

  expect(migrateWorkspaceV5(withNetwork({ ...networkConfig.network, portCount: 5 }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({ ...networkConfig.network, format: 'XY' }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({ ...networkConfig.network, angleUnit: 'grad' }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({ ...networkConfig.network, referenceOhms: 0 }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({ ...networkConfig.network, cells: [] }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({
    ...networkConfig.network,
    cells: [{ row: 2, col: 0, first: 1, second: 2 }],
  }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({
    ...networkConfig.network,
    cells: [
      { row: 0, col: 0, first: 1, second: 2 },
      { row: 0, col: 0, first: 3, second: 4 },
    ],
  }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({
    ...networkConfig.network,
    cells: [
      { row: 0, col: 0, first: 0, second: 2 },
    ],
  }))).toBeNull();
  expect(migrateWorkspaceV5(withNetwork({
    ...networkConfig.network,
    cells: [
      { row: 0, col: 0, first: 1, second: 2 },
      { row: 1, col: 0, first: 2, second: 3 },
    ],
  }))).toBeNull();
});


it('round-trips a loaded customTitle that matches the generated title pattern', () => {
  let state = workspaceReducer(initialWorkspaceState(), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 2, maxGrid: 4 } });
  state = {
    ...state,
    panes: {
      ...state.panes,
      panes: state.panes.panes.map(pane => pane.id === 'pane-1' ? { ...pane, title: 'Pane 10', customTitle: true } : pane),
    },
  };
  state = workspaceReducer(state, { slice: 'layout', action: { type: 'SWAP_PANES', sourcePaneId: 'pane-1', targetPaneId: 'pane-2' } });
  const saved = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(state))));
  expect(saved?.panes.map(pane => pane.title)).toEqual(['Pane 1', 'Pane 10']);
  expect(saved?.panes[1]?.customTitle).toBe(true);
});

describe('workspace v5 Results panes', () => {
  it('round-trips Eye ownership and a Results source together', () => {
    const state = workspaceFromSnapshot(initialWorkspaceState(), savedEyeWorkspace());
    const eye = state?.analysis.analyses[0];
    if (!state || !eye) throw new Error('Missing Eye card');
    const withMeasure = workspaceReducer(state, { slice: 'analysis', action: {
      type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: eye.source },
    } });
    const measure = withMeasure.analysis.analyses.find(card => card.toolId === 'waveform');
    if (!measure) throw new Error('Missing Waveform card');
    const withResults = workspaceReducer(withMeasure, { slice: 'panes', action: {
      type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId: measure.id },
    } });
    const resultPane = withResults.panes.panes.find(pane => pane.renderMode === 'results');
    if (!resultPane) throw new Error('Missing Results pane');

    expect(workspaceReducer(withResults, { slice: 'panes', action: {
      type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: resultPane.id, instanceId: eye.id },
    } })).toBe(withResults);
    expect(workspaceReducer(withResults, { slice: 'panes', action: {
      type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId: eye.id },
    } })).toBe(withResults);

    const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify(snapshotFromWorkspace(withResults))));
    if (!migrated) throw new Error('Missing migrated workspace');
    const restored = workspaceFromSnapshot(initialWorkspaceState(), migrated);
    expect(restored?.analysis.analyses.find(card => card.id === eye.id)?.ownedPaneId).toBe('pane-2');
    expect(restored?.panes.panes.find(pane => pane.id === 'pane-2')?.renderMode).toBe('eye');
    expect(restored?.panes.panes.find(pane => pane.id === resultPane.id)).toMatchObject({
      renderMode: 'results', resultsSource: measure.id,
    });
    expect(Object.values(restored?.panes.tracePaneMap ?? {}).flat()).not.toContain(resultPane.id);
  });

  it('round-trips a Results pane with resultsSource without bumping version', () => {
    let state = workspaceReducer(initialWorkspaceState(), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } });
    state = {
      ...state,
      panes: {
        ...state.panes,
        panes: state.panes.panes.map((pane, index) => index === 1
          ? { ...pane, renderMode: 'results' as const, typed: true, resultsSource: 'analysis-ip3-1' }
          : pane),
      },
    };
    const saved = snapshotFromWorkspace(state);
    expect(saved?.version).toBe(5);
    expect(saved?.panes[1]?.renderMode).toBe('results');
    expect(saved?.panes[1]?.resultsSource).toBe('analysis-ip3-1');
    const reloaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
    expect(reloaded?.version).toBe(5);
    expect(reloaded?.panes[1]?.renderMode).toBe('results');
    expect(reloaded?.panes[1]?.resultsSource).toBe('analysis-ip3-1');
    const restored = reloaded ? workspaceFromSnapshot(initialWorkspaceState(), reloaded) : null;
    expect(restored?.panes.panes[1]?.renderMode).toBe('results');
    expect(restored?.panes.panes[1]?.resultsSource).toBe('analysis-ip3-1');
  });

  it('opens an older v5 file without resultsSource unchanged', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
    if (!valid) throw Error('fixture');
    expect(valid.panes.every(pane => pane.resultsSource === undefined)).toBe(true);
    const reloaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(valid)));
    expect(reloaded).not.toBeNull();
    expect(reloaded?.panes.every(pane => pane.resultsSource === undefined)).toBe(true);
  });

  it('rejects a non-string resultsSource on strict v5 load', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
    if (!valid) throw Error('fixture');
    for (const bad of [null, 42, true, {}, []]) {
      const broken = {
        ...valid,
        panes: valid.panes.map((pane, index) => index === 0 ? { ...pane, resultsSource: bad } : pane),
      };
      expect(migrateWorkspaceV5(broken)).toBeNull();
    }
  });

  it('accepts a Results pane whose resultsSource names no saved analysis instance', () => {
    const valid = migrateWorkspaceV5(fixture('workspace-v4-eight-pane-extension'));
    if (!valid) throw Error('fixture');
    const targetId = valid.panes[0]?.id;
    if (!targetId) throw Error('fixture pane');
    const cleanedAssignments = Object.fromEntries(
      Object.entries(valid.traceAssignments).map(([name, ids]) => [name, ids.filter(id => id !== targetId)]),
    );
    const withUnknown = {
      ...valid,
      traceAssignments: cleanedAssignments,
      paneActiveTraceMap: { ...valid.paneActiveTraceMap, [targetId]: null },
      panes: valid.panes.map((pane, index) => index === 0
        ? { ...pane, renderMode: 'results' as const, typed: true, resultsSource: 'removed-card-id' }
        : pane),
    };
    const loaded = migrateWorkspaceV5(JSON.parse(JSON.stringify(withUnknown)));
    expect(loaded).not.toBeNull();
    expect(loaded?.panes[0]?.renderMode).toBe('results');
    expect(loaded?.panes[0]?.resultsSource).toBe('removed-card-id');
    const restored = loaded ? workspaceFromSnapshot(initialWorkspaceState(), loaded) : null;
    expect(restored?.panes.panes[0]?.renderMode).toBe('results');
    expect(restored?.panes.panes[0]?.resultsSource).toBe('removed-card-id');
  });
});

it('workspace v5 round-trips Touchstone mixed-mode config, datasets, and controls, and rejects invalid pairing', () => {
  const s4p = [
    '# GHz S RI R 50',
    '1.0 0.1 0 0.05 0 0.8 0 0.02 0',
    '    0.05 0 0.1 0 0.02 0 0.8 0',
    '    0.8 0 0.02 0 0.1 0 0.05 0',
    '    0.02 0 0.8 0 0.05 0 0.1 0',
  ].join('\n');
  const parsed = parseTouchstoneFile(s4p, 'diff.s4p');
  let ws = workspaceReducer(initialWorkspaceState(), {
    slice: 'files',
    action: { type: 'ADD_PARSED_FILE', payload: { id: 'f-mm', fileName: 'diff.s4p', parsed, text: s4p } },
  });
  ws = workspaceReducer(ws, {
    slice: 'files',
    action: {
      type: 'SET_MIXED_MODE_CONFIG',
      payload: {
        fileId: 'f-mm',
        config: { preset: 'through', pairs: [{ pos: 1, neg: 3 }, { pos: 2, neg: 4 }], singleEnded: [] },
      },
    },
  });
  ws = workspaceReducer(ws, {
    slice: 'files',
    action: { type: 'APPEND_TOUCHSTONE_VIEW', payload: { fileId: 'f-mm', family: 'MM', row: 2, col: 1, view: 'dB' } },
  });

  const saved = snapshotFromWorkspace(ws);
  if (!saved) throw new Error('expected snapshot');
  const migrated = migrateWorkspaceV5(JSON.parse(JSON.stringify(saved)));
  expect(migrated).not.toBeNull();
  expect(migrated?.files[0]?.mixedModeConfig).toEqual({
    preset: 'through',
    pairs: [{ pos: 1, neg: 3 }, { pos: 2, neg: 4 }],
    singleEnded: [],
  });
  expect(migrated?.files[0]?.touchstoneControls?.activeFamily).toBe('MM');

  // Invalid mixedModeConfig (duplicate port) is rejected.
  const corrupted = JSON.parse(JSON.stringify(migrated));
  corrupted.files[0].mixedModeConfig = { preset: 'custom', pairs: [{ pos: 1, neg: 1 }, { pos: 3, neg: 4 }], singleEnded: [] };
  expect(migrateWorkspaceV5(corrupted)).toBeNull();

});
