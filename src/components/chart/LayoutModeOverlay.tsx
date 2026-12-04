import type { CSSProperties, RefObject } from 'react';
import { mergeSurvivor, paneSelection } from '../../domain/pane-grid';
import type { GridAxis, MaxGrid } from '../../domain/pane-grid';
import { paneName } from '../../domain/line-view';
import { layoutPaneHint } from '../../domain/pane-layout';
import { paneTypeOfMode } from '../../domain/pane-type-registry';
import { linkedPeers } from '../../domain/x-link';
import type { GridRect, PaneGrid } from '../../types/pane-grid';
import type { Pane } from '../../types/pane';
import type { PaneState } from '../../stores/pane-store';
import type { LayoutAction } from '../../stores/workspace/workspace-state';
import { LayoutSelectionBar } from './LayoutSelectionBar';
import { useNarrowPane } from './use-narrow-pane';
import { XLinkBadge } from './XLinkChip';

/** "Keeps Pane 2 (Smith, its range)": the pane a merge of the selection would keep. */
function mergeKeepsText(grid: PaneGrid, rect: GridRect, panes: readonly Pane[], state: PaneState, selection: readonly string[]) {
  const pane = panes[mergeSurvivor(grid, rect, panes, state.tracePaneMap, selection).survivor];
  if (!pane) return undefined;
  const type = paneTypeOfMode(pane.renderMode);
  const range = state.paneXZooms[pane.id] || state.paneYZooms[pane.id]
    || (pane.renderMode === 'polar' ? pane.settings.polar?.range : pane.renderMode.startsWith('smith') ? pane.settings.smith.range : null);
  return `Keeps ${paneName(panes, pane.id)} (${type.charAt(0).toUpperCase()}${type.slice(1)}${range ? ', its range' : ''})`;
}

export function LayoutPaneOverlay({
  id,
  panes,
  cols,
  rows,
  picked,
  joins,
  hasSelection,
  group,
  unit,
  onToggle,
}: {
  id: string;
  panes: readonly Pane[];
  cols: number;
  rows: number;
  picked: boolean;
  joins: boolean;
  hasSelection: boolean;
  group: string | null;
  unit: string | null;
  onToggle: () => void;
}) {
  const { ref, narrow } = useNarrowPane();
  const name = paneName(panes, id);
  const merged = cols > 1 || rows > 1;
  const hint = layoutPaneHint({ picked, joins, hasSelection, merged, narrow });

  return <button ref={ref} type="button"
    className={`layout-pane-control${joins ? ' joins-merge' : ''}`}
    aria-pressed={picked}
    aria-label={`${name}${merged ? `, merged ${cols} by ${rows}` : ''}${picked ? ', selected' : ''}`}
    aria-describedby={`layout-pane-hint-full-${id}`}
    data-testid={`layout-pane-${id}`} onClick={onToggle}>
    <span id={`layout-pane-hint-full-${id}`} hidden>{hint.full.replace('✓ ', '')}</span>
    <span className="layout-pane-header">
      <span className="layout-pane-name t-card-title" title={name}>{name}</span>
      {merged && <span className="t-caption">{cols} × {rows} cells</span>}
      {group && <XLinkBadge group={group} unit={unit} peers={linkedPeers(panes, id).map(peer => paneName(panes, peer))} />}
      <span className="layout-pane-hint t-caption" data-testid={`layout-pane-hint-${id}`} title={hint.full}>{hint.text}</span>
    </span>
  </button>;
}

export function LayoutModeOverlay({
  scrollRef,
  grid,
  panes,
  paneState,
  selected,
  indices,
  bounds,
  selectionStyle,
  hasPreview,
  maxGrid,
  columnReason,
  rowReason,
  onInsert,
  onEdit,
  onClearSelection,
  onMergePreviewChange,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  grid: PaneGrid;
  panes: readonly Pane[];
  paneState: PaneState;
  selected: readonly string[];
  indices: readonly number[];
  bounds: ReturnType<typeof paneSelection>;
  selectionStyle: CSSProperties | undefined;
  hasPreview: boolean;
  maxGrid: MaxGrid;
  columnReason: string | undefined;
  rowReason: string | undefined;
  onInsert: (axis: GridAxis, after: number) => void;
  onEdit: (action: LayoutAction) => void;
  onClearSelection: () => void;
  onMergePreviewChange?: (preview: boolean) => void;
}) {
  const bothReason = columnReason ?? rowReason;
  const showMergeOutline = !!(bounds && selectionStyle && !hasPreview && selected.length >= 2 && bounds.joining.length > 0);
  return <>
    <span id="layout-gap-instructions" hidden>Space opens gap options. Enter evens out the tracks. Arrow keys resize.</span>
    <button type="button" className="layout-edge-slot layout-edge-column" data-testid="layout-add-column"
      aria-label="Add column at right" aria-disabled={!!columnReason} title={columnReason ?? 'Add column at right'}
      onClick={columnReason ? undefined : () => onInsert('column', grid.cols - 1)}>+</button>
    <button type="button" className="layout-edge-slot layout-edge-row" data-testid="layout-add-row"
      aria-label="Add row at bottom" aria-disabled={!!rowReason} title={rowReason ?? 'Add row at bottom'}
      onClick={rowReason ? undefined : () => onInsert('row', grid.rows - 1)}>+</button>
    <button type="button" className="layout-edge-slot layout-edge-column layout-edge-row" data-testid="layout-add-both"
      aria-label="Add a column and a row" aria-disabled={!!bothReason} title={bothReason ?? 'Add a column and a row'}
      onClick={bothReason ? undefined : () => onEdit({ type: 'SET_GRID_SIZE', cols: grid.cols + 1, rows: grid.rows + 1, maxGrid })}>+</button>
    {showMergeOutline && <div className="layout-merge-outline" style={selectionStyle} data-testid="layout-merge-outline" aria-hidden="true" />}
    {bounds && selectionStyle && !hasPreview && <LayoutSelectionBar scroll={scrollRef} style={selectionStyle} grid={grid} rect={bounds.rect}
      ids={selected} indices={indices} joining={bounds.joining.length} keeps={mergeKeepsText(grid, bounds.rect, panes, paneState, selected)}
      hasMerge={bounds.merged} maxGrid={maxGrid}
      growColumnReason={columnReason} growRowReason={rowReason} onEdit={onEdit} onClear={onClearSelection} onMergePreviewChange={onMergePreviewChange} />}
  </>;
}
