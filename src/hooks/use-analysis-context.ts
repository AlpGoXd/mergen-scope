import { useMemo, useRef } from 'react';
import { useAnalysisTarget } from './use-analysis-target';
import { useTraceColors } from './use-trace-colors';
import { useMarkerState } from '../stores/marker-store';
import { usePaneState } from '../stores/pane-store';
import { useRefLineState } from '../stores/ref-line-store';
import { usePaneViews } from '../stores/pane-view-store';
import { useTraceState } from '../stores/trace-store';
import type { TouchstoneContext } from '../types/analysis';
import type { AnalysisInputs } from '../types/registry-contract';
import type { Trace } from '../types/trace';
import { defaultTraceForPane } from '../domain/default-trace';
import { paneRangesOf } from '../domain/analysis/instances';
import { useUiState } from '../stores/ui-store';

function sameNotMeasured(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const aLen = a?.length ?? 0;
  const bLen = b?.length ?? 0;
  if (aLen !== bLen) return false;
  for (let i = 0; i < aLen; i++) {
    if (a?.[i] !== b?.[i]) return false;
  }
  return true;
}

function sameTouchstone(a: TouchstoneContext | null, b: TouchstoneContext | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.samples === b.samples &&
    (a.samples !== null || a.network === b.network) &&
    a.fileId === b.fileId &&
    a.fileName === b.fileName &&
    a.portCount === b.portCount &&
    a.parameterType === b.parameterType &&
    a.family === b.family &&
    a.view === b.view &&
    a.row === b.row &&
    a.col === b.col &&
    a.metric === b.metric &&
    a.traceLabel === b.traceLabel &&
    sameNotMeasured(a.notMeasured, b.notMeasured)
  );
}

/** Everything an analysis card needs from the stores, in one place. Cards stay presentational. */
export function useAnalysisContext() {
  const { allTraces, allKnownTraces, vis } = useTraceState();
  const { markers } = useMarkerState();
  const { refLines, paneViews: reducerPaneViews } = useRefLineState();
  const livePaneViews = usePaneViews();
  const paneViews = useMemo(() => {
    const hasReducer = Object.keys(reducerPaneViews).length > 0;
    const hasLive = Object.keys(livePaneViews).length > 0;
    if (!hasReducer) return livePaneViews;
    if (!hasLive) return reducerPaneViews;
    return { ...reducerPaneViews, ...livePaneViews };
  }, [reducerPaneViews, livePaneViews]);
  const { panes, activePaneId, tracePaneMap } = usePaneState();
  const resolveTraceColor = useTraceColors();
  const { target } = useAnalysisTarget();
  const { selectedTraceName } = useUiState();

  const prevPaneRangesRef = useRef<Record<string, { left: number; right: number }>>({});
  const prevVisibleRangeRef = useRef<{ left: number; right: number } | null>(null);
  const prevTouchstoneRef = useRef<TouchstoneContext | null>(null);

  const visibleTraces = useMemo(() => allTraces.filter(trace => vis[trace.name] !== false), [allTraces, vis]);
  // Every pane's range, so Waveform and FFT read the view of the pane that shows their source.
  const paneRanges = useMemo(() => {
    const next = paneRangesOf(paneViews, prevPaneRangesRef.current);
    prevPaneRangesRef.current = next;
    return next;
  }, [paneViews]);

  const activeRange = activePaneId ? paneRanges[activePaneId] ?? null : null;
  const visibleRange = useMemo(() => {
    if (!activeRange) {
      prevVisibleRangeRef.current = null;
      return null;
    }
    const prev = prevVisibleRangeRef.current;
    if (prev && prev.left === activeRange.left && prev.right === activeRange.right) {
      return prev;
    }
    prevVisibleRangeRef.current = activeRange;
    return activeRange;
  }, [activeRange]);

  const rawTouchstone = target.touchstone ?? null;
  const touchstone = useMemo(() => {
    const prev = prevTouchstoneRef.current;
    if (sameTouchstone(prev, rawTouchstone)) return prev;
    prevTouchstoneRef.current = rawTouchstone;
    return rawTouchstone;
  }, [rawTouchstone]);

  const inputs = useMemo<AnalysisInputs>(() => ({
    traces: allKnownTraces, markers, visibleRange, paneRanges, lines: refLines, tracePaneMap, vis, touchstone,
  }), [allKnownTraces, markers, visibleRange, paneRanges, refLines, tracePaneMap, vis, touchstone]);

  // The trace a new analysis starts on: the selected or active one, else the first visible trace of the active pane, else any visible trace.
  const targetTrace = useMemo<Trace | null>(() => {
    return defaultTraceForPane(allTraces, selectedTraceName, activePaneId, tracePaneMap, vis);
  }, [allTraces, selectedTraceName, activePaneId, tracePaneMap, vis]);

  const traceById = useMemo(() => new Map<string, Trace>(allKnownTraces.map(trace => [trace.id, trace])), [allKnownTraces]);
  return { inputs, targetTrace, allKnownTraces, visibleTraces, traceById, panes, activePaneId, tracePaneMap, refLines, resolveTraceColor, target, markers };
}
