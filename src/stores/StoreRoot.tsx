import React, { useEffect, useRef } from 'react';
import { ToastProvider } from './toast-store';
import { AggregateWorkspaceProvider } from './aggregate-workspace-store';
import { SharedHoverProvider } from './shared-hover-store';
import { ShortcutProvider } from './shortcut-store';
import { PointerReadoutProvider } from './pointer-readout-store';
import { DialogProvider } from './dialog-store';
import { AnalysisCacheProvider } from './analysis-cache-store';
import { PaneViewProvider, useOptionalPaneViewStore } from './pane-view-store';
import { useAnalysisState } from './analysis-store';
import { useRefLineDispatch, useRefLineState } from './ref-line-store';
import { outputsFollowView } from '../domain/analysis/instances';

function PaneViewOutputSync() {
  const { analyses } = useAnalysisState();
  const { paneViews: reducerPaneViews } = useRefLineState();
  const refLineDispatch = useRefLineDispatch();
  const store = useOptionalPaneViewStore();
  const active = outputsFollowView(analyses);
  const reducerViewsRef = useRef(reducerPaneViews);
  reducerViewsRef.current = reducerPaneViews;

  useEffect(() => {
    if (!active || !store) return;
    const sync = () => {
      const live = store.getAll();
      const current = reducerViewsRef.current;
      for (const [paneId, view] of Object.entries(live)) {
        const prev = current[paneId];
        const sameX = (prev?.x ?? null) === (view.x ?? null) || (!!prev?.x && !!view.x && prev.x[0] === view.x[0] && prev.x[1] === view.x[1]);
        const sameY = (prev?.y ?? null) === (view.y ?? null) || (!!prev?.y && !!view.y && prev.y[0] === view.y[0] && prev.y[1] === view.y[1]);
        if (!prev || !sameX || !sameY) {
          refLineDispatch({ type: 'SET_PANE_VIEW', payload: { paneId, view } });
        }
      }
    };
    sync();
    return store.subscribe(sync);
  }, [active, store, refLineDispatch]);

  return null;
}

export function StoreRoot({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <DialogProvider>
        <ShortcutProvider>
          <SharedHoverProvider>
            <PointerReadoutProvider>
              <PaneViewProvider>
                <AggregateWorkspaceProvider>
                  <AnalysisCacheProvider>
                    <PaneViewOutputSync />
                    {children}
                  </AnalysisCacheProvider>
                </AggregateWorkspaceProvider>
              </PaneViewProvider>
            </PointerReadoutProvider>
          </SharedHoverProvider>
        </ShortcutProvider>
      </DialogProvider>
    </ToastProvider>
  );
}
