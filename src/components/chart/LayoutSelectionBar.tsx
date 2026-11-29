import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import type { MaxGrid } from '../../domain/pane-grid';
import type { GridRect, PaneGrid } from '../../types/pane-grid';
import type { LayoutAction } from '../../stores/workspace/workspace-state';
import { planXLinkSelection } from '../../domain/x-link';
import type { LinkPane, PaneXUnits } from '../../domain/x-link';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { CaretDownIcon } from '../shared/Icons';
import { useXLinkGroupStyle } from './XLinkChip';

const band = (first: number, last: number) => first === last ? `${first + 1}` : `${first + 1}–${last + 1}`;

function PaneSelectionBar({ scroll, style, label, testId, children, popover }: {
  scroll: RefObject<HTMLDivElement | null>; style: CSSProperties; label: string; testId: string;
  children: ReactNode; popover?: (opensUp: boolean) => ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [opensUp, setOpensUp] = useState(false);
  useLayoutEffect(() => {
    const region = scroll.current;
    const bounds = area.current;
    const toolbar = bar.current;
    if (!region || !bounds || !toolbar) return;
    const position = () => {
      const visible = region.getBoundingClientRect();
      const selection = bounds.getBoundingClientRect();
      const gridBox = bounds.parentElement?.getBoundingClientRect();
      toolbar.style.maxWidth = `${Math.max(0, region.clientWidth - 8)}px`;
      const size = toolbar.getBoundingClientRect();
      const left = selection.left + (selection.width - size.width) / 2;
      const rightLimit = visible.left + region.clientWidth - size.width - 4;
      const top = selection.top + (toolbar.previousElementSibling?.getBoundingClientRect().height ?? 0);
      const bottomLimit = visible.top + region.clientHeight - size.height - 4;
      toolbar.style.left = `${Math.max(visible.left + 4, Math.min(left, rightLimit)) - selection.left}px`;
      toolbar.style.top = `${Math.max(visible.top + 4, Math.min(top, bottomLimit)) - selection.top}px`;
      setOpensUp(!!gridBox && selection.top - gridBox.top >= gridBox.height / 2);
    };
    position();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : undefined;
    observer?.observe(region);
    observer?.observe(bounds);
    observer?.observe(toolbar);
    region.addEventListener('scroll', position);
    return () => { observer?.disconnect(); region.removeEventListener('scroll', position); };
  }, [scroll, style]);

  return <div ref={area} className="layout-selection-area" style={style}>
    <span className="layout-selection-header-offset" aria-hidden="true" />
    <div ref={bar} className="layout-selection-bar" role="toolbar" aria-label={label} data-testid={testId}>{children}</div>
    {popover?.(opensUp)}
  </div>;
}

export function LayoutSelectionBar({ scroll, style, grid, rect, ids, indices, joining, keeps, hasMerge, maxGrid, growColumnReason,
  growRowReason, onEdit, onClear }: {
  scroll: RefObject<HTMLDivElement | null>; style: CSSProperties; grid: PaneGrid; rect: GridRect;
  ids: readonly string[]; indices: readonly number[]; joining: number; keeps: string | undefined; hasMerge: boolean; maxGrid: MaxGrid;
  growColumnReason: string | undefined; growRowReason: string | undefined;
  onEdit: (action: LayoutAction) => void; onClear: () => void;
}) {
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const { c0, c1, r0, r1 } = rect;
  const deleteColumnReason = c0 === 0 && c1 === grid.cols - 1 ? 'Keep at least one column' : undefined;
  const deleteRowReason = r0 === 0 && r1 === grid.rows - 1 ? 'Keep at least one row' : undefined;
  const edit = (action: LayoutAction) => { setMenu(null); onEdit(action); };
  const entries = [
    { id: 'insert-column-left', text: 'Insert column left', reason: growColumnReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'column', after: c0 - 1, maxGrid }) },
    { id: 'insert-column-right', text: 'Insert column right', reason: growColumnReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'column', after: c1, maxGrid }) },
    { id: 'insert-row-above', text: 'Insert row above', reason: growRowReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'row', after: r0 - 1, maxGrid }) },
    { id: 'insert-row-below', text: 'Insert row below', reason: growRowReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'row', after: r1, maxGrid }) },
    { id: 'delete-columns', text: `Delete ${c0 === c1 ? 'column' : 'columns'} ${band(c0, c1)}`, reason: deleteColumnReason,
      run: () => edit({ type: 'DELETE_TRACKS', axis: 'column', first: c0, last: c1 }) },
    { id: 'delete-rows', text: `Delete ${r0 === r1 ? 'row' : 'rows'} ${band(r0, r1)}`, reason: deleteRowReason,
      run: () => edit({ type: 'DELETE_TRACKS', axis: 'row', first: r0, last: r1 }) },
    { id: 'clear-selection', text: 'Clear selection', reason: undefined, run: onClear },
  ];
  const [sourcePaneId, targetPaneId] = ids;
  return <PaneSelectionBar scroll={scroll} style={style} label="Pane selection" testId="layout-selection-bar"
    popover={menu ? opensUp => <PopoverAt label="Rows and columns" at={menu} preferAbove={opensUp} onClose={() => setMenu(null)}
      onEscape={() => { setMenu(null); menu.focus({ preventScroll: true }); }}>
      <div role="menu" aria-label="Rows and columns" data-testid="layout-rows-columns-menu">
        {entries.map(({ id, text, reason, run }) => <button key={id} type="button" role="menuitem" data-testid={`layout-${id}`}
          title={reason} aria-disabled={!!reason} onClick={reason ? undefined : run}>{text}</button>)}
      </div>
    </PopoverAt> : undefined}>
      <span className="t-label">{ids.length} selected</span>
      {ids.length >= 2 && <Btn small data-testid="layout-merge" onClick={() => edit({ type: 'MERGE_RECT', rect, selection: ids })}
        title={[keeps, joining ? `${joining} extra ${joining === 1 ? 'pane joins' : 'panes join'} the merge` : undefined].filter(Boolean).join('. ') || undefined}>
        Merge {ids.length + joining} panes
      </Btn>}
      {hasMerge && <Btn small data-testid="layout-split" onClick={() => edit({ type: 'SPLIT_PANES', paneIndices: indices })}>Split</Btn>}
      {ids.length === 2 && sourcePaneId && targetPaneId && <Btn small data-testid="layout-swap"
        onClick={() => edit({ type: 'SWAP_PANES', sourcePaneId, targetPaneId })}>Swap</Btn>}
      <Btn small data-testid="layout-rows-columns" aria-haspopup="menu" aria-expanded={!!menu}
        onClick={event => setMenu(menu ? null : event.currentTarget)}>Rows and columns <CaretDownIcon /></Btn>
      {ids.length === 1 && !hasMerge && <span className="t-caption">Tap more panes to merge or swap</span>}
  </PaneSelectionBar>;
}

export function XLinkSelectionBar({ scroll, style, panes, ids, unit, units, onLink, onUnlink, onClear }: {
  scroll: RefObject<HTMLDivElement | null>; style: CSSProperties;
  panes: readonly LinkPane[]; ids: readonly string[]; unit: string | null; units: PaneXUnits;
  onLink: (group?: string) => void; onUnlink: () => void; onClear: () => void;
}) {
  const plan = planXLinkSelection(panes, ids, unit ?? '—');
  const colours = useXLinkGroupStyle(plan.kind === 'pick' ? null : plan.group);
  const reason = plan.kind === 'link' && ids.some(id => !units[id]) ? 'Drop panes with no known X unit before linking' : undefined;
  return <PaneSelectionBar scroll={scroll} style={style} label="Link X selection" testId="link-x-selection-bar">
    {plan.kind !== 'pick' && <Btn small className={colours ? 'x-link-tinted' : undefined} style={colours}
      data-testid="link-x-apply" aria-disabled={!!reason} title={reason} onClick={reason ? undefined : () => {
        if (plan.kind === 'unlink') onUnlink();
        else onLink(plan.kind === 'add' ? plan.group : undefined);
      }}>{plan.label}</Btn>}
    {plan.caption && <span className="t-caption">{plan.caption}</span>}
    <Btn small data-testid="link-x-clear" onClick={onClear}>Clear</Btn>
  </PaneSelectionBar>;
}
