import { presetCandidates, presetMarkerId } from '../../domain/workspace/workspace-preset';
import type { PresetApplication } from '../../domain/workspace/workspace-preset';
import { traceView } from '../../domain/workspace/workspace-trace-view';
import { defaultPaneState, paneReducer } from '../pane-store';
import { defaultMarkerState } from '../marker-store';
import { defaultRefLineState } from '../ref-line-store';
import { reducePresetApplication } from './workspace-reducer';
import type { WorkspaceState } from './workspace-state';

export function fillModeScreen(state: WorkspaceState, application: PresetApplication): WorkspaceState {
  return reducePresetApplication(state, { slice: 'plugin-preset', application: { ...application, screen: true } }).state;
}

/** Remember arrival order across raw and derived sources, which the workspace keeps in separate lists. */
export function modeSourceOrder(state: WorkspaceState, { preset, sourceOrder }: PresetApplication) {
  return Object.fromEntries(Object.entries(presetCandidates(state, preset)).map(([slot, options]) =>
    [slot, [...new Set([...(sourceOrder?.[slot] ?? []), ...options.map(item => item.id)])]]));
}

export function openModeScreen(state: WorkspaceState, application: PresetApplication): WorkspaceState {
  return fillModeScreen({
    ...state,
    panes: { ...defaultPaneState, issuedPaneIds: state.panes.issuedPaneIds },
    markers: defaultMarkerState,
    lines: defaultRefLineState,
    ui: { ...state.ui, selectedTraceName: null, paneAssignmentWarning: null },
  }, application);
}

/** Rejoin the saved layout with the current data. Mode-only placements, guide markers and cards are temporary. */
export function fullWorkspaceState(screen: WorkspaceState, full: WorkspaceState, application: PresetApplication): WorkspaceState {
  const now = traceView(screen.files, screen.traces).allKnownTraces;
  const names = new Set(now.map(trace => trace.name));
  const priorNames = traceView(full.files, full.traces).allKnownTraces.map(trace => trace.name);
  const vis = { ...screen.traces.vis };
  for (const name of priorNames) {
    if (!names.has(name)) continue;
    if (full.traces.vis[name] === undefined) delete vis[name];
    else vis[name] = full.traces.vis[name];
  }
  const guideMarkers = new Set(application.preset.markers?.map((_, index) => presetMarkerId(application.key, index)));
  const markers = new Map(full.markers.markers.filter(marker => names.has(marker.trace)).map(marker => [marker.id, marker]));
  for (const marker of screen.markers.markers) {
    if (!guideMarkers.has(marker.id) && names.has(marker.trace)) markers.set(marker.id, marker);
  }
  const reconciled = Object.keys(full.panes.tracePaneMap).every(name => names.has(name)) ? full.panes
    : paneReducer(full.panes, { type: 'RECONCILE', payload: now });
  const owners = new Map(full.analysis.analyses.map(item => [item.id, item.ownedPaneId]));
  return {
    ...screen,
    revision: screen.revision + 1,
    layout: full.layout,
    panes: reconciled,
    traces: { ...screen.traces, vis },
    markers: { ...full.markers, armed: null, selectedMkrIdx: -1, markers: [...markers.values()] },
    lines: full.lines,
    analysis: { ...screen.analysis, analyses: screen.analysis.analyses.filter(item => !item.modeCard).map(item => {
      const ownedPaneId = owners.get(item.id);
      return ownedPaneId && ownedPaneId !== item.ownedPaneId ? { ...item, ownedPaneId } : item;
    }) },
    ui: { ...screen.ui, selectedTraceName: full.ui.selectedTraceName && names.has(full.ui.selectedTraceName)
      ? full.ui.selectedTraceName : null, paneAssignmentWarning: null, paneHighlight: null },
  };
}
