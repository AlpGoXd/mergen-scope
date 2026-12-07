import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';
import { eyeCardMessage } from '../../src/domain/analysis/eye/card-view';
import { MAX_EYE_SAMPLES } from '../../src/domain/analysis/eye/signal';
import { eyeDiagramTool } from '../../src/domain/analysis/tools/eye-diagram';
import { computeInstance, createInstance } from '../../src/domain/analysis/instances';
import { validateToolParameters } from '../../src/domain/analysis/tool-contract';
import { dropHint, eyePaneDropHint } from '../../src/domain/pane-drop-hints';
import { canPlaceMembership, planPaneTypeChange } from '../../src/domain/pane-placement';
import { planEyePaneReplacement, planNewEyePane } from '../../src/domain/workspace/workspace-pane-removal';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { eyeResultOf } from '../../src/hooks/use-analysis-cache';
import { createAnalysisCacheStore, resolveAnalysisComputePlan } from '../../src/stores/analysis-cache-store';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/workspace/workspace-engine';
import type { WorkspaceEngine } from '../../src/stores/workspace/workspace-engine';
import type { WorkspaceAction } from '../../src/stores/workspace/workspace-state';
import { DEFAULT_EYE_SETTINGS } from '../../src/types/pane';
import { canLinkX } from '../../src/domain/x-link';

const signal = eyeSignal({ symbols: 256, samplesPerUI: 12 });
const trace = makeTestTrace({
  id: 'scope', name: 'scope', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' },
  data: Array.from(signal.time, (freq, index) => ({ freq, amp: signal.value[index] ?? NaN })),
});

describe('Eye diagram tool', () => {
  it('validates choices and numbers, including whole UIs and the automatic PLL bandwidth', () => {
    expect(validateToolParameters(eyeDiagramTool, {})).toMatchObject({
      valid: true, values: {
        levels: 'auto', timing: 'auto', clock: 'pll', pllPreset: 'default', pllOrder: 'second', pllDamping: 0.707,
        pllBandwidthMHz: 0, uiShown: 2, range: 'all', shading: 'trace-hue',
      },
    });
    for (const levels of ['pam3', 'pam4', 'pam6', 'pam8', 'custom']) {
      expect(validateToolParameters(eyeDiagramTool, { levels }).valid).toBe(true);
    }
    for (const values of [
      { levels: 'pam5' }, { timing: 'other' }, { offsetPs: Infinity }, { bitLengthPs: 0 },
      { pllBandwidthMHz: -1 }, { pllPreset: 'pcie' }, { pllOrder: 'third' }, { pllDamping: 0.29 },
      { pllDamping: 2.01 }, { pllDamping: NaN }, { uiShown: 1.5 }, { uiShown: 9 }, { shading: 'rainbow' },
    ]) expect(validateToolParameters(eyeDiagramTool, values).valid).toBe(false);
    expect(eyeDiagramTool.appliesTo(makeTestTrace()).allowed).toBe(false);
    expect(eyeDiagramTool.appliesTo(trace).allowed).toBe(true);
  });

  it('publishes the typed result through the contract, with the same trace-time offset after slicing', () => {
    const instance = createInstance('analysis-1', 'eye-diagram', { traceId: trace.id }, {
      timing: 'manual', bitLengthPs: 100, offsetPs: 31, clock: 'constant', range: 'visible',
    });
    if (!instance) throw new Error('Missing instance');
    const inputs = { traces: [trace], tracePaneMap: { [trace.name]: ['source'] } };
    const whole = eyeResultOf(computeInstance(instance, inputs));
    const visibleInputs = { ...inputs, paneRanges: { source: { left: 4e-9, right: 20e-9 } } };
    const sliced = computeInstance(instance, visibleInputs);
    const eye = eyeResultOf(sliced);
    expect(eye?.timing?.offsetS).toBeCloseTo(signal.offsetS, 20);
    expect(eye?.timing?.offsetS).toBe(whole?.timing?.offsetS);
    expect(eye?.timing?.uiCount).toBeLessThan(whole?.timing?.uiCount ?? 0);
    expect(eye?.fold?.phaseUI).toBeInstanceOf(Float64Array);
    expect(sliced.outputs?.find(output => output.type === 'numbers')?.values.bitRate).toBeCloseTo(1e10, 3);

    const cache = createAnalysisCacheStore();
    const traces = new Map([[trace.id, trace]]);
    for (const context of [visibleInputs, inputs]) {
      const card = cache.readResult(resolveAnalysisComputePlan(instance, context, traces)).result;
      const changedDisplay = { ...instance, ownedPaneId: 'eye', params: { ...instance.params, shading: 'grey' } };
      const pane = cache.readResult(resolveAnalysisComputePlan(changedDisplay, context, traces)).result;
      expect(eyeResultOf(card)).toBe(eyeResultOf(pane));
    }
  });

  // This test can exceed Vitest's 5-second default when the suite runs in parallel.
  it('folds an inclusive pane range from a capture over the sample limit', () => {
    const left = trace.data[0]?.freq ?? NaN;
    const right = trace.data.at(-1)?.freq ?? NaN;
    const outside = { freq: right + signal.uiS, amp: 0 };
    // Represent the long tail without allocating millions of points.
    const data = new Proxy(trace.data, {
      get(points, key) {
        if (key === 'length') return MAX_EYE_SAMPLES + 1;
        const index = typeof key === 'string' ? Number(key) : NaN;
        return Number.isInteger(index) && index >= 0 ? points[index] ?? outside : Reflect.get(points, key);
      },
    });
    const instance = createInstance('analysis-1', 'eye-diagram', { traceId: trace.id }, { range: 'visible' });
    if (!instance) throw new Error('Missing instance');
    const inputs = { tracePaneMap: { [trace.name]: ['source'] }, paneRanges: { source: { left, right } } };
    const visible = eyeResultOf(computeInstance(instance, { ...inputs, traces: [{ ...trace, data }] }));
    expect(visible?.fold?.phaseUI).toHaveLength(trace.data.length);
    expect(visible).toEqual(eyeResultOf(computeInstance(instance, { traces: [trace] })));

    const whole = { ...instance, params: { ...instance.params, range: 'all' } };
    const oversized = eyeResultOf(computeInstance(whole, { ...inputs, traces: [{ ...trace, data }] }));
    expect(oversized?.fold).toBeNull();
    expect(oversized?.messages).toEqual([{ code: 'too-many-samples' }]);
    const message = oversized?.messages[0];
    expect(message && eyeCardMessage(message)).toMatchObject({
      tone: 'warning', text: expect.stringContaining('exceeds the eye diagram limit of'),
    });
    const zoomedOut = eyeResultOf(computeInstance(instance, {
      ...inputs, traces: [{ ...trace, data }], paneRanges: { source: { left, right: outside.freq } },
    }));
    expect(zoomedOut?.messages).toEqual(oversized?.messages);
  }, 20_000);

  it('filters unordered time data and preserves the input order inside the pane range', () => {
    const data = [{ freq: 5, amp: 1 }, { freq: 1, amp: 0 }, { freq: 0, amp: 1 }, { freq: 2, amp: 0 }];
    const instance = createInstance('analysis-1', 'eye-diagram', { traceId: trace.id }, { range: 'visible' });
    if (!instance) throw new Error('Missing instance');
    const eye = eyeResultOf(computeInstance(instance, {
      traces: [{ ...trace, data }],
      tracePaneMap: { [trace.name]: ['source'] },
      paneRanges: { source: { left: 0, right: 2 } },
    }));
    expect(eye?.messages).toEqual([{ code: 'time-not-increasing', sampleIndex: 1 }]);
  });

  it('finds an eye with the default settings on the browser test capture', () => {
    const file = 'eye-prbs7-nrz-noisy.csv';
    const csv = readFileSync(`tests/fixtures/${file}`, 'utf8');
    const trace = parseMeasurementFile(csv, file).traces[0];
    if (!trace) throw new Error('Missing fixture trace');
    const instance = createInstance('analysis-1', 'eye-diagram', { traceId: trace.id });
    if (!instance) throw new Error('Missing instance');
    const eye = eyeResultOf(computeInstance(instance, { traces: [trace] }));
    expect(eye?.timing?.uiCount).toBe(2050);
    expect(eye?.fold?.phaseUI).toBeInstanceOf(Float64Array);
    expect(eye?.measurements?.amplitude).toMatchObject({
      eyeAmplitudeV: expect.closeTo(0.8, 2),
      eyeHeightV: expect.closeTo(0.663, 2),
      eyeHeight3SigmaV: expect.closeTo(0.662, 2),
      railNoiseRmsV: [expect.closeTo(0.0233, 3), expect.closeTo(0.0225, 3)],
      qFactor: expect.closeTo(17.4, 0),
    });
    expect(eye?.measurements?.timing).toMatchObject({
      eyeWidthUI: expect.closeTo(0.796, 2),
      jitterRmsS: expect.closeTo(3.15e-12, 12),
    });
    expect(eye?.overlay?.openings[0]).toMatchObject({
      height: expect.objectContaining({ x: expect.closeTo(0.494, 3) }),
      width: expect.objectContaining({ y: expect.any(Number) }),
      crossings: expect.arrayContaining([expect.objectContaining({ x: expect.any(Number) })]),
    });
  });
});

function change(engine: WorkspaceEngine, command: WorkspaceAction): WorkspaceEngine {
  return workspaceEngineReducer(engine, { type: 'change', command });
}

function setup(): WorkspaceEngine {
  const imported = change(initialWorkspaceEngine(), {
    slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
      id: 'scope-file', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] },
    } },
  });
  return change(imported, { slice: 'panes', action: {
    type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] },
  } });
}

const addEye = (engine: WorkspaceEngine, maxGrid: 4 | 8 = 4) => change(engine, {
  slice: 'analysis', maxGrid, action: { type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: trace.id } } },
});
const undo = (engine: WorkspaceEngine) => workspaceEngineReducer(engine, { type: 'undo' });

describe('Eye pane ownership', () => {
  it('adds and removes the card and pane together, with one history entry per operation', () => {
    const original = setup();
    const added = addEye(original);
    expect(added.history.past).toHaveLength(original.history.past.length + 1);
    expect(added.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
    expect(added.present.panes.panes[1]).toMatchObject({
      id: 'pane-2', title: 'Pane 2', renderMode: 'eye', typed: true, xLinkGroup: null, settings: { eye: DEFAULT_EYE_SETTINGS },
    });
    expect(added.present.panes.tracePaneMap[trace.name]).toEqual(['pane-1']);
    expect(undo(added).present.analysis.analyses).toHaveLength(0);
    expect(undo(added).present.panes.panes).toHaveLength(1);
    const removed = change(added, { slice: 'analysis', action: { type: 'REMOVE_ANALYSIS', payload: { id: 'analysis-1' } } });
    expect(removed.history.past).toHaveLength(added.history.past.length + 1);
    expect(removed.present.analysis.analyses).toHaveLength(0);
    expect(removed.present.panes.panes).toHaveLength(1);
    expect(undo(removed).present.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
    expect(undo(removed).present.panes.panes[1]?.renderMode).toBe('eye');
  });

  it('closes the pane, keeps the card and can show it again', () => {
    const added = addEye(setup());
    const closed = change(added, { slice: 'remove-pane', targetPaneId: 'pane-2', expectedRevision: added.present.revision, confirmed: false });
    expect(closed.history.past).toHaveLength(added.history.past.length + 1);
    expect(closed.present.analysis.analyses[0]?.ownedPaneId).toBeNull();
    expect(closed.present.panes.panes).toHaveLength(1);
    expect(closed.toastMessage).toBe('Eye pane closed. Show it again from the Eye card or drag the card onto a pane.');
    const restored = undo(closed).present;
    expect(restored.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
    expect(restored.layout).toEqual(added.present.layout);
    expect(restored.panes).toEqual(added.present.panes);
    const shown = change(closed, { slice: 'analysis', action: { type: 'SHOW_EYE_PANE', payload: { id: 'analysis-1' } } });
    expect(shown.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-3');
    expect(shown.present.panes.panes[1]?.renderMode).toBe('eye');
  });

  it('clears the last Eye pane in place and restores ownership on undo', () => {
    const added = addEye(setup());
    const onlyEye = change(added, { slice: 'remove-pane', targetPaneId: 'pane-1', expectedRevision: added.present.revision, confirmed: true });
    expect(onlyEye.present.panes.panes).toHaveLength(1);
    expect(onlyEye.present.panes.panes[0]).toMatchObject({ id: 'pane-2', renderMode: 'eye' });

    const closed = change(onlyEye, { slice: 'remove-pane', targetPaneId: 'pane-2', expectedRevision: onlyEye.present.revision, confirmed: true });
    expect(closed.history.past).toHaveLength(onlyEye.history.past.length + 1);
    expect(closed.present.layout).toEqual(onlyEye.present.layout);
    expect(closed.present.panes.panes).toHaveLength(1);
    expect(closed.present.panes.panes[0]).toMatchObject({ id: 'pane-2', renderMode: 'cartesian', typed: false });
    expect(closed.present.analysis.analyses[0]?.ownedPaneId).toBeNull();
    const restored = undo(closed).present;
    expect(restored.panes).toEqual(onlyEye.present.panes);
    expect(restored.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
  });

  it('shows a closed Eye in the existing empty pane chosen by the picker or drop', () => {
    const added = addEye(setup());
    const closed = change(added, { slice: 'remove-pane', targetPaneId: 'pane-2', expectedRevision: added.present.revision, confirmed: true });
    const before = change(closed, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } });
    const show = (paneId: string): WorkspaceAction => ({ slice: 'analysis', action: { type: 'SHOW_EYE_PANE', payload: { id: 'analysis-1', paneId } } });
    expect(eyePaneDropHint(before.present, 'analysis-1', 'pane-1')).toMatchObject({ kind: 'move' });
    expect(eyePaneDropHint(before.present, 'analysis-1', 'pane-3')).toEqual({ kind: 'move', text: 'Show Eye diagram here' });
    const shown = change(before, show('pane-3'));
    expect(shown.present.panes.panes.map(pane => [pane.id, pane.renderMode])).toEqual([['pane-1', 'cartesian'], ['pane-3', 'eye']]);
    expect(shown.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-3');
    expect(shown.history.past).toHaveLength(before.history.past.length + 1);
    expect(undo(shown).present.analysis.analyses[0]?.ownedPaneId).toBeNull();
    expect(undo(shown).present.panes.panes[1]?.renderMode).toBe('cartesian');
    expect(eyePaneDropHint(shown.present, 'analysis-1', 'pane-3').kind).toBe('none');
    expect(change(shown, show('pane-3'))).toBe(shown);
    expect(eyePaneDropHint(shown.present, 'analysis-1', 'pane-1')).toMatchObject({ kind: 'refused', text: 'Some traces have no compatible pane.' });
    expect(change(shown, show('pane-1'))).toBe(shown);
  });

  it('moves a shown Eye by card drop, keeping its settings and the old slot available', () => {
    const added = change(addEye(setup()), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 3, maxGrid: 4 } });
    const zoom = { left: 0, right: 1 };
    const before = change(added, { slice: 'panes', action: { type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-2', zoom } } });
    const moved = change(before, { slice: 'analysis', action: { type: 'SHOW_EYE_PANE', payload: { id: 'analysis-1', paneId: 'pane-3' } } });
    expect(moved.present.panes.panes.map(pane => pane.id)).toEqual(before.present.panes.panes.map(pane => pane.id));
    expect(moved.present.panes.panes.find(pane => pane.id === 'pane-2')).toMatchObject({ renderMode: 'cartesian', typed: false });
    expect(moved.present.panes.panes.find(pane => pane.id === 'pane-3')).toMatchObject({
      renderMode: 'eye', settings: before.present.panes.panes.find(pane => pane.id === 'pane-2')?.settings,
    });
    expect(moved.present.panes.paneXZooms).toEqual({ 'pane-3': zoom });
    expect(moved.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-3');
    expect(moved.history.past).toHaveLength(before.history.past.length + 1);
    expect(undo(moved).present.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
  });

  it('keeps the Eye owner and chart traces with their panes when swapping slots', () => {
    const added = addEye(setup());
    const swapped = change(added, { slice: 'layout', action: { type: 'SWAP_PANES', sourcePaneId: 'pane-2', targetPaneId: 'pane-1' } });
    expect(swapped.present.panes.panes.map(pane => [pane.id, pane.title, pane.renderMode])).toEqual([
      ['pane-2', 'Pane 1', 'eye'], ['pane-1', 'Pane 2', 'cartesian'],
    ]);
    expect(swapped.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
    expect(swapped.present.panes.tracePaneMap[trace.name]).toEqual(['pane-1']);
    expect(undo(swapped).present.panes.panes.map(pane => pane.id)).toEqual(['pane-1', 'pane-2']);
  });

  it('keeps the Eye card when its source is removed, like other measure cards', () => {
    const added = addEye(setup());
    const removedSource = change(added, { slice: 'files', action: { type: 'REMOVE_FILE', payload: { fileId: 'scope-file' } } });
    expect(removedSource.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
    expect(removedSource.present.panes.tracePaneMap[trace.name]).toBeUndefined();
    expect(undo(removedSource).present.files.files).toHaveLength(1);
  });

  it('refuses assignment, drops, type changes and X linking', () => {
    const added = addEye(setup());
    const { panes, tracePaneMap: memberships } = added.present.panes;
    const eye = panes[1];
    if (!eye) throw new Error('Missing Eye pane');
    const entry = { trace, paneIds: ['pane-1'] };
    const reason = "Pane 2 is an Eye pane. Traces can't be dropped on it.";
    expect(canPlaceMembership(entry, eye.id, panes, [entry])).toEqual({ allowed: false, reason });
    expect(dropHint({ drag: { kind: 'trace', traceName: trace.name }, pane: eye, panes, traces: [trace], memberships, displays: [] }))
      .toMatchObject({ kind: 'refused', reason });
    expect(planPaneTypeChange(panes, [entry], eye.id, 'cartesian').ok).toBe(false);
    expect(canLinkX(panes, { 'pane-1': 's', 'pane-2': 's' }, eye.id, 'pane-1').ok).toBe(false);
    const assigned = change(added, { slice: 'panes', action: {
      type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId: eye.id, allTraces: [trace] },
    } });
    expect(assigned.present.panes.tracePaneMap).toEqual(memberships);
  });

  it('adds a card at the limit and replaces a pane with relocation in one undo step', () => {
    const four = change(setup(), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 1, rows: 4, maxGrid: 4 } });
    const moved = change(four, { slice: 'panes', action: {
      type: 'MOVE_MEMBERSHIP', payload: { trace, fromPaneId: 'pane-1', targetPaneId: 'pane-2', allTraces: [trace] },
    } });
    const added = addEye(moved);
    expect(added.history.past).toHaveLength(moved.history.past.length + 1);
    expect(added.present.analysis.analyses[0]?.ownedPaneId).toBeNull();
    expect(added.present.panes.panes).toHaveLength(4);
    expect(planNewEyePane(added.present, 4)).toEqual({ ok: false, code: 'no-pane-free' });
    expect(planEyePaneReplacement(added.present, 'pane-2')).toMatchObject({
      ok: true, plan: { moved: [{ traceName: trace.name, from: ['pane-2'], to: 'pane-1' }] },
    });
    expect(eyePaneDropHint(added.present, 'analysis-1', 'pane-2')).toMatchObject({ kind: 'move' });
    const shown = change(added, { slice: 'analysis', action: { type: 'SHOW_EYE_PANE', payload: { id: 'analysis-1', paneId: 'pane-2' } } });
    expect(shown.history.past).toHaveLength(added.history.past.length + 1);
    expect(shown.present.panes.panes[1]?.renderMode).toBe('eye');
    expect(shown.present.panes.tracePaneMap[trace.name]).toEqual(['pane-1']);
    expect(shown.present.analysis.analyses[0]?.ownedPaneId).toBe('pane-2');
    const undone = undo(shown);
    expect(undone.present.panes.panes[1]?.renderMode).toBe('cartesian');
    expect(undone.present.panes.tracePaneMap[trace.name]).toEqual(['pane-2']);
    expect(undone.present.analysis.analyses[0]?.ownedPaneId).toBeNull();
    expect(addEye(four, 8).present.panes.panes).toHaveLength(5);
    const eight = change(setup(), { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 4, maxGrid: 8 } });
    expect(addEye(eight, 8).present.analysis.analyses[0]?.ownedPaneId).toBeNull();
  });
});
