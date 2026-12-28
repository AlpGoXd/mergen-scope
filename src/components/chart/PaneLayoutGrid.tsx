import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  gapSegments, gridGrowthBlocked, gridLimitMessage, MAX_GRID_TRACKS,
  PANE_GAP, paneRects, paneSelection, resizeGrid, xTickHidden,
} from '../../domain/pane-grid';
import type { GapSegment, GridAxis } from '../../domain/pane-grid';
import {
  fittedTrackWeights, gridTrackMinimums, MIN_PANE_HEIGHT, MIN_PANE_WIDTH, minimumTrackExtent, smallestPaneSize,
} from '../../domain/pane-grid-size';
import type { GridRect, PaneGrid } from '../../types/pane-grid';
import { paneName } from '../../domain/line-view';
import { paneCloseFocusTarget } from '../../domain/pane-close-focus';
import { useGridEdit } from '../../hooks/use-grid-edit';
import { usePaneFlip } from '../../hooks/use-pane-flip';
import { VisibleRefLinesProvider } from '../../stores/ref-line-store';
import { useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import { usePaneLimit } from '../../stores/pane-store';
import { MessageBar } from '../shared/Controls';
import { PartBoundary } from '../shared/ErrorBoundary';
import { ChartPane } from './ChartPane';
import type { ChartPaneProps } from './ChartPane';
import { LayoutDivider } from './LayoutDivider';
import { FOCUSED_PANE_RECT, LayoutFocusHandler, resolveFocusedPaneId } from './LayoutFocusHandler';
import { LayoutModeOverlay, LayoutPaneOverlay } from './LayoutModeOverlay';
import { LayoutSizePreview } from './LayoutSizePreview';
import { isLinkMismatch, XLinkOverlay, XLinkPaneOverlay } from './XLinkOverlay';
import { newResultsPaneOutcome, resultsPaneTargetOutcome } from '../../domain/results-pane-targets';
import { analysisCardTitle } from '../../domain/analysis/results-pane-view';
import { getLastKnownAnalysisCardTitle } from '../panes/ResultsPaneContainer';
import { ResultsNewPaneStrip, ResultsPaneDropOverlay } from '../panes/ResultsDragOverlay';
import { useActiveAnalysisDrag } from '../panes/results-drag';
import { presetPaneRects } from '../../domain/workspace/workspace-preset';
import './pane-layout.css';

// Keep the same track list shape so CSS can interpolate through inserts and deletes.
const tracks = (weights: readonly number[], minima: readonly number[]) => Array.from({ length: MAX_GRID_TRACKS }, (_, i) => {
  const track = `minmax(${minima[i] ?? 0}px, ${weights[i] ?? 0}fr)`;
  return i === 0 ? track : `${i < weights.length ? PANE_GAP : 0}px ${track}`;
}).join(' ');
const paneSpan = (start: number, end: number) => `${2 * start + 1} / ${2 * end + 2}`;
const paneStyle = (rect: GridRect): CSSProperties => ({ gridColumn: paneSpan(rect.c0, rect.c1), gridRow: paneSpan(rect.r0, rect.r1) });

const PaneContent = memo(function PaneContent({ id, hideXTicks, editing, onHeaderClose }: {
  id: string; hideXTicks: boolean; editing: boolean; onHeaderClose: NonNullable<ChartPaneProps['onHeaderClose']>;
}) {
  return <div className="pane-layout-content" inert={editing}>
    <PartBoundary what="This pane" style={{ flex: 1 }}>
      <VisibleRefLinesProvider><ChartPane paneId={id} hideXTicks={hideXTicks} onHeaderClose={onHeaderClose} /></VisibleRefLinesProvider>
    </PartBoundary>
  </div>;
});

export function PaneLayoutGrid({ paneIds }: { paneIds: string[] }) {
  const { state, dispatch, historyDispatch, layoutSession, linkSession, modeApplication } = useAggregateWorkspace();
  const modePreset = modeApplication?.preset;
  const layoutArmed = !!layoutSession;
  const linkArmed = !!linkSession;
  const { maxGrid } = usePaneLimit();
  const { selection, setSelection, preview, units, focused, linkIds, linkUnit, linkAnchor, toggleLinkPane, clearLinkSelection } = useLayoutModeView();
  const focusId = resolveFocusedPaneId(focused, layoutArmed, linkArmed, state.panes.activePaneId, paneIds);
  const edit = useGridEdit();
  const saved = state.layout.grid;
  const [live, setLive] = useState<{ saved: PaneGrid; grid: PaneGrid } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const grid = live?.saved === saved ? live.grid : saved;
  const rects = useMemo(() => modePreset ? presetPaneRects(modePreset) : paneRects(saved), [saved, modePreset]);
  const segments = useMemo(() => gapSegments(saved), [saved]);
  const colMin = useMemo(() => gridTrackMinimums(saved, 'column'), [saved]);
  const rowMin = useMemo(() => gridTrackMinimums(saved, 'row'), [saved]);
  const panes = state.panes.panes;
  const hidden = useMemo(() => xTickHidden(saved, panes.map(pane => ({
    xUnit: pane.renderMode === 'cartesian' ? units[pane.id] ?? null : null,
    xLinkGroup: pane.xLinkGroup ?? null,
  })), rects), [saved, panes, units, rects]);
  const selected = layoutArmed ? selection.filter(id => paneIds.includes(id)) : [];
  const indices = selected.map(id => paneIds.indexOf(id));
  const bounds = layoutArmed ? paneSelection(saved, rects, indices) : null;
  const linkRect = linkArmed && linkIds.length ? rects[paneIds.indexOf(linkAnchor ?? '')] ?? rects[paneIds.indexOf(linkIds[0] ?? '')] : undefined;
  const previewChange = preview && layoutArmed ? resizeGrid(saved, preview.cols, preview.rows) : null;
  const candidate = previewChange?.grid !== saved ? previewChange : null;
  const hasJoining = !!(layoutArmed && bounds && selected.length >= 2 && bounds.joining.length > 0 && !candidate);
  const [mergePreview, setMergePreview] = useState(false);
  useEffect(() => {
    if (!hasJoining) setMergePreview(false);
  }, [hasJoining]);

  const regionRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [closeFocus, setCloseFocus] = useState<{ paneId: string; revision: number } | null>(null);
  const onHeaderClose = useCallback((paneId: string, revision: number) => setCloseFocus({ paneId, revision }), []);
  const { activePaneId } = state.panes;
  useEffect(() => {
    if (!closeFocus) return;
    setCloseFocus(null);
    if (state.revision === closeFocus.revision) return;
    const targetId = paneCloseFocusTarget(paneIds, activePaneId, closeFocus.paneId);
    if (!targetId) return;
    const cell = gridRef.current?.querySelector(`.pane-layout-cell[data-pane-id="${CSS.escape(targetId)}"]`);
    const header = cell?.querySelector('.ph');
    const preferred = targetId === closeFocus.paneId ? '.ph-close' : '.ph-settings';
    const control = header?.querySelector<HTMLButtonElement>(preferred)
      ?? header?.querySelector<HTMLButtonElement>('.ph-close')
      ?? header?.querySelector<HTMLButtonElement>('button:enabled')
      ?? cell?.querySelector<HTMLButtonElement>('.pane-layout-content button:enabled');
    control?.focus({ preventScroll: true });
  }, [activePaneId, closeFocus, paneIds, state.revision]);
  const gridKey = useMemo(() => JSON.stringify(saved), [saved]);
  const refreshFlip = usePaneFlip(gridRef, `${gridKey}|${paneIds.join(',')}`, `${focusId ?? ''}|${live ? 'live' : ''}`);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = gridRef.current;
    const region = regionRef.current;
    if (!element || !region || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      refreshFlip();
      for (const { target, contentRect: { width, height } } of entries) {
        if (target === element) setBox({ width, height });
        else setViewport({ width: Math.max(0, width - 4), height: Math.max(0, height - 4) });
      }
    });
    observer.observe(element);
    observer.observe(region);
    return () => observer.disconnect();
  }, [refreshFlip]);

  const insert = (axis: GridAxis, after: number) => void edit({ type: 'INSERT_TRACK', axis, after, maxGrid });
  const columnReason = gridGrowthBlocked(saved, saved.cols + 1, saved.rows, maxGrid) ? gridLimitMessage(maxGrid) : undefined;
  const rowReason = gridGrowthBlocked(saved, saved.cols, saved.rows + 1, maxGrid) ? gridLimitMessage(maxGrid) : undefined;
  const commit = (next: PaneGrid) => {
    setLive(null);
    void edit({ type: 'SET_GRID_WEIGHTS', colWeights: next.colWeights, rowWeights: next.rowWeights });
  };
  const styleForSegment = ({ axis, boundary, start, end }: GapSegment): CSSProperties => axis === 'column'
    ? { gridColumn: 2 * boundary + 2, gridRow: paneSpan(start, end) }
    : { gridRow: 2 * boundary + 2, gridColumn: paneSpan(start, end) };

  const minWidth = focusId ? MIN_PANE_WIDTH : minimumTrackExtent(colMin);
  const minHeight = focusId ? MIN_PANE_HEIGHT : minimumTrackExtent(rowMin);
  const tooSmall = layoutArmed && viewport.width > 0 && viewport.height > 0 && (minWidth > viewport.width || minHeight > viewport.height);
  const smallest = tooSmall ? smallestPaneSize(grid, viewport.width, viewport.height) : undefined;
  const activeAnalysisDrag = useActiveAnalysisDrag();
  const showResultsDrag = !modePreset && !layoutArmed && !linkArmed && activeAnalysisDrag?.kind === 'results';
  const newResultsOutcome = showResultsDrag ? newResultsPaneOutcome(saved, maxGrid) : null;
  return <div ref={regionRef} className="pane-layout-region">
    <LayoutFocusHandler gridRef={gridRef} layoutArmed={layoutArmed} linkArmed={linkArmed} onHistoryDispatch={historyDispatch} />
    {smallest && <div className="layout-size-warning" data-testid="layout-too-small"><MessageBar status="warning">
      Your screen is too small for this layout: the smallest pane would be about {Math.round(smallest.width)} × {Math.round(smallest.height)} px, under the {MIN_PANE_WIDTH} × {MIN_PANE_HEIGHT} minimum, so the chart area will scroll.
    </MessageBar></div>}
    <div ref={scrollRef} className="pane-layout-scroll"><div ref={gridRef} className={`pane-layout-grid${layoutArmed ? ' is-editing' : ''}${linkArmed ? ' is-linking' : ''}${live ? ' is-resizing' : ''}${candidate ? ' has-layout-preview' : ''}${hasJoining && mergePreview ? ' is-merge-preview' : ''}`} style={{
    gridTemplateColumns: focusId ? '1fr' : tracks(grid.colWeights, colMin), gridTemplateRows: focusId ? '1fr' : tracks(grid.rowWeights, rowMin),
    minWidth, minHeight,
  }}>
    {paneIds.map((id, index) => {
      const rect = rects[index];
      if (!rect) return null;
      const touches = segments.some(({ axis, boundary, start, end }) => {
        if (dragged !== `${axis}:${boundary}`) return false;
        return axis === 'column'
          ? (rect.c0 === boundary + 1 || rect.c1 === boundary) && rect.r0 <= end && rect.r1 >= start
          : (rect.r0 === boundary + 1 || rect.r1 === boundary) && rect.c0 <= end && rect.c1 >= start;
      });
      const unit = units[id] ?? null;
      const group = panes[index]?.xLinkGroup ?? null;
      const mismatch = linkArmed && isLinkMismatch(unit, linkUnit);
      return <div key={id} hidden={!!focusId && focusId !== id} data-pane-id={id}
        className={`pane-layout-cell${dragged && !touches ? ' is-dimmed' : ''}${mismatch ? ' is-link-mismatch' : ''}${state.ui.paneHighlight?.paneId === id ? ' is-pane-highlighted' : ''}`}
        style={paneStyle(focusId === id ? FOCUSED_PANE_RECT : rect)}>
        <PaneContent id={id} hideXTicks={focusId !== id && hidden[index] === true} editing={layoutArmed || linkArmed} onHeaderClose={onHeaderClose} />
        {layoutArmed && <LayoutPaneOverlay id={id} panes={panes}
          cols={rect.c1 - rect.c0 + 1} rows={rect.r1 - rect.r0 + 1}
          picked={selected.includes(id)} joins={bounds?.joining.includes(index) ?? false}
          hasSelection={selected.length > 0} group={group} unit={unit}
          onToggle={() => setSelection(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])} />}
        {linkArmed && <XLinkPaneOverlay id={id} panes={panes} group={group} unit={unit}
          linkIds={linkIds} linkUnit={linkUnit} tracePaneMap={state.panes.tracePaneMap} onToggle={toggleLinkPane} />}
        {showResultsDrag && activeAnalysisDrag && panes[index] && (() => {
          const pane = panes[index];
          const hasTraces = Object.values(state.panes.tracePaneMap).some(ids => ids.includes(pane.id));
          const existing = pane.resultsSource ? state.analysis.analyses.find(item => item.id === pane.resultsSource) : undefined;
          const existingLine = existing?.source.lineId != null
            ? state.lines.refLines.find(ref => ref.id === existing.source.lineId)
            : undefined;
          const currentCardTitle = existing
            ? analysisCardTitle(existing, existingLine)
            : getLastKnownAnalysisCardTitle(pane.resultsSource);
          const outcome = resultsPaneTargetOutcome({
            pane,
            paneLabel: paneName(panes, pane.id),
            hasTraces,
            card: { id: activeAnalysisDrag.id, title: activeAnalysisDrag.title, kind: 'measure' },
            currentCardTitle,
          });
          return (
            <ResultsPaneDropOverlay
              paneId={pane.id}
              outcome={outcome}
              fallbackInstanceId={activeAnalysisDrag.id}
              onDropCard={instanceId => historyDispatch({
                type: 'change',
                command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: pane.id, instanceId } } },
              })}
            />
          );
        })()}
      </div>;
    })}
    {!modePreset && !focusId && !linkArmed && segments.map(segment => {
      const { axis, boundary, start } = segment;
      const vertical = axis === 'column';
      const minima = vertical ? colMin : rowMin;
      const pixels = (vertical ? box.width : box.height) - (minima.length - 1) * PANE_GAP;
      const weights = fittedTrackWeights(vertical ? saved.colWeights : saved.rowWeights, minima, pixels);
      const original = vertical ? { ...saved, colWeights: weights } : { ...saved, rowWeights: weights };
      const key = `${axis}:${boundary}`;
      return <LayoutDivider key={`${key}:${start}`} segment={segment} saved={saved} grid={grid} original={original} pixels={pixels}
        minima={[minima[boundary] ?? 0, minima[boundary + 1] ?? 0]} style={styleForSegment(segment)}
        onLive={next => setLive({ saved, grid: next })} onCancel={() => setLive(null)} onCommit={commit}
        onActive={active => setDragged(current => active ? key : current === key ? null : current)}
        {...(layoutArmed ? { insertion: { run: () => insert(axis, boundary), reason: vertical ? columnReason : rowReason } } : {})} />;
    })}
    {linkArmed && <XLinkOverlay gridRef={gridRef} scrollRef={scrollRef} linkSession={linkSession}
      selectionStyle={linkRect ? paneStyle(linkRect) : undefined} panes={panes} linkIds={linkIds}
      linkUnit={linkUnit} linkAnchor={linkAnchor} units={units} onDispatch={dispatch} onClearSelection={clearLinkSelection} />}
    {layoutArmed && <LayoutModeOverlay scrollRef={scrollRef} grid={saved} panes={panes} paneState={state.panes}
      selected={selected} indices={indices} bounds={bounds}
      selectionStyle={bounds ? paneStyle(bounds.rect) : undefined} hasPreview={!!candidate}
      maxGrid={maxGrid} columnReason={columnReason} rowReason={rowReason} onInsert={insert}
      onEdit={action => void edit(action)} onClearSelection={() => setSelection([])} onMergePreviewChange={setMergePreview} />}
    {layoutArmed && candidate && <LayoutSizePreview candidate={candidate} paneIds={paneIds} names={paneIds.map(id => paneName(panes, id))} />}
  </div></div>
    {showResultsDrag && activeAnalysisDrag && newResultsOutcome && (
      <ResultsNewPaneStrip
        outcome={newResultsOutcome}
        fallbackInstanceId={activeAnalysisDrag.id}
        onDropCard={instanceId => historyDispatch({
          type: 'change',
          command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId } }, maxGrid },
        })}
      />
    )}
  </div>;
}
