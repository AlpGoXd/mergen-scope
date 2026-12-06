import { appendPaneSlot, gridLimitMessage } from '../../domain/pane-grid';
import type { MaxGrid } from '../../domain/pane-grid';
import { uiReducer } from '../ui-store';
import { canPlaceMembership, traceXGroup } from '../../domain/pane-placement';
import type { PlacementTrace } from '../../domain/pane-placement';
import { chooseOutputPane, extentOf } from '../../domain/output-placement';
import type { OutputPaneCandidate, XRange } from '../../domain/output-placement';
import { BUILDING_EYE_REASON, paneRangesOf, recomputeOutputs } from '../../domain/analysis/instances';
import type { EyeOutputDelivery } from '../../domain/analysis/instances';
import { sourceVisiblePaneId } from '../../domain/analysis/tools/shared';
import { paneXUnits } from '../../domain/x-link';
import type { NamedTracePlacement } from '../../types/registry-contract';
import { DEFAULT_CHART_AXES } from '../../types/pane';
import type { Trace } from '../../types/trace';
import type { WorkspaceState, WorkspaceAction } from './workspace-state';
import { traceView } from '../../domain/workspace/workspace-trace-view';
import { normalizeUnitName } from '../../domain/units';

/** What the panes show, for analysis outputs whose Range is Visible. */
export function analysisView(state: WorkspaceState) {
  return { tracePaneMap: state.panes.tracePaneMap, paneRanges: paneRangesOf(state.lines.paneViews) };
}

export function refreshAnalysisOutputs(state: WorkspaceState, eyeResult?: EyeOutputDelivery): WorkspaceState {
  const outputs = recomputeOutputs({
    analyses: state.analysis.analyses,
    traces: traceView(state.files, state.traces).allKnownTraces.filter(trace => trace.kind !== 'derived'),
    derivedTraces: state.traces.derivedTraces,
    view: analysisView(state),
    deferLargeEyes: state.deferLargeEyes,
    eyeOutputInputs: state.traces.eyeOutputInputs,
    eyeResult,
  });
  const analysis = outputs.analyses.some((item, index) => item !== state.analysis.analyses[index])
    ? { ...state.analysis, analyses: outputs.analyses } : state.analysis;
  const traces = outputs.eyeOutputInputs !== state.traces.eyeOutputInputs
    || outputs.derivedTraces.some((item, index) => item !== state.traces.derivedTraces[index])
    ? { ...state.traces, derivedTraces: outputs.derivedTraces, eyeOutputInputs: outputs.eyeOutputInputs } : state.traces;
  return analysis === state.analysis && traces === state.traces ? state : { ...state, analysis, traces };
}

export function refreshRestoredEyeOutputs(state: WorkspaceState): WorkspaceState {
  const hasLiveEyes = state.analysis.analyses.some(item => item.toolId === 'eye-diagram' && Object.keys(item.outputTraceIds ?? {}).length);
  const hasPending = state.traces.derivedTraces.some(trace => trace.parameters?.['outputReason'] === BUILDING_EYE_REASON);
  return hasLiveEyes && (state.deferLargeEyes || hasPending) ? refreshAnalysisOutputs(state) : state;
}

/**
 * A created trace on another X axis (the FFT of a time trace) goes where it is visible right away
 * (domain/output-placement.ts): a chart pane on its axis whose visible X range overlaps it, else an empty
 * chart pane, else a new pane (unlinked), else the nearest pane on its axis with that pane's X fitted to it.
 * A compatible selected chart takes precedence over these choices and the named placement hints.
 */
export function placeOnOwnAxis(
  state: WorkspaceState,
  trace: Trace,
  maxGrid: MaxGrid,
  workspaceReducer: (state: WorkspaceState, command: WorkspaceAction) => WorkspaceState,
  { placement, source, preferActive, inheritSourcePanes }: {
    placement?: NamedTracePlacement; source?: Trace; preferActive: boolean; inheritSourcePanes: boolean;
  },
): WorkspaceState {
  const view = traceView(state.files, state.traces);
  const entries: PlacementTrace[] = view.allKnownTraces.map(item => ({
    trace: item,
    paneIds: state.panes.tracePaneMap[item.name] ?? [],
    displayTrace: view.allDisplayTraces.find(display => display.id === item.id || display.id === item.parameters?.['displayTraceId']),
  }));
  const entry: PlacementTrace = entries.find(item => item.trace.id === trace.id) ?? { trace, paneIds: [] };
  const group = traceXGroup(trace);
  const members = (paneId: string) => entries.filter(item => item.trace.name !== trace.name && item.paneIds.includes(paneId));
  const panes = state.panes.panes;
  const active = preferActive ? panes.find(pane => pane.id === state.panes.activePaneId && pane.renderMode === 'cartesian') : undefined;
  const selected = active && canPlaceMembership(entry, active.id, panes, entries).allowed ? active : undefined;
  if (!selected && inheritSourcePanes) return {
    ...state,
    panes: { ...state.panes, tracePaneMap: { ...state.panes.tracePaneMap, [trace.name]: [...(source ? state.panes.tracePaneMap[source.name] ?? [] : [])] } },
  };
  const visibleExtent = (paneId: string): XRange | null => {
    const zoom = state.panes.paneXZooms[paneId];
    if (zoom) return { min: Math.min(zoom.left, zoom.right), max: Math.max(zoom.left, zoom.right) };
    const pane = panes.find(item => item.id === paneId);
    const linked = pane?.xLinkGroup ? panes.filter(item => item.xLinkGroup === pane.xLinkGroup).map(item => item.id) : [paneId];
    let range: XRange | null = null;
    for (const id of linked) for (const item of members(id)) {
      if (state.traces.vis[item.trace.name] === false) continue;
      const extent = extentOf(item.trace.data);
      if (extent) range = range ? { min: Math.min(range.min, extent.min), max: Math.max(range.max, extent.max) } : extent;
    }
    return range;
  };
  const output = extentOf(trace.data);
  const candidates: OutputPaneCandidate[] = placement || selected ? [] : panes.map(pane => ({
    id: pane.id,
    chart: pane.renderMode === 'cartesian',
    empty: members(pane.id).length === 0,
    sameAxis: members(pane.id).some(item => traceXGroup(item.trace) === group)
      && canPlaceMembership(entry, pane.id, panes, entries).allowed,
    visible: visibleExtent(pane.id),
  }));
  const canAppend = appendPaneSlot(state.layout.grid, maxGrid).added.length > 0;
  const needsLink = placement === 'new-linked-pane';
  const units = needsLink ? paneXUnits(panes, view.allKnownTraces, state.panes.tracePaneMap) : {};
  const sourcePanes = source && needsLink ? state.panes.tracePaneMap[source.name] ?? [] : [];
  const visibleSource = source && needsLink
    ? sourceVisiblePaneId({ traces: view.allKnownTraces, ...analysisView(state) }, source) : undefined;
  const sourcePaneId = visibleSource && units[visibleSource] === group
    ? visibleSource : sourcePanes.find(id => units[id] === group);
  const needsLogY = placement === 'matching-log-y';
  const matching = !selected && (placement === 'matching-units' || needsLogY) ? panes.find(pane => {
    if (pane.renderMode !== 'cartesian') return false;
    if (needsLogY && (pane.settings.axes?.y !== 'log' || pane.settings.axes.x === 'log')) return false;
    const existing = members(pane.id);
    return existing.length > 0 && existing.every(item => traceXGroup(item.trace) === group
      && normalizeUnitName(item.trace.units.y) === normalizeUnitName(trace.units.y));
  }) : undefined;
  const choice = selected ? { kind: 'join' as const, paneId: selected.id } : placement
    ? matching ? { kind: 'join' as const, paneId: matching.id }
      : { kind: canAppend && (!needsLink || sourcePaneId) ? 'new' as const : 'none' as const }
    : output ? chooseOutputPane(candidates, output, canAppend) : { kind: 'none' as const };
  let placed = state;
  let configurePaneId: string | undefined;
  if (choice.kind === 'join' || choice.kind === 'empty' || choice.kind === 'nearest') {
    placed = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId: choice.paneId, allTraces: [trace] } },
      maxGrid,
    });
    const assigned = placed.panes.tracePaneMap[trace.name]?.includes(choice.paneId);
    if (selected && assigned) configurePaneId = selected.id;
    if (choice.kind === 'nearest' && assigned) {
      placed = workspaceReducer(placed, {
        slice: 'panes',
        action: { type: 'SET_PANE_ZOOM', payload: { paneId: choice.paneId, zoom: { left: choice.fitX.min, right: choice.fitX.max } } },
        maxGrid,
      });
    }
    // A Y zoom that misses the new trace would hide it: let that pane's Y fit again.
    const yZoom = placed.panes.paneYZooms[choice.paneId];
    const amps = extentOf(trace.data.map(point => ({ freq: point.amp })));
    if (yZoom && amps && (amps.max < yZoom.min || amps.min > yZoom.max)) {
      placed = workspaceReducer(placed, {
        slice: 'panes',
        action: { type: 'SET_PANE_Y_ZOOM', payload: { paneId: choice.paneId, zoom: null } },
        maxGrid,
      });
    }
  } else if (choice.kind === 'new') {
    placed = workspaceReducer(state, {
      slice: 'panes',
      action: { type: 'CREATE_PANE_WITH_TRACE', payload: { trace, allTraces: [trace] } },
      maxGrid,
    });
    // A new pane copies the target pane's type; the output needs a chart.
    const created = placed.panes.panes.find(pane => !panes.some(existing => existing.id === pane.id));
    if (created && created.renderMode !== 'cartesian') placed = {
      ...placed,
      panes: {
        ...placed.panes,
        panes: placed.panes.panes.map(pane => pane.id === created.id ? { ...pane, renderMode: 'cartesian' } : pane),
      },
    };
    configurePaneId = created?.id;
  }
  if (configurePaneId) {
    if (sourcePaneId && sourcePaneId !== configurePaneId) placed = workspaceReducer(placed, { slice: 'panes', action: {
      type: 'SET_X_LINK_GROUP',
      payload: { paneIds: [sourcePaneId, configurePaneId], units, group: panes.find(pane => pane.id === sourcePaneId)?.xLinkGroup ?? undefined },
    } });
    if (needsLogY && members(configurePaneId).length === 0) placed = workspaceReducer(placed, { slice: 'panes', action: {
      type: 'SET_PANE_SETTINGS',
      payload: { paneId: configurePaneId, patch: { axes: { ...DEFAULT_CHART_AXES, ...selected?.settings.axes, y: 'log' } } },
    } });
  }
  if ((placed.panes.tracePaneMap[trace.name] ?? []).length) return placed;
  const message = needsLink && canAppend && !sourcePaneId
    ? 'TIE needs a source pane with a time axis.'
    : `${trace.dn || trace.name} needs a ${group === 'Hz' ? 'frequency' : needsLink ? 'time' : group ?? 'separate'} pane${needsLogY ? ' with log Y' : ''}. ${canAppend ? '' : gridLimitMessage(maxGrid) + '. '}Drag it from the trace list into a pane.`;
  return {
    ...state,
    ui: uiReducer(state.ui, {
      type: 'SET',
      payload: { key: 'paneAssignmentWarning', value: { message, paneId: null, traceName: trace.name } },
    }),
  };
}
