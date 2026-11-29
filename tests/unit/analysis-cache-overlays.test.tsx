// @vitest-environment jsdom
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalysisInstanceCard } from '../../src/components/analysis/AnalysisInstanceCard';
import { getAnalysisTool } from '../../src/domain/analysis/tool-registry';
import { useAnalysisOverlays } from '../../src/hooks/use-analysis-overlays';
import type { AnalysisOverlay } from '../../src/hooks/use-analysis-overlays';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { createAnalysisCacheStore } from '../../src/stores/analysis-cache-store';
import {
  AggregateWorkspaceProvider,
  initialWorkspaceState,
  useAggregateWorkspace,
  workspaceReducer,
} from '../../src/stores/aggregate-workspace-store';
import type { TouchstoneNetwork } from '../../src/types/touchstone';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

function makeSineTimeTrace(id = 't1', name = 'ch1'): Trace {
  const data = Array.from({ length: 200 }, (_, i) => {
    const t = i * 1e-6;
    return { freq: t, amp: Math.sin(2 * Math.PI * 10_000 * t) };
  });
  return makeTestTrace({
    id,
    name,
    domain: 'time',
    family: 'waveform',
    units: { x: 's', y: 'V' },
    data,
  });
}

function makeBandSpectrumTrace(id = 'f1', name = 'sp1'): Trace {
  const data = Array.from({ length: 101 }, (_, i) => {
    const f = i * 1e6;
    const amp = Math.abs(f - 50e6) <= 10e6 ? -1 : -20;
    return { freq: f, amp };
  });
  return makeTestTrace({
    id,
    name,
    domain: 'frequency',
    family: 'spectrum',
    units: { x: 'Hz', y: 'dB' },
    data,
  });
}

describe('analysis shared cache and overlays', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('computes once per instance across AnalysisInstanceCard and multiple pane overlays, and keeps overlays referentially stable', () => {
    const bwTool = getAnalysisTool('bandwidth');
    const wfTool = getAnalysisTool('waveform');
    if (!bwTool || !wfTool) throw new Error('Expected bandwidth and waveform tools');
    const bwSpy = vi.spyOn(bwTool, 'compute');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const freqTrace = makeBandSpectrumTrace();
    const timeTrace = makeSineTimeTrace();

    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    const pane1Overlays: AnalysisOverlay[][] = [];
    const pane2Overlays: AnalysisOverlay[][] = [];

    function OverlayProbe({ paneId, sink }: { paneId: string; sink: AnalysisOverlay[][] }) {
      const overlays = useAnalysisOverlays(paneId);
      sink.push(overlays);
      return React.createElement('div', { 'data-testid': `overlay-${paneId}` }, String(overlays.length));
    }

    function Harness() {
      workspace = useAggregateWorkspace();
      return React.createElement(
        React.Fragment,
        null,
        workspace.state.analysis.analyses.map(instance =>
          React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
        ),
        React.createElement(OverlayProbe, { paneId: 'pane-1', sink: pane1Overlays }),
        React.createElement(OverlayProbe, { paneId: 'pane-2', sink: pane2Overlays }),
      );
    }

    render(React.createElement(StoreRoot, null, React.createElement(Harness)));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: {
          id: 'file-1',
          fileName: 'mix.dat',
          text: '',
          parsed: { format: 'rs-dat', meta: {}, traces: [freqTrace, timeTrace] },
        },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'CREATE_PANE', limit: 4 },
    });
    const pane2Id = state.panes.panes[1]?.id ?? 'pane-2';
    // Put freqTrace in both pane-1 and pane-2; timeTrace in pane-1 (via another pane? No, same-domain per pane, so test each separately or create pane-3/4).
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'CREATE_PANE', limit: 4 },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'CREATE_PANE', limit: 4 },
    });
    const pane3Id = state.panes.panes[2]?.id ?? 'pane-3';
    const pane4Id = state.panes.panes[3]?.id ?? 'pane-4';
    state = {
      ...state,
      panes: {
        ...state.panes,
        tracePaneMap: {
          [freqTrace.name]: ['pane-1', pane2Id],
          [timeTrace.name]: [pane3Id, pane4Id],
        },
      },
      lines: {
        ...state.lines,
        paneViews: {
          'pane-1': { x: [0, 100e6], y: [-30, 5] },
          [pane2Id]: { x: [0, 100e6], y: [-30, 5] },
          [pane3Id]: { x: [0, 2e-4], y: [-2, 2] },
          [pane4Id]: { x: [0, 2e-4], y: [-2, 2] },
        },
      },
    };
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'bandwidth', source: { traceId: freqTrace.id } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: timeTrace.id } } },
    });

    bwSpy.mockClear();
    wfSpy.mockClear();
    pane1Overlays.length = 0;
    pane2Overlays.length = 0;

    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });

    // Both card + pane-1 overlay + pane-2 overlay share 1 compute!
    expect(bwSpy).toHaveBeenCalledTimes(1);
    expect(wfSpy).toHaveBeenCalledTimes(1);
    const firstP1 = pane1Overlays[pane1Overlays.length - 1];
    const firstP2 = pane2Overlays[pane2Overlays.length - 1];
    expect(firstP1).toHaveLength(1);
    expect(firstP2).toHaveLength(1);

    // X-range move on pane-1 must NOT recompute bandwidth, and pane-2's overlay array stays identical.
    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [10e6, 90e6], y: [-30, 5] } } },
      });
    });

    expect(bwSpy).toHaveBeenCalledTimes(1);
    expect(pane1Overlays[pane1Overlays.length - 1]).toBe(firstP1);
    expect(pane2Overlays[pane2Overlays.length - 1]).toBe(firstP2);

    // Hiding the overlay returns the empty array sentinel consistently.
    const bwId = workspace.state.analysis.analyses[0]?.id ?? 'analysis-1';
    act(() => {
      workspace.dispatch({
        slice: 'analysis',
        action: { type: 'SET_ANALYSIS_OVERLAY', payload: { id: bwId, overlay: false } },
      });
    });
    const hiddenP1 = pane1Overlays[pane1Overlays.length - 1];
    const hiddenP2 = pane2Overlays[pane2Overlays.length - 1];
    expect(hiddenP1).toEqual([]);
    expect(hiddenP1).toBe(hiddenP2);
  });

  it('does not recompute stability on Touchstone X zoom', () => {
    const stabTool = getAnalysisTool('stability');
    if (!stabTool) throw new Error('Expected stability tool');
    const stabSpy = vi.spyOn(stabTool, 'compute');

    const network: TouchstoneNetwork = {
      parameterType: 'S',
      portCount: 2,
      referenceOhms: 50,
      freqUnit: 'Hz',
      dataFormat: 'RI',
      comments: [],
      samples: [
        { freq: 1e9, sMatrix: [[{ re: 0.1, im: 0 }, { re: 0.01, im: 0 }], [{ re: 0.8, im: 0 }, { re: 0.1, im: 0 }]] },
        { freq: 2e9, sMatrix: [[{ re: 0.2, im: 0 }, { re: 0.02, im: 0 }], [{ re: 0.7, im: 0 }, { re: 0.2, im: 0 }]] },
      ],
      matrixFormat: 'full',
      version: 1,
    };
    const trace = {
      ...makeTestTrace({
        id: 's21',
        name: 's21',
        data: [
          { freq: 1e9, amp: -1.9 },
          { freq: 2e9, amp: -3.1 },
        ],
      }),
      fileId: 'ts-file',
      fileName: 'amp.s2p',
      touchstoneNetwork: network,
    } as Trace;

    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    function Harness() {
      workspace = useAggregateWorkspace();
      return React.createElement(
        React.Fragment,
        null,
        workspace.state.analysis.analyses.map(instance =>
          React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
        ),
      );
    }

    render(React.createElement(StoreRoot, null, React.createElement(Harness)));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: {
          id: 'ts-file',
          fileName: 'amp.s2p',
          text: '',
          parsed: { format: 'touchstone', meta: {}, traces: [trace], touchstoneNetwork: network },
        },
      },
    });
    const actualTrace = state.files.files[0]?.traces[0] ?? trace;
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: actualTrace, targetPaneId: 'pane-1', allTraces: [actualTrace] } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'stability', source: { traceId: actualTrace.id } } },
    });

    stabSpy.mockClear();
    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });
    expect(screen.getByTestId('analysis-card-analysis-1')).toHaveTextContent('Min K');
    expect(stabSpy).toHaveBeenCalledTimes(1);

    act(() => {
      workspace.dispatch({
        slice: 'panes',
        limit: 4,
        action: { type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-1', zoom: { left: 1.2e9, right: 1.8e9 } } },
      });
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [1.2e9, 1.8e9], y: [-10, 0] } } },
      });
    });
    expect(screen.getByTestId('analysis-card-analysis-1')).toHaveTextContent('Min K');
    expect(stabSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps line-crossings per-pane/per-trace overlay separation while caching across X/Y view updates', () => {
    const lcTool = getAnalysisTool('line-crossings');
    if (!lcTool) throw new Error('Expected line-crossings tool');
    const lcSpy = vi.spyOn(lcTool, 'compute');

    const t1 = makeTestTrace({
      id: 't1',
      name: 't1',
      interpolation: 'linear',
      data: [
        { freq: 0, amp: 0 },
        { freq: 10, amp: 10 },
      ],
    });
    const t2 = makeTestTrace({
      id: 't2',
      name: 't2',
      interpolation: 'linear',
      data: [
        { freq: 0, amp: 10 },
        { freq: 10, amp: 0 },
      ],
    });

    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    const pane1Overlays: AnalysisOverlay[][] = [];
    const pane2Overlays: AnalysisOverlay[][] = [];

    function OverlayProbe({ paneId, sink }: { paneId: string; sink: AnalysisOverlay[][] }) {
      const overlays = useAnalysisOverlays(paneId);
      sink.push(overlays);
      return null;
    }

    function Harness() {
      workspace = useAggregateWorkspace();
      return React.createElement(
        React.Fragment,
        null,
        workspace.state.analysis.analyses.map(instance =>
          React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
        ),
        React.createElement(OverlayProbe, { paneId: 'pane-1', sink: pane1Overlays }),
        React.createElement(OverlayProbe, { paneId: 'pane-2', sink: pane2Overlays }),
      );
    }

    render(React.createElement(StoreRoot, null, React.createElement(Harness)));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: { id: 'f', fileName: 'lc.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [t1, t2] } },
      },
    });
    state = workspaceReducer(state, { slice: 'panes', limit: 4, action: { type: 'CREATE_PANE', limit: 4 } });
    const pane2Id = state.panes.panes[1]?.id ?? 'pane-2';
    state = {
      ...state,
      panes: {
        ...state.panes,
        tracePaneMap: { [t1.name]: ['pane-1'], [t2.name]: [pane2Id] },
      },
      lines: {
        ...state.lines,
        refLines: [{ id: 1, type: 'v', value: 5, paneIds: ['pane-1', pane2Id], label: 'V1' }],
        paneViews: {
          'pane-1': { x: [0, 10], y: [0, 10] },
          [pane2Id]: { x: [0, 10], y: [0, 10] },
        },
      },
    };
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'line-crossings', source: { traceId: null, lineId: 1 } } },
    });

    lcSpy.mockClear();
    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });

    // 1 card compute + 1 pane-1 overlay compute + 1 pane-2 overlay compute = 3
    expect(lcSpy).toHaveBeenCalledTimes(3);
    const p1 = pane1Overlays[pane1Overlays.length - 1];
    const p2 = pane2Overlays[pane2Overlays.length - 1];
    expect(p1?.[0]?.shapes).toEqual([{ kind: 'dot', x: 5, y: 5 }]);
    expect(p2?.[0]?.shapes).toEqual([{ kind: 'dot', x: 5, y: 5 }]);
    expect(p1?.[0]?.colour).not.toBe(p2?.[0]?.colour);

    // Pan/zoom in X or Y causes 0 recomputes!
    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [1, 9], y: [1, 9] } } },
      });
    });
    expect(lcSpy).toHaveBeenCalledTimes(3);
  });

  it('prunes removed instances and cancels pending timers', () => {
    vi.useFakeTimers();
    const wfTool = getAnalysisTool('waveform');
    if (!wfTool) throw new Error('Expected waveform tool');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const timeTrace = makeSineTimeTrace();
    const store = createAnalysisCacheStore();
    const listener = vi.fn();
    store.subscribeInstance('analysis-1')(listener);

    const instance1 = {
      id: 'analysis-1',
      toolId: 'waveform',
      params: { range: 'visible' },
      source: { traceId: timeTrace.id },
      collapsed: false,
      outputTraceId: null,
    };
    const traceById = new Map([[timeTrace.id, timeTrace]]);
    const baseInputs = {
      traces: [timeTrace],
      tracePaneMap: { [timeTrace.name]: ['pane-1'] },
      paneRanges: { 'pane-1': { left: 0, right: 2e-4 } },
    };

    const firstPlan = {
      instanceId: 'analysis-1',
      computeTarget: instance1,
      scopedInputs: baseInputs,
      nonRangeDeps: {
        toolId: 'waveform',
        paramsKey: '[["range","visible"]]',
        primary: timeTrace,
        second: undefined,
        outputTraceId: null,
        isRangeDependent: true,
      },
      isRangeDependent: true,
      range: { paneKey: 'pane-1', left: 0, right: 2e-4 },
    };
    const nextPlan = {
      ...firstPlan,
      scopedInputs: {
        ...baseInputs,
        paneRanges: { 'pane-1': { left: 0, right: 1e-4 } },
      },
      range: { paneKey: 'pane-1', left: 0, right: 1e-4 },
    };

    expect(store.readResult(firstPlan).stale).toBe(false);
    expect(wfSpy).toHaveBeenCalledTimes(1);
    expect(store.readResult(nextPlan).stale).toBe(true);
    store.syncSettle(nextPlan);

    // Pruning before 150 ms cancels timer and drops cache entry.
    store.prune([]);
    vi.advanceTimersByTime(200);
    expect(wfSpy).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();

    // Reading after prune treats it as a fresh entry (recomputes synchronously).
    expect(store.readResult(firstPlan).stale).toBe(false);
    expect(wfSpy).toHaveBeenCalledTimes(2);
    expect(traceById.size).toBe(1);
    store.dispose();
  });

  it('degrades gracefully when rendered without StoreRoot / AnalysisCacheProvider', () => {
    const freqTrace = makeBandSpectrumTrace();
    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    const overlayResults: AnalysisOverlay[][] = [];

    function Standalone() {
      workspace = useAggregateWorkspace();
      overlayResults.push(useAnalysisOverlays('pane-1'));
      return React.createElement(
        React.Fragment,
        null,
        workspace.state.analysis.analyses.map(instance =>
          React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
        ),
      );
    }

    render(React.createElement(AggregateWorkspaceProvider, null, React.createElement(Standalone)));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: { id: 'f', fileName: 'sp.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [freqTrace] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: freqTrace, targetPaneId: 'pane-1', allTraces: [freqTrace] } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'bandwidth', source: { traceId: freqTrace.id } } },
    });

    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });

    expect(screen.getByTestId('analysis-card-analysis-1')).toBeInTheDocument();
    expect(overlayResults[overlayResults.length - 1]).toHaveLength(1);
  });
});
