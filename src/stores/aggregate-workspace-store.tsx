import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import { FileStateContext, FileDispatchContext } from './file-store';
import type { FileAction } from './file-store';
import { TraceStateContext, TraceDispatchContext } from './trace-store';
import type { TraceAction } from './trace-store';
import { PaneStateContext, PaneDispatchContext, PaneLimitContext, usePaneLimitPreference } from './pane-store';
import type { PaneAction } from './pane-store';
import { MarkerStateContext, MarkerDispatchContext } from './marker-store';
import type { MarkerAction } from './marker-store';
import { RefLineCoreAdapter, RefLineStateContext, RefLineDispatchContext } from './ref-line-store';
import type { RefLineAction } from './ref-line-store';
import { useOptionalPaneViewStore } from './pane-view-store';
import { AnalysisStateContext, AnalysisDispatchContext } from './analysis-store';
import type { AnalysisAction } from './analysis-store';
import { UiStoreAdapter } from './ui-store';
import type { UiAction } from './ui-store';
import type { TransactionHistory } from '../domain/transaction-history';
import { useOptionalToast } from './toast-store';
import type { WorkspaceState, WorkspaceAction } from './workspace/workspace-state';
import { traceView } from '../domain/workspace/workspace-trace-view';
import type { WorkspaceMemento } from './workspace/workspace-memento';
import { initialWorkspaceEngine, workspaceEngineReducer } from './workspace/workspace-engine';
import type { WorkspaceEngine, WorkspaceEngineAction } from './workspace/workspace-engine';
import { LayoutModeProvider } from './layout-mode-store';
import { fullWorkspaceState } from './workspace/workspace-mode';

// Re-exports keep existing workspace imports working.
export { initialWorkspaceState } from './workspace/workspace-state';
export type { WorkspaceState, OpenDataCommand, WorkspaceAction } from './workspace/workspace-state';
export { traceView } from '../domain/workspace/workspace-trace-view';
export { captureWorkspace, sameWorkspaceMemento, restoreWorkspaceMemento } from './workspace/workspace-memento';
export type { WorkspaceMemento } from './workspace/workspace-memento';
export { snapshotFromWorkspace, workspaceFromSnapshot } from './workspace/workspace-snapshot';
export {
  planWorkspacePaneRemoval,
  planLastPaneLines,
} from '../domain/workspace/workspace-pane-removal';
export { workspaceReducer } from './workspace/workspace-reducer';
export { initialWorkspaceEngine, workspaceEngineReducer } from './workspace/workspace-engine';
export type { WorkspaceEngine, WorkspaceEngineAction } from './workspace/workspace-engine';

const WorkspaceContext = createContext<{
  state: WorkspaceState;
  portableState: WorkspaceState;
  modeApplication?: NonNullable<WorkspaceEngine['mode']>['application'];
  dispatch: React.Dispatch<WorkspaceAction>;
  history: TransactionHistory<WorkspaceMemento>;
  historyNotice: WorkspaceEngine['historyNotice'];
  layoutSession: WorkspaceEngine['paneSession'];
  linkSession: WorkspaceEngine['paneSession'];
  historyDispatch: React.Dispatch<WorkspaceEngineAction>;
} | null>(null);

export function useOptionalAggregateWorkspace() {
  return useContext(WorkspaceContext);
}

export function useAggregateWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('Missing workspace provider');
  return value;
}

function initialBrowserWorkspace() {
  const engine = initialWorkspaceEngine();
  return typeof Worker === 'undefined' ? engine : { ...engine, present: { ...engine.present, deferLargeEyes: true } };
}

export function AggregateWorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [engine, rawHistoryDispatch] = useReducer(workspaceEngineReducer, undefined, initialBrowserWorkspace);
  const paneViewStore = useOptionalPaneViewStore();
  const latestStateRef = useRef(engine.present);
  latestStateRef.current = engine.present;
  const historyDispatch = useCallback<React.Dispatch<WorkspaceEngineAction>>((action) => {
    if (
      paneViewStore
      && action.type === 'change'
      && action.command.slice === 'analysis'
      && action.command.action.type === 'CREATE_ANALYSIS_OUTPUT'
    ) {
      const targetId = action.command.action.payload.id;
      const instance = latestStateRef.current.analysis.analyses.find(item => item.id === targetId);
      if (instance && instance.params['range'] !== 'all') {
        const views = paneViewStore.getAll();
        for (const [paneId, view] of Object.entries(views)) {
          const prev = latestStateRef.current.lines.paneViews[paneId];
          const sameX = (prev?.x ?? null) === (view.x ?? null) || (!!prev?.x && !!view.x && prev.x[0] === view.x[0] && prev.x[1] === view.x[1]);
          const sameY = (prev?.y ?? null) === (view.y ?? null) || (!!prev?.y && !!view.y && prev.y[0] === view.y[0] && prev.y[1] === view.y[1]);
          if (!prev || !sameX || !sameY) {
            rawHistoryDispatch({ type: 'change', command: { slice: 'lines', action: { type: 'SET_PANE_VIEW', payload: { paneId, view } } } });
          }
        }
      }
    }
    rawHistoryDispatch(action);
  }, [paneViewStore]);
  const show = useOptionalToast()?.show;
  useEffect(() => {
    if ((!engine.historyNotice && !engine.toastMessage) || !show) return;
    // History notices (pruned) never raise a toast: the oldest step is dropped silently.
    if (!engine.toastMessage) {
      historyDispatch({ type: 'clear-notice' });
      return;
    }
    const entry = engine.history.past.at(-1);
    const session = engine.paneSessionUndo;
    const followUp = engine.toastFollowUp;
    show({
      message: engine.toastMessage,
      ...(session ? { undo: () => historyDispatch({ type: 'undo-pane-session-toast', session }) }
        : entry && !engine.toastWithoutUndo ? { undo: () => historyDispatch({ type: 'undo-toast', entry }) } : {}),
      ...(followUp ? { action: { label: followUp.label, once: true, run: () => historyDispatch({ type: 'change', command: followUp.command }) } } : {}),
    });
    historyDispatch({ type: 'clear-notice' });
  }, [engine.historyNotice, engine.toastMessage, engine.history, engine.paneSessionUndo, show]);
  const state = engine.present;
  const mode = engine.mode;
  const portableState = useMemo(() => mode ? fullWorkspaceState(state, mode.full, mode.application) : state, [state, mode]);
  const dispatch = useCallback<React.Dispatch<WorkspaceAction>>(command => historyDispatch({ type: 'change', command }), []);
  const paneLimit = usePaneLimitPreference();
  const { maxGrid } = paneLimit;
  const fileDispatch = useCallback<React.Dispatch<FileAction>>(action => dispatch({ slice: 'files', action, maxGrid }), [maxGrid]);
  const traceDispatch = useCallback<React.Dispatch<TraceAction>>(action => dispatch({ slice: 'traces', action }), []);
  const paneDispatch = useCallback<React.Dispatch<PaneAction>>(action => dispatch({ slice: 'panes', action, maxGrid }), [maxGrid]);
  const markerDispatch = useCallback<React.Dispatch<MarkerAction>>(action => dispatch({ slice: 'markers', action }), []);
  const lineDispatch = useCallback<React.Dispatch<RefLineAction>>(action => dispatch({ slice: 'lines', action }), []);
  const analysisDispatch = useCallback<React.Dispatch<AnalysisAction>>(action => dispatch({ slice: 'analysis', action, maxGrid }), [maxGrid]);
  const uiDispatch = useCallback<React.Dispatch<UiAction>>(action => dispatch({ slice: 'ui', action }), []);
  const view = useMemo(() => traceView(state.files, state.traces), [state.files, state.traces]);
  // A stable context value, so panes that read the limit do not re-render on every workspace change.
  const paneLimitValue = useMemo(() => paneLimit, [paneLimit.maxGrid, paneLimit.setMaxGrid]);
  return <WorkspaceContext.Provider value={{
    state,
    portableState,
    modeApplication: mode?.application,
    dispatch,
    history: engine.history,
    historyNotice: engine.historyNotice,
    layoutSession: engine.paneSession?.kind === 'layout' ? engine.paneSession : null,
    linkSession: engine.paneSession?.kind === 'link-x' ? engine.paneSession : null,
    historyDispatch,
  }}>
    <UiStoreAdapter state={state.ui} dispatch={uiDispatch}>
      <AnalysisDispatchContext.Provider value={analysisDispatch}>
        <AnalysisStateContext.Provider value={state.analysis}>
          <MarkerDispatchContext.Provider value={markerDispatch}>
            <MarkerStateContext.Provider value={state.markers}>
              <RefLineDispatchContext.Provider value={lineDispatch}>
                <RefLineStateContext.Provider value={state.lines}>
                  <RefLineCoreAdapter state={state.lines}>
                  <FileDispatchContext.Provider value={fileDispatch}>
                    <FileStateContext.Provider value={state.files}>
                      <TraceDispatchContext.Provider value={traceDispatch}>
                        <TraceStateContext.Provider value={view}>
                          <PaneLimitContext.Provider value={paneLimitValue}>
                            <PaneDispatchContext.Provider value={paneDispatch}>
                              <PaneStateContext.Provider value={state.panes}>
                                <LayoutModeProvider session={engine.paneSession}>{children}</LayoutModeProvider>
                              </PaneStateContext.Provider>
                            </PaneDispatchContext.Provider>
                          </PaneLimitContext.Provider>
                        </TraceStateContext.Provider>
                      </TraceDispatchContext.Provider>
                    </FileStateContext.Provider>
                  </FileDispatchContext.Provider>
                  </RefLineCoreAdapter>
                </RefLineStateContext.Provider>
              </RefLineDispatchContext.Provider>
            </MarkerStateContext.Provider>
          </MarkerDispatchContext.Provider>
        </AnalysisStateContext.Provider>
      </AnalysisDispatchContext.Provider>
    </UiStoreAdapter>
  </WorkspaceContext.Provider>;
}
