import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { fittedTrackWeights, gapSegments, gridTrackMinimums, minimumTrackExtent, PANE_GAP, paneRects, xTickHidden } from '../../domain/pane-grid';
import type { GapSegment } from '../../domain/pane-grid';
import type { PaneGrid } from '../../types/pane-grid';
import { paneXUnits } from '../../domain/x-link';
import { VisibleRefLinesProvider } from '../../stores/ref-line-store';
import { traceView, useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { ChartPane } from './ChartPane';
import { LayoutDivider } from './LayoutDivider';
import './pane-layout.css';

const tracks = (weights: readonly number[], minima: readonly number[]) =>
  weights.map((weight, i) => `minmax(${minima[i] ?? 0}px, ${weight}fr)`).join(` ${PANE_GAP}px `);
const paneSpan = (start: number, end: number) => `${2 * start + 1} / ${2 * end + 2}`;

export function PaneLayoutGrid({ paneIds }: { paneIds: string[] }) {
  const { state, dispatch } = useAggregateWorkspace();
  const saved = state.layout.grid;
  const [live, setLive] = useState<{ saved: PaneGrid; grid: PaneGrid } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const grid = live?.saved === saved ? live.grid : saved;
  const rects = useMemo(() => paneRects(saved), [saved]);
  const segments = useMemo(() => gapSegments(saved), [saved]);
  const colMin = useMemo(() => gridTrackMinimums(saved, 'column'), [saved]);
  const rowMin = useMemo(() => gridTrackMinimums(saved, 'row'), [saved]);
  const hidden = useMemo(() => {
    const units = paneXUnits(state.panes.panes, traceView(state.files, state.traces).allKnownTraces, state.panes.tracePaneMap);
    return xTickHidden(saved, state.panes.panes.map(pane => ({
      xUnit: pane.renderMode === 'cartesian' ? units[pane.id] ?? null : null,
      xLinkGroup: pane.xLinkGroup ?? null,
    })));
  }, [saved, state.files, state.traces, state.panes.panes, state.panes.tracePaneMap]);

  const gridRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = gridRef.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect) setBox({ width: rect.width, height: rect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const commit = (next: PaneGrid) => {
    setLive(null);
    dispatch({ slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights: next.colWeights, rowWeights: next.rowWeights } });
  };
  const styleForSegment = ({ axis, boundary, start, end }: GapSegment): CSSProperties => axis === 'column'
    ? { gridColumn: 2 * boundary + 2, gridRow: paneSpan(start, end) }
    : { gridRow: 2 * boundary + 2, gridColumn: paneSpan(start, end) };

  return <div className="pane-layout-scroll"><div ref={gridRef} className="pane-layout-grid" style={{
    gridTemplateColumns: tracks(grid.colWeights, colMin), gridTemplateRows: tracks(grid.rowWeights, rowMin),
    minWidth: minimumTrackExtent(colMin), minHeight: minimumTrackExtent(rowMin),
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
      return <div key={id} className={`pane-layout-cell${dragged && !touches ? ' is-dimmed' : ''}`} style={{
        gridColumn: paneSpan(rect.c0, rect.c1), gridRow: paneSpan(rect.r0, rect.r1),
      }}><VisibleRefLinesProvider><ChartPane paneId={id} hideXTicks={hidden[index] === true} /></VisibleRefLinesProvider></div>;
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
        onActive={active => setDragged(current => active ? key : current === key ? null : current)} />;
    })}
  </div></div>;
}
