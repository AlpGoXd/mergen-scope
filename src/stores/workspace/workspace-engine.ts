import { closePane, gridAboveLimit } from '../../domain/pane-grid';
import type { MaxGrid } from '../../domain/pane-grid';
import { allocateColourBlindCreated } from '../../domain/trace-colors';
import {
  createTransactionHistory,
  recordTransaction,
  undoTransaction,
  redoTransaction,
} from '../../domain/transaction-history';
import type { TransactionHistory } from '../../domain/transaction-history';
import type { ToastKind } from '../toast-store';
import { captureLayoutSession, initialWorkspaceState } from './workspace-state';
import type { LayoutSession, WorkspaceState, WorkspaceAction } from './workspace-state';
import { traceView } from '../../domain/workspace/workspace-trace-view';
import { captureWorkspace, restoreWorkspaceMemento, sameValue } from './workspace-memento';
import type { WorkspaceMemento } from './workspace-memento';
import { workspaceReducer } from './workspace-reducer';

export interface WorkspaceEngine {
  readonly present: WorkspaceState;
  readonly history: TransactionHistory<WorkspaceMemento>;
  readonly gesture: WorkspaceMemento | null;
  readonly layoutSession: { readonly snapshot: LayoutSession; readonly before: WorkspaceMemento } | null;
  readonly historyNotice: 'oversized' | 'pruned' | null;
  readonly toastMessage?: string;
  readonly layoutUndo?: { readonly before: LayoutSession; readonly after: LayoutSession; readonly entry: TransactionHistory<WorkspaceMemento>['past'][number] };
}

export type WorkspaceEngineAction =
  | { type: 'change'; command: WorkspaceAction; record?: boolean; toastMessage?: string; toastKind?: ToastKind }
  | { type: 'commit-gesture'; toastMessage?: string }
  | { type: 'begin-layout' | 'finish-layout' | 'cancel-layout' }
  | { type: 'undo-toast'; entry: TransactionHistory<WorkspaceMemento>['past'][number] }
  | { type: 'undo-layout-toast'; session: NonNullable<WorkspaceEngine['layoutUndo']> }
  | { type: 'undo' | 'redo' | 'begin-gesture' | 'cancel-gesture' | 'clear-notice' };

export function initialWorkspaceEngine(): WorkspaceEngine {
  return { present: initialWorkspaceState(), history: createTransactionHistory<WorkspaceMemento>(), gesture: null, layoutSession: null, historyNotice: null };
}

function recordable(command: WorkspaceAction): boolean {
  if (command.slice === 'layout') return true;
  if (command.slice === 'remove-pane'
    || command.slice === 'open-data'
    || command.slice === 'transaction'
    || command.slice === 'restore'
    || command.slice === 'deleteTrace'
    || command.slice === 'load') return true;
  if (command.slice === 'files') return true;
  if (command.slice === 'traces') return command.action.type !== 'RECONCILE';
  if (command.slice === 'panes') return command.action.type !== 'RECONCILE';
  if (command.slice === 'markers') return !['ARM', 'SET_TRACE', 'SET_SELECTED_IDX'].includes(command.action.type);
  if (command.slice === 'lines') return ![
    'SET_MODE',
    'SET_SELECTED',
    'SET_HOVERED',
    'SET_PANE_VIEW',
    'CLEANUP_ORPHANED_LINES',
  ].includes(command.action.type);
  if (command.slice === 'analysis') return command.action.type !== 'SET_HIGHLIGHTED_PEAK';
  if (command.slice === 'ui') return command.action.type === 'SET'
    && ['traceColors', 'traceInterpolations', 'noiseFilter', 'noiseSource', 'ip3Gain'].includes(command.action.payload.key);
  return false;
}

function workspaceLoadLimit(state: WorkspaceState, command: WorkspaceAction): MaxGrid | undefined {
  if (command.slice === 'load' || (command.slice === 'open-data' && command.workspace)) return command.maxGrid ?? 4;
  if (command.slice !== 'files') return undefined;
  const { action } = command;
  if ((action.type === 'RESOLVE_WIZARD' || action.type === 'RESOLVE_BINARY_WIZARD')
    && state.files.wizardQueue.some(entry => entry.id === action.payload.id && entry.pendingBatch?.workspace)) return command.maxGrid ?? 4;
  return undefined;
}

export function workspaceEngineReducer(engine: WorkspaceEngine, action: WorkspaceEngineAction): WorkspaceEngine {
  if (action.type === 'clear-notice') return { ...engine, historyNotice: null, toastMessage: undefined, layoutUndo: undefined };
  if (action.type === 'begin-layout') {
    if (engine.layoutSession) return engine;
    const ready = engine.gesture ? workspaceEngineReducer(engine, { type: 'commit-gesture' }) : engine;
    const present = workspaceReducer(ready.present, { slice: 'transaction', actions: [
      { slice: 'markers', action: { type: 'ARM', payload: null } },
      { slice: 'lines', action: { type: 'SET_MODE', payload: null } },
    ] });
    return { ...ready, present, layoutSession: { snapshot: captureLayoutSession(present), before: captureWorkspace(present) } };
  }
  if (action.type === 'finish-layout') return finishLayout(engine);
  if (action.type === 'cancel-layout') {
    if (!engine.layoutSession) return engine;
    const { snapshot } = engine.layoutSession;
    const present = snapshot.layout === engine.present.layout ? engine.present : workspaceReducer(engine.present, {
      slice: 'layout', action: { type: 'RESTORE_LAYOUT_SESSION', snapshot },
    });
    return { ...engine, present, layoutSession: null };
  }
  if (action.type === 'undo-toast') {
    if (engine.history.past.at(-1) !== action.entry || engine.gesture || engine.layoutSession) return engine;
    return workspaceEngineReducer(engine, { type: 'undo' });
  }
  if (action.type === 'undo-layout-toast') {
    const { before, after, entry } = action.session;
    if (engine.gesture || engine.layoutSession || !engine.history.past.includes(entry)) return engine;
    if (engine.history.past.at(-1) === entry) {
      const undone = workspaceEngineReducer(engine, { type: 'undo' });
      const { present } = undone;
      return { ...undone, present: {
        ...present,
        markers: { ...present.markers, armed: engine.present.markers.armed },
        lines: { ...present.lines, refMode: engine.present.lines.refMode, paneViews: before.paneViews },
      } };
    }
    // A search may edit markers immediately after finishing Layout. Keep those edits when restoring the grid.
    const current = captureLayoutSession(engine.present);
    if (current.layout !== after.layout || current.panes !== after.panes || current.refLines !== after.refLines) return engine;
    return workspaceEngineReducer(engine, { type: 'change', command: {
      slice: 'layout', action: { type: 'RESTORE_LAYOUT_SESSION', snapshot: { ...before, selectedRefLineId: current.selectedRefLineId } },
    } });
  }
  if (engine.layoutSession && (action.type === 'begin-gesture' || action.type === 'undo' || action.type === 'redo')) {
    return workspaceEngineReducer(finishLayout(engine), action);
  }
  if (action.type === 'begin-gesture') return engine.gesture ? engine : { ...engine, gesture: captureWorkspace(engine.present) };
  if (action.type === 'cancel-gesture') return engine.gesture
    ? { ...engine, present: restoreWorkspaceMemento(engine.present, engine.gesture), gesture: null }
    : engine;
  if (action.type === 'commit-gesture') {
    if (!engine.gesture) return engine;
    const result = recordTransaction(engine.history, engine.gesture, captureWorkspace(engine.present), sameValue);
    // A new action normally clears redo; only past entries were evicted by the limit.
    return {
      ...engine,
      gesture: null,
      toastMessage: result.outcome === 'noop' ? undefined : action.toastMessage,
      layoutUndo: undefined,
      history: result.history,
      historyNotice: result.outcome === 'oversized' ? 'oversized' : result.prunedPast ? 'pruned' : null,
    };
  }
  if (action.type === 'undo' || action.type === 'redo') {
    const current = engine.gesture ? restoreWorkspaceMemento(engine.present, engine.gesture) : engine.present;
    const moved = action.type === 'undo'
      ? undoTransaction(engine.history, captureWorkspace(current))
      : redoTransaction(engine.history, captureWorkspace(current));
    return {
      ...engine,
      present: moved.state ? restoreWorkspaceMemento(current, moved.state) : current,
      history: moved.history,
      gesture: null,
      historyNotice: moved.outcome === 'moved-pruned' ? 'pruned' : null,
      toastMessage: undefined,
      layoutUndo: undefined,
    };
  }
  if (action.type !== 'change') return engine;
  const { command } = action;
  const armsTool = (command.slice === 'markers' && command.action.type === 'ARM' && command.action.payload !== null)
    || (command.slice === 'lines' && command.action.type === 'SET_MODE' && command.action.payload !== null);
  if (engine.layoutSession && armsTool) engine = finishLayout(engine);
  const reduced = workspaceReducer(engine.present, action.command);
  const slots = Object.fromEntries(allocateColourBlindCreated(
    traceView(reduced.files, reduced.traces).allKnownTraces,
    new Map(Object.entries(reduced.ui.traceHueSlots))
  ));
  const next = sameValue(slots, reduced.ui.traceHueSlots) ? reduced : { ...reduced, ui: { ...reduced.ui, traceHueSlots: slots } };
  if (next === engine.present) return engine;
  if (engine.layoutSession && command.slice === 'layout') return { ...engine, present: next };
  if (engine.gesture || !(action.record ?? recordable(command))) return { ...engine, present: next };
  // Keep imports and other workspace edits outside the session so Esc cannot roll them back.
  if (engine.layoutSession) engine = finishLayout(engine);
  const result = recordTransaction(engine.history, captureWorkspace(engine.present), captureWorkspace(next), sameValue);
  // A toast is raised only for the kinds in the toast policy; any other change stays silent.
  let toastMessage = action.toastKind ? action.toastMessage : undefined;
  if (action.command.slice === 'open-data') {
    const ids = new Set(action.command.inputs.map(input => input.id));
    const opened = next.files.files.filter(file => ids.has(String(file.id)) && !file.error).length;
    const failed = Math.max(0, next.files.importErrors.length - engine.present.files.importErrors.length);
    toastMessage = opened || failed || action.command.workspace
      ? [
        action.command.workspace ? 'Opened workspace' : '',
        opened ? `Opened ${opened} file${opened === 1 ? '' : 's'}` : '',
        failed ? `${failed} failed` : '',
      ].filter(Boolean).join(' - ')
      : undefined;
  }
  if (command.slice === 'remove-pane') {
    const index = engine.present.panes.panes.findIndex(pane => pane.id === command.targetPaneId);
    if (closePane(engine.present.layout.grid, index).outcome === 'cleared') {
      toastMessage = `Pane ${index + 1} was cleared, not closed: no neighbour fits its space. Use Layout to merge or delete it.`;
    }
  }
  const maxGrid = workspaceLoadLimit(engine.present, command);
  const grid = next.layout.grid;
  if (maxGrid && next.layout !== engine.present.layout && gridAboveLimit(grid, maxGrid)) {
    toastMessage = `This workspace uses a ${grid.cols} × ${grid.rows} grid, above your ${maxGrid} × ${maxGrid} limit. It opens as saved; raise the limit in Settings › Experimental to grow it.`;
  }
  const nextToast = result.outcome === 'noop' ? undefined : toastMessage;
  return {
    present: next,
    history: result.history,
    gesture: null,
    historyNotice: result.outcome === 'oversized' ? 'oversized' : result.prunedPast ? 'pruned' : null,
    layoutSession: null,
    toastMessage: nextToast ?? (engine.layoutUndo ? engine.toastMessage : undefined),
    layoutUndo: nextToast ? undefined : engine.layoutUndo,
  };
}

function finishLayout(engine: WorkspaceEngine): WorkspaceEngine {
  if (!engine.layoutSession) return engine;
  const { before, snapshot } = engine.layoutSession;
  if (snapshot.layout === engine.present.layout) return { ...engine, layoutSession: null };
  const result = recordTransaction(engine.history, before, captureWorkspace(engine.present), sameValue);
  const entry = result.outcome === 'recorded' ? result.history.past.at(-1) : undefined;
  return {
    ...engine, layoutSession: null, history: result.history,
    historyNotice: result.outcome === 'oversized' ? 'oversized' : result.prunedPast ? 'pruned' : null,
    toastMessage: result.outcome === 'noop' ? undefined : 'Layout applied',
    layoutUndo: entry ? { before: snapshot, after: captureLayoutSession(engine.present), entry } : undefined,
  };
}
