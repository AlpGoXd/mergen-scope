import React, { useEffect, useRef } from 'react';
import { ToastProvider } from './toast-store';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from './aggregate-workspace-store';
import { SharedHoverProvider } from './shared-hover-store';
import { ShortcutProvider } from './shortcut-store';
import { PointerReadoutProvider } from './pointer-readout-store';
import { DialogProvider } from './dialog-store';
import { PluginProvider } from './plugin-store';
import { PluginParseProvider } from './plugin-parse-store';
import { DeviceProvider } from './device-store';
import { AnalysisCacheProvider } from './analysis-cache-store';
import { SpectreImportProvider } from './spectre-import-store';
import { PaneViewProvider, useOptionalPaneViewStore } from './pane-view-store';
import { useAnalysisState } from './analysis-store';
import { useRefLineDispatch, useRefLineState } from './ref-line-store';
import { outputsFollowView } from '../domain/analysis/instances';
import { shouldDeferEye } from '../domain/analysis/tools/eye-diagram';
import { sourceVisibleRange } from '../domain/analysis/tools/shared';
import { useAnalysisContext } from '../hooks/use-analysis-context';
import { eyeResultOf, useCachedAnalysisResult } from '../hooks/use-analysis-cache';
import type { AnalysisInstance } from '../types/analysis-instance';
import type { PluginSource } from '../types/plugin';
import type { BundledMode } from '../plugins/bundled-plugins';
import { usePluginAnalysisCompute } from '../hooks/use-plugin-analysis-compute';
import { WorkGuardRecorder } from './work-guard-store';
import { PluginParseToast } from '../components/shared/PluginParseToast';

function EyeOutputSync({ instance }: { instance: AnalysisInstance }) {
  const { state, dispatch } = useAggregateWorkspace();
  const { inputs, traceById } = useAnalysisContext();
  const source = traceById.get(instance.source.traceId ?? '');
  const enabled = shouldDeferEye(source, inputs, instance.params['range']);
  const { result, stale } = useCachedAnalysisResult(instance, inputs, traceById, enabled);
  const range = source && instance.params['range'] === 'visible' ? sourceVisibleRange(inputs, source) : null;
  const left = range?.left;
  const right = range?.right;
  useEffect(() => {
    if (!enabled || !source || stale || eyeResultOf(result)?.messages.some(message => message.code === 'building')) return;
    dispatch({ slice: 'eye-output-result', instance, source,
      range: left !== undefined && right !== undefined ? { left, right } : null, result });
  }, [enabled, source, instance, result, stale, left, right, state.lines.paneViews, state.traces.derivedTraces, dispatch]);
  return null;
}

function EyeOutputs() {
  const { state } = useAggregateWorkspace();
  if (!state.deferLargeEyes) return null;
  return state.analysis.analyses.filter(instance => instance.toolId === 'eye-diagram'
    && Object.keys(instance.outputTraceIds ?? {}).length > 0)
    .map(instance => <EyeOutputSync key={instance.id} instance={instance} />);
}

function PluginAnalysisOutputs() {
  usePluginAnalysisCompute();
  return null;
}

function PluginAnalysisOutputSync() {
  const { analyses } = useAnalysisState();
  return analyses.some(card => card.plugin) ? <PluginAnalysisOutputs /> : null;
}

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

export function StoreRoot({ children, bundled, bundledMode }: {
  children: React.ReactNode; bundled?: readonly PluginSource[]; bundledMode?: BundledMode;
}) {
  return (
    <ToastProvider>
      <DialogProvider>
        <ShortcutProvider>
          <SharedHoverProvider>
            <PointerReadoutProvider>
              <PaneViewProvider>
                <AggregateWorkspaceProvider>
                  <WorkGuardRecorder />
                  <SpectreImportProvider>
                    <PluginProvider bundled={bundled} bundledMode={bundledMode}>
                      <PluginParseProvider>
                        <DeviceProvider>
                          <AnalysisCacheProvider>
                            <PaneViewOutputSync />
                            <EyeOutputs />
                            <PluginAnalysisOutputSync />
                            <PluginParseToast />
                            {children}
                          </AnalysisCacheProvider>
                        </DeviceProvider>
                      </PluginParseProvider>
                    </PluginProvider>
                  </SpectreImportProvider>
                </AggregateWorkspaceProvider>
              </PaneViewProvider>
            </PointerReadoutProvider>
          </SharedHoverProvider>
        </ShortcutProvider>
      </DialogProvider>
    </ToastProvider>
  );
}
