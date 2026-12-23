import type { FileState } from '../file-store';
import type { TraceState } from '../trace-store';
import { paneReducer } from '../pane-store';
import type { PaneState } from '../pane-store';
import { markerReducer } from '../marker-store';
import type { MarkerState } from '../marker-store';
import type { RefLineState } from '../ref-line-store';
import { analysisReducer } from '../analysis-store';
import type { AnalysisState } from '../analysis-store';
import type { UiState } from '../ui-store';
import type { WorkspaceState } from './workspace-state';
import { refreshRestoredEyeOutputs } from './workspace-analysis';

/** A history entry retains real immutable slices, without browser preferences or transient tools. */
export interface WorkspaceMemento {
  readonly workspaceIdentity?: object;
  readonly files: FileState;
  readonly traces: TraceState;
  readonly panes: PaneState;
  readonly markers: MarkerState['markers'];
  readonly lines: RefLineState['refLines'];
  readonly analysis: AnalysisState;
  readonly layout: WorkspaceState['layout'];
  readonly ui: Pick<UiState, 'traceColors' | 'traceHueSlots' | 'traceInterpolations' | 'noiseFilter' | 'noiseSource' | 'ip3Gain' | 'selectedTraceName'>;
}

/** Open-batch wizards and Edit columns are not workspace content: undo neither records nor restores them. */
function transientWizard(entry: FileState['wizardQueue'][number]): boolean {
  return !!entry.pendingBatch || entry.mode === 'edit';
}

export function captureWorkspace(state: WorkspaceState): WorkspaceMemento {
  const { traceColors, traceHueSlots, traceInterpolations, noiseFilter, noiseSource, ip3Gain, selectedTraceName } = state.ui;
  const { liveFileIds: _liveFileIds, ...restFiles } = state.files;
  const { pluginRuns: _pluginRuns, ...analysis } = state.analysis;
  return {
    files: {
      ...restFiles,
      importErrors: state.files.importErrors.map(({ wizardFallback: _wf, ...error }) => error),
      wizardQueue: state.files.wizardQueue.filter(entry => !transientWizard(entry)),
    },
    traces: state.traces,
    panes: state.panes,
    markers: state.markers.markers,
    lines: state.lines.refLines,
    analysis: { ...analysis, highlightedPeak: null },
    workspaceIdentity: state.workspaceIdentity,
    layout: state.layout,
    ui: { traceColors, traceHueSlots, traceInterpolations, noiseFilter, noiseSource, ip3Gain, selectedTraceName },
  };
}

export function sameWorkspaceMemento(a: WorkspaceMemento, b: WorkspaceMemento): boolean {
  return a.files === b.files
    && a.traces === b.traces
    && a.panes === b.panes
    && a.markers === b.markers
    && a.lines === b.lines
    && sameValue(a.analysis, b.analysis)
    && a.layout === b.layout
    && a.ui.traceColors === b.ui.traceColors
    && a.ui.traceInterpolations === b.ui.traceInterpolations
    && a.ui.noiseFilter === b.ui.noiseFilter
    && a.ui.noiseSource === b.ui.noiseSource
    && a.ui.ip3Gain === b.ui.ip3Gain
    && a.ui.selectedTraceName === b.ui.selectedTraceName;
}

export function restoreWorkspaceMemento(state: WorkspaceState, memento: WorkspaceMemento): WorkspaceState {
  const restoredIds = new Set(memento.files.files.map(file => String(file.id)));
  const sameWorkspace = state.workspaceIdentity === memento.workspaceIdentity;
  const liveFileIds = sameWorkspace ? (state.files.liveFileIds ?? []).filter(id => restoredIds.has(id)) : [];
  const currentPluginCards = new Map(state.analysis.analyses.filter(card => card.plugin).map(card => [card.id, card]));
  const analyses = sameWorkspace ? memento.analysis.analyses.map(card => {
    const current = currentPluginCards.get(card.id);
    const result = current?.plugin?.result;
    return card.plugin && result && sameValue(current.source, card.source) && sameValue(current.params, card.params) ? { ...card, plugin: { ...card.plugin, result } } : card;
  }) : memento.analysis.analyses;
  const pluginRuns = sameWorkspace && state.analysis.pluginRuns
    ? Object.fromEntries(analyses.flatMap(card => {
      const status = state.analysis.pluginRuns?.[card.id];
      return card.plugin && status ? [[card.id, status]] : [];
    })) : undefined;
  return refreshRestoredEyeOutputs({
    ...state,
    workspaceIdentity: memento.workspaceIdentity,
    files: {
      ...memento.files,
      ...(liveFileIds.length ? { liveFileIds } : {}),
      wizardQueue: [...memento.files.wizardQueue, ...state.files.wizardQueue.filter(transientWizard)],
    },
    traces: memento.traces,
    panes: paneReducer(state.panes, { type: 'RESTORE', payload: memento.panes }),
    markers: markerReducer(state.markers, {
      type: 'RESTORE',
      payload: { ...state.markers, markers: memento.markers, armed: null, selectedMkrIdx: -1 },
    }),
    lines: {
      ...state.lines,
      refLines: memento.lines,
      refMode: null,
      selectedRefLineId: null,
    },
    analysis: analysisReducer(state.analysis, { type: 'RESTORE', payload: { ...memento.analysis, analyses, pluginRuns } }),
    ui: {
      ...state.ui,
      ...memento.ui,
      paneAssignmentWarning: null,
      paneHighlight: null,
      outputHighlights: null,
      activeWizard: null,
    },
    layout: memento.layout,
    revision: state.revision + 1,
  });
}

/** Recursive comparison short-circuits structurally shared samples and handles no-op wrapper copies. */
export function sameValue(a: unknown, b: unknown, seen = new WeakMap<object, object>()): boolean {
  if (Object.is(a, b)) return true;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) return false;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (seen.has(a)) return seen.get(a) === b;
  seen.set(a, b);
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length
    && keysA.every(key => Object.prototype.hasOwnProperty.call(b, key)
      && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], seen));
}
