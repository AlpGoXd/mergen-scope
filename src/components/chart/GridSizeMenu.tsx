import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { equalWeights, gridAboveLimit, gridGrowthBlocked, gridLimitMessage, gridTrackMinimums, minimumTrackExtent, paneCount, resizeGrid } from '../../domain/pane-grid';
import { paneName } from '../../domain/line-view';
import { useGridEdit } from '../../hooks/use-grid-edit';
import { useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useLayoutModeView } from '../../stores/layout-mode-store';
import type { GridSize as Size } from '../../stores/layout-mode-store';
import { usePaneLimit } from '../../stores/pane-store';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { CaretDownIcon } from '../shared/Icons';
import './pane-layout.css';

const sizeLabel = ({ cols, rows }: Size) => `${cols} × ${rows}`;
const spokenSize = ({ cols, rows }: Size) => `${cols} column${cols === 1 ? '' : 's'} by ${rows} row${rows === 1 ? '' : 's'}`;
const sameSize = (first: Size, second: Size) => first.cols === second.cols && first.rows === second.rows;

export function GridSizeMenu() {
  const { state, layoutSession } = useAggregateWorkspace();
  const { maxGrid } = usePaneLimit();
  const edit = useGridEdit();
  const { setPreview } = useLayoutModeView();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [focus, setFocus] = useState<Size>({ cols: 1, rows: 1 });
  const [hover, setHover] = useState<Size | null>(null);
  const [keyboardPreview, setKeyboardPreview] = useState(false);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const grid = state.layout.grid;
  const highlight = hover ?? focus;
  const preview = anchor && layoutSession ? hover ?? (keyboardPreview ? focus : null) : null;
  useEffect(() => {
    setPreview(preview);
    return () => setPreview(null);
  }, [preview, setPreview]);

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
    setKeyboardPreview(false);
    anchor?.focus({ preventScroll: true });
  };
  const apply = async (size: Size) => {
    if (gridGrowthBlocked(grid, size.cols, size.rows, maxGrid)) return;
    close();
    await edit({ type: 'SET_GRID_SIZE', cols: size.cols, rows: size.rows, maxGrid }, sizeLabel(size));
  };
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const col = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const row = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!col && !row) return;
    event.preventDefault();
    setHover(null);
    setKeyboardPreview(true);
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
  const candidate = layoutSession && anchor ? resizeGrid(grid, highlight.cols, highlight.rows) : null;
  const removed = candidate?.removed.flatMap(index => {
    const pane = state.panes.panes[index];
    return pane ? [paneName(state.panes.panes, pane.id)] : [];
  }) ?? [];
  return <><Btn small className="zone-tool grid-size-button" aria-label={`Grid size, ${sizeLabel(grid)}`} aria-haspopup="dialog" aria-expanded={!!anchor}
    data-testid="grid-size-button"
    onClick={event => {
      if (anchor) close();
      else { setFocus(initial); setAnchor(event.currentTarget); }
    }}>{sizeLabel(grid)} <CaretDownIcon /></Btn>
    {anchor && <PopoverAt label="Grid size" at={anchor} onClose={close}>
      <div className="grid-size-menu" role="dialog" aria-label="Grid size" data-testid="grid-size-menu">
        <div className="grid-size-matrix" role="group" aria-label="Columns by rows"
          style={{ gridTemplateColumns: `repeat(${maxGrid}, var(--grid-size-cell-width))` }}
          onKeyDown={keyboard} onPointerLeave={() => setHover(null)}>
          {cells.map(cell => <button type="button" key={sizeLabel(cell)}
            className={`grid-size-cell${cell.cols <= highlight.cols && cell.rows <= highlight.rows ? ' is-highlighted' : ''}${cell.scrolls ? ' will-scroll' : ''}`}
            aria-label={`${spokenSize(cell)}${cell.scrolls ? ', chart area will scroll' : ''}`}
            aria-disabled={cell.blocked || undefined} aria-current={sameSize(cell, grid) || undefined}
            title={cell.blocked ? gridLimitMessage(maxGrid) : sizeLabel(cell)}
            tabIndex={sameSize(cell, focus) ? 0 : -1} data-autofocus={sameSize(cell, initial) ? '' : undefined}
            data-size-cell={`${cell.cols}-${cell.rows}`} data-testid={`grid-size-cell-${cell.cols}-${cell.rows}`} onFocus={() => setFocus(cell)}
            onPointerEnter={() => { setKeyboardPreview(false); setHover(cell); }}
            onClick={() => void apply(cell)} />)}
        </div>
        <div className="t-caption" aria-live="polite" data-testid="grid-size-caption">
          {sizeLabel(highlight)}{candidate ? ` · ${paneCount(candidate.grid)} ${paneCount(candidate.grid) === 1 ? 'pane' : 'panes'}` : ''}
          {removed.length ? ` · removes ${removed.join(', ')}` : ''}
          {selected?.scrolls ? ' · Screen too small: the chart area will scroll' : ''}
        </div>
        {gridAboveLimit(grid, maxGrid) && <div className="t-caption">Raise the limit in Settings › Experimental to grow this grid.</div>}
        <Btn small data-testid="grid-size-equal" onClick={() => {
          const { colWeights, rowWeights } = equalWeights(grid);
          close();
          void edit({ type: 'SET_GRID_WEIGHTS', colWeights, rowWeights }, sizeLabel(grid));
        }}>Equal sizes</Btn>
      </div>
    </PopoverAt>}</>;
}
