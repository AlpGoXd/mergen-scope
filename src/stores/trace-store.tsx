import { withTraceUnit } from '../domain/trace-units';
import type { UnitAxis } from '../domain/trace-units';
import React, { createContext, useContext, useReducer, useEffect, useMemo } from 'react';
import type { Trace } from '../types/trace';
import type { Dataset } from '../types/dataset';
import type { DisplayTrace } from '../types/display';
import type { InterpolationStrategy } from '../types/interpolation';
import type { EyeOutputInputs } from '../domain/analysis/instances';
import { reconcileDerivedTraceGraph, recomputeDerivedTraces } from '../domain/derived-state';
import { adaptDisplayTracesToLegacyTraces } from '../domain/display-trace-adapter';
import { useFileState } from './file-store';

export interface TraceState {
  derivedTraces: Trace[];
  vis: Record<string, boolean>;
  listOrder?: readonly string[];
  foldedTraceIds?: readonly string[];
  /** Runtime inputs of the delivered Eye outputs, retained with their traces in undo history. */
  eyeOutputInputs?: ReadonlyMap<string, EyeOutputInputs>;
}

export interface TraceContextValue extends TraceState {
  allTraces: Trace[];
  allKnownTraces: Trace[];
  allDatasets: Dataset[];
  allDisplayTraces: DisplayTrace[];
}

export type TraceAction =
  | { type: 'ADD_DERIVED'; payload: Trace }
  | { type: 'REMOVE_DERIVED'; payload: string }
  | { type: 'REMOVE_MULTIPLE_DERIVED'; payload: string[] }
  | { type: 'RECONCILE'; payload: Trace[] }
  | { type: 'RENAME_DERIVED'; payload: { traceId: string; label: string } }
  | { type: 'SET_DERIVED_UNIT'; payload: { traceId: string; axis: UnitAxis; unit: string } }
  | { type: 'SET_DERIVED_INTERPOLATION'; payload: { traceId: string; interpolation: InterpolationStrategy } }
  | { type: 'SET_VISIBILITY'; name: string; visible: boolean }
  | { type: 'SET_ALL_VISIBILITY'; visible: boolean }
  | { type: 'SET_LIST_ORDER'; payload: readonly string[] }
  | { type: 'TOGGLE_TRACE_OUTPUTS'; payload: string }
  | { type: 'SET_TRACE_OUTPUTS_FOLDED'; payload: { traceIds: readonly string[]; folded: boolean } }
  | { type: 'RESTORE'; payload: { derivedTraces: Trace[]; vis: Record<string, boolean> } };

export const defaultTraceState: TraceState = {
  derivedTraces: [],
  vis: {},
};

export const TraceStateContext = createContext<TraceContextValue | null>(null);
export const TraceDispatchContext = createContext<React.Dispatch<TraceAction> | null>(null);

export function traceReducer(state: TraceState, action: TraceAction): TraceState {
  switch (action.type) {
    case 'SET_LIST_ORDER':
      return { ...state, listOrder: action.payload };
    case 'TOGGLE_TRACE_OUTPUTS': {
      const ids = new Set(state.foldedTraceIds);
      if (!ids.delete(action.payload)) ids.add(action.payload);
      return { ...state, foldedTraceIds: [...ids] };
    }
    case 'SET_TRACE_OUTPUTS_FOLDED': {
      const { traceIds, folded } = action.payload;
      const ids = new Set(state.foldedTraceIds);
      for (const id of traceIds) {
        if (folded) ids.add(id); else ids.delete(id);
      }
      return ids.size === (state.foldedTraceIds?.length ?? 0) ? state : { ...state, foldedTraceIds: [...ids] };
    }
    case 'ADD_DERIVED': {
      return { ...state, derivedTraces: [...state.derivedTraces, action.payload] };
    }
    case 'REMOVE_DERIVED': {
      // Run reconcile immediately with the SAME raw traces (we'll just let the external effect do full reconcile if needed)?
      // Actually, removing a trace might cascade to other derived traces if they depend on it.
      // We need rawTraces to reconcile properly right here... But we don't have it in the reducer.
      // So we just remove the one, and let the effect that watches derivedTraces maybe trigger? 
      // No, we can pass rawTraces to REMOVE_DERIVED if needed, or handle cascade at action dispatch time.
      return { 
        ...state, 
        derivedTraces: state.derivedTraces.filter(t => t.id !== action.payload) 
      };
    }
    case 'REMOVE_MULTIPLE_DERIVED': {
      const ids = new Set(action.payload);
      return {
        ...state,
        derivedTraces: state.derivedTraces.filter(t => !ids.has(t.id))
      };
    }
    case 'RECONCILE': {
      const rawTraces = action.payload;
      const result = reconcileDerivedTraceGraph(rawTraces, state.derivedTraces, []);
      const derivedTraces = recomputeDerivedTraces(rawTraces, result.kept);
      if (result.removed.length === 0 && derivedTraces.every((trace, index) => trace === state.derivedTraces[index])) return state;
      return { ...state, derivedTraces };
    }
    case 'SET_DERIVED_UNIT': {
      const { traceId, axis, unit } = action.payload;
      return { ...state, derivedTraces: state.derivedTraces.map(trace => trace.id === traceId ? withTraceUnit(trace, axis, unit) : trace) };
    }
    case 'RENAME_DERIVED': {
      return { ...state, derivedTraces: state.derivedTraces.map(trace => trace.id === action.payload.traceId && trace.kind === 'derived' ? { ...trace, automaticDisplayName: trace.automaticDisplayName ?? trace.dn, dn: action.payload.label } : trace) };
    }
    case 'SET_DERIVED_INTERPOLATION': {
      const { traceId, interpolation } = action.payload;
      return {
        ...state,
        derivedTraces: state.derivedTraces.map((trace) =>
          trace.id === traceId ? { ...trace, interpolation } : trace,
        ),
      };
    }
    case 'SET_VISIBILITY': {
      return { 
        ...state, 
        vis: { ...state.vis, [action.name]: action.visible } 
      };
    }
    case 'SET_ALL_VISIBILITY': {
      const nextVis: Record<string, boolean> = {};
      // This is tricky without allTraces... but we can just use keys from current vis
      // or wait for the next reconcile/sync?
      // Actually, SET_ALL_VISIBILITY usually means "all current ones".
      Object.keys(state.vis).forEach(k => nextVis[k] = action.visible);
      return { ...state, vis: nextVis };
    }
    case 'RESTORE': {
      return { 
        ...state, 
        derivedTraces: action.payload.derivedTraces,
        vis: action.payload.vis || {}
      };
    }
    default:
      return state;
  }
}

export function TraceStoreProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(traceReducer, defaultTraceState);

  // Consume from FileStore
  const fileState = useFileState();

  const rawKnownTraces = useMemo(() => fileState.files.flatMap(file => file.datasets?.length && file.displayTraces ? adaptDisplayTracesToLegacyTraces(file.datasets, file.displayTraces, file) : file.traces), [fileState.files]);
  const hiddenIds = useMemo(() => new Set(fileState.files.flatMap(file => (file.displayTraces ?? []).filter(display => display.hidden).map(display => display.id))), [fileState.files]);
  const rawTraces = useMemo(() => rawKnownTraces.filter(trace => !hiddenIds.has(trace.id)), [rawKnownTraces, hiddenIds]);

  const allDatasets = useMemo(() => {
    return fileState.files.flatMap((file) => file.datasets ?? []);
  }, [fileState.files]);

  const allDisplayTraces = useMemo(() => {
    return fileState.files.flatMap((file) => file.displayTraces ?? []);
  }, [fileState.files]);

  // Reconcile derived traces whenever raw traces change
  useEffect(() => {
    dispatch({ type: 'RECONCILE', payload: rawKnownTraces });
  }, [rawKnownTraces]);

  useEffect(() => {
    rawTraces.forEach((trace) => {
      if (state.vis[trace.name] === undefined) {
        dispatch({ type: 'SET_VISIBILITY', name: trace.name, visible: true });
      }
    });
  }, [rawTraces, state.vis]);

  const contextValue = useMemo<TraceContextValue>(() => {
    return {
      ...state,
      allTraces: [...rawTraces, ...state.derivedTraces],
      allKnownTraces: [...rawKnownTraces, ...state.derivedTraces],
      allDatasets,
      allDisplayTraces,
    };
  }, [state, rawTraces, rawKnownTraces, allDatasets, allDisplayTraces]);

  return (
    <TraceDispatchContext.Provider value={dispatch}>
      <TraceStateContext.Provider value={contextValue}>
        {children}
      </TraceStateContext.Provider>
    </TraceDispatchContext.Provider>
  );
}

export function useTraceState(): TraceContextValue {
  const context = useContext(TraceStateContext);
  if (!context) {
    throw new Error('useTraceState must be used within a TraceStoreProvider');
  }
  return context;
}

export function useTraceDispatch(): React.Dispatch<TraceAction> {
  const context = useContext(TraceDispatchContext);
  if (!context) {
    throw new Error('useTraceDispatch must be used within a TraceStoreProvider');
  }
  return context;
}
