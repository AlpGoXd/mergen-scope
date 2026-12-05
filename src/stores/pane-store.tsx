import React, { createContext, useContext, useCallback, useState } from 'react';
import type { Pane, PaneRenderMode, PaneSettings, YDomain } from '../types/pane';
import type { Trace } from '../types/trace';
import type { DisplayTrace } from '../types/display';
import type { ZoomWindow } from '../types/marker';
import { buildPanes } from '../domain/pane-math';
import { canPlaceMembership, normalizeMemberships, planPaneTypeChange } from '../domain/pane-placement';
import type { PlacementTrace } from '../domain/pane-placement';
import { linkedPeers, linkXPanes, setXLinkGroup, unlinkXPaneList } from '../domain/x-link';
import type { PaneXUnits } from '../domain/x-link';
import type { MaxGrid } from '../domain/pane-grid';

export interface PaneState {
  panes: Pane[];
  tracePaneMap: Record<string, string[]>;
  issuedPaneIds: string[];
  paneActiveTraceMap: Record<string, string | null>;
  activePaneId: string | null;
  // Zoom/Scaling state. Panes in one X link group (Pane.xLinkGroup) always hold the same X zoom.
  paneXZooms: Record<string, ZoomWindow>;
  paneYZooms: Record<string, YDomain>;
}

export type PaneAction =
  | { type: 'CREATE_PANE_WITH_TRACE'; payload: { trace: Trace; allTraces: Trace[]; displayTraces?: readonly DisplayTrace[] } }
  | { type: 'ADD_MEMBERSHIP'; payload: { trace: Trace; targetPaneId: string; allTraces: Trace[]; displayTraces?: readonly DisplayTrace[]; drop?: boolean } }
  | { type: 'MOVE_MEMBERSHIP'; payload: { trace: Trace; fromPaneId: string; targetPaneId: string; allTraces: Trace[]; displayTraces?: readonly DisplayTrace[]; drop?: boolean } }
  | { type: 'REMOVE_MEMBERSHIP'; payload: { traceName: string; paneId: string } }
  | { type: 'ASSIGN_TRACE_TO_PANE'; payload: { trace: Trace; targetPaneId: string; allTraces: Trace[]; displayTraces?: readonly DisplayTrace[] } }
  | { type: 'SET_ACTIVE_PANE'; payload: string | null }
  | { type: 'SET_PANE_ACTIVE_TRACE'; payload: { paneId: string; traceName: string | null } }
  | { type: 'SET_RENDER_MODE'; payload: { paneId: string; mode: PaneRenderMode; traces?: PlacementTrace[]; confirmed?: boolean; expectedRevision?: number } }
  | { type: 'SHOW_RESULTS_IN_PANE'; payload: { paneId: string; instanceId: string } }
  | { type: 'SHOW_RESULTS_IN_NEW_PANE'; payload: { instanceId: string } }
  | { type: 'LINK_X_PANES'; payload: { paneId: string; otherId: string; units: PaneXUnits } }
  | { type: 'UNLINK_X_PANE'; payload: { paneId: string } }
  | { type: 'SET_X_LINK_GROUP'; payload: { paneIds: readonly string[]; units: PaneXUnits; group?: string } }
  | { type: 'UNLINK_X_PANES'; payload: { paneIds: readonly string[] } }
  | { type: 'SET_PANE_ZOOM'; payload: { paneId: string; zoom: ZoomWindow | null | ((prev: ZoomWindow | null) => ZoomWindow | null) } }
  | { type: 'SET_PANE_Y_ZOOM'; payload: { paneId: string; zoom: YDomain | null } }
  | { type: 'CLEAR_ALL_ZOOMS' }
  | { type: 'SET_PANE_SETTINGS'; payload: { paneId: string; patch: Partial<PaneSettings> } }
  | { type: 'RECONCILE'; payload: Trace[] }
  | { type: 'RESTORE'; payload: PaneState };

export const defaultPaneState: PaneState = {
  panes: buildPanes(1),
  tracePaneMap: {},
  issuedPaneIds: ['pane-1'],
  paneActiveTraceMap: { 'pane-1': null },
  activePaneId: 'pane-1',
  paneXZooms: {},
  paneYZooms: {},
};

interface PaneLimit {
  maxGrid: MaxGrid;
  setMaxGrid: (maxGrid: MaxGrid) => void;
}

const gridKey = 'mergen-experimental-grid-max';
const legacyKey = 'mergen-experimental-eight-panes';

export function readMaxGrid(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): MaxGrid {
  const saved = storage.getItem(gridKey);
  const legacy = storage.getItem(legacyKey);
  const maxGrid = saved === '6' ? 6 : saved === '8' || legacy === 'true' ? 8 : 4;
  if (legacy !== null) {
    if (legacy === 'true' && saved !== '6' && saved !== '8') storage.setItem(gridKey, '8');
    storage.removeItem(legacyKey);
  }
  return maxGrid;
}

export function usePaneLimitPreference(): PaneLimit {
  const [maxGrid, updateMax] = useState<MaxGrid>(() => {
    try { return readMaxGrid(localStorage); } catch { return 4; }
  });
  const setMaxGrid = useCallback((value: MaxGrid) => {
    updateMax(value);
    try {
      localStorage.removeItem(legacyKey);
      if (value === 4) localStorage.removeItem(gridKey);
      else localStorage.setItem(gridKey, String(value));
    } catch { /* Preference storage may be unavailable. */ }
  }, []);
  return { maxGrid, setMaxGrid };
}

export const PaneLimitContext = createContext<PaneLimit | null>(null);
export const PaneStateContext = createContext<PaneState | null>(null);
export const PaneDispatchContext = createContext<React.Dispatch<PaneAction> | null>(null);

export function paneReducer(state: PaneState, action: PaneAction): PaneState {
  switch (action.type) {
    case 'ASSIGN_TRACE_TO_PANE':
    case 'ADD_MEMBERSHIP':
    case 'MOVE_MEMBERSHIP': {
      const { trace, targetPaneId, allTraces, displayTraces = [] } = action.payload;
      const entry = (t: Trace): PlacementTrace => ({trace:t,paneIds:state.tracePaneMap[t.name] ?? [],displayTrace:displayTraces.find(display=>display.id===t.id || t.parameters?.['displayTraceId']===display.id)});
      const entries = allTraces.map(entry); const current=state.tracePaneMap[trace.name] ?? [];
      if ((action.type === 'ADD_MEMBERSHIP' || action.type === 'MOVE_MEMBERSHIP') && action.payload.drop && current.includes(targetPaneId)) return state;
      if (action.type === 'MOVE_MEMBERSHIP' && !current.includes(action.payload.fromPaneId)) return state;
      const validation = canPlaceMembership(entry(trace),targetPaneId,state.panes,entries); if (!validation.allowed) return state;
      const remaining=action.type === 'MOVE_MEMBERSHIP' ? current.filter(id=>id!==action.payload.fromPaneId) : current;
      const ids=[...new Set([...remaining,targetPaneId])]; const memberships={...state.tracePaneMap,[trace.name]:ids};
      const active=Object.fromEntries(state.panes.map(pane=>{const prior=state.paneActiveTraceMap[pane.id];const names=allTraces.filter(t=>memberships[t.name]?.includes(pane.id)).map(t=>t.name);return [pane.id,prior && names.includes(prior) ? prior : names[0] ?? null]}));
      return {...state,panes:state.panes.map(p => p.id === targetPaneId ? { ...p, typed: true } : p),tracePaneMap:memberships,paneActiveTraceMap:active};
    }
    case 'REMOVE_MEMBERSHIP': {
      const {traceName,paneId}=action.payload; const current=state.tracePaneMap[traceName] ?? [];const memberships={...state.tracePaneMap,[traceName]:current.filter(id=>id!==paneId)};
      const active={...state.paneActiveTraceMap}; if(active[paneId]===traceName) active[paneId]=Object.keys(memberships).find(name=>memberships[name]?.includes(paneId)) ?? null;
      return {...state,tracePaneMap:memberships,paneActiveTraceMap:active};
    }
    case 'SET_ACTIVE_PANE': {
      return { ...state, activePaneId: action.payload };
    }
    case 'SET_PANE_ACTIVE_TRACE': {
      const { paneId, traceName } = action.payload;
      return {
        ...state,
        paneActiveTraceMap: { ...state.paneActiveTraceMap, [paneId]: traceName }
      };
    }
    case 'SET_RENDER_MODE': {
      const { paneId, mode } = action.payload;
      const target = state.panes.find(pane => pane.id === paneId); if (!target || (target.renderMode === mode && target.typed)) return state;
      if (!action.payload.traces && Object.values(state.tracePaneMap).some(ids => ids.includes(paneId))) return state;
      const plan = planPaneTypeChange(state.panes, action.payload.traces ?? [], paneId, mode);
      if (!plan.ok || (plan.plan.requiresConfirmation && !action.payload.confirmed)) return state;
      const nextPanes = state.panes.map(p => p.id === paneId
        ? { ...p, renderMode: mode, typed: true, ...(mode === 'results' ? {} : { resultsSource: null }) }
        : p);
      const memberships = Object.fromEntries(Object.entries({...state.tracePaneMap,...plan.plan.memberships}).map(([name,ids]) => [name,[...ids]]));
      const paneActiveTraceMap = Object.fromEntries(nextPanes.map(pane => {
        const old = state.paneActiveTraceMap[pane.id];
        const names = (action.payload.traces ?? []).filter(entry => memberships[entry.trace.name]?.includes(pane.id)).map(entry => entry.trace.name);
        return [pane.id,old && names.includes(old) ? old : names[0] ?? null];
      }));
      return { ...state, panes: nextPanes.map(p => Object.values(memberships).some(ids => ids.includes(p.id)) ? { ...p, typed: true } : p), tracePaneMap: memberships, paneActiveTraceMap };
    }
    case 'SHOW_RESULTS_IN_PANE': {
      const { paneId, instanceId } = action.payload;
      const target = state.panes.find(pane => pane.id === paneId);
      if (!target || target.renderMode === 'eye') return state;
      const hasTraces = Object.values(state.tracePaneMap).some(ids => ids.includes(paneId));
      const isEmpty = !target.typed && !hasTraces;
      const isResults = target.renderMode === 'results';
      if (!isEmpty && !isResults) return state;
      if (isResults && target.typed && target.resultsSource === instanceId) return state;
      const unlinked = target.xLinkGroup ? unlinkXPaneList(state.panes, [paneId]) : state.panes;
      const nextPanes = unlinked.map(p => p.id === paneId
        ? { ...p, renderMode: 'results' as const, typed: true, resultsSource: instanceId, xLinkGroup: null }
        : p);
      return { ...state, panes: nextPanes };
    }
    case 'SHOW_RESULTS_IN_NEW_PANE': {
      return state; // Aggregate workspace owns grid append + Results pane assignment.
    }
    case 'LINK_X_PANES': {
      const { paneId, otherId, units } = action.payload;
      const linked = linkXPanes(state.panes, units, paneId, otherId);
      if (!linked.ok) return state;
      // The joining pane takes the group's current X range.
      const zoom = state.paneXZooms[paneId];
      const paneXZooms = { ...state.paneXZooms };
      if (zoom) paneXZooms[otherId] = zoom; else delete paneXZooms[otherId];
      return { ...state, panes: [...linked.panes], paneXZooms };
    }
    case 'SET_X_LINK_GROUP': {
      const { paneIds, units, group } = action.payload;
      const linked = setXLinkGroup(state.panes, units, state.paneXZooms, paneIds, group);
      if (!linked.ok || (linked.panes === state.panes && linked.paneXZooms === state.paneXZooms)) return state;
      return { ...state, panes: linked.panes === state.panes ? state.panes : [...linked.panes], paneXZooms: linked.paneXZooms };
    }
    case 'UNLINK_X_PANE':
    case 'UNLINK_X_PANES': {
      const ids = action.type === 'UNLINK_X_PANE' ? [action.payload.paneId] : action.payload.paneIds;
      const panes = unlinkXPaneList(state.panes, ids);
      return panes === state.panes ? state : { ...state, panes: [...panes] };
    }
    case 'SET_PANE_ZOOM': {
      // Zoom, pan and fit apply to the pane's whole X link group.
      const { paneId, zoom } = action.payload;
      const current = state.paneXZooms[paneId] || null;
      const nextValue = typeof zoom === 'function' ? zoom(current) : zoom;
      const nextXZooms = { ...state.paneXZooms };
      for (const id of [paneId, ...linkedPeers(state.panes, paneId)]) {
        if (nextValue) nextXZooms[id] = nextValue;
        else delete nextXZooms[id];
      }
      return { ...state, paneXZooms: nextXZooms };
    }
    case 'SET_PANE_Y_ZOOM': {
      const { paneId, zoom } = action.payload;
      const nextYZooms = { ...state.paneYZooms };
      if (zoom) nextYZooms[paneId] = zoom;
      else delete nextYZooms[paneId];
      return { ...state, paneYZooms: nextYZooms };
    }
    case 'CLEAR_ALL_ZOOMS': {
      return { ...state, paneXZooms: {}, paneYZooms: {} };
    }
    case 'SET_PANE_SETTINGS': {
      const { paneId, patch } = action.payload;
      return {
        ...state,
        panes: state.panes.map(p =>
          p.id === paneId ? { ...p, settings: { ...p.settings, ...patch } } : p
        ),
      };
    }
    case 'RECONCILE': {
      const nextTracePaneMap = normalizeMemberships(state.panes, action.payload.map(trace => ({trace,paneIds:state.tracePaneMap[trace.name] ?? []})));
      const paneActiveTraceMap = Object.fromEntries(state.panes.map(pane => { const current=state.paneActiveTraceMap[pane.id]; const names=action.payload.filter(trace=>nextTracePaneMap[trace.name]?.includes(pane.id)).map(trace=>trace.name); return [pane.id,current && names.includes(current) ? current : names[0] ?? null]; }));
      return {...state,panes:state.panes.map(p => Object.values(nextTracePaneMap).some(ids => ids.includes(p.id)) && !p.typed ? { ...p, typed: true } : p),tracePaneMap:nextTracePaneMap,paneActiveTraceMap};
    }
    case 'RESTORE': {
      return {...action.payload,issuedPaneIds:[...new Set([...state.issuedPaneIds,...action.payload.issuedPaneIds,...state.panes.map(p=>p.id),...action.payload.panes.map(p=>p.id)])]};
    }
    default:
      return state;
  }
}

export function usePaneState(): PaneState {
  const context = useContext(PaneStateContext);
  if (!context) {
    throw new Error('usePaneState must be used within a PaneStoreProvider');
  }
  return context;
}

export function usePaneDispatch(): React.Dispatch<PaneAction> {
  const context = useContext(PaneDispatchContext);
  if (!context) {
    throw new Error('usePaneDispatch must be used within a PaneStoreProvider');
  }
  return context;
}

export function usePaneLimit() { const value = useContext(PaneLimitContext); if (!value) throw new Error('usePaneLimit must be used within a PaneStoreProvider'); return value; }
