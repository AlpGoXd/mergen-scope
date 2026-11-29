import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { equalWeights, gridAboveLimit, gridGrowthBlocked, gridLimitMessage, gridTrackMinimums, minimumTrackExtent, resizeGrid } from '../../domain/pane-grid';
import { planGridPaneChange } from '../../domain/workspace/workspace-pane-removal';
import { closePaneText } from '../../domain/confirm-text';
import { exportTraceName } from '../../domain/export-plot';
import { paneName } from '../../domain/line-view';
import { traceView, useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useAsk } from '../../stores/dialog-store';
import { usePaneLimit } from '../../stores/pane-store';
import { useOptionalToast } from '../../stores/toast-store';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { CaretDownIcon } from '../shared/Icons';
import './pane-layout.css';

type Size = { cols: number; rows: number };
const sizeLabel = ({ cols, rows }: Size) => `${cols} × ${rows}`;
const spokenSize = ({ cols, rows }: Size) => `${cols} column${cols === 1 ? '' : 's'} by ${rows} row${rows === 1 ? '' : 's'}`;
const sameSize = (first: Size, second: Size) => first.cols === second.cols && first.rows === second.rows;

export function GridSizeMenu() {
  const { state, historyDispatch } = useAggregateWorkspace();
  const { maxGrid } = usePaneLimit();
  const ask = useAsk();
  const toast = useOptionalToast();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [focus, setFocus] = useState<Size>({ cols: 1, rows: 1 });
  const [hover, setHover] = useState<Size | null>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const grid = state.layout.grid;
  const highlight = hover ?? focus;

  useEffect(() => {
    if (!anchor) return;
    const scroll = document.querySelector<HTMLElement>('.pane-layout-scroll');
    if (!scroll) return;
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect) setBox({ width: rect.width, height: rect.height });
    });
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [anchor]);

  const close = () => {
    setAnchor(null);
    setHover(null);
    anchor?.focus({ preventScroll: true });
  };
  const apply = async (size: Size) => {
    if (gridGrowthBlocked(grid, size.cols, size.rows, maxGrid)) return;
    close();
    if (sameSize(size, grid)) return;
    const change = resizeGrid(grid, size.cols, size.rows);
    const result = planGridPaneChange(state, change);
    if (!result.ok) { toast?.show({ message: result.reason, kind: 'error' }); return; }
    let confirmed = false;
    const removed = new Set(result.plan?.removedPaneIds);
    const hadTraces = Object.values(state.panes.tracePaneMap).some(ids => ids.some(id => removed.has(id)));
    if (hadTraces || result.lines.length) {
      const traces = traceView(state.files, state.traces).allKnownTraces;
      const label = (name: string) => {
        const trace = traces.find(item => item.name === name);
        return trace ? exportTraceName(trace) : name;
      };
      const unplaced = result.plan?.unplaced ?? [];
      const moves = [
        ...(result.plan?.moved ?? []).map(move => `${label(move.traceName)} → ${paneName(result.panes, move.to)}`),
        ...unplaced.map(name => `${label(name)} → not in a pane`),
        ...result.lines.map(move => `${move.line.label || `Line ${move.line.id}`} → ${move.to ? paneName(result.panes, move.to) : 'not in a pane'}`),
      ];
      const markers = state.markers.markers.filter(marker => unplaced.includes(marker.trace)).length;
      if (await ask(closePaneText('', moves, unplaced.length, markers, {
        size: sizeLabel(size),
        unplacedLines: result.lines.filter(line => !line.to).length,
      })) !== 'confirm') return;
      confirmed = true;
    }
    historyDispatch({
      type: 'change', toastKind: 'layout', toastMessage: `Layout: ${sizeLabel(size)}`,
      command: { slice: 'layout', action: { type: 'SET_GRID_SIZE', ...size, maxGrid, expectedRevision: state.revision, confirmed } },
    });
  };
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const col = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const row = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!col && !row) return;
    event.preventDefault();
    setHover(null);
    const next = { cols: Math.max(1, Math.min(maxGrid, focus.cols + col)), rows: Math.max(1, Math.min(maxGrid, focus.rows + row)) };
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-size-cell="${next.cols}-${next.rows}"]`)?.focus();
  };

  const cells = Array.from({ length: maxGrid ** 2 }, (_, index) => ({
    cols: index % maxGrid + 1, rows: Math.floor(index / maxGrid) + 1,
  })).map(size => {
    const candidate = box ? resizeGrid(grid, size.cols, size.rows).grid : null;
    const scrolls = box && candidate && (minimumTrackExtent(gridTrackMinimums(candidate, 'column')) > box.width
      || minimumTrackExtent(gridTrackMinimums(candidate, 'row')) > box.height);
    return { ...size, scrolls, blocked: gridGrowthBlocked(grid, size.cols, size.rows, maxGrid) };
  });
  const initial = { cols: Math.min(grid.cols, maxGrid), rows: Math.min(grid.rows, maxGrid) };
  const selected = cells.find(cell => sameSize(cell, highlight));
  return <><Btn small className="zone-tool grid-size-button" aria-label={`Grid size, ${sizeLabel(grid)}`} aria-haspopup="dialog" aria-expanded={!!anchor}
    onClick={event => {
      if (anchor) close();
      else { setFocus(initial); setAnchor(event.currentTarget); }
    }}>{sizeLabel(grid)} <CaretDownIcon /></Btn>
    {anchor && <PopoverAt label="Grid size" at={anchor} onClose={close}>
      <div className="grid-size-menu" role="dialog" aria-label="Grid size">
        <div className="grid-size-matrix" role="group" aria-label="Columns by rows"
          style={{ gridTemplateColumns: `repeat(${maxGrid}, var(--grid-size-cell-width))` }}
          onKeyDown={keyboard} onPointerLeave={() => setHover(null)}>
          {cells.map(cell => <button type="button" key={sizeLabel(cell)}
            className={`grid-size-cell${cell.cols <= highlight.cols && cell.rows <= highlight.rows ? ' is-highlighted' : ''}${cell.scrolls ? ' will-scroll' : ''}`}
            aria-label={`${spokenSize(cell)}${cell.scrolls ? ', chart area will scroll' : ''}`}
            aria-disabled={cell.blocked || undefined} aria-current={sameSize(cell, grid) || undefined}
            title={cell.blocked ? gridLimitMessage(maxGrid) : sizeLabel(cell)}
            tabIndex={sameSize(cell, focus) ? 0 : -1} data-autofocus={sameSize(cell, initial) ? '' : undefined}
            data-size-cell={`${cell.cols}-${cell.rows}`} onFocus={() => setFocus(cell)} onPointerEnter={() => setHover(cell)}
            onClick={() => void apply(cell)} />)}
        </div>
        <div className="t-caption" aria-live="polite">{sizeLabel(highlight)}{selected?.scrolls ? ' · Screen too small: the chart area will scroll' : ''}</div>
        {gridAboveLimit(grid, maxGrid) && <div className="t-caption">Raise the limit in Settings › Experimental to grow this grid.</div>}
        <Btn small onClick={() => {
          const { colWeights, rowWeights } = equalWeights(grid);
          close();
          historyDispatch({ type: 'change', toastKind: 'layout', toastMessage: `Layout: ${sizeLabel(grid)}`,
            command: { slice: 'layout', action: { type: 'SET_GRID_WEIGHTS', colWeights, rowWeights } } });
        }}>Equal sizes</Btn>
      </div>
    </PopoverAt>}</>;
}
