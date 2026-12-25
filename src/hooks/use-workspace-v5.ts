import { useCallback } from 'react';
import { useAggregateWorkspace, snapshotFromWorkspace } from '../stores/aggregate-workspace-store';
import { useOptionalToast } from '../stores/toast-store';
import { useFileImport } from './use-file-import';
import { syncParserFileCounter } from '../domain/parsers/rs-dat';
import { syncTraceIdCounter } from '../domain/trace-model';
import type { WorkspaceSnapshotV5 } from '../types/workspace-v5';

/** Why a save failed, in plain words. A RangeError is the engine refusing a string or buffer that long. */
function saveFailureReason(error: unknown): string {
  if (error instanceof RangeError) return 'it holds too much data for one file. Remove some files or traces, then save again.';
  return error instanceof Error ? error.message : String(error);
}

/** Portable workspace operations backed by the aggregate transaction reducer. */
export function useWorkspaceV5() {
  const {state,dispatch} = useAggregateWorkspace(); const importFiles = useFileImport();
  const showToast = useOptionalToast()?.show;
  const getSnapshot = useCallback(() => snapshotFromWorkspace(state),[state]);
  const restore = useCallback((snapshot: WorkspaceSnapshotV5, legacy = false) => {
    const traces = [...snapshot.files.flatMap(file => file.traces),...snapshot.derivedTraces];
    syncTraceIdCounter(traces);
    syncParserFileCounter(traces.reduce((max,trace) => {const suffix=Number(/_(\d+)$/.exec(trace.name)?.[1]);return Number.isFinite(suffix) ? Math.max(max,suffix) : max},0));
    dispatch({slice:'load',snapshot,legacy});
  },[dispatch]);
  const downloadWorkspace = useCallback((name?: string) => {
    let url: string;
    try {
      const snapshot=getSnapshot(); if (!snapshot) throw new Error('the current state could not be turned into a workspace file.');
      const json=JSON.stringify({kind:'mergen-scope-workspace',version:5,app:'mergen-scope',exportedAt:new Date().toISOString(),snapshot});
      url=URL.createObjectURL(new Blob([json],{type:'application/json'}));
    } catch (error) {
      // An error toast stays until dismissed.
      showToast?.({ kind: 'error', message: `Workspace NOT saved: ${saveFailureReason(error)}` });
      return;
    }
    const anchor=document.createElement('a'); anchor.href=url; anchor.download=`${name || 'mergen-workspace'}.json`; anchor.click(); URL.revokeObjectURL(url);
  },[getSnapshot,showToast]);
  const loadFromFile = useCallback((file: File) => importFiles([file], undefined, true), [importFiles]);
  return {getSnapshot,restore,downloadWorkspace,loadFromFile};
}
