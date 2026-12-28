import { closePane, gridAboveLimit } from '../../domain/pane-grid';
import type { MaxGrid } from '../../domain/pane-grid';
import { allocateColourBlindCreated } from '../../domain/trace-colors';
import { newOutputsInFoldedGroups, traceListGroups } from '../../domain/trace-order';
import {
  createTransactionHistory,
  recordTransaction,
  undoTransaction,
  redoTransaction,
} from '../../domain/transaction-history';
import type { RecordTransactionResult, TransactionHistory } from '../../domain/transaction-history';
import type { ToastKind } from '../toast-store';
import { captureLayoutSession, initialWorkspaceState } from './workspace-state';
import type { LayoutSession, WorkspaceState, WorkspaceAction } from './workspace-state';
import { traceView } from '../../domain/workspace/workspace-trace-view';
import { captureWorkspace, restoreWorkspaceMemento, sameValue } from './workspace-memento';
import type { WorkspaceMemento } from './workspace-memento';
import { reducePresetApplication, workspaceReducer } from './workspace-reducer';
import type { FileAction } from '../file-store';
import type { RawFileRecord } from '../../types/file';
import { PLUGIN_TRACES_FORMAT } from '../../domain/plugin-conversion';
import { traceReducer } from '../trace-store';
import { paneName } from '../../domain/line-view';
import { fillModeScreen, fullWorkspaceState, modeSourceOrder, openModeScreen } from './workspace-mode';
import type { PresetApplication } from '../../domain/workspace/workspace-preset';

export interface WorkspaceEngine {
  readonly present: WorkspaceState;
  readonly history: TransactionHistory<WorkspaceMemento>;
  readonly gesture: WorkspaceMemento | null;
  readonly paneSession: PaneSession | null;
  readonly historyNotice: 'pruned' | null;
  readonly toastMessage?: string;
  readonly toastWithoutUndo?: boolean;
  /** One more thing the toast offers beside Undo. */
  readonly toastFollowUp?: ToastFollowUp;
  /** The last reading of every file a device wrote. History entries hold older ones. */
  readonly deviceData?: readonly DeviceData[];
  readonly paneSessionUndo?: { readonly before: LayoutSession; readonly after: LayoutSession; readonly entry: TransactionHistory<WorkspaceMemento>['past'][number] };
  readonly mode?: {
    readonly application: PresetApplication;
    readonly full: WorkspaceState;
    readonly fullHistory: TransactionHistory<WorkspaceMemento>;
    readonly fullDeviceData?: readonly DeviceData[];
  };
}

export interface ToastFollowUp { readonly label: string; readonly command: WorkspaceAction }

interface DeviceData {
  /** File IDs are unique within one workspace only. */
  readonly workspace: object | undefined;
  readonly file: RawFileRecord;
}

interface PaneSession {
  readonly kind: 'layout' | 'link-x';
  readonly snapshot: LayoutSession;
  readonly before: WorkspaceMemento;
  readonly selection?: { readonly ids: readonly string[]; readonly anchor: string };
}

export type WorkspaceEngineAction =
  | { type: 'enter-mode' | 'update-mode'; application: PresetApplication }
  | { type: 'leave-mode' }
  | { type: 'change'; command: WorkspaceAction; record?: boolean; toastMessage?: string; toastKind?: ToastKind; toastFollowUp?: ToastFollowUp }
  | { type: 'commit-gesture'; toastMessage?: string }
  | { type: 'begin-layout' | 'finish-layout' | 'cancel-layout' | 'finish-link-x' | 'cancel-link-x' | 'finish-pane-session' }
  | { type: 'begin-link-x'; selection?: PaneSession['selection'] }
  | { type: 'undo-toast'; entry: TransactionHistory<WorkspaceMemento>['past'][number] }
  | { type: 'undo-pane-session-toast'; session: NonNullable<WorkspaceEngine['paneSessionUndo']> }
  | { type: 'undo' | 'redo' | 'begin-gesture' | 'cancel-gesture' | 'clear-notice' };

export function initialWorkspaceEngine(): WorkspaceEngine {
  return { present: initialWorkspaceState(), history: createTransactionHistory<WorkspaceMemento>(), gesture: null, paneSession: null, historyNotice: null };
}

function isLiveFileAction(action: FileAction): boolean {
  return action.type === 'SET_LIVE_FILE' || action.type === 'UPDATE_LIVE_NETWORK' || action.type === 'UPDATE_LIVE_TRACES';
}

function isLiveCommand(command: WorkspaceAction): boolean {
  if (command.slice === 'files') return isLiveFileAction(command.action);
  if (command.slice === 'transaction') {
    return command.actions.every(item => item.slice === 'files' && isLiveFileAction(item.action));
  }
  return false;
}

function liveUpdateToRestore(fileId: string, current: RawFileRecord | undefined, restored: RawFileRecord | undefined): FileAction | null {
  if (!current || !restored) return null;
  if (current.touchstoneNetwork && (current.touchstoneNetwork !== restored.touchstoneNetwork || current.meta !== restored.meta)) {
    return { type: 'UPDATE_LIVE_NETWORK', payload: { fileId, network: current.touchstoneNetwork, meta: current.meta } };
  }
  if (current.format === PLUGIN_TRACES_FORMAT && (current.datasets !== restored.datasets || current.meta !== restored.meta)) {
    return { type: 'UPDATE_LIVE_TRACES', payload: { fileId, reading: current } };
  }
  return null;
}

/** Note the newest reading of each live file. A disconnect or a removal ends the live flag, but undo must still keep it. */
function noteDeviceData(engine: WorkspaceEngine): WorkspaceEngine {
  const { present, deviceData = [] } = engine;
  const workspace = present.workspaceIdentity;
  let next = deviceData;
  for (const fileId of present.files.liveFileIds ?? []) {
    const file = present.files.files.find(item => String(item.id) === fileId);
    if (!file) continue;
    const known = next.find(item => item.workspace === workspace && String(item.file.id) === fileId);
    if (known?.file === file) continue;
    next = [...next.filter(item => item !== known), { workspace, file }];
  }
  return next === deviceData ? engine : { ...engine, deviceData: next };
}

function modeDeviceData(engine: WorkspaceEngine, prior: readonly DeviceData[] = []): readonly DeviceData[] {
  const { deviceData = [] } = noteDeviceData(engine);
  return [...prior.filter(item => !deviceData.some(current =>
    current.workspace === item.workspace && current.file.id === item.file.id)), ...deviceData];
}

/** Forget readings that no history entry can bring back. */
function pruneDeviceData(deviceData: readonly DeviceData[] | undefined, { past }: TransactionHistory<WorkspaceMemento>): readonly DeviceData[] | undefined {
  const kept = deviceData?.filter(({ workspace, file }) => past.some(entry => [entry.before, entry.after].some(memento =>
    memento.workspaceIdentity === workspace && memento.files.files.some(item => String(item.id) === String(file.id)))));
  return kept?.length ? kept : undefined;
}

/** The newest reading of every device file in the memento's workspace. */
function latestReadings({ present, deviceData = [] }: WorkspaceEngine, memento: WorkspaceMemento): Map<string, RawFileRecord> {
  const latest = new Map(deviceData.filter(item => item.workspace === memento.workspaceIdentity).map(({ file }) => [String(file.id), file]));
  if (present.workspaceIdentity !== memento.workspaceIdentity) return latest;
  for (const fileId of present.files.liveFileIds ?? []) {
    const file = present.files.files.find(item => String(item.id) === fileId);
    if (file) latest.set(fileId, file);
  }
  return latest;
}

function restoreKeepingReadings(engine: WorkspaceEngine, memento: WorkspaceMemento): WorkspaceState {
  let restored = restoreWorkspaceMemento(engine.present, memento);
  for (const [fileId, file] of latestReadings(engine, memento)) {
    const action = liveUpdateToRestore(fileId, file, restored.files.files.find(item => String(item.id) === fileId));
    if (!action) continue;
    const live = (restored.files.liveFileIds ?? []).includes(fileId);
    const setLive = (value: boolean): FileAction => ({ type: 'SET_LIVE_FILE', payload: { fileId, live: value } });
    // Only live files accept a reading.
    for (const step of live ? [action] : [setLive(true), action, setLive(false)]) {
      restored = workspaceReducer(restored, { slice: 'files', action: step });
    }
  }
  return restored;
}

function syncMementoWithReadings(engine: WorkspaceEngine, memento: WorkspaceMemento): WorkspaceMemento {
  const needsSync = [...latestReadings(engine, memento)].some(([fileId, file]) =>
    liveUpdateToRestore(fileId, file, memento.files.files.find(item => String(item.id) === fileId)) !== null);
  return needsSync ? captureWorkspace(restoreKeepingReadings(engine, memento)) : memento;
}

function isPluginRunCommand(command: WorkspaceAction): boolean {
  return command.slice === 'analysis'
    && (command.action.type === 'SET_PLUGIN_ANALYSIS_RUN' || command.action.type === 'RETRY_PLUGIN_ANALYSIS');
}

function recordable(command: WorkspaceAction): boolean {
  if (isLiveCommand(command)) return false;
  if (command.slice === 'layout') return true;
  if (command.slice === 'remove-pane'
    || command.slice === 'plugin-preset'
    || command.slice === 'open-data'
    || command.slice === 'transaction'
    || command.slice === 'restore'
    || command.slice === 'deleteTrace'
    || command.slice === 'plotTraces'
    || command.slice === 'placeTraces'
    || command.slice === 'load') return true;
  if (command.slice === 'files') return true;
  if (command.slice === 'traces') return command.action.type !== 'RECONCILE';
  if (command.slice === 'panes') return command.action.type !== 'RECONCILE';
  if (command.slice === 'markers') return !['ARM', 'SET_TRACE', 'SET_SELECTED_IDX'].includes(command.action.type);
  if (command.slice === 'lines') return ![
    'SET_MODE',
    'SET_SELECTED',
    'SET_HOVERED',
    'SET_PANE_VIEW',
    'CLEANUP_ORPHANED_LINES',
  ].includes(command.action.type);
  if (command.slice === 'analysis') return command.action.type !== 'SET_HIGHLIGHTED_PEAK';
  if (command.slice === 'ui') return command.action.type === 'SET'
    && ['traceColors', 'traceInterpolations', 'noiseFilter', 'noiseSource', 'ip3Gain'].includes(command.action.payload.key);
  return false;
}

function workspaceLoadLimit(state: WorkspaceState, command: WorkspaceAction): MaxGrid | undefined {
  if (command.slice === 'load' || (command.slice === 'open-data' && command.workspace)) return command.maxGrid ?? 4;
  if (command.slice !== 'files') return undefined;
  const { action } = command;
  if ((action.type === 'RESOLVE_WIZARD' || action.type === 'RESOLVE_BINARY_WIZARD')
    && state.files.wizardQueue.some(entry => entry.id === action.payload.id && entry.pendingBatch?.workspace)) return command.maxGrid ?? 4;
  return undefined;
}

function revealNewOutputs(previous: WorkspaceState, next: WorkspaceState): WorkspaceState {
  const folded = next.traces.foldedTraceIds;
  if (!folded?.length || (previous.traces.derivedTraces === next.traces.derivedTraces
    && previous.analysis.analyses === next.analysis.analyses)) return next;
  const groups = traceListGroups(traceView(next.files, next.traces).allTraces, next.analysis.analyses, next.traces.listOrder, folded);
  const revealed = newOutputsInFoldedGroups(groups, previous.traces.derivedTraces, previous.analysis.analyses);
  if (!revealed.length) return next;
  return {
    ...next,
    traces: traceReducer(next.traces, {
      type: 'SET_TRACE_OUTPUTS_FOLDED',
      payload: { traceIds: revealed.map(group => group.parentId), folded: false },
    }),
    ui: { ...next.ui, outputHighlights: revealed.flatMap(group => group.keys) },
  };
}

export function workspaceEngineReducer(engine: WorkspaceEngine, action: WorkspaceEngineAction): WorkspaceEngine {
  const { mode } = engine;
  if (action.type === 'enter-mode') {
    if (mode) return engine;
    const ready = workspaceEngineReducer(finishPaneSession(engine), { type: 'commit-gesture' });
    const application = { ...action.application, sourceOrder: modeSourceOrder(ready.present, action.application) };
    return {
      ...ready, present: openModeScreen(ready.present, application),
      history: createTransactionHistory(ready.history.limits),
      mode: { application, full: ready.present, fullHistory: ready.history, fullDeviceData: ready.deviceData },
      toastMessage: undefined, toastFollowUp: undefined, paneSessionUndo: undefined,
    };
  }
  if (action.type === 'update-mode') {
    if (!mode || mode.application.key !== action.application.key) return engine;
    const { updateInputs, ...input } = action.application;
    const application = { ...input, sourceOrder: mode.application.sourceOrder };
    const present = updateInputs
      ? reducePresetApplication(engine.present, { slice: 'plugin-preset', application: action.application }).state
      : fillModeScreen(engine.present, application);
    return { ...engine, present, mode: { ...mode, application } };
  }
  if (action.type === 'leave-mode') {
    if (!mode) return engine;
    const { full, application, fullHistory, fullDeviceData } = mode;
    const present = fullWorkspaceState(engine.present, full, application);
    const history = recordTransaction(fullHistory, captureWorkspace(full), captureWorkspace(present), sameValue).history;
    return {
      ...engine, present, history, mode: undefined, gesture: null, paneSession: null,
      deviceData: pruneDeviceData(modeDeviceData(engine, fullDeviceData), history),
      toastMessage: undefined, toastFollowUp: undefined, paneSessionUndo: undefined,
    };
  }
  if (mode && action.type === 'begin-layout') return engine;
  return reduceWorkspaceEngine(engine, action);
}

function reduceWorkspaceEngine(engine: WorkspaceEngine, action: WorkspaceEngineAction): WorkspaceEngine {
  if (action.type === 'clear-notice') return { ...engine, historyNotice: null, toastMessage: undefined, toastWithoutUndo: undefined, toastFollowUp: undefined, paneSessionUndo: undefined };
  if (action.type === 'begin-layout') return beginPaneSession(engine, 'layout');
  if (action.type === 'begin-link-x') return beginPaneSession(engine, 'link-x', action.selection);
  if (action.type === 'finish-pane-session') return finishPaneSession(engine);
  if (action.type === 'finish-layout' || action.type === 'finish-link-x') {
    return engine.paneSession?.kind === (action.type === 'finish-layout' ? 'layout' : 'link-x') ? finishPaneSession(engine) : engine;
  }
  if (action.type === 'cancel-layout' || action.type === 'cancel-link-x') {
    return cancelPaneSession(engine, action.type === 'cancel-layout' ? 'layout' : 'link-x');
  }
  if (action.type === 'undo-toast') {
    if (engine.history.past.at(-1) !== action.entry || engine.gesture || engine.paneSession) return engine;
    return workspaceEngineReducer(engine, { type: 'undo' });
  }
  if (action.type === 'undo-pane-session-toast') return undoPaneSessionToast(engine, action.session);
  if (engine.paneSession && (action.type === 'begin-gesture' || action.type === 'undo' || action.type === 'redo')) {
    return workspaceEngineReducer(finishPaneSession(engine), action);
  }
  if (action.type === 'begin-gesture') return engine.gesture ? engine : { ...engine, gesture: captureWorkspace(engine.present) };
  if (action.type === 'cancel-gesture') return engine.gesture
    ? { ...engine, present: restoreKeepingReadings(engine, engine.gesture), gesture: null }
    : engine;
  if (action.type === 'commit-gesture') {
    if (!engine.gesture) return engine;
    const before = syncMementoWithReadings(engine, engine.gesture);
    const result = recordTransaction(engine.history, before, captureWorkspace(engine.present), sameValue);
    // A new action normally clears redo; only past entries were evicted by the limit.
    return {
      ...engine,
      gesture: null,
      toastMessage: result.outcome === 'noop' ? undefined : action.toastMessage,
      paneSessionUndo: undefined,
      history: result.history,
      historyNotice: historyNotice(result),
    };
  }
  if (action.type === 'undo' || action.type === 'redo') {
    engine = noteDeviceData(engine);
    const current = engine.gesture ? restoreKeepingReadings(engine, engine.gesture) : engine.present;
    const moved = action.type === 'undo'
      ? undoTransaction(engine.history, captureWorkspace(current))
      : redoTransaction(engine.history, captureWorkspace(current));
    const restored = moved.state ? restoreKeepingReadings({ ...engine, present: current }, moved.state) : current;
    return {
      ...engine,
      present: engine.mode && moved.state ? fillModeScreen(restored, engine.mode.application) : restored,
      history: moved.history,
      gesture: null,
      historyNotice: moved.outcome === 'moved-pruned' ? 'pruned' : null,
      toastMessage: undefined,
      toastFollowUp: undefined,
      paneSessionUndo: undefined,
    };
  }
  if (action.type !== 'change') return engine;
  let { mode } = engine;
  const command = mode && action.command.slice === 'open-data'
    ? { ...action.command, targetPaneId: null } : action.command;
  if (mode && (command.slice === 'layout' || command.slice === 'remove-pane' || command.slice === 'plugin-preset')) return engine;
  if (isPluginRunCommand(command)) {
    const present = workspaceReducer(engine.present, command);
    return present === engine.present ? engine : { ...engine, present };
  }
  if (engine.paneSession && (armsPlacementTool(command) || command.slice === 'plugin-preset')) engine = finishPaneSession(engine);
  const maxGrid = workspaceLoadLimit(engine.present, command);
  const preset = command.slice === 'plugin-preset' ? reducePresetApplication(engine.present, command) : undefined;
  let changed = preset?.state ?? workspaceReducer(engine.present, command);
  if (mode && changed.workspaceIdentity !== engine.present.workspaceIdentity) {
    // Loading replaces the backing workspace while keeping the selected tool open.
    const input = { ...mode.application, bindings: {}, sourceOrder: undefined };
    const application = { ...input, sourceOrder: modeSourceOrder(changed, input) };
    const present = openModeScreen(changed, application);
    const full = fullWorkspaceState(present, changed, application);
    const beforeLoad = captureWorkspace(fullWorkspaceState(engine.present, mode.full, mode.application));
    const beforeHistory = recordTransaction(mode.fullHistory, captureWorkspace(mode.full), beforeLoad, sameValue).history;
    const fullHistory = recordTransaction(beforeHistory, beforeLoad, captureWorkspace(full), sameValue).history;
    return {
      ...engine, present,
      history: createTransactionHistory(engine.history.limits),
      mode: { ...mode, application, full, fullHistory, fullDeviceData: modeDeviceData(engine, mode.fullDeviceData) },
      gesture: null, paneSession: null, toastMessage: 'Opened workspace',
      toastWithoutUndo: true, toastFollowUp: undefined, paneSessionUndo: undefined,
    };
  }
  if (mode) {
    const paneOrderChanged = !sameValue(changed.layout.paneOrder, engine.present.layout.paneOrder);
    const dataChanged = changed.files.files !== engine.present.files.files
      || changed.traces.derivedTraces !== engine.present.traces.derivedTraces;
    if (paneOrderChanged && !dataChanged) return engine;
    if (paneOrderChanged) changed = { ...changed, panes: engine.present.panes, layout: engine.present.layout };
    if (dataChanged) {
      const application = { ...mode.application, sourceOrder: modeSourceOrder(changed, mode.application) };
      mode = { ...mode, application };
      engine = { ...engine, mode };
      changed = fillModeScreen(changed, application);
    }
  }
  const reduced = maxGrid || command.slice === 'restore' ? changed : revealNewOutputs(engine.present, changed);
  const slots = Object.fromEntries(allocateColourBlindCreated(
    traceView(reduced.files, reduced.traces).allKnownTraces,
    new Map(Object.entries(reduced.ui.traceHueSlots))
  ));
  const next = sameValue(slots, reduced.ui.traceHueSlots) ? reduced : { ...reduced, ui: { ...reduced.ui, traceHueSlots: slots } };
  if (next === engine.present) return preset?.warnings.length
    ? { ...engine, toastMessage: preset.warnings.join(' '), toastWithoutUndo: true, paneSessionUndo: undefined, toastFollowUp: undefined }
    : engine;
  if (!isLiveCommand(command) || next.files.liveFileIds !== engine.present.files.liveFileIds) engine = noteDeviceData(engine);
  if (isSessionEdit(engine.paneSession, command)) return { ...engine, present: next };
  const namedCreation = command.slice === 'analysis' && (
    (command.action.type === 'CREATE_ANALYSIS_OUTPUT' && command.action.payload.key !== undefined)
    || (command.action.type === 'ADD_ANALYSIS' && command.action.payload.outputKey !== undefined)
  );
  const created = namedCreation && next.traces.derivedTraces.length > engine.present.traces.derivedTraces.length
    ? next.traces.derivedTraces.at(-1) : undefined;
  if (namedCreation && !created && next.analysis === engine.present.analysis) return { ...engine, present: next };
  if (engine.gesture || isLiveCommand(command) || !(action.record ?? recordable(command))) return { ...engine, present: next };
  // Keep imports and other workspace edits outside the session so Esc cannot roll them back.
  if (engine.paneSession) engine = finishPaneSession(engine);
  const result = recordTransaction(engine.history, captureWorkspace(engine.present), captureWorkspace(next), sameValue);
  // A toast is raised only for the kinds in the toast policy; any other change stays silent.
  let toastMessage = action.toastKind ? action.toastMessage : undefined;
  if (command.slice === 'plugin-preset' && !command.application.updateInputs) {
    toastMessage = [`${command.application.preset.name} applied.`, ...(preset?.warnings ?? [])].join(' ');
  }
  let toastFollowUp = toastMessage ? action.toastFollowUp : undefined;
  if (command.slice === 'analysis' && command.action.type === 'ADD_PLUGIN_ANALYSIS_TRACES' && next.files.files.length > engine.present.files.files.length) {
    toastMessage = 'Added analysis traces';
  }
  if (created) {
    const paneId = next.panes.tracePaneMap[created.name]?.[0];
    const inNewPane = paneId && !engine.present.panes.panes.some(pane => pane.id === paneId);
    toastMessage = paneId
      ? `${created.dn} added to ${inNewPane ? 'new ' : ''}${paneName(next.panes.panes, paneId)}`
      : `${created.dn} · Not in a pane`;
  }
  if (command.slice === 'files' && (command.action.type === 'RESOLVE_WIZARD' || command.action.type === 'RESOLVE_BINARY_WIZARD')) {
    // A wizard finishes the open, so a file it read with a warning is announced like any other.
    const before = new Set(engine.present.files.files.map(file => String(file.id)));
    const added = next.files.files.filter(file => !before.has(String(file.id)) && !file.error);
    const warnings = importWarnings(added);
    const openedOnly = engine.present.files.wizardQueue.some(entry => entry.targetPaneId === null && !next.files.wizardQueue.includes(entry));
    if (!mode && openedOnly && added.length) {
      toastMessage = openedOnlyMessage(added);
      toastFollowUp = plotFollowUp(next, added, command.maxGrid ?? 4);
    }
    if (warnings.length) toastMessage = [toastMessage ?? openedMessage(undefined, added.length), ...warnings].join('. ');
  }
  if (command.slice === 'open-data') {
    const ids = new Set(command.inputs.map(input => input.id));
    const added = next.files.files.filter(file => ids.has(String(file.id)) && !file.error);
    const opened = added.length;
    const failed = Math.max(0, next.files.importErrors.length - engine.present.files.importErrors.length);
    toastMessage = opened || failed || command.workspace
      ? [
        command.workspace ? 'Opened workspace' : '',
        opened ? !mode && command.targetPaneId === null ? openedOnlyMessage(added) : openedMessage(command.source, opened) : '',
        failed ? `${failed} failed` : '',
      ].filter(Boolean).join(' - ') || undefined
      : undefined;
    if (opened && !mode && command.targetPaneId === null) toastFollowUp = plotFollowUp(next, added, command.maxGrid);
    // A live device reports in its own card.
    const warnings = command.source === 'device' ? [] : importWarnings(added);
    if (warnings.length) toastMessage = [toastMessage, ...warnings].filter(Boolean).join('. ');
  }
  if (command.slice === 'remove-pane') {
    const index = engine.present.panes.panes.findIndex(pane => pane.id === command.targetPaneId);
    if (engine.present.panes.panes[index]?.renderMode === 'eye') {
      toastMessage = 'Eye pane closed. Show it again from the Eye card or drag the card onto a pane.';
    } else if (closePane(engine.present.layout.grid, index).outcome === 'cleared') {
      toastMessage = `Pane ${index + 1} was cleared, not closed: no neighbour fits its space. Use Edit layout to merge or delete it.`;
    }
  }
  const grid = next.layout.grid;
  if (maxGrid && next.layout !== engine.present.layout && gridAboveLimit(grid, maxGrid)) {
    toastMessage = `This workspace uses a ${grid.cols} × ${grid.rows} grid, above your ${maxGrid} × ${maxGrid} limit. It opens as saved; raise the limit in Settings › Experimental to grow it.`;
  }
  const nextToast = result.outcome === 'noop' ? undefined : toastMessage;
  return {
    present: next,
    mode,
    history: result.history,
    deviceData: pruneDeviceData(engine.deviceData, result.history),
    gesture: null,
    historyNotice: historyNotice(result),
    paneSession: null,
    toastMessage: nextToast ?? (engine.paneSessionUndo ? engine.toastMessage : undefined),
    toastFollowUp: nextToast ? toastFollowUp : undefined,
    paneSessionUndo: nextToast ? undefined : engine.paneSessionUndo,
  };
}

function importWarnings(files: WorkspaceState['files']['files']): string[] {
  return files.flatMap(file => {
    const warning = file.meta['Import warning'];
    return typeof warning === 'string' ? [`${file.fileName}: ${warning}`] : [];
  });
}

/** A device's first reading shows in its card, so it is not announced as an opened file. */
function openedMessage(source: 'device' | 'capture' | undefined, count: number): string {
  if (source) return source === 'capture' ? 'Captured to Files' : '';
  return `Opened ${count} file${count === 1 ? '' : 's'}`;
}

/** Files dropped on the left panel are listed, not plotted. */
function openedOnlyMessage(files: WorkspaceState['files']['files']): string {
  const first = files[0];
  return `${files.length === 1 && first ? `${first.fileName} opened` : openedMessage(undefined, files.length)}, nothing plotted yet`;
}

function plotFollowUp(state: WorkspaceState, files: WorkspaceState['files']['files'], maxGrid: MaxGrid): ToastFollowUp | undefined {
  const traceNames = traceView({ ...state.files, files: [...files] }, { derivedTraces: [], vis: state.traces.vis }).allTraces
    .map(trace => trace.name).filter(name => !state.panes.tracePaneMap[name]?.length);
  return traceNames.length ? { label: 'Plot', command: { slice: 'placeTraces', traceNames, maxGrid } } : undefined;
}

function historyNotice(result: RecordTransactionResult<WorkspaceMemento>): WorkspaceEngine['historyNotice'] {
  return result.prunedPast ? 'pruned' : null;
}

function paneSessionFor(present: WorkspaceState, kind: PaneSession['kind'], selection?: PaneSession['selection']): PaneSession {
  return { kind, selection, snapshot: captureLayoutSession(present), before: captureWorkspace(present) };
}

function beginPaneSession(engine: WorkspaceEngine, kind: PaneSession['kind'], selection?: PaneSession['selection']): WorkspaceEngine {
  if (engine.paneSession?.kind === kind) return engine;
  const finished = finishPaneSession(engine);
  const ready = finished.gesture ? workspaceEngineReducer(finished, { type: 'commit-gesture' }) : finished;
  const present = workspaceReducer(ready.present, { slice: 'transaction', actions: [
    { slice: 'markers', action: { type: 'ARM', payload: null } },
    { slice: 'lines', action: { type: 'SET_MODE', payload: null } },
  ] });
  return { ...ready, present, paneSession: paneSessionFor(present, kind, selection) };
}

function cancelPaneSession(engine: WorkspaceEngine, kind: PaneSession['kind']): WorkspaceEngine {
  const session = engine.paneSession;
  if (session?.kind !== kind) return engine;
  const present = paneSessionChanged(session, engine.present) ? workspaceReducer(engine.present, {
    slice: 'layout', action: { type: 'RESTORE_LAYOUT_SESSION', snapshot: session.snapshot },
  }) : engine.present;
  return { ...engine, present, paneSession: null };
}

function undoPaneSessionToast(
  engine: WorkspaceEngine,
  session: NonNullable<WorkspaceEngine['paneSessionUndo']>,
): WorkspaceEngine {
  const { before, after, entry } = session;
  if (engine.gesture || !engine.history.past.includes(entry)) return engine;
  const active = engine.paneSession;
  if (active) {
    if (paneSessionChanged(active, engine.present)) return engine;
    const idle = { ...engine, paneSession: null };
    const restored = undoPaneSessionToast(idle, session);
    if (restored === idle) return engine;
    return { ...restored, paneSession: paneSessionFor(restored.present, active.kind, active.selection) };
  }
  if (engine.history.past.at(-1) === entry) {
    const undone = workspaceEngineReducer(engine, { type: 'undo' });
    const { present } = undone;
    return { ...undone, present: {
      ...present,
      markers: { ...present.markers, armed: engine.present.markers.armed },
      lines: {
        ...present.lines,
        refMode: engine.present.lines.refMode,
        ...preserveSessionView(engine.present, { panes: present.panes, refLines: present.lines.refLines }),
      },
    } };
  }
  // A search may edit markers immediately after finishing a pane session. Keep those edits when restoring it.
  const current = captureLayoutSession(engine.present);
  if (current.layout !== after.layout || current.panes !== after.panes || current.refLines !== after.refLines) return engine;
  return workspaceEngineReducer(engine, { type: 'change', command: {
    slice: 'layout', action: { type: 'RESTORE_LAYOUT_SESSION', snapshot: {
      ...before, ...preserveSessionView(engine.present, before),
    } },
  } });
}

function armsPlacementTool(command: WorkspaceAction): boolean {
  return (command.slice === 'markers' && command.action.type === 'ARM' && command.action.payload !== null)
    || (command.slice === 'lines' && command.action.type === 'SET_MODE' && command.action.payload !== null);
}

function isSessionEdit(session: PaneSession | null, command: WorkspaceAction): boolean {
  if (session?.kind === 'layout') return command.slice === 'layout';
  return session?.kind === 'link-x' && command.slice === 'panes'
    && (command.action.type === 'SET_X_LINK_GROUP' || command.action.type === 'UNLINK_X_PANES');
}

function preserveSessionView(current: WorkspaceState, restored: Pick<LayoutSession, 'panes' | 'refLines'>) {
  const selected = current.lines.selectedRefLineId;
  const paneIds = new Set(restored.panes.panes.map(pane => pane.id));
  return {
    selectedRefLineId: restored.refLines.some(line => line.id === selected) ? selected : null,
    paneViews: Object.fromEntries(Object.entries(current.lines.paneViews).filter(([id]) => paneIds.has(id))),
  };
}

function paneSessionChanged({ kind, snapshot }: PaneSession, present: WorkspaceState): boolean {
  if (kind === 'layout') return snapshot.layout !== present.layout;
  return !sameValue(snapshot.panes.panes, present.panes.panes) || !sameValue(snapshot.panes.paneXZooms, present.panes.paneXZooms);
}

function finishPaneSession(engine: WorkspaceEngine): WorkspaceEngine {
  const session = engine.paneSession;
  if (!session) return engine;
  const { before, snapshot, kind } = session;
  if (!paneSessionChanged(session, engine.present)) return { ...engine, paneSession: null };
  const syncedBefore = syncMementoWithReadings(engine, before);
  const result = recordTransaction(engine.history, syncedBefore, captureWorkspace(engine.present), sameValue);
  const entry = result.outcome === 'recorded' ? result.history.past.at(-1) : undefined;
  return {
    ...engine, paneSession: null, history: result.history,
    historyNotice: historyNotice(result),
    toastMessage: result.outcome === 'noop' ? undefined : kind === 'layout' ? 'Layout applied' : 'Link groups saved',
    paneSessionUndo: entry ? { before: snapshot, after: captureLayoutSession(engine.present), entry } : undefined,
  };
}
