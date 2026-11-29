import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  fittedTrackWeights, gapSegments, gridGrowthBlocked, gridLimitMessage, gridTrackMinimums, MAX_GRID_TRACKS,
  MIN_PANE_HEIGHT, MIN_PANE_WIDTH, minimumTrackExtent, PANE_GAP, paneRects, paneSelection, resizeGrid, smallestPaneSize, xTickHidden,
} from '../../domain/pane-grid';
import type { GapSegment, GridAxis } from '../../domain/pane-grid';
import type { GridRect, PaneGrid } from '../../types/pane-grid';
import { paneXUnits } from '../../domain/x-link';
import { paneName } from '../../domain/line-view';
import { useGridEdit } from '../../hooks/use-grid-edit';
import { VisibleRefLinesProvider } from '../../stores/ref-line-store';
import { traceView, useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import { usePaneLimit } from '../../stores/pane-store';
import { isTextEntry } from '../../stores/shortcut-store';
import { MessageBar } from '../shared/Controls';
import { ChartPane } from './ChartPane';
import { LayoutDivider } from './LayoutDivider';
import { LayoutSelectionBar } from './LayoutSelectionBar';
import { ChainIcon } from './XLinkChip';
import './pane-layout.css';

// Keep the same track list shape so CSS can interpolate through inserts and deletes.
const tracks = (weights: readonly number[], minima: readonly number[]) => Array.from({ length: MAX_GRID_TRACKS }, (_, i) => {
  const track = `minmax(${minima[i] ?? 0}px, ${weights[i] ?? 0}fr)`;
  return i === 0 ? track : `${i < weights.length ? PANE_GAP : 0}px ${track}`;
}).join(' ');
const paneSpan = (start: number, end: number) => `${2 * start + 1} / ${2 * end + 2}`;
const paneStyle = (rect: GridRect): CSSProperties => ({ gridColumn: paneSpan(rect.c0, rect.c1), gridRow: paneSpan(rect.r0, rect.r1) });

const PaneContent = memo(function PaneContent({ id, hideXTicks, editing }: { id: string; hideXTicks: boolean; editing: boolean }) {
  return <div className="pane-layout-content" inert={editing}>
    <VisibleRefLinesProvider><ChartPane paneId={id} hideXTicks={hideXTicks} /></VisibleRefLinesProvider>
  </div>;
});

export function PaneLayoutGrid({ paneIds }: { paneIds: string[] }) {
  const { state, historyDispatch, layoutSession } = useAggregateWorkspace();
  const layoutArmed = !!layoutSession;
  const { maxGrid } = usePaneLimit();
  const { selection, setSelection, preview } = useLayoutModeView();
  const edit = useGridEdit();
  const saved = state.layout.grid;
  const [live, setLive] = useState<{ saved: PaneGrid; grid: PaneGrid } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const grid = live?.saved === saved ? live.grid : saved;
  const rects = useMemo(() => paneRects(saved), [saved]);
  const segments = useMemo(() => gapSegments(saved), [saved]);
  const colMin = useMemo(() => gridTrackMinimums(saved, 'column'), [saved]);
  const rowMin = useMemo(() => gridTrackMinimums(saved, 'row'), [saved]);
  const panes = state.panes.panes;
  const units = useMemo(() => paneXUnits(panes, traceView(state.files, state.traces).allKnownTraces, state.panes.tracePaneMap),
    [panes, state.files, state.traces, state.panes.tracePaneMap]);
  const hidden = useMemo(() => xTickHidden(saved, panes.map(pane => ({
    xUnit: pane.renderMode === 'cartesian' ? units[pane.id] ?? null : null,
    xLinkGroup: pane.xLinkGroup ?? null,
  }))), [saved, panes, units]);
  const selected = layoutArmed ? selection.filter(id => paneIds.includes(id)) : [];
  const indices = selected.map(id => paneIds.indexOf(id));
  const bounds = paneSelection(saved, rects, indices);
  const previewChange = preview && layoutArmed ? resizeGrid(saved, preview.cols, preview.rows) : null;
  const candidate = previewChange?.grid !== saved ? previewChange : null;

  const regionRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = gridRef.current;
    const region = regionRef.current;
    if (!element || !region || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect: { width, height } } of entries) {
        if (target === element) setBox({ width, height });
        else setViewport({ width: Math.max(0, width - 4), height: Math.max(0, height - 4) });
      }
    });
    observer.observe(element);
    observer.observe(region);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!layoutArmed) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      if (document.querySelector('.ui-popover, [role="dialog"][aria-modal="true"]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const layoutButton = document.querySelector<HTMLButtonElement>('[data-testid="layout-mode-button"]');
      if (event.key === 'Enter' && (isTextEntry(target) || target?.closest('button:not(.layout-pane-control):not([data-testid="layout-mode-button"]), a[href]'))) return;
      event.preventDefault();
      if (event.key === 'Escape' || (target && gridRef.current?.contains(target))) layoutButton?.focus({ preventScroll: true });
      historyDispatch({ type: event.key === 'Escape' ? 'cancel-layout' : 'finish-layout' });
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [layoutArmed, historyDispatch]);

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

  const minWidth = minimumTrackExtent(colMin);
  const minHeight = minimumTrackExtent(rowMin);
  const tooSmall = layoutArmed && viewport.width > 0 && viewport.height > 0 && (minWidth > viewport.width || minHeight > viewport.height);
  const smallest = tooSmall ? smallestPaneSize(grid, viewport.width, viewport.height) : undefined;
  return <div ref={regionRef} className="pane-layout-region">
    {smallest && <div className="layout-size-warning" data-testid="layout-too-small"><MessageBar status="warning">
      Your screen is too small for this layout: the smallest pane would be about {Math.round(smallest.width)} × {Math.round(smallest.height)} px, under the {MIN_PANE_WIDTH} × {MIN_PANE_HEIGHT} minimum, so the chart area will scroll.
    </MessageBar></div>}
    <div ref={scrollRef} className="pane-layout-scroll"><div ref={gridRef} className={`pane-layout-grid${layoutArmed ? ' is-editing' : ''}${live ? ' is-resizing' : ''}${candidate ? ' has-layout-preview' : ''}`} style={{
    gridTemplateColumns: tracks(grid.colWeights, colMin), gridTemplateRows: tracks(grid.rowWeights, rowMin),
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
      const picked = selected.includes(id);
      const joins = bounds?.joining.includes(index) ?? false;
      const name = paneName(panes, id);
      const cols = rect.c1 - rect.c0 + 1;
      const rows = rect.r1 - rect.r0 + 1;
      const merged = cols > 1 || rows > 1;
      const hint = picked ? '✓ Selected · tap to drop' : joins ? 'Joins the merge'
        : selected.length ? 'Tap to add' : merged ? 'Tap to select · split or merge' : 'Tap to select · merge';
      return <div key={id} className={`pane-layout-cell${dragged && !touches ? ' is-dimmed' : ''}`} style={paneStyle(rect)}>
        <PaneContent id={id} hideXTicks={hidden[index] === true} editing={layoutArmed} />
        {layoutArmed && <button type="button" className={`layout-pane-control${joins ? ' joins-merge' : ''}`} aria-pressed={picked}
          aria-label={`${name}${merged ? `, merged ${cols} by ${rows}` : ''}${picked ? ', selected' : ''}`}
          data-testid={`layout-pane-${id}`} onClick={() => setSelection(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])}>
          <span className="layout-pane-header">
            <span className="layout-pane-name t-card-title" title={name}>{name}</span>
            {merged && <span className="t-caption">{cols} × {rows} cells</span>}
            {panes[index]?.xLinkGroup && units[id] && <span className="layout-pane-link t-caption" title="X linked"><ChainIcon />{units[id]}</span>}
            <span className="layout-pane-hint t-caption" data-testid={`layout-pane-hint-${id}`} title={hint}>{hint}</span>
          </span>
        </button>}
      </div>;
    })}
    {segments.map(segment => {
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
    {layoutArmed && <>
      <span id="layout-gap-instructions" hidden>Space opens gap options. Enter evens out the tracks. Arrow keys resize.</span>
      <button type="button" className="layout-edge-slot layout-edge-column" data-testid="layout-add-column"
        aria-label="Add column at right" aria-disabled={!!columnReason} title={columnReason ?? 'Add column at right'}
        onClick={columnReason ? undefined : () => insert('column', saved.cols - 1)}>+</button>
      <button type="button" className="layout-edge-slot layout-edge-row" data-testid="layout-add-row"
        aria-label="Add row at bottom" aria-disabled={!!rowReason} title={rowReason ?? 'Add row at bottom'}
        onClick={rowReason ? undefined : () => insert('row', saved.rows - 1)}>+</button>
      {bounds && !candidate && <LayoutSelectionBar scroll={scrollRef} style={paneStyle(bounds.rect)} grid={saved} rect={bounds.rect}
        ids={selected} indices={indices} joining={bounds.joining.length} hasMerge={bounds.merged} maxGrid={maxGrid}
        growColumnReason={columnReason} growRowReason={rowReason} onEdit={action => void edit(action)} onClear={() => setSelection([])} />}
      {candidate && <LayoutSizePreview candidate={candidate} paneIds={paneIds} names={paneIds.map(id => paneName(panes, id))} />}
    </>}
  </div></div></div>;
}

function LayoutSizePreview({ candidate, paneIds, names }: {
  candidate: ReturnType<typeof resizeGrid>; paneIds: readonly string[]; names: readonly string[];
}) {
  const { grid, oldToNew } = candidate;
  const cols = gridTrackMinimums(grid, 'column');
  const rows = gridTrackMinimums(grid, 'row');
  const survivors = new Map([...oldToNew].map(([oldIndex, newIndex]) => [newIndex, oldIndex]));
  return <div className="layout-size-preview" aria-hidden="true" data-testid="layout-size-preview" style={{
    gridTemplateColumns: tracks(grid.colWeights, cols), gridTemplateRows: tracks(grid.rowWeights, rows),
    minWidth: minimumTrackExtent(cols), minHeight: minimumTrackExtent(rows),
  }}>
    {paneRects(grid).map((rect, index) => {
      const previous = survivors.get(index);
      const fresh = previous === undefined;
      return <div className={`layout-size-preview-cell${fresh ? ' is-new' : ''}`} style={paneStyle(rect)}
        key={previous === undefined ? `new-${index}` : paneIds[previous] ?? `pane-${index}`}
        data-testid={fresh ? `layout-preview-new-${rect.c0}-${rect.r0}` : undefined}>
        <span className="t-caption">{previous === undefined ? 'new' : names[previous]}</span>
      </div>;
    })}
  </div>;
}
