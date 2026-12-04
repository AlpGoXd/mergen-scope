import { useEffect } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { linkedPeers, xLinkPaneHint } from '../../domain/x-link';
import type { PaneXUnits } from '../../domain/x-link';
import { paneName } from '../../domain/line-view';
import type { Pane } from '../../types/pane';
import type { WorkspaceAction } from '../../stores/workspace/workspace-state';
import type { WorkspaceEngine } from '../../stores/workspace/workspace-engine';
import { XLinkSelectionBar } from './LayoutSelectionBar';
import { useNarrowPane } from './use-narrow-pane';
import { XLinkBadge } from './XLinkChip';

export function focusLinkOverlay(grid: HTMLDivElement | null, id: string | null) {
  if (!grid || !id) return;
  Array.from(grid.querySelectorAll<HTMLButtonElement>('.link-pane-control'))
    .find(button => button.dataset['testid'] === `link-x-pane-${id}`)?.focus({ preventScroll: true });
}

export function isLinkMismatch(unit: string | null, linkUnit: string | null): boolean {
  return unit !== null && linkUnit !== null && unit !== linkUnit;
}

export function XLinkPaneOverlay({
  id,
  panes,
  group,
  unit,
  linkIds,
  linkUnit,
  tracePaneMap,
  onToggle,
}: {
  id: string;
  panes: readonly Pane[];
  group: string | null;
  unit: string | null;
  linkIds: readonly string[];
  linkUnit: string | null;
  tracePaneMap: Readonly<Record<string, readonly string[]>>;
  onToggle: (id: string) => void;
}) {
  const { ref, narrow } = useNarrowPane();
  const name = paneName(panes, id);
  const picked = linkIds.includes(id);
  const mismatch = isLinkMismatch(unit, linkUnit);
  const blocked = !picked && (!unit || mismatch || (linkIds.length > 0 && !linkUnit));
  const hasTraces = Object.values(tracePaneMap).some(ids => ids.includes(id));
  const hint = xLinkPaneHint({ picked, mismatch, blocked, unit, linkUnit, hasTraces, narrow });

  return <button ref={ref} type="button"
    className="layout-pane-control link-pane-control"
    aria-pressed={picked} aria-disabled={blocked || undefined}
    aria-label={`${name}${unit && !mismatch ? `, ${unit}` : ''}, ${hint.full.replace('✓ ', '')}`}
    data-testid={`link-x-pane-${id}`} onClick={() => onToggle(id)}>
    <span className="layout-pane-header">
      <span className="layout-pane-name t-card-title" title={name}>{name}</span>
      {(group || unit) && <XLinkBadge group={group} unit={unit} peers={linkedPeers(panes, id).map(peer => paneName(panes, peer))} />}
      <span className="layout-pane-hint t-caption" data-testid={`link-x-pane-hint-${id}`} title={hint.full}>{hint.text}</span>
    </span>
  </button>;
}

export function XLinkOverlay({
  gridRef,
  scrollRef,
  linkSession,
  selectionStyle,
  panes,
  linkIds,
  linkUnit,
  linkAnchor,
  units,
  onDispatch,
  onClearSelection,
}: {
  gridRef: RefObject<HTMLDivElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  linkSession: WorkspaceEngine['paneSession'];
  selectionStyle: CSSProperties | undefined;
  panes: readonly Pane[];
  linkIds: readonly string[];
  linkUnit: string | null;
  linkAnchor: string | null;
  units: PaneXUnits;
  onDispatch: (action: WorkspaceAction) => void;
  onClearSelection: () => void;
}) {
  useEffect(() => {
    focusLinkOverlay(gridRef.current, linkSession?.selection?.anchor ?? null);
  }, [gridRef, linkSession]);

  if (!selectionStyle) return null;
  const clearLink = () => {
    focusLinkOverlay(gridRef.current, linkAnchor);
    onClearSelection();
  };
  return <XLinkSelectionBar scroll={scrollRef} style={selectionStyle} panes={panes} ids={linkIds} unit={linkUnit} units={units}
    onLink={group => {
      const paneIds = group ? linkIds.filter(id => units[id]) : linkIds;
      onDispatch({ slice: 'panes', action: { type: 'SET_X_LINK_GROUP', payload: { paneIds, units, group } } });
      clearLink();
    }}
    onUnlink={() => {
      onDispatch({ slice: 'panes', action: { type: 'UNLINK_X_PANES', payload: { paneIds: linkIds } } });
      clearLink();
    }} onClear={clearLink} />;
}
