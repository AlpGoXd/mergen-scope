// @vitest-environment jsdom
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalysisInstanceCard } from '../../src/components/analysis/AnalysisInstanceCard';
import { getAnalysisTool } from '../../src/domain/analysis/tool-registry';
import { useAnalysisOverlays } from '../../src/hooks/use-analysis-overlays';
import type { AnalysisOverlay } from '../../src/hooks/use-analysis-overlays';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { AnalysisCacheProvider } from '../../src/stores/analysis-cache-store';
import {
  AggregateWorkspaceProvider,
  initialWorkspaceState,
  useAggregateWorkspace,
  workspaceReducer,
} from '../../src/stores/aggregate-workspace-store';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

function makeWaveformTrace(id = 'wf-1', name = 'ch1'): Trace {
  const data = Array.from({ length: 512 }, (_, i) => {
    const t = i * 1e-6;
    const freq = t < 250e-6 ? 10_000 : 20_000;
    return { freq: t, amp: Math.sin(2 * Math.PI * freq * t) };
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

describe('analysis 150 ms range settle (B3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('debounces burst X-range changes by 150 ms while keeping prior card result & overlay drawn and marking card data-stale="true"', () => {
    const wfTool = getAnalysisTool('waveform');
    if (!wfTool) throw new Error('Expected waveform tool');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const trace = makeWaveformTrace();
    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    const overlaySnapshots: AnalysisOverlay[][] = [];

    function Harness() {
      workspace = useAggregateWorkspace();
      overlaySnapshots.push(useAnalysisOverlays('pane-1'));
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
        payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: trace.id }, params: { range: 'visible' } } },
    });

    wfSpy.mockClear();
    overlaySnapshots.length = 0;

    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });

    // Initial mount computes synchronously (0 ms) and is not stale.
    expect(wfSpy).toHaveBeenCalledTimes(1);
    const card = screen.getByTestId('analysis-card-analysis-1');
    expect(card).not.toHaveAttribute('data-stale');
    const initialText = card.querySelector('.an-results')?.textContent ?? '';
    expect(initialText).toContain('10 kHz');
    const initialOverlay = overlaySnapshots[overlaySnapshots.length - 1];
    expect(initialOverlay).toHaveLength(1);

    // Burst of 5 rapid X-range changes (< 150 ms apart): 0 computes during burst, prior result & overlay preserved.
    const burstRanges: readonly [number, number][] = [
      [250e-6, 480e-6],
      [260e-6, 490e-6],
      [270e-6, 500e-6],
      [280e-6, 505e-6],
      [260e-6, 510e-6],
    ];
    for (const range of burstRanges) {
      act(() => {
        workspace.dispatch({
          slice: 'lines',
          action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: range, y: [-1.5, 1.5] } } },
        });
      });
      act(() => {
        vi.advanceTimersByTime(40);
      });
      expect(wfSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('analysis-card-analysis-1')).toHaveAttribute('data-stale', 'true');
      expect(screen.getByTestId('analysis-card-analysis-1').querySelector('.an-results')?.textContent).toBe(initialText);
      expect(overlaySnapshots[overlaySnapshots.length - 1]).toBe(initialOverlay);
    }

    // 40 ms already elapsed after final burst step; advance 109 ms more (149 ms total) -> still waiting.
    act(() => {
      vi.advanceTimersByTime(109);
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('analysis-card-analysis-1')).toHaveAttribute('data-stale', 'true');

    // Final 1 ms crosses 150 ms -> single compute updates both card and overlay together.
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(wfSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('analysis-card-analysis-1')).not.toHaveAttribute('data-stale');
    expect(screen.getByTestId('analysis-card-analysis-1').querySelector('.an-results')?.textContent).toContain('20 kHz');
    const settledOverlay = overlaySnapshots[overlaySnapshots.length - 1];
    expect(settledOverlay).not.toBe(initialOverlay);
    expect(settledOverlay).toHaveLength(1);
  });

  it('cancels pending settle when reverted back to settled range before 150 ms', () => {
    const wfTool = getAnalysisTool('waveform');
    if (!wfTool) throw new Error('Expected waveform tool');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const trace = makeWaveformTrace();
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
        payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: trace.id }, params: { range: 'visible' } } },
    });

    wfSpy.mockClear();
    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);

    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [260e-6, 510e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(screen.getByTestId('analysis-card-analysis-1')).toHaveAttribute('data-stale', 'true');

    act(() => {
      vi.advanceTimersByTime(60);
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(screen.getByTestId('analysis-card-analysis-1')).not.toHaveAttribute('data-stale');

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);
  });

  it('computes immediately for non-range param/source changes and never delays range: "all" tools', () => {
    const fftTool = getAnalysisTool('fft');
    const rsTool = getAnalysisTool('range-stats');
    const wfTool = getAnalysisTool('waveform');
    if (!fftTool || !rsTool || !wfTool) throw new Error('Expected fft, range-stats, waveform tools');
    const fftSpy = vi.spyOn(fftTool, 'compute');
    const rsSpy = vi.spyOn(rsTool, 'compute');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const traceA = makeWaveformTrace('wf-a', 'ch1');
    const traceB = makeWaveformTrace('wf-b', 'ch2');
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
        payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [traceA, traceB] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: traceA, targetPaneId: 'pane-1', allTraces: [traceA, traceB] } },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace: traceB, targetPaneId: 'pane-1', allTraces: [traceA, traceB] } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'fft', source: { traceId: traceA.id }, params: { range: 'visible' } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'range-stats', source: { traceId: traceA.id }, params: { range: 'visible' } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: traceA.id }, params: { range: 'all' } } },
    });

    fftSpy.mockClear();
    rsSpy.mockClear();
    wfSpy.mockClear();

    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });
    expect(fftSpy).toHaveBeenCalledTimes(1);
    expect(rsSpy).toHaveBeenCalledTimes(1);
    expect(wfSpy).toHaveBeenCalledTimes(1);

    // X-range change: fft & range-stats ('visible') go stale; waveform ('all') does not recompute and is never stale.
    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [250e-6, 500e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(fftSpy).toHaveBeenCalledTimes(1);
    expect(rsSpy).toHaveBeenCalledTimes(1);
    expect(wfSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('analysis-card-analysis-1')).toHaveAttribute('data-stale', 'true');
    expect(screen.getByTestId('analysis-card-analysis-2')).toHaveAttribute('data-stale', 'true');
    expect(screen.getByTestId('analysis-card-analysis-3')).not.toHaveAttribute('data-stale');

    // Non-range param change (window -> kaiser) on FFT computes synchronously (0 ms) and clears stale.
    act(() => {
      workspace.dispatch({
        slice: 'analysis',
        action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { window: 'kaiser' } } },
      });
    });
    expect(fftSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('analysis-card-analysis-1')).not.toHaveAttribute('data-stale');

    // Switching range-stats to range: 'all' computes synchronously (0 ms) and stops listening to X-range changes.
    act(() => {
      workspace.dispatch({
        slice: 'analysis',
        action: { type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-2', params: { range: 'all' } } },
      });
    });
    expect(rsSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('analysis-card-analysis-2')).not.toHaveAttribute('data-stale');

    // Switching FFT sourceTraceId computes synchronously (0 ms) even after another X change.
    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [100e-6, 400e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(screen.getByTestId('analysis-card-analysis-1')).toHaveAttribute('data-stale', 'true');
    expect(screen.getByTestId('analysis-card-analysis-2')).not.toHaveAttribute('data-stale');
    expect(screen.getByTestId('analysis-card-analysis-3')).not.toHaveAttribute('data-stale');

    act(() => {
      workspace.dispatch({
        slice: 'analysis',
        action: { type: 'SET_ANALYSIS_SOURCE', payload: { id: 'analysis-1', source: { traceId: traceB.id } } },
      });
    });
    expect(fftSpy).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('analysis-card-analysis-1')).not.toHaveAttribute('data-stale');

    // Advance timers past 150 ms: old pending timers must have been cancelled, and range: 'all' tools never recompute.
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(fftSpy).toHaveBeenCalledTimes(3);
    expect(rsSpy).toHaveBeenCalledTimes(2);
    expect(wfSpy).toHaveBeenCalledTimes(1);
  });

  it('settles overlays even when AnalysisInstanceCard is unmounted (panel closed) and reflects settled result on reopen', () => {
    const wfTool = getAnalysisTool('waveform');
    if (!wfTool) throw new Error('Expected waveform tool');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const trace = makeWaveformTrace();
    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    const overlaySnapshots: AnalysisOverlay[][] = [];

    function Harness({ showCard }: { showCard: boolean }) {
      workspace = useAggregateWorkspace();
      overlaySnapshots.push(useAnalysisOverlays('pane-1'));
      return showCard
        ? React.createElement(
            React.Fragment,
            null,
            workspace.state.analysis.analyses.map(instance =>
              React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
            ),
          )
        : null;
    }

    const { rerender } = render(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: true })));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: trace.id }, params: { range: 'visible' } } },
    });

    wfSpy.mockClear();
    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);

    // Close panel (unmount AnalysisInstanceCard) while useAnalysisOverlays remains mounted.
    rerender(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: false })));
    const overlayBeforePan = overlaySnapshots[overlaySnapshots.length - 1];

    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [260e-6, 510e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);
    expect(overlaySnapshots[overlaySnapshots.length - 1]).toBe(overlayBeforePan);

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(wfSpy).toHaveBeenCalledTimes(2);
    expect(overlaySnapshots[overlaySnapshots.length - 1]).not.toBe(overlayBeforePan);

    // Reopen panel: reads settled result from cache with 0 extra computes!
    rerender(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: true })));
    expect(wfSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('analysis-card-analysis-1').querySelector('.an-results')?.textContent).toContain('20 kHz');
  });

  it.each([
    { name: 'AnalysisCacheProvider', withProvider: true },
    { name: 'standalone useAnalysisCacheStore', withProvider: false },
  ])(
    'preserves cache across StrictMode pre-populated mount for $name and leaks zero timers on unmount',
    ({ withProvider }) => {
      const wfTool = getAnalysisTool('waveform');
      if (!wfTool) throw new Error('Expected waveform tool');
      const wfSpy = vi.spyOn(wfTool, 'compute');

      const trace = makeWaveformTrace();
      let workspace!: ReturnType<typeof useAggregateWorkspace>;
      let setShowChild!: React.Dispatch<React.SetStateAction<boolean>>;

      function StrictChild() {
        const ws = useAggregateWorkspace();
        return React.createElement(
          React.Fragment,
          null,
          ws.state.analysis.analyses.map(instance =>
            React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
          ),
          withProvider ? React.createElement(OverlayConsumer) : null,
        );
      }

      function OverlayConsumer() {
        useAnalysisOverlays('pane-1');
        return null;
      }

      function OuterController() {
        workspace = useAggregateWorkspace();
        const [showChild, updateShowChild] = React.useState(false);
        setShowChild = updateShowChild;
        if (!showChild) return null;
        const inner = withProvider
          ? React.createElement(AnalysisCacheProvider, null, React.createElement(StrictChild))
          : React.createElement(StrictChild);
        return React.createElement(React.StrictMode, null, inner);
      }

      const { unmount } = render(
        React.createElement(AggregateWorkspaceProvider, null, React.createElement(OuterController)),
      );

      let state = workspaceReducer(initialWorkspaceState(), {
        slice: 'files',
        action: {
          type: 'ADD_PARSED_FILE',
          payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } },
        },
      });
      state = workspaceReducer(state, {
        slice: 'panes',
        limit: 4,
        action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
      });
      state = workspaceReducer(state, {
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
      });
      state = workspaceReducer(state, {
        slice: 'analysis',
        action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: trace.id }, params: { range: 'visible' } } },
      });

      act(() => {
        workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
      });

      wfSpy.mockClear();
      act(() => {
        setShowChild(true);
      });

      // StrictMode double-renders StrictChild in dev without re-computing,
      // and retains the settled cache across StrictMode's simulated effect unmount/remount.
      expect(wfSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('analysis-card-analysis-1')).not.toHaveAttribute('data-stale');
      expect(screen.getByTestId('analysis-card-analysis-1').querySelector('.an-results')?.textContent).toContain('10 kHz');

      // First post-mount X-range pan must hit cache -> data-stale="true", 0 extra computes before 150 ms.
      act(() => {
        workspace.dispatch({
          slice: 'lines',
          action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [260e-6, 510e-6], y: [-1.5, 1.5] } } },
        });
      });
      expect(wfSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('analysis-card-analysis-1')).toHaveAttribute('data-stale', 'true');
      expect(vi.getTimerCount()).toBe(1);

      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(wfSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('analysis-card-analysis-1')).not.toHaveAttribute('data-stale');
      expect(screen.getByTestId('analysis-card-analysis-1').querySelector('.an-results')?.textContent).toContain('20 kHz');

      // Trigger another pan and unmount mid-burst: 0 timers leaked.
      act(() => {
        workspace.dispatch({
          slice: 'lines',
          action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
        });
      });
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('cancels pending 150 ms timer immediately when non-overlay card (range-stats) unmounts mid-burst while useAnalysisOverlays stays mounted', () => {
    const rsTool = getAnalysisTool('range-stats');
    if (!rsTool) throw new Error('Expected range-stats tool');
    const rsSpy = vi.spyOn(rsTool, 'compute');

    const trace = makeWaveformTrace();
    let workspace!: ReturnType<typeof useAggregateWorkspace>;

    function Harness({ showCard }: { showCard: boolean }) {
      workspace = useAggregateWorkspace();
      useAnalysisOverlays('pane-1');
      return showCard
        ? React.createElement(
            React.Fragment,
            null,
            workspace.state.analysis.analyses.map(instance =>
              React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
            ),
          )
        : null;
    }

    const { rerender } = render(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: true })));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'range-stats', source: { traceId: trace.id }, params: { range: 'visible' } } },
    });

    rsSpy.mockClear();
    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });
    expect(rsSpy).toHaveBeenCalledTimes(1);

    // Pan X -> schedules 150 ms settle timer for range-stats.
    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [260e-6, 510e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(rsSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // Unmount range-stats card mid-burst while useAnalysisOverlays('pane-1') remains mounted -> timer cancelled immediately.
    rerender(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: false })));
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(rsSpy).toHaveBeenCalledTimes(1);
  });

  it('cancels pending 150 ms timer immediately when overlay-disabled waveform card unmounts mid-burst while useAnalysisOverlays stays mounted', () => {
    const wfTool = getAnalysisTool('waveform');
    if (!wfTool) throw new Error('Expected waveform tool');
    const wfSpy = vi.spyOn(wfTool, 'compute');

    const trace = makeWaveformTrace();
    let workspace!: ReturnType<typeof useAggregateWorkspace>;

    function Harness({ showCard }: { showCard: boolean }) {
      workspace = useAggregateWorkspace();
      useAnalysisOverlays('pane-1');
      return showCard
        ? React.createElement(
            React.Fragment,
            null,
            workspace.state.analysis.analyses.map(instance =>
              React.createElement(AnalysisInstanceCard, { key: instance.id, instance }),
            ),
          )
        : null;
    }

    const { rerender } = render(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: true })));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: { id: 'f', fileName: 'wf.dat', text: '', parsed: { format: 'rs-dat', meta: {}, traces: [trace] } },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [0, 200e-6], y: [-1.5, 1.5] } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'ADD_ANALYSIS', payload: { toolId: 'waveform', source: { traceId: trace.id }, params: { range: 'visible' } } },
    });
    state = workspaceReducer(state, {
      slice: 'analysis',
      action: { type: 'SET_ANALYSIS_OVERLAY', payload: { id: 'analysis-1', overlay: false } },
    });

    wfSpy.mockClear();
    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);

    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [260e-6, 510e-6], y: [-1.5, 1.5] } } },
      });
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    rerender(React.createElement(StoreRoot, null, React.createElement(Harness, { showCard: false })));
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(wfSpy).toHaveBeenCalledTimes(1);
  });
});
