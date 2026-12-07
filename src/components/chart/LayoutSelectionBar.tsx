import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import type { MaxGrid } from '../../domain/pane-grid';
import { placeSelectionBar } from '../../domain/pane-layout';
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
  const position = useCallback(() => {
    const region = scroll.current;
    const bounds = area.current;
    const toolbar = bar.current;
    if (!region || !bounds || !toolbar) return;
    const visible = region.getBoundingClientRect();
    const selection = bounds.getBoundingClientRect();
    const gridBox = bounds.parentElement?.getBoundingClientRect();
    const regionWidth = region.clientWidth || visible.width;
    const regionHeight = region.clientHeight || visible.height;
    toolbar.style.maxWidth = `${Math.max(0, regionWidth - 8)}px`;
    const size = toolbar.getBoundingClientRect();
    const headerHeight = toolbar.previousElementSibling?.getBoundingClientRect().height ?? 0;
    const placement = placeSelectionBar({
      visible,
      regionWidth,
      regionHeight,
      selection,
      gridBox,
      barSize: size,
      headerHeight,
    });
    toolbar.style.left = `${placement.left}px`;
    toolbar.style.top = `${placement.top}px`;
    if (placement.docked) toolbar.dataset['docked'] = 'true';
    else delete toolbar.dataset['docked'];
    setOpensUp(placement.opensUp);
  }, [scroll]);

  useLayoutEffect(() => {
    position();
  });

  useLayoutEffect(() => {
    const region = scroll.current;
    const bounds = area.current;
    const toolbar = bar.current;
    if (!region || !bounds || !toolbar) return;
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : undefined;
    observer?.observe(region);
    observer?.observe(bounds);
    if (bounds.parentElement) observer?.observe(bounds.parentElement);
    observer?.observe(toolbar);
    if (toolbar.previousElementSibling) observer?.observe(toolbar.previousElementSibling);
    region.addEventListener('scroll', position);
    return () => { observer?.disconnect(); region.removeEventListener('scroll', position); };
  }, [scroll, position]);

  return <div ref={area} className="layout-selection-area" style={style}>
    <span className="layout-selection-header-offset" aria-hidden="true" />
    <div ref={bar} className="layout-selection-bar" role="toolbar" aria-label={label} data-testid={testId}>{children}</div>
    {popover?.(opensUp)}
  </div>;
}

export function LayoutSelectionBar({ scroll, style, grid, rect, ids, indices, joining, keeps, hasMerge, maxGrid, growColumnReason,
  growRowReason, onEdit, onClear, onMergePreviewChange }: {
  scroll: RefObject<HTMLDivElement | null>; style: CSSProperties; grid: PaneGrid; rect: GridRect;
  ids: readonly string[]; indices: readonly number[]; joining: number; keeps: string | undefined; hasMerge: boolean; maxGrid: MaxGrid;
  growColumnReason: string | undefined; growRowReason: string | undefined;
  onEdit: (action: LayoutAction) => void; onClear: () => void; onMergePreviewChange?: (preview: boolean) => void;
}) {
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const hovered = useRef(false);
  const focused = useRef(false);
  const canPreview = ids.length >= 2 && joining > 0;
  const syncPreview = useCallback(() => {
    onMergePreviewChange?.(canPreview && (hovered.current || focused.current));
  }, [canPreview, onMergePreviewChange]);
  useEffect(() => {
    if (!canPreview) {
      hovered.current = false;
      focused.current = false;
    }
    syncPreview();
  }, [canPreview, syncPreview]);
  useEffect(() => () => { onMergePreviewChange?.(false); }, [onMergePreviewChange]);
  const { c0, c1, r0, r1 } = rect;
  const deleteColumnReason = c0 === 0 && c1 === grid.cols - 1 ? 'Keep at least one column' : undefined;
  const deleteRowReason = r0 === 0 && r1 === grid.rows - 1 ? 'Keep at least one row' : undefined;
  const edit = (action: LayoutAction) => { setMenu(null); onEdit(action); };
  const colTitle = `${c0 === c1 ? 'Column' : 'Columns'} ${band(c0, c1)}`;
  const rowTitle = `${r0 === r1 ? 'Row' : 'Rows'} ${band(r0, r1)}`;
  const columns = [
    {
      title: colTitle,
      items: [
        { id: 'insert-column-left', text: '+ Left', label: 'Insert column left', danger: false, reason: growColumnReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'column', after: c0 - 1, maxGrid }) },
        { id: 'insert-column-right', text: '+ Right', label: 'Insert column right', danger: false, reason: growColumnReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'column', after: c1, maxGrid }) },
        { id: 'delete-columns', text: 'Delete', label: `Delete ${colTitle.toLowerCase()}`, danger: true, reason: deleteColumnReason,
          run: () => edit({ type: 'DELETE_TRACKS', axis: 'column', first: c0, last: c1 }) },
      ],
    },
    {
      title: rowTitle,
      items: [
        { id: 'insert-row-above', text: '+ Above', label: 'Insert row above', danger: false, reason: growRowReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'row', after: r0 - 1, maxGrid }) },
        { id: 'insert-row-below', text: '+ Below', label: 'Insert row below', danger: false, reason: growRowReason, run: () => edit({ type: 'INSERT_TRACK', axis: 'row', after: r1, maxGrid }) },
        { id: 'delete-rows', text: 'Delete', label: `Delete ${rowTitle.toLowerCase()}`, danger: true, reason: deleteRowReason,
          run: () => edit({ type: 'DELETE_TRACKS', axis: 'row', first: r0, last: r1 }) },
      ],
    },
  ];
  const [sourcePaneId, targetPaneId] = ids;
  return <PaneSelectionBar scroll={scroll} style={style} label="Pane selection" testId="layout-selection-bar"
    popover={menu ? opensUp => <PopoverAt label="Rows and columns" at={menu} preferAbove={opensUp} onClose={() => setMenu(null)}
      onEscape={() => { setMenu(null); menu.focus({ preventScroll: true }); }}>
      <div role="menu" aria-label="Rows and columns" className="layout-tracks-menu" data-testid="layout-rows-columns-menu">
        {columns.map(group => <div key={group.title} className="layout-tracks-menu__col">
          <div className="layout-tracks-menu__head t-caption">{group.title}</div>
          {group.items.map(({ id, text, label, danger, reason, run }) => <Fragment key={id}>
            {danger && <div className="layout-tracks-menu__sep" role="separator" />}
            <button type="button" role="menuitem"
              className={danger ? 'layout-tracks-menu__danger' : undefined}
              aria-label={label} data-testid={`layout-${id}`}
              title={reason} aria-disabled={!!reason} onClick={reason ? undefined : run}>{text}</button>
          </Fragment>)}
        </div>)}
      </div>
    </PopoverAt> : undefined}>
      <span className="t-label">{canPreview ? `${ids.length} selected · ${joining} more join` : `${ids.length} selected`}</span>
      {ids.length >= 2 && <Btn small data-testid="layout-merge" onClick={() => edit({ type: 'MERGE_RECT', rect, selection: ids })}
        onMouseEnter={() => { hovered.current = true; syncPreview(); }}
        onMouseLeave={() => { hovered.current = false; syncPreview(); }}
        onFocus={() => { focused.current = true; syncPreview(); }}
        onBlur={() => { focused.current = false; syncPreview(); }}
        title={[keeps, joining ? `${joining} extra ${joining === 1 ? 'pane joins' : 'panes join'} the merge` : undefined].filter(Boolean).join('. ') || undefined}>
        Merge {ids.length + joining} panes
      </Btn>}
      {hasMerge && <Btn small data-testid="layout-split" onClick={() => edit({ type: 'SPLIT_PANES', paneIndices: indices })}>Split</Btn>}
      {ids.length === 2 && sourcePaneId && targetPaneId && <Btn small data-testid="layout-swap"
        onClick={() => edit({ type: 'SWAP_PANES', sourcePaneId, targetPaneId })}>Swap</Btn>}
      <Btn small data-testid="layout-rows-columns" aria-haspopup="menu" aria-expanded={!!menu}
        onClick={event => setMenu(menu ? null : event.currentTarget)}>Rows &amp; cols <CaretDownIcon /></Btn>
      <Btn small data-testid="layout-clear-selection" onClick={onClear}>Clear</Btn>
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
