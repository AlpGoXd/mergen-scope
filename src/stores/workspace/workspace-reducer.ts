import { unavailableEye } from '../../domain/analysis/eye';
import { shouldDeferEye } from '../../domain/analysis/tools/eye-diagram';
import { sourceVisibleRange } from '../../domain/analysis/tools/shared';
import { fileReducer } from '../file-store';
import { traceReducer } from '../trace-store';
import { paneReducer } from '../pane-store';
import { markerReducer } from '../marker-store';
import { refLineReducer } from '../ref-line-store';
import { analysisReducer } from '../analysis-store';
import { uiReducer } from '../ui-store';
import { normalizeXLinks, paneXUnits } from '../../domain/x-link';
import { canPlaceMembership, canRenderInPane, planPaneTypeChange, traceXGroup } from '../../domain/pane-placement';
import { refusalGuidance, traceAlreadyInPane } from '../../domain/pane-drop-hints';
import { parseTabularFile } from '../../domain/parsers/tabular';
import { parseBinaryWithConfig } from '../../domain/parsers/raw-binary';
import { autoOutputName, makeAnalysisOutput, namedTraceOutputs, visibleOutputSourceChanged } from '../../domain/analysis/instances';
import { getAnalysisTool } from '../../domain/analysis/tool-registry';
import { canShowInResultsPane } from '../../domain/analysis/results-pane-view';
import { DEFAULT_EYE_SETTINGS, defaultPaneSettings } from '../../types/pane';
import { defaultTitle, renumberTitles } from '../../domain/pane-layout';
import {
  appendPaneSlot, closePane, deleteColumns, deleteRows, gridGrowthBlocked,
  gridLimitMessage, insertColumn, insertRow, normaliseGrid, resizeGrid, splitPanes,
} from '../../domain/pane-grid';
import type { MaxGrid, PaneChange } from '../../domain/pane-grid';
import type { WorkspaceState, WorkspaceAction, LayoutAction } from './workspace-state';
import { traceView } from '../../domain/workspace/workspace-trace-view';
import { placeMarker } from '../../domain/markers';
import { workspaceFromSnapshot } from './workspace-snapshot';
import { eyePaneSourceCapability, planGridPaneChange, planMerge, planNewEyePane, planShowEyeInPane } from '../../domain/workspace/workspace-pane-removal';
import { sameValue } from './workspace-memento';
import { openData } from './workspace-open-data';
import { MAX_AUTO_PLOTTED_TRACES, pluginTracesToFile } from '../../domain/plugin-conversion';
import { analysisView, placeOnOwnAxis, refreshAnalysisOutputs, refreshRestoredEyeOutputs } from './workspace-analysis';
import { applyWorkspacePreset } from '../../domain/workspace/workspace-preset';

export function reducePresetApplication(state: WorkspaceState, command: Extract<WorkspaceAction, { slice: 'plugin-preset' }>) {
  const result = applyWorkspacePreset(state, command.application);
  let next = result.state;
  for (const { slot, toolId, title, pluginName, params } of command.application.cards ?? []) {
    const traceId = result.cardTraces?.[slot];
    if (!traceId) continue;
    // A mode screen keeps its own card and points it at the newest source; it leaves the user's cards alone.
    const screen = command.application.screen === true;
    const existing = next.analysis.analyses.find(card => card.toolId === toolId
      && (screen ? card.modeCard === true : card.source.traceId === traceId));
    if (existing) {
      if (existing.source.traceId !== traceId) next = { ...next, analysis: analysisReducer(next.analysis, {
        type: 'SET_ANALYSIS_SOURCE', payload: { id: existing.id, source: { traceId } },
      }) };
      continue;
    }
    const analysis = analysisReducer(next.analysis, {
      type: 'ADD_PLUGIN_ANALYSIS', payload: { toolId, source: { traceId }, plugin: { name: pluginName, title }, params },
    });
    next = { ...next, analysis: screen ? { ...analysis, analyses: analysis.analyses.map((card, index) =>
      index === analysis.analyses.length - 1 ? { ...card, modeCard: true } : card) } : analysis };
  }
  return { ...result, state: finishChange(state, next, command) };
}

function applyGridChange(state: WorkspaceState, change: PaneChange, confirmed = false, preferred?: string, clearedIndex?: number): WorkspaceState {
  if (clearedIndex === undefined && !change.added.length && !change.removed.length && sameValue(state.layout.grid, change.grid)) return state;
  const result = planGridPaneChange(state, change, preferred, clearedIndex);
  if (!result.ok) return state;
  const { panes, issued, plan, lines } = result;
  if (!confirmed && (plan?.unplaced.length || lines.length)) return state;

  const valid = new Set(panes.map(pane => pane.id));
  const departed = new Set(plan?.removedPaneIds ?? []);
  const keep = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([id]) => valid.has(id) && !departed.has(id)));
  const memberships = plan
    ? Object.fromEntries(Object.entries({ ...state.panes.tracePaneMap, ...plan.memberships }).map(([name, ids]) => [name, ids.filter(id => valid.has(id) && !departed.has(id))]))
    : state.panes.tracePaneMap;
  const namesByPane = new Map(panes.map(pane => [pane.id, Object.keys(memberships).filter(name => memberships[name]?.includes(pane.id))]));
  const previousOccupied = new Set(Object.values(state.panes.tracePaneMap).flat());
  const activeTraces = Object.fromEntries(panes.map(pane => {
    const names = namesByPane.get(pane.id) ?? [];
    const prior = state.panes.paneActiveTraceMap[pane.id];
    if (prior === null && previousOccupied.has(pane.id)) return [pane.id, null];
    return [pane.id, prior && names.includes(prior) ? prior : names[0] ?? null];
  }));
  const lineMoves = new Map(lines.map(item => [item.line.id, item]));
  const refLines = lines.length ? state.lines.refLines.map(line => {
    const move = lineMoves.get(line.id);
    if (!move) return line;
    const remaining = line.paneIds.filter(id => !departed.has(id));
    return { ...line, paneIds: remaining.length || !move.to ? remaining : [move.to], axisUnit: move.axisUnit ?? line.axisUnit };
  }) : state.lines.refLines;
  const active = state.panes.activePaneId;
  return {
    ...state,
    layout: { ...state.layout, grid: change.grid },
    panes: {
      ...state.panes, panes: panes.map(pane => !pane.typed && namesByPane.get(pane.id)?.length ? { ...pane, typed: true } : pane),
      tracePaneMap: memberships, issuedPaneIds: [...issued],
      activePaneId: active !== null && valid.has(active) ? active : panes[0]?.id ?? null,
      paneActiveTraceMap: activeTraces, paneXZooms: keep(state.panes.paneXZooms), paneYZooms: keep(state.panes.paneYZooms),
    },
    lines: lines.length ? { ...state.lines, refLines } : state.lines,
  };
}

function showEyePane(state: WorkspaceState, id: string, maxGrid: MaxGrid, targetPaneId?: string): WorkspaceState {
  const instance = state.analysis.analyses.find(item => item.id === id);
  if (!instance || instance.toolId !== 'eye-diagram') return state;
  const formerIndex = state.panes.panes.findIndex(pane => pane.id === instance.ownedPaneId && pane.renderMode === 'eye');
  const former = state.panes.panes[formerIndex];
  let next: WorkspaceState;
  let paneId: string | undefined;
  if (targetPaneId) {
    const plan = planShowEyeInPane(state, instance, targetPaneId);
    if (!plan?.ok) return state;
    next = applyGridChange(state, plan.change, true, undefined, plan.index);
    if (former) next = applyGridChange(next, plan.change, true, undefined, formerIndex);
    paneId = targetPaneId;
  } else {
    if (instance.ownedPaneId) return state;
    const source = traceView(state.files, state.traces).allKnownTraces.find(trace => trace.id === instance.source.traceId);
    if (!eyePaneSourceCapability(source).allowed) return state;
    const plan = planNewEyePane(state, maxGrid);
    if (!plan.ok) return state;
    const { change } = plan;
    next = applyGridChange(state, change);
    paneId = next.panes.panes[change.added[0] ?? -1]?.id;
  }
  if (!paneId || next === state) return state;
  const target = paneId;
  const xZoom = former && state.panes.paneXZooms[former.id];
  const yZoom = former && state.panes.paneYZooms[former.id];
  return {
    ...next,
    analysis: { ...next.analysis, analyses: next.analysis.analyses.map(item => item.id === id ? { ...item, ownedPaneId: target } : item) },
    panes: {
      ...next.panes,
      paneXZooms: xZoom ? { ...next.panes.paneXZooms, [target]: xZoom } : next.panes.paneXZooms,
      paneYZooms: yZoom ? { ...next.panes.paneYZooms, [target]: yZoom } : next.panes.paneYZooms,
      panes: next.panes.panes.map(pane => {
        if (pane.id === former?.id) return { ...pane, renderMode: 'cartesian', typed: false, settings: defaultPaneSettings() };
        if (pane.id !== target) return pane;
        return { ...pane, renderMode: 'eye', typed: true, xLinkGroup: null, resultsSource: null, settings: former?.settings ?? { ...defaultPaneSettings(), eye: DEFAULT_EYE_SETTINGS } };
      }),
    },
  };
}

function closeEyePane(state: WorkspaceState, paneId: string): WorkspaceState {
  const index = state.panes.panes.findIndex(pane => pane.id === paneId && pane.renderMode === 'eye');
  if (index < 0) return state;
  const change = closePane(state.layout.grid, index);
  if (change.outcome !== 'refused' && change.outcome !== 'cleared') return applyGridChange(state, change, true);
  // A grid slot that cannot be removed becomes an empty Chart.
  return {
    ...state,
    panes: { ...state.panes, panes: state.panes.panes.map(pane => pane.id === paneId
      ? { ...pane, renderMode: 'cartesian', typed: false, settings: defaultPaneSettings() }
      : pane) },
  };
}

function editLayout(state: WorkspaceState, action: LayoutAction): WorkspaceState {
  const { grid } = state.layout;
  if ('expectedRevision' in action && action.expectedRevision !== undefined && action.expectedRevision !== state.revision) return state;
  switch (action.type) {
    case 'SET_GRID_SIZE':
      if (gridGrowthBlocked(grid, action.cols, action.rows, action.maxGrid)) return state;
      return applyGridChange(state, resizeGrid(grid, action.cols, action.rows), action.confirmed);
    case 'INSERT_TRACK':
      if (gridGrowthBlocked(grid, grid.cols + Number(action.axis === 'column'), grid.rows + Number(action.axis === 'row'), action.maxGrid)) return state;
      return applyGridChange(state, action.axis === 'column' ? insertColumn(grid, action.after) : insertRow(grid, action.after));
    case 'DELETE_TRACKS':
      return applyGridChange(state, action.axis === 'column' ? deleteColumns(grid, action.first, action.last) : deleteRows(grid, action.first, action.last), action.confirmed);
    case 'MERGE_RECT': {
      const { change, state: arranged, survivorId } = planMerge(state, action.rect, action.selection);
      const next = applyGridChange(arranged, change, action.confirmed, survivorId);
      return next === arranged ? state : next;
    }
    case 'SPLIT_PANES':
      return applyGridChange(state, splitPanes(grid, action.paneIndices));
    case 'APPEND_PANE':
      return applyGridChange(state, appendPaneSlot(grid, action.maxGrid));
    case 'SET_GRID_WEIGHTS': {
      const weights = [action.colWeights, action.rowWeights];
      if (action.colWeights.length !== grid.cols || action.rowWeights.length !== grid.rows
        || weights.some(axis => axis.some(weight => !Number.isFinite(weight) || weight <= 0))) return state;
      const { grid: resized } = normaliseGrid({ ...grid, colWeights: action.colWeights, rowWeights: action.rowWeights }, grid);
      return sameValue(grid, resized) ? state : { ...state, layout: { ...state.layout, grid: resized } };
    }
    case 'RESTORE_LAYOUT_SESSION': {
      const { layout, panes, refLines, selectedRefLineId, paneViews, eyeOwners } = action.snapshot;
      return {
        ...state, layout, panes: paneReducer(state.panes, { type: 'RESTORE', payload: panes }),
        lines: { ...state.lines, refLines, selectedRefLineId, paneViews },
        analysis: { ...state.analysis, analyses: state.analysis.analyses.map(item => {
          const ownedPaneId = eyeOwners?.[item.id] ?? null;
          return item.toolId === 'eye-diagram' && item.ownedPaneId !== ownedPaneId ? { ...item, ownedPaneId } : item;
        }) },
      };
    }
    case 'SWAP_PANES': {
      const panes = [...state.panes.panes];
      const a = panes.findIndex(pane => pane.id === action.sourcePaneId);
      const b = panes.findIndex(pane => pane.id === action.targetPaneId);
      const first = panes[a], second = panes[b];
      if (a === b || !first || !second) return state;
      panes[a] = second;
      panes[b] = first;
      return { ...state, panes: { ...state.panes, panes } };
    }
  }
}

/** One reducer owns every workspace slice. Reconciliation runs inside the same transition. */
/** Channels a device turned on join the pane that shows its other channels. */
function placeNewChannels(state: WorkspaceState, next: WorkspaceState, fileId: string): WorkspaceState {
  const displaysOf = (workspace: WorkspaceState) => workspace.files.files.find(file => String(file.id) === fileId)?.displayTraces ?? [];
  const before = displaysOf(state);
  if (before.length === 0 || before === displaysOf(next)) return next;
  const earlier = new Set(before.map(display => display.id));
  const names = new Set(displaysOf(next).filter(display => !display.hidden && !earlier.has(display.id)).map(display => display.compat?.legacyTraceName ?? display.id));
  if (names.size === 0) return next;
  const paneIds = before.map(display => next.panes.tracePaneMap[display.compat?.legacyTraceName ?? display.id]?.[0]
    ?? state.panes.tracePaneMap[display.compat?.legacyTraceName ?? display.id]?.[0]);
  const targetPaneId = paneIds.find(id => id !== undefined) ?? next.panes.activePaneId;
  if (targetPaneId === null) return next;
  const view = traceView(next.files, next.traces);
  const panes = view.allTraces.filter(trace => names.has(trace.name)).reduce((result, trace) => paneReducer(result, {
    type: 'ADD_MEMBERSHIP', payload: { trace, targetPaneId, allTraces: view.allTraces, displayTraces: view.allDisplayTraces },
  }), next.panes);
  return { ...next, panes };
}

function withoutMemberships(panes: WorkspaceState['panes'], traceName: string): WorkspaceState['panes'] {
  return (panes.tracePaneMap[traceName] ?? []).reduce(
    (next, paneId) => paneReducer(next, { type: 'REMOVE_MEMBERSHIP', payload: { traceName, paneId } }), panes);
}

export function workspaceReducer(state: WorkspaceState, command: WorkspaceAction): WorkspaceState {
  if (command.slice === 'plugin-preset') return reducePresetApplication(state, command).state;
  if (command.slice === 'eye-output-result') {
    if (!state.deferLargeEyes || !state.analysis.analyses.includes(command.instance)) return state;
    const traces = traceView(state.files, state.traces).allKnownTraces;
    if (!traces.includes(command.source)) return state;
    const range = command.instance.params['range'] === 'visible'
      ? sourceVisibleRange({ traces, ...analysisView(state) }, command.source) : null;
    if (range?.left !== command.range?.left || range?.right !== command.range?.right) return state;
    return finishChange(state, state, command);
  }
  if (command.slice === 'traces' && (command.action.type === 'TOGGLE_TRACE_OUTPUTS'
    || command.action.type === 'SET_TRACE_OUTPUTS_FOLDED' || command.action.type === 'SET_LIST_ORDER')) {
    const traces = traceReducer(state.traces, command.action);
    return traces === state.traces ? state : { ...state, traces, revision: state.revision + 1 };
  }
  if (command.slice === 'layout') return finishChange(state, editLayout(state, command.action), command);
  if (command.slice === 'remove-pane') {
    if (state.revision !== command.expectedRevision) return state;
    if (state.panes.panes.some(pane => pane.id === command.targetPaneId && pane.renderMode === 'eye')) {
      return finishChange(state, closeEyePane(state, command.targetPaneId), command);
    }
    const index = state.panes.panes.findIndex(pane => pane.id === command.targetPaneId);
    const change = closePane(state.layout.grid, index);
    if (change.outcome === 'refused') return state;
    const next = applyGridChange(state, change, command.confirmed, undefined, change.outcome === 'cleared' ? index : undefined);
    return finishChange(state, next, command);
  }
  if (command.slice === 'open-data') return openData(state, command, workspaceReducer);
  if (command.slice === 'files' && command.action.type === 'RESOLVE_WIZARD') {
    const { id, config, decisions, workspaceChoice } = command.action.payload;
    const entry = state.files.wizardQueue.find(item => item.id === id);
    if (!entry) return state;
    const prior = state.files.files.find(file => String(file.id) === entry.id);
    try {
      const parsed = parseTabularFile(entry.rawText, entry.fileName, config);
      if (entry.pendingBatch) {
        const batch = {
          ...entry.pendingBatch,
          workspace: entry.pendingBatch.workspace && workspaceChoice
            ? { ...entry.pendingBatch.workspace, choice: workspaceChoice }
            : entry.pendingBatch.workspace,
          inputs: entry.pendingBatch.inputs.map(input => ({
            ...(input.id === entry.id ? { ...input, parsed, wizardConfig: config } : input),
            ...decisions?.[input.id],
          })),
        };
        const remaining = state.files.wizardQueue.filter(item => item.pendingBatch?.id === batch.id && item.id !== entry.id);
        if (remaining.length) return {
          ...state,
          files: {
            ...state.files,
            wizardQueue: state.files.wizardQueue.filter(item => item.id !== entry.id).map(item => item.pendingBatch?.id === batch.id
              ? { ...item, pendingBatch: batch }
              : item),
          },
          revision: state.revision + 1,
        };
        return openData(state, {
          slice: 'open-data',
          inputs: batch.inputs,
          targetPaneId: batch.targetPaneId,
          maxGrid: command.maxGrid ?? 4,
          resolveBatchId: batch.id,
          workspace: batch.workspace,
          drop: batch.drop,
        }, workspaceReducer);
      }
      return openData(state, {
        slice: 'open-data',
        inputs: [{
          id: prior ? `${entry.id}:reimport:${state.revision}` : entry.id,
          name: entry.fileName,
          text: entry.rawText,
          parsed,
          choice: prior ? 'replace' : entry.duplicateChoice,
          wizardConfig: config,
        }],
        targetPaneId: entry.targetPaneId,
        maxGrid: command.maxGrid ?? 4,
        resolveWizardId: entry.id,
      }, workspaceReducer);
    } catch (error) {
      const withoutFailedWizard = {
        ...state,
        files: { ...state.files, wizardQueue: state.files.wizardQueue.filter(item => item.id !== entry.id) },
      };
      return workspaceReducer(withoutFailedWizard, {
        slice: 'files',
        action: {
          type: 'REPORT_IMPORT_ERROR',
          payload: { fileName: entry.fileName, message: error instanceof Error ? error.message : String(error) },
        },
      });
    }
  }
  if (command.slice === 'files' && command.action.type === 'RESOLVE_BINARY_WIZARD') {
    const { id, binaryConfig, decisions, workspaceChoice } = command.action.payload;
    const entry = state.files.wizardQueue.find(item => item.id === id);
    if (!entry?.rawBinary) return state;
    const prior = state.files.files.find(file => String(file.id) === entry.id);
    const parsedResult = parseBinaryWithConfig(entry.rawBinary, entry.fileName, binaryConfig);
    if (!parsedResult.ok) {
      const withoutFailedWizard = {
        ...state,
        files: { ...state.files, wizardQueue: state.files.wizardQueue.filter(item => item.id !== entry.id) },
      };
      return workspaceReducer(withoutFailedWizard, {
        slice: 'files',
        action: { type: 'REPORT_IMPORT_ERROR', payload: { fileName: entry.fileName, message: parsedResult.error } },
      });
    }
    const { parsed, summaryText } = parsedResult;
    if (entry.pendingBatch) {
      const batch = {
        ...entry.pendingBatch,
        workspace: entry.pendingBatch.workspace && workspaceChoice
          ? { ...entry.pendingBatch.workspace, choice: workspaceChoice }
          : entry.pendingBatch.workspace,
        inputs: entry.pendingBatch.inputs.map(input => ({
          ...(input.id === entry.id ? { ...input, text: summaryText, parsed, rawBinary: entry.rawBinary, binaryConfig } : input),
          ...decisions?.[input.id],
        })),
      };
      const remaining = state.files.wizardQueue.filter(item => item.pendingBatch?.id === batch.id && item.id !== entry.id);
      if (remaining.length) return {
        ...state,
        files: {
          ...state.files,
          wizardQueue: state.files.wizardQueue.filter(item => item.id !== entry.id).map(item => item.pendingBatch?.id === batch.id
            ? { ...item, pendingBatch: batch }
            : item),
        },
        revision: state.revision + 1,
      };
      return openData(state, {
        slice: 'open-data',
        inputs: batch.inputs,
        targetPaneId: batch.targetPaneId,
        maxGrid: command.maxGrid ?? 4,
        resolveBatchId: batch.id,
        workspace: batch.workspace,
        drop: batch.drop,
      }, workspaceReducer);
    }
    return openData(state, {
      slice: 'open-data',
      inputs: [{
        id: prior ? `${entry.id}:reimport:${state.revision}` : entry.id,
        name: entry.fileName,
        text: summaryText,
        parsed,
        rawBinary: entry.rawBinary,
        binaryConfig,
        choice: prior ? 'replace' : entry.duplicateChoice,
      }],
      targetPaneId: entry.targetPaneId,
      maxGrid: command.maxGrid ?? 4,
      resolveWizardId: entry.id,
    }, workspaceReducer);
  }
  if (command.slice === 'files' && command.action.type === 'SKIP_WIZARD') {
    const id = command.action.payload.id;
    const batch = state.files.wizardQueue.find(entry => entry.id === id)?.pendingBatch;
    if (batch) {
      const inputs = batch.inputs.filter(input => input.id !== id);
      const wizardQueue = state.files.wizardQueue.filter(entry => entry.id !== id).map(entry => entry.pendingBatch?.id === batch.id
        ? { ...entry, pendingBatch: { ...batch, inputs } }
        : entry);
      return { ...state, files: { ...state.files, wizardQueue }, revision: state.revision + 1 };
    }
  }
  if (command.slice === 'transaction') {
    const result = command.actions.reduce(workspaceReducer, state);
    return result === state ? state : { ...result, revision: state.revision + 1 };
  }
  if (command.slice === 'load') {
    const candidate = workspaceFromSnapshot(state, command.snapshot, command.legacy);
    if (!candidate) return {
      ...state,
      ui: uiReducer(state.ui, {
        type: 'SET',
        payload: {
          key: 'paneAssignmentWarning',
          value: { message: 'Workspace has incompatible pane memberships; it was not loaded.', paneId: null, traceName: null },
        },
      }),
      revision: state.revision + 1,
    };
    return workspaceReducer(state, { slice: 'restore', state: candidate });
  }
  if (command.slice === 'deleteTrace') {
    const trace = traceView(state.files, state.traces).allKnownTraces.find(item => item.id === command.traceId);
    if (!trace) return state;
    if (trace.kind === 'derived') return workspaceReducer(state, {
      slice: 'traces',
      action: { type: 'REMOVE_DERIVED', payload: trace.id },
    });
    const file = state.files.files.find(item => item.traces.some(t => t.id === trace.id || t.name === trace.name)
      || item.displayTraces?.some(display => display.id === trace.id || display.compat?.legacyTraceName === trace.name));
    if (!file) return state;
    const display = file.displayTraces?.find(item => item.id === trace.id || item.compat?.legacyTraceName === trace.name);
    // A network view can be made again from the Matrix. Any other trace stays in its file, where Signals can plot it again.
    if (display && display.source.sourceType !== 'network-parameter') {
      const closed = display.hidden ? state : workspaceReducer(state, {
        slice: 'files',
        action: { type: 'SET_DISPLAY_TRACE_HIDDEN', payload: { fileId: String(file.id), displayTraceId: display.id, hidden: true } },
      });
      return {
        ...closed,
        markers: markerReducer(closed.markers, { type: 'REMOVE_MARKERS_FOR_TRACES', payload: [trace.name] }),
        panes: withoutMemberships(closed.panes, trace.name),
        revision: state.revision + 1,
      };
    }
    return workspaceReducer(state, {
      slice: 'files',
      action: display
        ? { type: 'DELETE_DISPLAY_TRACE', payload: { fileId: String(file.id), displayTraceId: display.id } }
        : { type: 'DELETE_RAW_TRACE', payload: { fileId: String(file.id), traceId: trace.id } },
    });
  }
  if (command.slice === 'plotTraces') {
    const { fileId, displayTraceIds, paneId } = command;
    const before = state.files.files.find(item => String(item.id) === fileId);
    const wasHidden = new Set((before?.displayTraces ?? []).filter(display => display.hidden).map(display => display.id));
    const wanted = displayTraceIds ?? before?.displayTraces?.slice(0, MAX_AUTO_PLOTTED_TRACES).map(display => display.id) ?? [];
    const shown = workspaceReducer(state, { slice: 'files', action: { type: 'SHOW_DISPLAY_TRACES', payload: { fileId, displayTraceIds: wanted } } });
    // A network without views got new ones, so nothing was wanted by id.
    const displays = (shown.files.files.find(item => String(item.id) === fileId)?.displayTraces ?? [])
      .filter(display => wanted.length === 0 || wanted.includes(display.id));
    let { panes } = shown;
    const view = traceView(shown.files, shown.traces);
    for (const display of displays) {
      const name = display.compat?.legacyTraceName ?? display.id;
      const trace = view.allTraces.find(item => item.name === name);
      if (!trace) continue;
      if (wasHidden.has(display.id)) panes = withoutMemberships(panes, name);
      else if (displayTraceIds === undefined && (panes.tracePaneMap[name]?.length ?? 0) > 0) continue;
      const order = paneId !== undefined ? [paneId]
        : [panes.activePaneId, ...panes.panes.map(pane => pane.id)].filter(id => id !== null);
      for (const targetPaneId of order) {
        const placed = paneReducer(panes, { type: 'ADD_MEMBERSHIP', payload: {
          trace, targetPaneId, allTraces: view.allTraces, displayTraces: view.allDisplayTraces,
        } });
        if (placed === panes) continue;
        panes = placed;
        break;
      }
    }
    // The pane they were meant for refused all of them: leave everything as it was.
    if (paneId !== undefined && panes === shown.panes) return state;
    return panes === shown.panes ? shown : { ...shown, panes, revision: state.revision + 1 };
  }
  if (command.slice === 'placeTraces') {
    let next = state;
    for (const name of command.traceNames) {
      const view = traceView(next.files, next.traces);
      const trace = view.allTraces.find(item => item.name === name);
      if (!trace || next.panes.tracePaneMap[name]?.length) continue;
      const payload = { trace, allTraces: view.allTraces, displayTraces: view.allDisplayTraces };
      const order = [next.panes.activePaneId, ...next.panes.panes.map(pane => pane.id)].filter(id => id !== null);
      const panes = order.map(targetPaneId => paneReducer(next.panes, { type: 'ADD_MEMBERSHIP', payload: { ...payload, targetPaneId } }))
        .find(placed => placed !== next.panes);
      next = panes ? { ...next, panes, revision: next.revision + 1 }
        : workspaceReducer(next, { slice: 'panes', action: { type: 'CREATE_PANE_WITH_TRACE', payload }, maxGrid: command.maxGrid });
    }
    return next;
  }
  if (command.slice === 'restore') return refreshRestoredEyeOutputs({
    ...command.state,
    deferLargeEyes: state.deferLargeEyes,
    panes: paneReducer(state.panes, { type: 'RESTORE', payload: command.state.panes }),
    markers: markerReducer(state.markers, { type: 'RESTORE', payload: command.state.markers }),
    analysis: analysisReducer(state.analysis, { type: 'RESTORE', payload: command.state.analysis }),
    ui: { ...command.state.ui, theme: state.ui.theme, paneHighlight: null, outputHighlights: null },
    revision: state.revision + 1,
  });
  if (command.slice === 'analysis'
    && (command.action.type === 'CREATE_ANALYSIS_OUTPUT' || command.action.type === 'FREEZE_ANALYSIS_COPY')) {
    const action = command.action;
    const instance = state.analysis.analyses.find(item => item.id === action.payload.id);
    if (!instance) return state;
    const key = action.payload.key;
    const named = key === undefined ? undefined : namedTraceOutputs(instance.toolId).find(item => item.key === key);
    if (key === undefined ? getAnalysisTool(instance.toolId)?.kind !== 'math' : !named) return state;
    const all = traceView(state.files, state.traces).allKnownTraces;
    const source = all.find(trace => trace.id === instance.source.traceId);
    const existingId = key === undefined ? instance.outputTraceId : instance.outputTraceIds?.[key];
    const existing = all.find(trace => trace.id === existingId && trace.kind === 'derived');
    if (named && existing && action.type === 'CREATE_ANALYSIS_OUTPUT') {
      const paneId = state.panes.tracePaneMap[existing.name]?.[0];
      const selected = workspaceReducer(state, { slice: 'ui', action: { type: 'SET', payload: { key: 'selectedTraceName', value: existing.name } } });
      if (!paneId) return selected;
      const panes = paneReducer(selected.panes, { type: 'SET_PANE_ACTIVE_TRACE', payload: { paneId, traceName: existing.name } });
      return { ...selected, panes: paneReducer(panes, { type: 'SET_ACTIVE_PANE', payload: paneId }) };
    }
    if (action.type === 'CREATE_ANALYSIS_OUTPUT'
      && (existingId
        || !source
        || (instance.toolId === 'trace-math' && !all.some(trace => trace.id === instance.source.secondTraceId)))) return state;
    if (action.type === 'FREEZE_ANALYSIS_COPY' && !existing) return state;
    const base = `${instance.id}-output-${state.revision + 1}`;
    let id = base;
    let serial = 2;
    while (all.some(trace => trace.id === id || trace.name === id)) {
      id = `${base}-${serial}`;
      serial += 1;
    }
    const autoName = autoOutputName(instance, all, key);
    const inputs = { traces: all, ...analysisView(state) };
    const pendingEye = state.deferLargeEyes && instance.toolId === 'eye-diagram'
      && shouldDeferEye(source, inputs, instance.params['range']) ? unavailableEye({ code: 'building' }) : undefined;
    const created = action.type === 'CREATE_ANALYSIS_OUTPUT'
      ? makeAnalysisOutput(instance, inputs, id, id, key, pendingEye)
      : null;
    const output = created ? { ...created, dn: autoName, ...(named ? { automaticDisplayName: autoName } : {}) } : existing
      && existing.kind === 'derived'
      && action.type === 'FREEZE_ANALYSIS_COPY' ? (() => {
        const { analysisId: _analysisId, ...copy } = existing;
        const dn = `${existing.dn || existing.name} (copy)`;
        return {
          ...copy,
          id,
          name: id,
          dn,
          ...(existing.dn === (named ? existing.automaticDisplayName : instance.autoName) ? { automaticDisplayName: dn } : {}),
          data: existing.data.map(point => ({ ...point })),
          parameters: { ...existing.parameters, analysisFrozen: true },
        };
      })() : null;
    if (!output) return state;
    const paneSource = created ? source : existing;
    const analyses = created
      ? state.analysis.analyses.map(item => item.id !== instance.id ? item : key === undefined
        ? { ...item, outputTraceId: id, autoName }
        : { ...item, outputTraceIds: { ...item.outputTraceIds, [key]: id } })
      : state.analysis.analyses;
    // An output on another x axis (the FFT of a time trace) cannot join its source's panes.
    const placement = created ? named?.placement : undefined;
    const otherAxis = paneSource !== undefined && traceXGroup(output) !== traceXGroup(paneSource);
    const added: WorkspaceState = {
      ...state,
      revision: state.revision + 1,
      analysis: { ...state.analysis, analyses },
      traces: { ...state.traces, derivedTraces: [...state.traces.derivedTraces, output], vis: { ...state.traces.vis, [id]: true } },
      panes: {
        ...state.panes,
        tracePaneMap: {
          ...state.panes.tracePaneMap,
          [id]: [],
        },
      },
    };
    const maxGrid = command.maxGrid ?? 4;
    return placeOnOwnAxis(added, output, maxGrid, workspaceReducer, {
      placement, source: paneSource, preferActive: Boolean(created), inheritSourcePanes: !placement && !otherAxis,
    });
  }
  let next = state;
  switch (command.slice) {
    case 'files':
      next = { ...state, files: fileReducer(state.files, command.action) };
      break;
    case 'traces':
      next = { ...state, traces: traceReducer(state.traces, command.action) };
      break;
    case 'markers': {
      const markers = markerReducer(state.markers, command.action);
      const selects = ((command.action.type === 'PLACE_MARKER'
        || command.action.type === 'PLACE_MARKERS'
        || command.action.type === 'SET_ROLE_MARKERS')
        && markers !== state.markers)
        || (command.action.type === 'SET_SELECTED_IDX' && command.action.payload >= 0);
      next = {
        ...state,
        markers,
        lines: selects && markers.selectedMkrIdx >= 0 ? { ...state.lines, selectedRefLineId: null } : state.lines,
        ui: selects && markers.selectedMkrIdx >= 0 ? { ...state.ui, selectedTraceName: null } : state.ui,
      };
      break;
    }
    case 'lines': {
      const lines = refLineReducer(state.lines, command.action);
      const selects = (command.action.type === 'ADD_LINE' && lines !== state.lines)
        || (command.action.type === 'SET_SELECTED' && command.action.payload !== null);
      next = {
        ...state,
        lines,
        markers: selects && lines.selectedRefLineId !== null ? { ...state.markers, selectedMkrIdx: -1 } : state.markers,
        ui: selects && lines.selectedRefLineId !== null ? { ...state.ui, selectedTraceName: null } : state.ui,
      };
      break;
    }
    case 'analysis': {
      const { action } = command;
      if (action.type === 'ADD_PLUGIN_ANALYSIS_TRACES') {
        const card = state.analysis.analyses.find(item => item.id === action.payload.id);
        const traces = card?.plugin?.result?.traces;
        if (!card?.plugin || !traces?.length) break;
        const names = new Set(state.files.files.map(file => file.fileName));
        const ids = new Set(state.files.files.map(file => String(file.id)));
        const base = `${card.name ?? card.plugin.title} · traces`;
        let name = base;
        for (let i = 2; names.has(name); i += 1) name = `${base} (${i})`;
        let i = state.revision + 1;
        while (ids.has(`analysis-capture-${i}`)) i += 1;
        const id = `analysis-capture-${i}`;
        const captured = pluginTracesToFile({ kind: 'traces', name, traces }, id);
        return workspaceReducer(state, {
          slice: 'open-data', maxGrid: command.maxGrid ?? 4,
          inputs: [{ id, name, text: '', parsed: captured }],
        });
      }
      if (action.type === 'SHOW_EYE_PANE') {
        next = showEyePane(state, action.payload.id, command.maxGrid ?? 4, action.payload.paneId);
        break;
      }
      if (action.type === 'EQUALIZER_ADD_EYE' || action.type === 'EQUALIZER_COMPARE_EYES') {
        const eq = state.analysis.analyses.find(item => item.id === action.payload.id && item.toolId === 'equalizer');
        if (!eq) break;
        const maxGrid = command.maxGrid ?? 4;
        let current = state;
        if (!eq.outputTraceId) {
          current = workspaceReducer(current, {
            slice: 'analysis',
            action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: eq.id } },
            maxGrid,
          });
        }
        const updatedEq = current.analysis.analyses.find(item => item.id === eq.id);
        const outId = updatedEq?.outputTraceId;
        if (!outId) {
          next = current;
          break;
        }
        const ensureEyeFor = (ws: WorkspaceState, traceId: string): WorkspaceState => {
          const existing = ws.analysis.analyses.find(
            item => item.toolId === 'eye-diagram' && item.source.traceId === traceId,
          );
          if (existing) {
            return existing.ownedPaneId ? ws : showEyePane(ws, existing.id, maxGrid);
          }
          return workspaceReducer(ws, {
            slice: 'analysis',
            action: { type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId } } },
            maxGrid,
          });
        };
        if (action.type === 'EQUALIZER_COMPARE_EYES' && eq.source.traceId) {
          current = ensureEyeFor(current, eq.source.traceId);
        }
        current = ensureEyeFor(current, outId);
        next = current;
        break;
      }
      const analysis = analysisReducer(state.analysis, action);
      if (analysis === state.analysis) break;
      if (action.type === 'SET_PLUGIN_ANALYSIS_RUN' || action.type === 'RETRY_PLUGIN_ANALYSIS') return { ...state, analysis };
      next = { ...state, analysis };
      if (action.type === 'ADD_PLUGIN_ANALYSIS') {
        next = { ...next, ui: { ...next.ui, focusAnalysisId: analysis.analyses.at(-1)?.id ?? null } };
      }
      if (action.type === 'ADD_ANALYSIS' && action.payload.toolId === 'eye-diagram') {
        const eye = analysis.analyses.at(-1);
        if (eye) {
          next = showEyePane(next, eye.id, command.maxGrid ?? 4);
          if (action.payload.outputKey) next = workspaceReducer(next, {
            slice: 'analysis', action: { type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: eye.id, key: action.payload.outputKey } },
            maxGrid: command.maxGrid,
          });
        }
      }
      break;
    }
    case 'ui': {
      const selects = command.action.type === 'SET'
        && command.action.payload.key === 'selectedTraceName'
        && typeof command.action.payload.value === 'string';
      next = {
        ...state,
        ui: uiReducer(state.ui, command.action),
        markers: selects ? { ...state.markers, selectedMkrIdx: -1 } : state.markers,
        lines: selects ? { ...state.lines, selectedRefLineId: null } : state.lines,
      };
      break;
    }
    case 'panes': {
      let action = command.action;
      if (action.type === 'SET_X_LINK_GROUP' || action.type === 'UNLINK_X_PANES' || action.type === 'UNLINK_X_PANE') {
        if (action.type === 'SET_X_LINK_GROUP') {
          const { panes, tracePaneMap } = state.panes;
          const units = paneXUnits(panes, traceView(state.files, state.traces).allKnownTraces, tracePaneMap);
          action = { ...action, payload: { ...action.payload, units } };
        }
        const panes = paneReducer(state.panes, action);
        return panes === state.panes ? state : { ...state, panes, revision: state.revision + 1 };
      }
      if (![
        'SET_RENDER_MODE',
        'SHOW_RESULTS_IN_PANE',
        'SHOW_RESULTS_IN_NEW_PANE',
        'CREATE_PANE_WITH_TRACE',
        'ASSIGN_TRACE_TO_PANE',
        'ADD_MEMBERSHIP',
        'MOVE_MEMBERSHIP',
      ].includes(action.type)) {
        next = { ...state, panes: paneReducer(state.panes, action) };
        break;
      }
      const view = traceView(state.files, state.traces);
      const entries = view.allKnownTraces.map(trace => ({
        trace,
        paneIds: state.panes.tracePaneMap[trace.name] ?? [],
        displayTrace: view.allDisplayTraces.find(display => display.id === trace.id
          || display.id === trace.parameters?.['displayTraceId']),
      }));
      const refusal = (message: string, paneId: string | null): WorkspaceState => ({
        ...state,
        ui: uiReducer(state.ui, { type: 'SET', payload: { key: 'paneAssignmentWarning', value: { message, paneId, traceName: null } } }),
        revision: state.revision + 1,
      });
      if ((action.type === 'ADD_MEMBERSHIP' || action.type === 'MOVE_MEMBERSHIP') && action.payload.drop) {
        const { trace, targetPaneId } = action.payload;
        if (traceAlreadyInPane(state.panes.tracePaneMap, trace.name, targetPaneId)) return state;
        const entry = entries.find(item => item.trace.id === trace.id && item.trace.name === trace.name);
        const result = entry
          ? canPlaceMembership(entry, targetPaneId, state.panes.panes, entries)
          : { allowed: false as const, reason: 'The trace is no longer available.' };
        if (!result.allowed) {
          const index = state.panes.panes.findIndex(pane => pane.id === targetPaneId);
          const message = refusalGuidance(
            result.reason,
            trace,
            `Pane ${index + 1}`,
            entries.filter(item => item.paneIds.includes(targetPaneId)).map(item => item.trace)
          );
          return {
            ...state,
            ui: uiReducer(state.ui, {
              type: 'SET',
              payload: { key: 'paneAssignmentWarning', value: { message, paneId: targetPaneId, traceName: trace.name, source: 'drop' } },
            }),
            revision: state.revision + 1,
          };
        }
      }
      if (action.type === 'SET_RENDER_MODE'
        && action.payload.confirmed
        && action.payload.expectedRevision !== undefined
        && action.payload.expectedRevision !== state.revision) return refusal(
          'The panes changed while you were confirming. Review the new plan.',
          action.payload.paneId
        );
      if (action.type === 'SET_RENDER_MODE' && !action.payload.confirmed) {
        const plan = planPaneTypeChange(state.panes.panes, entries, action.payload.paneId, action.payload.mode);
        if (!plan.ok || plan.plan.requiresConfirmation) return refusal(
          plan.ok ? 'Changing this pane would leave traces unplaced; confirmation is required.' : plan.reason,
          action.payload.paneId
        );
      }
      if (action.type === 'SET_RENDER_MODE') action = { ...action, payload: { ...action.payload, traces: entries } };
      if (action.type === 'SHOW_RESULTS_IN_PANE') {
        const instance = state.analysis.analyses.find(item => item.id === action.payload.instanceId);
        if (!instance || !canShowInResultsPane(instance.toolId)) return state;
        next = { ...state, panes: paneReducer(state.panes, action) };
      } else if (action.type === 'SHOW_RESULTS_IN_NEW_PANE') {
        const instance = state.analysis.analyses.find(item => item.id === action.payload.instanceId);
        if (!instance || !canShowInResultsPane(instance.toolId)) return state;
        const maxGrid = command.maxGrid ?? 4;
        const change = appendPaneSlot(state.layout.grid, maxGrid);
        if (!change.added.length) return refusal(gridLimitMessage(maxGrid), state.panes.activePaneId);
        const created = applyGridChange(state, change);
        const pane = created.panes.panes[change.added[0] ?? -1];
        if (!pane) return state;
        next = {
          ...created,
          panes: paneReducer(created.panes, {
            type: 'SHOW_RESULTS_IN_PANE',
            payload: { paneId: pane.id, instanceId: action.payload.instanceId },
          }),
        };
      } else if (action.type === 'CREATE_PANE_WITH_TRACE') {
        const trace = entries.find(item => item.trace.id === action.payload.trace.id && item.trace.name === action.payload.trace.name);
        if (!trace) return state;
        const maxGrid = command.maxGrid ?? 4;
        const change = appendPaneSlot(state.layout.grid, maxGrid);
        if (!change.added.length) return refusal(gridLimitMessage(maxGrid), state.panes.activePaneId);
        const created = applyGridChange(state, change);
        const pane = created.panes.panes[change.added[0] ?? -1];
        if (!pane) return state;
        const source = state.panes.panes.find(item => item.id === state.panes.activePaneId) ?? state.panes.panes[0];
        const preferred = { ...pane, renderMode: source?.renderMode ?? pane.renderMode };
        const compatible = canRenderInPane(trace, preferred).allowed ? preferred : pane;
        const placed = paneReducer({ ...created.panes, panes: created.panes.panes.map(item => item.id === pane.id ? compatible : item) }, {
          type: 'ADD_MEMBERSHIP',
          payload: { trace: trace.trace, targetPaneId: pane.id, allTraces: view.allKnownTraces, displayTraces: view.allDisplayTraces },
        });
        if (!placed.tracePaneMap[trace.trace.name]?.includes(pane.id)) return state;
        next = { ...created, panes: placed };
      } else if (action.type === 'ASSIGN_TRACE_TO_PANE') next = {
        ...state,
        panes: paneReducer(state.panes, {
          type: 'ASSIGN_TRACE_TO_PANE',
          payload: { ...action.payload, allTraces: view.allKnownTraces, displayTraces: view.allDisplayTraces },
        }),
      };
      else if (action.type === 'ADD_MEMBERSHIP') next = {
        ...state,
        panes: paneReducer(state.panes, {
          type: 'ADD_MEMBERSHIP',
          payload: { ...action.payload, allTraces: view.allKnownTraces, displayTraces: view.allDisplayTraces },
        }),
      };
      else if (action.type === 'MOVE_MEMBERSHIP') next = {
        ...state,
        panes: paneReducer(state.panes, {
          type: 'MOVE_MEMBERSHIP',
          payload: { ...action.payload, allTraces: view.allKnownTraces, displayTraces: view.allDisplayTraces },
        }),
      };
      else next = { ...state, panes: paneReducer(state.panes, action) };
      break;
    }
  }
  return finishChange(state, next, command);
}

function finishChange(state: WorkspaceState, next: WorkspaceState, command: WorkspaceAction): WorkspaceState {
  if (command.slice !== 'eye-output-result' && next.layout === state.layout
    && next.files === state.files
    && next.traces === state.traces
    && next.panes === state.panes
    && next.markers === state.markers
    && next.lines === state.lines
    && next.analysis === state.analysis
    && next.ui === state.ui) return state;
  const liveFileId = command.slice === 'files'
    && (command.action.type === 'UPDATE_LIVE_NETWORK' || command.action.type === 'UPDATE_LIVE_TRACES')
    ? command.action.payload.fileId
    : null;
  const isLiveUpdate = liveFileId !== null;
  if (command.slice === 'analysis' && command.action.type === 'REMOVE_ANALYSIS') {
    const removedId = command.action.payload.id;
    const removed = state.analysis.analyses.find(item => item.id === removedId);
    if (removed) {
      const derivedTraces = next.traces.derivedTraces.map(trace => {
        if (trace.kind !== 'derived' || (trace.analysisId !== removedId && trace.id !== removed.outputTraceId)) return trace;
        const { analysisId: _analysisId, ...frozen } = trace;
        return {
          ...frozen,
          ...(trace.dn === removed.autoName ? { automaticDisplayName: trace.dn } : {}),
          parameters: { ...trace.parameters, analysisFrozen: true },
        };
      });
      if (derivedTraces.some((trace, index) => trace !== next.traces.derivedTraces[index])) {
        next = { ...next, traces: { ...next.traces, derivedTraces } };
      }
    }
  }
  const analysisInputsChanged = next.analysis.analyses.length !== state.analysis.analyses.length || next.analysis.analyses.some(item => {
    const previous = state.analysis.analyses.find(old => old.id === item.id);
    return !previous
      || JSON.stringify(previous.params) !== JSON.stringify(item.params)
      || JSON.stringify(previous.source) !== JSON.stringify(item.source);
  });
  // An FFT with Range: Visible follows the pan and zoom of its source's pane.
  const viewChanged = (next.lines.paneViews !== state.lines.paneViews || next.panes.tracePaneMap !== state.panes.tracePaneMap)
    && visibleOutputSourceChanged(
      next.analysis.analyses,
      traceView(next.files, next.traces).allKnownTraces,
      state.panes.tracePaneMap,
      next.panes.tracePaneMap,
      state.lines.paneViews,
      next.lines.paneViews,
    );
  const eyeResult = command.slice === 'eye-output-result' ? command : undefined;
  if (eyeResult || next.files !== state.files || next.traces !== state.traces || analysisInputsChanged || viewChanged) {
    next = refreshAnalysisOutputs(next, eyeResult);
  }
  if (eyeResult && next === state) return state;
  if (next.files !== state.files || next.traces !== state.traces) {
    const view = traceView(next.files, next.traces);
    const raw = view.allKnownTraces.filter(trace => trace.kind !== 'derived');
    // Analysis outputs remain ordinary frozen traces when their source or card is removed.
    const protectedTraces = next.traces.derivedTraces.filter(trace => trace.kind === 'derived'
      && (trace.analysisId !== undefined || trace.parameters?.['analysisFrozen'] === true));
    const legacyTraces = next.traces.derivedTraces.filter(trace => !(trace.kind === 'derived'
      && (trace.analysisId !== undefined || trace.parameters?.['analysisFrozen'] === true)));
    const legacy = traceReducer(
      { ...next.traces, derivedTraces: legacyTraces },
      { type: 'RECONCILE', payload: [...raw, ...protectedTraces] }
    );
    const kept = new Map([...legacy.derivedTraces, ...protectedTraces].map(trace => [trace.id, trace]));
    const ordered = next.traces.derivedTraces.flatMap(trace => {
      const item = kept.get(trace.id);
      return item ? [item] : [];
    });
    const reconciled = ordered.length === next.traces.derivedTraces.length
      && ordered.every((trace, index) => trace === next.traces.derivedTraces[index])
      ? next.traces
      : { ...legacy, derivedTraces: ordered };
    const legacyChanged = reconciled !== next.traces;
    const vis = { ...reconciled.vis };
    let changed = false;
    for (const trace of view.allTraces) if (vis[trace.name] === undefined) {
      vis[trace.name] = true;
      changed = true;
    }
    next = { ...next, traces: changed ? { ...reconciled, vis } : reconciled };
    if (legacyChanged) next = refreshAnalysisOutputs(next, eyeResult);
    const known = traceView(next.files, next.traces).allKnownTraces;
    const knownNames = new Set(known.map(trace => trace.name));
    const removed = traceView(state.files, state.traces).allKnownTraces.filter(trace => !knownNames.has(trace.name))
      .map(trace => trace.name);
    if (removed.length) {
      const visibility = { ...next.traces.vis };
      for (const name of removed) delete visibility[name];
      next = {
        ...next,
        traces: { ...next.traces, vis: visibility },
        markers: markerReducer(next.markers, { type: 'REMOVE_MARKERS_FOR_TRACES', payload: removed }),
        ui: {
          ...next.ui,
          selectedTraceName: next.ui.selectedTraceName && removed.includes(next.ui.selectedTraceName) ? null : next.ui.selectedTraceName,
          markerTrace: removed.includes(next.ui.markerTrace) ? '__auto__' : next.ui.markerTrace,
        },
      };
    }
    const outputIds = new Set(next.analysis.analyses.flatMap(card => Object.values(card.outputTraceIds ?? {})));
    if (outputIds.size) {
      // A different source can change a level histogram's X unit. Keep only the
      // memberships that still accept it, and fit any pane whose unit changed.
      const previousOutputs = new Map(state.traces.derivedTraces.map(trace => [trace.id, trace]));
      const changedAxes = known.filter(trace => {
        const previous = previousOutputs.get(trace.id);
        return outputIds.has(trace.id) && previous && traceXGroup(previous) !== traceXGroup(trace);
      });
      if (changedAxes.length) {
        const tracePaneMap = { ...next.panes.tracePaneMap };
        const paneXZooms = { ...next.panes.paneXZooms };
        const entries = known.map(trace => ({ trace, paneIds: tracePaneMap[trace.name] ?? [] }));
        for (const trace of changedAxes) {
          const entry = { trace, paneIds: tracePaneMap[trace.name] ?? [] };
          tracePaneMap[trace.name] = entry.paneIds.filter(id => {
            if (!canPlaceMembership(entry, id, next.panes.panes, entries).allowed) return false;
            delete paneXZooms[id];
            return true;
          });
        }
        next = { ...next, panes: { ...next.panes, tracePaneMap, paneXZooms } };
      }
    }
    next = { ...next, panes: paneReducer(next.panes, { type: 'RECONCILE', payload: known }) };
    if (liveFileId !== null) next = placeNewChannels(state, next, liveFileId);
    const visible = traceView(next.files, next.traces).allTraces;
    if (next.ui.selectedTraceName
      && !visible.some(trace => trace.name === next.ui.selectedTraceName
        && next.traces.vis[trace.name])) next = { ...next, ui: { ...next.ui, selectedTraceName: null } };
  }
  if (next.analysis !== state.analysis || next.panes.panes !== state.panes.panes) {
    const eyes = next.panes.panes.filter(pane => pane.renderMode === 'eye');
    if (eyes.length) {
      const owners = new Set(next.analysis.analyses.flatMap(item =>
        item.toolId === 'eye-diagram' && item.ownedPaneId ? [item.ownedPaneId] : []));
      for (const pane of eyes) if (!owners.has(pane.id)) next = closeEyePane(next, pane.id);
    }
    const remaining = new Set(next.panes.panes.filter(pane => pane.renderMode === 'eye').map(pane => pane.id));
    const analyses = next.analysis.analyses.map(item => item.ownedPaneId && !remaining.has(item.ownedPaneId)
      ? { ...item, ownedPaneId: null }
      : item);
    if (analyses.some((item, index) => item !== next.analysis.analyses[index])) next = { ...next, analysis: { ...next.analysis, analyses } };
  }
  // X link groups hold panes of one X unit only; a pane whose unit changed leaves its group.
  if ((next.panes.panes !== state.panes.panes
    || next.panes.tracePaneMap !== state.panes.tracePaneMap
    || next.files !== state.files
    || next.traces !== state.traces)
    && next.panes.panes.some(pane => pane.xLinkGroup)) {
    const linked = normalizeXLinks(
      next.panes.panes,
      paneXUnits(next.panes.panes, traceView(next.files, next.traces).allKnownTraces, next.panes.tracePaneMap)
    );
    if (linked !== next.panes.panes) next = { ...next, panes: { ...next.panes, panes: [...linked] } };
  }
  // A session snapshot already supplies the original pane order, titles and line placements.
  const restoresLayout = command.slice === 'layout' && command.action.type === 'RESTORE_LAYOUT_SESSION';
  if (!restoresLayout && next.panes.panes !== state.panes.panes) {
    const panes = renumberTitles(next.panes.panes.map((pane, index) => pane.title === '' ? { ...pane, title: defaultTitle(index) } : pane));
    next = {
      ...next,
      panes: { ...next.panes, panes },
      layout: {
        ...next.layout,
        paneOrder: panes.map(p => p.id),
      },
      lines: refLineReducer(next.lines, { type: 'CLEANUP_ORPHANED_LINES', payload: { paneIds: panes.map(p => p.id) } }),
    };
  }
  // A marker's Y comes from its trace, so it is read again whenever the trace's samples change.
  if (next.markers.markers.length > 0 && (next.files !== state.files || next.traces !== state.traces)) {
    const prevById = new Map(traceView(state.files, state.traces).allKnownTraces.map(trace => [trace.id, trace]));
    const updatedByName = new Map(
      traceView(next.files, next.traces).allKnownTraces
        .filter(trace => trace.data.length > 0 && (
          (trace.kind === 'raw' && liveFileId !== null && String(trace.fileId) === liveFileId)
          || (prevById.has(trace.id) && prevById.get(trace.id)?.data !== trace.data)
        ))
        .map(trace => [trace.name, trace])
    );
    if (updatedByName.size > 0) {
      let markersChanged = false;
      const nextMarkers = next.markers.markers.map(marker => {
        const trace = updatedByName.get(marker.trace);
        if (!trace) return marker;
        const placement = placeMarker(trace, marker.requestedFreq ?? marker.freq);
        markersChanged = true;
        return { ...marker, ...placement };
      });
      if (markersChanged) {
        next = { ...next, markers: { ...next.markers, markers: nextMarkers } };
      }
    }
  }
  return isLiveUpdate ? next : { ...next, revision: state.revision + 1 };
}
