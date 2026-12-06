// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartPane } from '../../src/components/chart/ChartPane';
import { ChartWorkspace } from '../../src/components/chart/ChartWorkspace';
import * as chartPaneAxesMod from '../../src/components/chart/use-chart-pane-axes';
import * as paneDataMod from '../../src/domain/pane-data';
import * as analysisContextMod from '../../src/hooks/use-analysis-context';
import * as analysisOverlaysMod from '../../src/hooks/use-analysis-overlays';
import { DEFAULT_DOCUMENT_OPTIONS } from '../../src/domain/export-document';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useOptionalAggregateWorkspace, workspaceReducer, initialWorkspaceState } from '../../src/stores/aggregate-workspace-store';
import type { WorkspaceState } from '../../src/stores/aggregate-workspace-store';
import { useAnalysisState } from '../../src/stores/analysis-store';
import { useMarkerState } from '../../src/stores/marker-store';
import { usePaneState } from '../../src/stores/pane-store';
import { useOptionalPaneViewStore, usePaneView, usePaneViews } from '../../src/stores/pane-view-store';
import { useRefLineState, VisibleRefLinesProvider } from '../../src/stores/ref-line-store';
import { useTraceState } from '../../src/stores/trace-store';
import { useUiState } from '../../src/stores/ui-store';
import type { ExportView } from '../../src/components/chart/export/export-context';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

function makeSineTrace(id: string, points = 256): Trace {
  const data = Array.from({ length: points }, (_, i) => {
    const freq = (i / (points - 1)) * 100e6;
    return { freq, amp: -20 + 10 * Math.sin((i / points) * Math.PI * 4) };
  });
  return makeTestTrace({
    id,
    name: id,
    dn: id.toUpperCase(),
    domain: 'frequency',
    units: { x: 'Hz', y: 'dBm' },
    data,
  });
}

function seedEightPaneState(linked: boolean, initialZoom?: { left: number; right: number }): WorkspaceState {
  const traces = Array.from({ length: 8 }, (_, i) => makeSineTrace(`t${i + 1}`));
  let state = initialWorkspaceState();
  state = workspaceReducer(state, {
    slice: 'files',
    action: {
      type: 'ADD_PARSED_FILE',
      payload: {
        id: 'file-1',
        fileName: 'eight.dat',
        text: '',
        parsed: { format: 'rs-dat', meta: {}, traces },
      },
    },
  });
  // Eight panes come from the grid now (2 columns x 4 rows), not from a pane count.
  state = workspaceReducer(state, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 4, maxGrid: 4 } });
  for (let i = 0; i < 8; i++) {
    const trace = traces[i]!;
    state = workspaceReducer(state, {
      slice: 'panes',
      action: {
        type: 'ASSIGN_TRACE_TO_PANE',
        payload: { trace, targetPaneId: `pane-${i + 1}`, allTraces: traces },
      },
    });
  }
  state = workspaceReducer(state, {
    slice: 'markers',
    action: {
      type: 'PLACE_MARKER',
      payload: { trace: traces[0]!, targetFreq: 50e6 },
    },
  });
  if (linked) {
    const units = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`pane-${i + 1}`, 'Hz']));
    for (let i = 2; i <= 8; i++) {
      state = workspaceReducer(state, {
        slice: 'panes',
        action: {
          type: 'LINK_X_PANES',
          payload: { paneId: 'pane-1', otherId: `pane-${i}`, units },
        },
      });
    }
  }
  if (initialZoom) {
    state = workspaceReducer(state, {
      slice: 'panes',
      action: {
        type: 'SET_PANE_ZOOM',
        payload: { paneId: 'pane-1', zoom: initialZoom },
      },
    });
  }
  return state;
}

const MemoSlot = React.memo(function MemoSlot({
  paneId,
  hideXTicks,
  onRender,
}: {
  paneId: string;
  hideXTicks: boolean;
  onRender: (id: string) => void;
}) {
  return (
    <VisibleRefLinesProvider>
      <React.Profiler id={paneId} onRender={onRender}>
        <ChartPane paneId={paneId} hideXTicks={hideXTicks} />
      </React.Profiler>
    </VisibleRefLinesProvider>
  );
});

function EightPaneHarness({
  seeded,
  onRender,
  onInspect,
}: {
  seeded: WorkspaceState;
  onRender: (id: string) => void;
  onInspect?: (api: {
    paneXZooms: ReturnType<typeof usePaneState>['paneXZooms'];
    markers: ReturnType<typeof useMarkerState>['markers'];
    paneViews: ReturnType<typeof usePaneViews>;
    traceHueSlots: ReturnType<typeof useUiState>['traceHueSlots'];
    publishView: (paneId: string, view: { x: readonly [number, number] | null; y: readonly [number, number] | null } | null) => void;
    pastLength: number;
    dispatch: NonNullable<ReturnType<typeof useOptionalAggregateWorkspace>>['historyDispatch'];
  }) => void;
}) {
  const aggregate = useOptionalAggregateWorkspace();
  const { panes, paneXZooms } = usePaneState();
  const { markers } = useMarkerState();
  const { traceHueSlots } = useUiState();
  const paneViews = usePaneViews();
  const paneViewStore = useOptionalPaneViewStore();
  const restoredRef = React.useRef(false);

  useEffect(() => {
    if (!aggregate || restoredRef.current) return;
    restoredRef.current = true;
    aggregate.historyDispatch({ type: 'change', command: { slice: 'restore', state: seeded } });
  }, [aggregate, seeded]);

  if (aggregate && paneViewStore && onInspect) {
    onInspect({
      paneXZooms,
      markers,
      paneViews,
      traceHueSlots,
      publishView: paneViewStore.publish,
      pastLength: aggregate.history.past.length,
      dispatch: aggregate.historyDispatch,
    });
  }

  return (
    <div style={{ width: 600, height: 240 }}>
      {panes.map((pane, idx) => (
        <MemoSlot
          key={pane.id}
          paneId={pane.id}
          hideXTicks={idx < panes.length - 1}
          onRender={onRender}
        />
      ))}
    </div>
  );
}

describe('ChartPane render isolation', () => {
  let origResizeObserver: typeof globalThis.ResizeObserver;
  let origBcr: typeof Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    origResizeObserver = globalThis.ResizeObserver;
    origBcr = Element.prototype.getBoundingClientRect;

    globalThis.ResizeObserver = class ResizeObserverMock {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        queueMicrotask(() => {
          this.cb(
            [{
              target,
              contentRect: {
                x: 0, y: 0, width: 600, height: 240,
                top: 0, left: 0, right: 600, bottom: 240,
                toJSON() { return {}; },
              } as DOMRectReadOnly,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            }],
            this,
          );
        });
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    Element.prototype.getBoundingClientRect = function () {
      return {
        x: 0, y: 0, width: 600, height: 240,
        top: 0, left: 0, right: 600, bottom: 240,
        toJSON() { return {}; },
      };
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.ResizeObserver = origResizeObserver;
    Element.prototype.getBoundingClientRect = origBcr;
  });

  async function mountEightPanes(linked: boolean, initialZoom?: { left: number; right: number }) {
    const profilerCounts = new Map<string, number>();
    const innerCounts = new Map<string, number>();
    const mergeCalls = new Map<string, number>();

    const origAxes = chartPaneAxesMod.useChartPaneAxes;
    vi.spyOn(chartPaneAxesMod, 'useChartPaneAxes').mockImplementation((opts) => {
      innerCounts.set(opts.paneId, (innerCounts.get(opts.paneId) ?? 0) + 1);
      return origAxes(opts);
    });

    const origMerge = paneDataMod.mergePaneData;
    vi.spyOn(paneDataMod, 'mergePaneData').mockImplementation((traces, ...rest) => {
      for (const trace of traces) {
        mergeCalls.set(trace.name, (mergeCalls.get(trace.name) ?? 0) + 1);
      }
      return origMerge(traces, ...rest);
    });

    let latestInspect: Parameters<NonNullable<React.ComponentProps<typeof EightPaneHarness>['onInspect']>>[0] | null = null;
    const seeded = seedEightPaneState(linked, initialZoom);
    const view = render(
      <StoreRoot>
        <EightPaneHarness
          seeded={seeded}
          onRender={(id) => profilerCounts.set(id, (profilerCounts.get(id) ?? 0) + 1)}
          onInspect={(api) => { latestInspect = api; }}
        />
      </StoreRoot>,
    );

    await waitFor(() => {
      for (let i = 1; i <= 8; i++) {
        const plot = view.getByTestId(`chart-plot-pane-${i}`);
        const layer = plot.querySelector('[data-testid="lines-layer"]');
        expect(layer?.getAttribute('data-plot')).toBeTruthy();
      }
    }, { timeout: 5000 });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });

    const clear = () => {
      profilerCounts.clear();
      innerCounts.clear();
      mergeCalls.clear();
    };

    const sumOthers = (map: Map<string, number>, prefix: string) => {
      let sum = 0;
      for (let i = 2; i <= 8; i++) sum += map.get(`${prefix}${i}`) ?? 0;
      return sum;
    };

    return {
      view,
      profilerCounts,
      innerCounts,
      mergeCalls,
      sumOthers,
      clear,
      getInspect: () => latestInspect!,
    };
  }

  it('(a) hovering pane-1 renders 0 ChartPaneInner bodies on panes 2..8 while drawing 7 ghost crosshairs', async () => {
    const { view, innerCounts, mergeCalls, sumOthers, clear } = await mountEightPanes(false);
    const wrapper = view.getByTestId('chart-plot-pane-1').querySelector('.recharts-wrapper');
    expect(wrapper).not.toBeNull();

    clear();
    act(() => {
      fireEvent.mouseMove(wrapper!, { clientX: 240, clientY: 120 });
    });

    await waitFor(() => {
      expect(view.container.querySelectorAll('.x-ghost-crosshair')).toHaveLength(7);
    });
    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);
    view.unmount();
  });

  it('(b) Ctrl+drag pan step with all 8 linked updates X zoom on all 8 panes cleanly', async () => {
    const { view, innerCounts, mergeCalls, clear, getInspect } = await mountEightPanes(true, { left: 20e6, right: 80e6 });
    const plot1 = view.getByTestId('chart-plot-pane-1');

    act(() => {
      fireEvent.mouseDown(plot1, { button: 0, ctrlKey: true, clientX: 300, clientY: 120 });
    });
    clear();
    act(() => {
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 250, clientY: 120 }));
    });
    act(() => {
      fireEvent(window, new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    });

    const zoom1 = getInspect().paneXZooms['pane-1'];
    expect(zoom1).toBeDefined();
    expect(zoom1!.left).toBeGreaterThan(20e6);
    for (let i = 1; i <= 8; i++) {
      expect(getInspect().paneXZooms[`pane-${i}`]).toEqual(zoom1);
      expect(innerCounts.get(`pane-${i}`) ?? 0).toBeGreaterThanOrEqual(1);
      expect(mergeCalls.get(`t${i}`) ?? 0).toBeLessThanOrEqual(1);
    }
    view.unmount();
  });

  it('(c) Ctrl+drag pan step with nothing linked leaves panes 2..8 ChartPaneInner, mergePaneData, and paneViews untouched', async () => {
    const { view, innerCounts, mergeCalls, sumOthers, clear, getInspect } = await mountEightPanes(false, { left: 20e6, right: 80e6 });
    const beforeViews = { ...getInspect().paneViews };
    const plot1 = view.getByTestId('chart-plot-pane-1');

    act(() => {
      fireEvent.mouseDown(plot1, { button: 0, ctrlKey: true, clientX: 300, clientY: 120 });
    });
    clear();
    act(() => {
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 250, clientY: 120 }));
    });

    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);
    expect(getInspect().paneXZooms['pane-1']?.left).toBeGreaterThan(20e6);
    for (let i = 2; i <= 8; i++) {
      expect(getInspect().paneXZooms[`pane-${i}`]).toBeUndefined();
      expect(getInspect().paneViews[`pane-${i}`]).toEqual(beforeViews[`pane-${i}`]);
    }

    act(() => {
      fireEvent(window, new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    });
    view.unmount();
  });

  it('(d) marker drag step on M1 in pane-1 leaves panes 2..8 ChartPaneInner and mergePaneData at 0 renders', async () => {
    const { view, innerCounts, mergeCalls, sumOthers, clear, getInspect } = await mountEightPanes(false);
    const plot1 = view.getByTestId('chart-plot-pane-1');
    const wrapper = plot1.querySelector('.recharts-wrapper')!;
    const layer = plot1.querySelector('[data-testid="lines-layer"]')!;
    const [pLeft = 56, , pWidth = 524] = (layer.getAttribute('data-plot') ?? '').split(',').map(Number);
    const centerX = pLeft + pWidth / 2;

    act(() => {
      fireEvent.mouseDown(wrapper, { button: 0, clientX: centerX, clientY: 120 });
    });
    clear();
    act(() => {
      fireEvent.mouseMove(wrapper, { clientX: centerX + 50, clientY: 120 });
    });

    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);
    expect(getInspect().markers[0]?.freq).toBeGreaterThan(50e6);

    act(() => {
      fireEvent(window, new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    });
    view.unmount();
  });

  it('PaneViewStore updates do not re-render ChartPanes and never enter undo history', async () => {
    const { view, profilerCounts, innerCounts, clear, getInspect } = await mountEightPanes(false);

    function ViewProbe() {
      const pane1View = usePaneView('pane-1');
      return <div data-testid="view-probe">{pane1View?.x ? `${pane1View.x[0]}-${pane1View.x[1]}` : 'none'}</div>;
    }
    const probe = render(
      <StoreRoot>
        <ViewProbe />
      </StoreRoot>,
    );
    expect(probe.getByTestId('view-probe').textContent).toBe('none');
    probe.unmount();

    clear();
    const pastBefore = getInspect().pastLength;
    act(() => {
      getInspect().publishView('pane-1', { x: [12e6, 78e6], y: [-30, 0] });
    });

    for (let i = 1; i <= 8; i++) {
      expect(profilerCounts.get(`pane-${i}`) ?? 0).toBe(0);
      expect(innerCounts.get(`pane-${i}`) ?? 0).toBe(0);
    }
    expect(getInspect().paneViews['pane-1']).toEqual({ x: [12e6, 78e6], y: [-30, 0] });
    expect(getInspect().pastLength).toBe(pastBefore);

    // Direct SET_PANE_VIEW reducer command also does not enter undo history.
    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-2', view: { x: [10e6, 90e6], y: [-20, 5] } } } },
      });
    });
    expect(getInspect().pastLength).toBe(pastBefore);
    view.unmount();
  });

  it('preserves exportView rendering and ChartWorkspace/PaneLayoutGrid memoization', async () => {
    const trace1 = makeSineTrace('t1');
    const trace2 = makeSineTrace('t2');
    let state = initialWorkspaceState();
    state = workspaceReducer(state, {
      slice: 'files',
      action: { type: 'ADD_PARSED_FILE', payload: { id: 'f1', fileName: 'two.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace1, trace2] } } },
    });
    state = workspaceReducer(state, { slice: 'layout', action: { type: 'SET_GRID_SIZE', cols: 2, rows: 1, maxGrid: 4 } });
    state = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: trace1, targetPaneId: 'pane-1', allTraces: [trace1, trace2] } },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: trace2, targetPaneId: 'pane-2', allTraces: [trace1, trace2] } },
    });
    state = workspaceReducer(state, {
      slice: 'markers',
      action: { type: 'PLACE_MARKER', payload: { trace: trace1, targetFreq: 50e6 } },
    });

    const innerCounts = new Map<string, number>();
    const origAxes = chartPaneAxesMod.useChartPaneAxes;
    vi.spyOn(chartPaneAxesMod, 'useChartPaneAxes').mockImplementation((opts) => {
      innerCounts.set(opts.paneId, (innerCounts.get(opts.paneId) ?? 0) + 1);
      return origAxes(opts);
    });

    function WorkspaceSeed() {
      const aggregate = useOptionalAggregateWorkspace();
      const restored = React.useRef(false);
      useEffect(() => {
        if (!aggregate || restored.current) return;
        restored.current = true;
        aggregate.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
      }, [aggregate]);
      return <ChartWorkspace />;
    }

    const ws = render(<StoreRoot><WorkspaceSeed /></StoreRoot>);
    await waitFor(() => {
      expect(ws.getByTestId('chart-plot-pane-1').querySelector('[data-testid="lines-layer"]')?.getAttribute('data-plot')).toBeTruthy();
      expect(ws.getByTestId('chart-plot-pane-2').querySelector('[data-testid="lines-layer"]')?.getAttribute('data-plot')).toBeTruthy();
    }, { timeout: 5000 });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });

    innerCounts.clear();
    const plot1 = ws.getByTestId('chart-plot-pane-1');
    act(() => {
      fireEvent.wheel(plot1, { ctrlKey: true, deltaY: -100, clientX: 300, clientY: 120 });
    });
    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(innerCounts.get('pane-2') ?? 0).toBe(0);
    ws.unmount();

    const exportView: ExportView = {
      width: 500,
      height: 300,
      colorTheme: 'light',
      print: true,
      paper: false,
      paperTone: false,
      markScale: 1,
      tagPx: 11,
      appearance: DEFAULT_DOCUMENT_OPTIONS,
    };

    function ExportHarness() {
      const aggregate = useOptionalAggregateWorkspace();
      const { panes } = usePaneState();
      const restored = React.useRef(false);
      useEffect(() => {
        if (!aggregate || restored.current) return;
        restored.current = true;
        aggregate.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
      }, [aggregate]);
      return panes.length >= 2 ? <ChartPane paneId="pane-1" exportView={exportView} /> : null;
    }

    const exp = render(<StoreRoot><ExportHarness /></StoreRoot>);
    await waitFor(() => {
      expect(exp.getByTestId('export-pane-pane-1')).toBeInTheDocument();
      expect(exp.getByTestId('export-plot-pane-1').querySelector('.recharts-line')).not.toBeNull();
      expect(exp.getByTestId('export-plot-pane-1').querySelector('.recharts-reference-dot')).not.toBeNull();
    }, { timeout: 5000 });
    exp.unmount();
  }, 30000);

  it('bridges live PaneViewStore views for range=visible FFT CREATE_ANALYSIS_OUTPUT and PaneViewOutputSync', async () => {
    const N = 256;
    const dt = 1e-6;
    const timeTrace = makeTestTrace({
      id: 'time-1',
      name: 'time-1',
      domain: 'time',
      units: { x: 's', y: 'V' },
      data: Array.from({ length: N }, (_, i) => ({ freq: i * dt, amp: Math.sin(2 * Math.PI * 10e3 * i * dt) })),
    });
    let state = initialWorkspaceState();
    state = workspaceReducer(state, {
      slice: 'files',
      action: { type: 'ADD_PARSED_FILE', payload: { id: 'f-time', fileName: 't.csv', text: '', parsed: { format: 'csv', meta: {}, traces: [timeTrace] } } },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: timeTrace, targetPaneId: 'pane-1', allTraces: [timeTrace] } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'fft', source: { traceId: 'time-1' } } },
    });

    let api: {
      dispatch: NonNullable<ReturnType<typeof useOptionalAggregateWorkspace>>['historyDispatch'];
      publishView: (paneId: string, view: { x: readonly [number, number] | null; y: readonly [number, number] | null } | null) => void;
      reducerViews: ReturnType<typeof useRefLineState>['paneViews'];
      derivedTraces: ReturnType<typeof useTraceState>['derivedTraces'];
      analyses: ReturnType<typeof useAnalysisState>['analyses'];
    } | null = null;

    function FftBridgeProbe() {
      const aggregate = useOptionalAggregateWorkspace();
      const paneViewStore = useOptionalPaneViewStore();
      const { paneViews: reducerViews } = useRefLineState();
      const { derivedTraces } = useTraceState();
      const { analyses } = useAnalysisState();
      const restored = React.useRef(false);
      useEffect(() => {
        if (!aggregate || restored.current) return;
        restored.current = true;
        aggregate.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
      }, [aggregate]);
      if (aggregate && paneViewStore) {
        api = { dispatch: aggregate.historyDispatch, publishView: paneViewStore.publish, reducerViews, derivedTraces, analyses };
      }
      return null;
    }

    render(<StoreRoot><FftBridgeProbe /></StoreRoot>);
    await waitFor(() => expect(api?.analyses).toHaveLength(1));

    // Before an output exists, PaneViewStore updates do NOT populate RefLineState.paneViews.
    act(() => {
      api!.publishView('pane-1', { x: [0, 100 * dt], y: [-2, 2] });
    });
    expect(api!.reducerViews['pane-1']).toBeUndefined();

    // Creating a range=visible FFT output syncs the live view first so the output uses [0, 100*dt].
    const id = api!.analyses[0]!.id;
    act(() => {
      api!.dispatch({ type: 'change', command: { slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id } } } });
    });
    expect(api!.derivedTraces[0]?.data).toHaveLength(51); // 101 samples in [0, 100*dt] -> 51 FFT bins

    // While outputsFollowView is true, publishing a new live view updates the FFT output trace.
    act(() => {
      api!.publishView('pane-1', { x: [0, 200 * dt], y: [-2, 2] });
    });
    await waitFor(() => {
      expect(api!.derivedTraces[0]?.data).toHaveLength(101); // 201 samples -> 101 FFT bins
    });
  });

  it('isolates pane-2..8 ChartPaneInner on SET_PANE_SETTINGS and SET_VISIBILITY for pane-1/t1', async () => {
    const { view, innerCounts, mergeCalls, sumOthers, clear, getInspect } = await mountEightPanes(false);

    clear();
    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { showMarkers: false } } } },
      });
    });
    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);

    clear();
    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: { slice: 'panes', action: { type: 'SET_PANE_SETTINGS', payload: { paneId: 'pane-1', patch: { showSampleDots: true } } } },
      });
    });
    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);

    clear();
    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: { slice: 'traces', action: { type: 'SET_VISIBILITY', name: 't1', visible: false } },
      });
    });
    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);

    view.unmount();
  });

  it('retains paneColorAssignments identity on unaffected panes when traceHueSlots changes for t1', async () => {
    const { view, innerCounts, mergeCalls, sumOthers, clear, getInspect } = await mountEightPanes(false);

    // Seed initial hue slots for all 8 traces, then change t1 while cloning t2..t8 slot objects.
    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: {
          slice: 'ui',
          action: {
            type: 'SET',
            payload: {
              key: 'traceHueSlots',
              value: {
                t1: { palette: 'source', index: 0, round: 0, hue: 270 },
                t2: { palette: 'source', index: 1, round: 0, hue: 0 },
                t3: { palette: 'source', index: 2, round: 0, hue: 90 },
                t4: { palette: 'source', index: 3, round: 0, hue: 180 },
                t5: { palette: 'source', index: 4, round: 0, hue: 315 },
                t6: { palette: 'source', index: 5, round: 0, hue: 45 },
                t7: { palette: 'source', index: 6, round: 0, hue: 135 },
                t8: { palette: 'source', index: 7, round: 0, hue: 225 },
              },
            },
          },
        },
      });
    });

    clear();
    const currentSlots = getInspect().traceHueSlots;
    const nextSlots = {
      ...Object.fromEntries(Object.entries(currentSlots).map(([k, v]) => [k, { ...v }])),
      t1: { palette: 'source' as const, index: 0, round: 1, hue: 270 },
    };

    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: {
          slice: 'ui',
          action: { type: 'SET', payload: { key: 'traceHueSlots', value: nextSlots } },
        },
      });
    });

    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(sumOthers(mergeCalls, 't')).toBe(0);

    view.unmount();
  });

  it('gates ActivePaneOverlaysLayer per paneId so panning pane-1 with a bandwidth overlay runs 0 overlay/context work on panes 2..8', async () => {
    const overlayPaneCalls = new Map<string, number>();
    const origOverlays = analysisOverlaysMod.useAnalysisOverlays;
    vi.spyOn(analysisOverlaysMod, 'useAnalysisOverlays').mockImplementation((paneId) => {
      overlayPaneCalls.set(paneId, (overlayPaneCalls.get(paneId) ?? 0) + 1);
      return origOverlays(paneId);
    });

    let contextCalls = 0;
    const origContext = analysisContextMod.useAnalysisContext;
    vi.spyOn(analysisContextMod, 'useAnalysisContext').mockImplementation(() => {
      contextCalls += 1;
      return origContext();
    });

    const { view, innerCounts, sumOthers, clear, getInspect } = await mountEightPanes(false, { left: 5e6, right: 80e6 });

    act(() => {
      getInspect().dispatch({
        type: 'change',
        command: { slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: { toolId: 'bandwidth', source: { traceId: 't1' } } } },
      });
    });

    await waitFor(() => {
      expect(view.getByTestId('chart-plot-pane-1').querySelector('[data-testid="analysis-shape-band"]')).not.toBeNull();
    }, { timeout: 2000 });
    for (let i = 2; i <= 8; i++) {
      expect(overlayPaneCalls.get(`pane-${i}`) ?? 0).toBe(0);
    }

    const plot1 = view.getByTestId('chart-plot-pane-1');
    act(() => {
      fireEvent.mouseDown(plot1, { button: 0, ctrlKey: true, clientX: 300, clientY: 120 });
    });
    clear();
    overlayPaneCalls.clear();
    contextCalls = 0;

    act(() => {
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 250, clientY: 120 }));
    });
    act(() => {
      fireEvent(window, new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    });

    expect(innerCounts.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    expect(sumOthers(innerCounts, 'pane-')).toBe(0);
    expect(overlayPaneCalls.get('pane-1') ?? 0).toBeGreaterThanOrEqual(1);
    for (let i = 2; i <= 8; i++) {
      expect(overlayPaneCalls.get(`pane-${i}`) ?? 0).toBe(0);
    }
    expect(contextCalls).toBe(overlayPaneCalls.get('pane-1') ?? 0);

    view.unmount();
  });

  it('keeps window drag listeners stable across mousemoves during right-drag zoom and linked Ctrl+drag pan', async () => {
    const { view } = await mountEightPanes(true, { left: 20e6, right: 80e6 });
    const plot1 = view.getByTestId('chart-plot-pane-1');
    const addSpy = vi.spyOn(window, 'addEventListener');

    act(() => {
      fireEvent.mouseDown(plot1, { button: 2, clientX: 200, clientY: 80 });
    });
    const zoomMoveListenersBefore = addSpy.mock.calls.filter(([type]) => type === 'mousemove').length;
    expect(zoomMoveListenersBefore).toBe(1);

    act(() => {
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 240, clientY: 110 }));
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 280, clientY: 140 }));
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 320, clientY: 160 }));
    });
    expect(addSpy.mock.calls.filter(([type]) => type === 'mousemove').length).toBe(zoomMoveListenersBefore);

    act(() => {
      fireEvent(window, new MouseEvent('mouseup', { bubbles: true, button: 2, clientX: 320, clientY: 160 }));
    });

    addSpy.mockClear();
    act(() => {
      fireEvent.mouseDown(plot1, { button: 0, ctrlKey: true, clientX: 300, clientY: 120 });
    });
    const panMoveListenersBefore = addSpy.mock.calls.filter(([type]) => type === 'mousemove').length;
    expect(panMoveListenersBefore).toBe(1);

    act(() => {
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 280, clientY: 120 }));
      fireEvent(window, new MouseEvent('mousemove', { bubbles: true, clientX: 260, clientY: 120 }));
    });
    expect(addSpy.mock.calls.filter(([type]) => type === 'mousemove').length).toBe(panMoveListenersBefore);

    act(() => {
      fireEvent(window, new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 260, clientY: 120 }));
    });

    addSpy.mockRestore();
    view.unmount();
  });
});
