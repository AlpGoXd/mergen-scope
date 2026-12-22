import React, { createContext, useContext, useReducer } from 'react';
import type { DataPoint } from '../types/trace';
import type { IP3Result } from '../domain/analysis/ip3';
import type { PeakTableRow, RangeStats } from '../domain/analysis/range-stats';
import type { BandwidthResult } from '../domain/analysis/bandwidth';
import type { RippleResult } from '../domain/analysis/ripple';
import type { AnalysisOpenState } from '../types/analysis';
import { setAnalysisOpenState, clearAllAnalysisOpenState, getDefaultAnalysisOpenState } from '../domain/analysis/registry';
import { createInstance, moveInstance, setCollapsed, updateParams } from '../domain/analysis/instances';
import { readEyeMaskCopy } from '../domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../domain/analysis/eye/mask-templates';
import { isSameSavedMask } from '../domain/analysis/eye/saved-masks';
import type { AnalysisInstance, EyeResultGroupId } from '../types/analysis-instance';
import type { ParameterValue } from '../types/registry-contract';
import { MAX_PLUGIN_CARDS } from '../domain/analysis/plugin-workspace';
import type { PluginAnalysisStatus } from '../domain/analysis/plugin-compute';
import type { NormalizedAnalysisResult } from '../domain/plugin-results';

export interface AnalysisState {
  highlightedPeak: { analysisId: string; n: number } | null;
  analyses: AnalysisInstance[];
  pluginRuns?: Readonly<Record<string, PluginAnalysisStatus & { retry?: number }>>;
  nextAnalysisSerial: number;
  analysisOpenState: AnalysisOpenState;
  noiseResults: Record<string, DataPoint[]>;
  ip3Results: Record<string, IP3Result | null>;
  peakResults: Record<string, PeakTableRow[]>;
  bandwidthResults: Record<string, BandwidthResult | null>;
  rippleResults: Record<string, RippleResult | null>;
  rangeStatsResults: Record<string, RangeStats | null>;
}

export type AnalysisAction =
  | { type: 'SET_HIGHLIGHTED_PEAK'; payload: AnalysisState['highlightedPeak'] }
  | { type: 'ADD_ANALYSIS'; payload: { toolId: string; source: AnalysisInstance['source']; params?: Record<string, ParameterValue>; outputKey?: string } }
  | { type: 'ADD_PLUGIN_ANALYSIS'; payload: { toolId: string; source: AnalysisInstance['source']; plugin: NonNullable<AnalysisInstance['plugin']>; params: AnalysisInstance['params'] } }
  | { type: 'SET_PLUGIN_ANALYSIS_RUN'; payload: { id: string; status: PluginAnalysisStatus; result?: NormalizedAnalysisResult } }
  | { type: 'RETRY_PLUGIN_ANALYSIS'; payload: { id: string } }
  | { type: 'RENAME_PLUGIN_ANALYSIS'; payload: { id: string; name: string } }
  | { type: 'ADD_PLUGIN_ANALYSIS_TRACES'; payload: { id: string } }
  | { type: 'REMOVE_ANALYSIS'; payload: { id: string } }
  | { type: 'SHOW_EYE_PANE'; payload: { id: string; paneId?: string } }
  | { type: 'EQUALIZER_ADD_EYE'; payload: { id: string } }
  | { type: 'EQUALIZER_COMPARE_EYES'; payload: { id: string } }
  | { type: 'SET_ANALYSIS_PARAMS'; payload: { id: string; params: Record<string, ParameterValue> } }
  | { type: 'RENAME_EYE_MASK_COPIES'; payload: {
    mask: SavedEyeMask;
    names: ReadonlyMap<string, { previous: string; next: string }>;
  } }
  | { type: 'SET_ANALYSIS_SOURCE'; payload: { id: string; source: AnalysisInstance['source'] } }
  | { type: 'SET_ANALYSIS_COLLAPSED'; payload: { id: string; collapsed: boolean } }
  | { type: 'SET_EYE_CARD_NAME'; payload: { id: string; name: string } }
  | { type: 'SET_CLOSED_EYE_GROUPS'; payload: { id: string; groups: readonly EyeResultGroupId[] } }
  | { type: 'SET_ANALYSIS_OVERLAY'; payload: { id: string; overlay: boolean } }
  | { type: 'MOVE_ANALYSIS'; payload: { id: string; index: number } }
  | { type: 'CREATE_ANALYSIS_OUTPUT'; payload: { id: string; key?: string } }
  | { type: 'FREEZE_ANALYSIS_COPY'; payload: { id: string; key?: string } }
  | { type: 'TOGGLE_PANEL'; payload: { id: string; forceValue?: boolean } }
  | { type: 'CLEAR_ALL_PANELS' }
  | { type: 'SET_NOISE_RESULT'; payload: { id: string; result: DataPoint[] | null } }
  | { type: 'SET_IP3_RESULT'; payload: { id: string; result: IP3Result | null } }
  | { type: 'SET_PEAKS_RESULT'; payload: { id: string; result: PeakTableRow[] | null } }
  | { type: 'SET_BANDWIDTH_RESULT'; payload: { id: string; result: BandwidthResult | null } }
  | { type: 'SET_RIPPLE_RESULT'; payload: { id: string; result: RippleResult | null } }
  | { type: 'SET_RANGE_STATS_RESULT'; payload: { id: string; result: RangeStats | null } }
  | { type: 'RESTORE'; payload: Partial<AnalysisState> };

export const defaultAnalysisState: AnalysisState = {
  highlightedPeak: null,
  analyses: [],
  nextAnalysisSerial: 1,
  analysisOpenState: getDefaultAnalysisOpenState(),
  noiseResults: {},
  ip3Results: {},
  peakResults: {},
  bandwidthResults: {},
  rippleResults: {},
  rangeStatsResults: {},
};

export const AnalysisStateContext = createContext<AnalysisState | null>(null);
export const AnalysisDispatchContext = createContext<React.Dispatch<AnalysisAction> | null>(null);

/** Keep the high-water mark through restoration, including IDs from loaded data. */
export function analysisSerialAfter(analyses: readonly AnalysisInstance[], minimum: number): number {
  return analyses.reduce((next, instance) => {
    const match = /^analysis-(\d+)$/.exec(instance.id);
    const serial = match?.[1] ? Number(match[1]) : 0;
    return Number.isSafeInteger(serial) ? Math.max(next, serial + 1) : next;
  }, Math.max(1, minimum));
}

export function analysisReducer(state: AnalysisState, action: AnalysisAction): AnalysisState {
  switch (action.type) {
    case 'SET_HIGHLIGHTED_PEAK': {
      const next = action.payload;
      if (next && !state.analyses.some(instance => instance.id === next.analysisId && instance.toolId === 'peak-table')) return state;
      if (state.highlightedPeak?.analysisId === next?.analysisId && state.highlightedPeak?.n === next?.n) return state;
      return { ...state, highlightedPeak: next };
    }
    case 'ADD_ANALYSIS': {
      const serial = analysisSerialAfter(state.analyses, state.nextAnalysisSerial);
      const instance = createInstance(`analysis-${serial}`, action.payload.toolId, action.payload.source, action.payload.params);
      return instance ? { ...state, analyses: [...state.analyses, instance], nextAnalysisSerial: serial + 1 } : state;
    }
    case 'ADD_PLUGIN_ANALYSIS': {
      if (state.analyses.filter(card => card.plugin).length >= MAX_PLUGIN_CARDS) return state;
      const serial = analysisSerialAfter(state.analyses, state.nextAnalysisSerial);
      const card: AnalysisInstance = { ...action.payload, id: `analysis-${serial}`, collapsed: false, outputTraceId: null };
      return { ...state, analyses: [...state.analyses, card], nextAnalysisSerial: serial + 1 };
    }
    case 'SET_PLUGIN_ANALYSIS_RUN':
    case 'RETRY_PLUGIN_ANALYSIS': {
      const { id } = action.payload;
      const index = state.analyses.findIndex(card => card.id === id && card.plugin);
      const card = state.analyses[index];
      if (!card?.plugin) return state;
      const previous = state.pluginRuns?.[id];
      const retry = previous?.retry ?? 0;
      if (action.type === 'RETRY_PLUGIN_ANALYSIS') return {
        ...state, pluginRuns: { ...state.pluginRuns, [id]: { ...previous, retry: retry + 1 } },
      };
      const { status, result } = action.payload;
      if (!result && previous?.busy === status.busy && previous?.reason === status.reason && previous?.progress === status.progress) return state;
      const analyses = result ? [...state.analyses] : state.analyses;
      if (result) analyses[index] = { ...card, plugin: { ...card.plugin, result } };
      return { ...state, analyses, pluginRuns: { ...state.pluginRuns, [id]: { ...status, retry } } };
    }
    case 'RENAME_PLUGIN_ANALYSIS': {
      const name = action.payload.name.trim().slice(0, 120) || undefined;
      const analyses = state.analyses.map(card =>
        card.id === action.payload.id && card.plugin && card.name !== name ? { ...card, name } : card);
      return analyses.every((card, index) => card === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'REMOVE_ANALYSIS': {
      const analyses = state.analyses.filter(instance => instance.id !== action.payload.id);
      if (analyses.length === state.analyses.length) return state;
      const pluginRuns = state.pluginRuns && { ...state.pluginRuns };
      if (pluginRuns) delete pluginRuns[action.payload.id];
      return { ...state, analyses, ...(pluginRuns ? { pluginRuns } : {}), highlightedPeak: state.highlightedPeak?.analysisId === action.payload.id ? null : state.highlightedPeak };
    }
    case 'SET_ANALYSIS_PARAMS': {
      const analyses = state.analyses.map(instance => {
        if (instance.id !== action.payload.id) return instance;
        if (!instance.plugin) return updateParams(instance, action.payload.params);
        const { params } = action.payload;
        return Object.keys(params).length === Object.keys(instance.params).length
          && Object.entries(params).every(([id, value]) => Object.hasOwn(instance.params, id) && instance.params[id] === value)
          ? instance : { ...instance, params: { ...params } };
      });
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'RENAME_EYE_MASK_COPIES': {
      const { mask, names } = action.payload;
      const analyses = state.analyses.map(instance => {
        const name = names.get(instance.id);
        if (!name || instance.toolId !== 'eye-diagram') return instance;
        const copy = readEyeMaskCopy(instance.params['mask'], instance.params['userMask']);
        if (!copy || copy.name !== name.previous || !isSameSavedMask(copy, mask)) return instance;
        return updateParams(instance, { userMask: JSON.stringify({ ...copy, name: name.next }) });
      });
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'SET_ANALYSIS_SOURCE': {
      const { source } = action.payload;
      const analyses = state.analyses.map(instance => {
        if (instance.id !== action.payload.id) return instance;
        // A plugin result describes the traces it was calculated from.
        const sameTraces = instance.source.traceId === source.traceId && instance.source.secondTraceId === source.secondTraceId;
        const plugin = instance.plugin && !sameTraces ? { ...instance.plugin, result: undefined } : instance.plugin;
        return { ...instance, source: { ...source }, ...(plugin ? { plugin } : {}) };
      });
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'SET_ANALYSIS_COLLAPSED': {
      const analyses = state.analyses.map(instance => instance.id === action.payload.id ? setCollapsed(instance, action.payload.collapsed) : instance);
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'SET_CLOSED_EYE_GROUPS': {
      const { id, groups } = action.payload;
      const analyses = state.analyses.map(instance => {
        if (instance.id !== id || instance.toolId !== 'eye-diagram') return instance;
        const current = instance.closedEyeGroups;
        return current && current.length === groups.length && groups.every(group => current.includes(group))
          ? instance : { ...instance, closedEyeGroups: [...groups] };
      });
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'SET_EYE_CARD_NAME': {
      const name = action.payload.name.trim() || undefined;
      const index = state.analyses.findIndex(item => item.id === action.payload.id && item.toolId === 'eye-diagram');
      const instance = state.analyses[index];
      if (!instance || instance.name === name) return state;
      const analyses = [...state.analyses];
      analyses[index] = { ...instance, name };
      return { ...state, analyses };
    }
    case 'SET_ANALYSIS_OVERLAY': {
      const analyses = state.analyses.map(instance => instance.id === action.payload.id && (instance.overlay !== false) !== action.payload.overlay ? { ...instance, overlay: action.payload.overlay } : instance);
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'MOVE_ANALYSIS': {
      const analyses = moveInstance(state.analyses, action.payload.id, action.payload.index);
      return analyses.every((item, index) => item === state.analyses[index]) ? state : { ...state, analyses };
    }
    case 'SHOW_EYE_PANE':
    case 'EQUALIZER_ADD_EYE':
    case 'EQUALIZER_COMPARE_EYES':
    case 'CREATE_ANALYSIS_OUTPUT':
    case 'FREEZE_ANALYSIS_COPY': return state; // Aggregate workspace owns trace and pane changes.
    case 'TOGGLE_PANEL': {
      const nextOpenState = setAnalysisOpenState(
        state.analysisOpenState, 
        action.payload.id, 
        action.payload.forceValue
      );
      return { ...state, analysisOpenState: nextOpenState };
    }
    case 'CLEAR_ALL_PANELS': {
      return { ...state, analysisOpenState: clearAllAnalysisOpenState(state.analysisOpenState) };
    }
    case 'SET_NOISE_RESULT': {
      const { id, result } = action.payload;
      const nextNoise = { ...state.noiseResults };
      if (result === null) delete nextNoise[id];
      else nextNoise[id] = result;
      return { ...state, noiseResults: nextNoise };
    }
    case 'SET_IP3_RESULT': {
      const { id, result } = action.payload;
      const nextIp3 = { ...state.ip3Results };
      if (result === null) delete nextIp3[id];
      else nextIp3[id] = result;
      return { ...state, ip3Results: nextIp3 };
    }
    case 'SET_PEAKS_RESULT': {
      const { id, result } = action.payload;
      const nextPeaks = { ...state.peakResults };
      if (result === null) delete nextPeaks[id];
      else nextPeaks[id] = result;
      return { ...state, peakResults: nextPeaks };
    }
    case 'SET_BANDWIDTH_RESULT': {
      const { id, result } = action.payload;
      const nextBW = { ...state.bandwidthResults };
      if (result === null) delete nextBW[id];
      else nextBW[id] = result;
      return { ...state, bandwidthResults: nextBW };
    }
    case 'SET_RIPPLE_RESULT': {
      const { id, result } = action.payload;
      const nextRipple = { ...state.rippleResults };
      if (result === null) delete nextRipple[id];
      else nextRipple[id] = result;
      return { ...state, rippleResults: nextRipple };
    }
    case 'SET_RANGE_STATS_RESULT': {
      const { id, result } = action.payload;
      const nextStats = { ...state.rangeStatsResults };
      if (result === null) delete nextStats[id];
      else nextStats[id] = result;
      return { ...state, rangeStatsResults: nextStats };
    }
    case 'RESTORE': {
      const analyses = action.payload.analyses ?? state.analyses;
      return {
        ...defaultAnalysisState,
        ...action.payload,
        highlightedPeak: state.highlightedPeak && analyses.some(instance => instance.id === state.highlightedPeak?.analysisId) ? state.highlightedPeak : null,
        analysisOpenState: action.payload.analysisOpenState ?? defaultAnalysisState.analysisOpenState,
        analyses,
        nextAnalysisSerial: action.payload.analyses === undefined ? state.nextAnalysisSerial : analysisSerialAfter(analyses, Math.max(state.nextAnalysisSerial, action.payload.nextAnalysisSerial ?? 1)),
      };
    }
    default:
      return state;
  }
}

export function AnalysisStoreProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(analysisReducer, defaultAnalysisState);

  return (
    <AnalysisDispatchContext.Provider value={dispatch}>
      <AnalysisStateContext.Provider value={state}>
        {children}
      </AnalysisStateContext.Provider>
    </AnalysisDispatchContext.Provider>
  );
}

export function useAnalysisState(): AnalysisState {
  const context = useContext(AnalysisStateContext);
  if (!context) {
    throw new Error('useAnalysisState must be used within an AnalysisStoreProvider');
  }
  return context;
}

export function useAnalysisDispatch(): React.Dispatch<AnalysisAction> {
  const context = useContext(AnalysisDispatchContext);
  if (!context) {
    throw new Error('useAnalysisDispatch must be used within an AnalysisStoreProvider');
  }
  return context;
}
