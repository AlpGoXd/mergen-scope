import { useRef } from 'react';
import { closePaneText } from '../domain/confirm-text';
import { exportTraceName } from '../domain/export-plot';
import { paneName } from '../domain/line-view';
import { deleteColumns, deleteRows, expandOverMerges, mergeRect, paneRects, resizeGrid } from '../domain/pane-grid';
import { planGridPaneChange } from '../domain/workspace/workspace-pane-removal';
import { traceView, useAggregateWorkspace } from '../stores/aggregate-workspace-store';
import { useAsk } from '../stores/dialog-store';
import { useLayoutModeView } from '../stores/layout-mode-store';
import { useOptionalToast } from '../stores/toast-store';
import type { LayoutAction } from '../stores/workspace/workspace-state';

export function useGridEdit() {
  const workspace = useAggregateWorkspace();
  const { state, layoutSession, historyDispatch } = workspace;
  const latest = useRef(workspace);
  latest.current = workspace;
  const ask = useAsk();
  const toast = useOptionalToast();
  const { setSelection } = useLayoutModeView();

  return async (action: LayoutAction, sizeToast?: string) => {
    const { grid } = state.layout;
    if (action.type === 'SET_GRID_SIZE' || action.type === 'DELETE_TRACKS' || action.type === 'MERGE_RECT') {
      const change = action.type === 'SET_GRID_SIZE' ? resizeGrid(grid, action.cols, action.rows)
        : action.type === 'MERGE_RECT' ? mergeRect(grid, action.rect)
        : action.axis === 'column' ? deleteColumns(grid, action.first, action.last) : deleteRows(grid, action.first, action.last);
      if (change.grid === grid) return;
      const survivor = action.type === 'MERGE_RECT' ? expandOverMerges(grid, action.rect) : undefined;
      const survivorIndex = survivor ? paneRects(grid).findIndex(rect => rect.c0 === survivor.c0 && rect.r0 === survivor.r0) : -1;
      const result = planGridPaneChange(state, change, state.panes.panes[survivorIndex]?.id);
      if (!result.ok) { toast?.show({ message: result.reason, kind: 'error' }); return; }

      const unplaced = result.plan?.unplaced ?? [];
      const removed = new Set(result.plan?.removedPaneIds);
      const resizeWithTraces = action.type === 'SET_GRID_SIZE'
        && Object.values(state.panes.tracePaneMap).some(ids => ids.some(id => removed.has(id)));
      if (unplaced.length || result.lines.length || resizeWithTraces) {
        const traces = traceView(state.files, state.traces).allKnownTraces;
        const label = (name: string) => {
          const trace = traces.find(item => item.name === name);
          return trace ? exportTraceName(trace) : name;
        };
        const details = [
          ...(result.plan?.moved ?? []).map(move => `${label(move.traceName)} → ${paneName(result.panes, move.to)}`),
          ...unplaced.map(name => `${label(name)} → not in a pane`),
          ...result.lines.map(({ line, to }) => `${line.label || `Line ${line.id}`} → ${to ? paneName(result.panes, to) : 'not in a pane'}`),
        ];
        const markers = state.markers.markers.filter(marker => unplaced.includes(marker.trace)).length;
        const subject = action.type === 'SET_GRID_SIZE' ? `Resize grid to ${action.cols} × ${action.rows}`
          : action.type === 'MERGE_RECT' ? 'Merge panes' : action.axis === 'column' ? 'Delete columns' : 'Delete rows';
        const text = closePaneText('', details, unplaced.length, markers, {
          size: `${change.grid.cols} × ${change.grid.rows}`,
          unplacedLines: result.lines.filter(line => !line.to).length,
        });
        const confirmLabel = action.type === 'SET_GRID_SIZE' ? text.confirmLabel : subject;
        if (await ask({ ...text, title: `${subject}?`, confirmLabel }) !== 'confirm') return;
        const current = latest.current;
        if (current.layoutSession !== layoutSession || current.state.layout !== state.layout || current.state.panes !== state.panes
          || current.state.files !== state.files || current.state.traces !== state.traces
          || current.state.lines.refLines !== state.lines.refLines || current.state.markers.markers !== state.markers.markers) {
          toast?.show({ message: 'The workspace changed. Try the layout edit again.', kind: 'error' });
          return;
        }
        action = { ...action, confirmed: true, expectedRevision: current.state.revision };
      }
    }

    historyDispatch({ type: 'change', command: { slice: 'layout', action },
      ...(sizeToast && !layoutSession ? { toastKind: 'layout', toastMessage: `Layout: ${sizeToast}` } : {}),
    });
    if (layoutSession) setSelection([]);
  };
}
