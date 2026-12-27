import { withTraceUnit } from '../domain/trace-units';
import type { UnitAxis } from '../domain/trace-units';
import React, { createContext, useContext, useReducer } from 'react';
import type { FileMetadata, RawFileRecord, WizardConfig, ParsedFile } from '../types/file';
import type { OpenChoice } from '../types/open-files-plan';
import type { WorkspaceSnapshotV5 } from '../types/workspace-v5';
import type { MixedModeConfig, TouchstoneFamily, TouchstoneNetwork, TouchstoneView, TouchstoneSelectionState } from '../types/touchstone';
import { makeDefaultTouchstoneState, touchstoneStateFromFile, reconcileTouchstoneFileSelections, appendTouchstoneDisplayTrace, recomputeMixedModeFile, updateNetworkFile } from '../domain/touchstone/selections';
import type { InterpolationStrategy } from '../types/interpolation';
import { parseMeasurementFile } from '../domain/parsers/parse-file';
import { classify } from '../domain/parsers/classifier';
import { parseTabularFile } from '../domain/parsers/tabular';
import { detectTabular } from '../domain/parsers/tabular-detect';
import { BINARY_SNIFF_BYTES, detectBinarySignature } from '../domain/parsers/binary-detect';
import { decodeMeasurementText } from '../domain/text-decoding';
import { defaultBinaryConfig } from '../domain/parsers/raw-binary';
import type { BinaryImportConfig } from '../domain/parsers/raw-binary';
import type { TraceDomain } from '../types/trace';

/**
 * Settings that reproduce an import made before the wizard recorded its settings:
 * the detected layout with the columns that were actually imported, values and units read as before.
 */
function lastImportConfig(text: string, yCols: readonly number[] | undefined, domain: TraceDomain | undefined): WizardConfig {
  const { xUnit: _xUnit, yUnit: _yUnit, ...detected } = detectTabular(text).config;
  return { ...detected, xMult: 1, yMult: 1, ...(yCols?.length ? { yCols: yCols.filter(col => col !== detected.xCol) } : {}), ...(domain ? { domain } : {}) };
}
import { adaptDisplayTracesToLegacyTraces } from '../domain/display-trace-adapter';
import { updatePluginTraceFile } from '../domain/plugin-conversion';
import { buildScalarDisplayTraceFromSeriesDataset, buildSeriesDatasetFromTrace, buildNetworkDatasetFromTouchstone } from '../domain/dataset-builders';

export interface PendingOpenInput { readonly id:string; readonly name:string; readonly text:string; readonly parsed:ParsedFile | null; readonly error?:string; readonly choice?:OpenChoice; readonly expectedFileId?:string; readonly wizardConfig?:WizardConfig; readonly rawBinary?:ArrayBuffer; readonly binaryConfig?:BinaryImportConfig; readonly binaryWarning?:string }
export interface PendingOpenBatch { readonly id:string; readonly inputs:readonly PendingOpenInput[]; readonly targetPaneId?:string|null; readonly drop?:boolean; readonly workspace?:{readonly snapshot:WorkspaceSnapshotV5;readonly legacy:boolean;readonly choice?:'replace'|'cancel'} }
export interface WizardEntry {
  id: string;
  fileName: string;
  rawText: string;
  previewLines: readonly string[];
  suggestedConfig?: WizardConfig;
  rawBinary?: ArrayBuffer;
  binaryConfig?: BinaryImportConfig;
  binaryWarning?: string;
  /** Active wizard mode when flipping between Text and Binary views without losing the buffer. */
  wizardView?: 'text' | 'binary';
  targetPaneId?: string | null;
  duplicateChoice?: OpenChoice;
  pendingBatch?: PendingOpenBatch;
  /** 'edit' = Edit columns / binary import settings on a file that is already open (not part of undo history while open). */
  mode?: 'edit';
}

export interface ImportError {
  id: string;
  fileName: string;
  message: string;
  wizardFallback?: WizardEntry;
}

export interface FileState {
  files: RawFileRecord[];
  rawFileData: Record<string, string>;
  /** Session-only raw binary buffers for re-running Binary Import Wizard (never serialized to Workspace JSON). */
  rawBinaryData?: Record<string, ArrayBuffer>;
  /** Session-only last binary wizard settings per fileId. */
  binaryConfigByFileId?: Record<string, BinaryImportConfig>;
  /** Session-only IDs of files currently receiving live sweeps (never saved to Workspace JSON). */
  liveFileIds?: readonly string[];
  vis: Record<string, boolean>; // trace name -> visible boolean
  wizardQueue: WizardEntry[];
  importErrors: ImportError[];
}

export type FileAction =
  | { type: 'QUEUE_WIZARD'; payload: { fileName: string; rawText: string; id: string; targetPaneId?: string | null } }
  | { type: 'RESOLVE_WIZARD'; payload: { id: string; config: WizardConfig; decisions?:Readonly<Record<string,{choice:OpenChoice;expectedFileId?:string}>>; workspaceChoice?:'replace'|'cancel' } }
  | { type: 'RESOLVE_BINARY_WIZARD'; payload: { id: string; binaryConfig: BinaryImportConfig; decisions?:Readonly<Record<string,{choice:OpenChoice;expectedFileId?:string}>>; workspaceChoice?:'replace'|'cancel' } }
  | { type: 'SWITCH_WIZARD_TO_TEXT'; payload: { id: string } }
  | { type: 'SWITCH_WIZARD_TO_BINARY'; payload: { id: string; mode?: 'auto-scope' | 'raw' } }
  | { type: 'RERUN_WIZARD'; payload: { fileId: string; fileName: string } }
  | { type: 'SKIP_WIZARD'; payload: { id: string } }
  | { type: 'SKIP_ALL_WIZARD' }
  | { type: 'REPORT_IMPORT_ERROR'; payload: { fileName: string; message: string; wizardFallback?: WizardEntry } }
  | { type: 'OPEN_IMPORT_ERROR_WIZARD'; payload: { id: string } }
  | { type: 'DISMISS_IMPORT_ERROR'; payload: { id: string } }
  | { type: 'REMOVE_FILE'; payload: { fileId: string } }
  | { type: 'RENAME_FILE'; payload: { fileId: string; name: string } }
  | { type: 'SET_MATRIX_OPEN'; payload: { fileId: string; open: boolean } }
  | { type: 'SET_TOUCHSTONE_CONTROLS'; payload: { fileId: string; controls: Pick<TouchstoneSelectionState, 'activeFamily' | 'activeViewByFamily'> } }
  | { type: 'SET_MIXED_MODE_CONFIG'; payload: { fileId: string; config: MixedModeConfig } }
  | { type: 'APPEND_TOUCHSTONE_VIEW'; payload: { fileId: string; family: TouchstoneFamily; row: number; col: number; view: TouchstoneView } }
  | { type: 'DELETE_RAW_TRACE'; payload: { fileId: string; traceId: string } }
  | { type: 'DELETE_DISPLAY_TRACE'; payload: { fileId: string; displayTraceId: string } }
  | { type: 'SET_DISPLAY_TRACE_HIDDEN'; payload: { fileId: string; displayTraceId: string; hidden: boolean } }
  | { type: 'RENAME_DISPLAY_TRACE'; payload: { fileId: string; displayTraceId: string; label: string } }
  | { type: 'RENAME_RAW_TRACE'; payload: { traceId: string; label: string } }
  | { type: 'SET_TRACE_UNIT'; payload: { traceId: string; axis: UnitAxis; unit: string } }
  | { type: 'SET_DISPLAY_TRACE_INTERPOLATION'; payload: { fileId: string; displayTraceId: string; interpolation: InterpolationStrategy } }
  /** For a network whose views were all closed, the ones a new file opens with. */
  | { type: 'SHOW_DISPLAY_TRACES'; payload: { fileId: string; displayTraceIds: readonly string[] } }
  | { type: 'SET_VISIBILITY'; payload: { traceName: string; visible: boolean } }
  // importErrors are UI feedback, not file data: restores keep the current ones.
  | { type: 'RESTORE_FILES'; payload: Omit<FileState, 'importErrors'> }
  | { type: 'ADD_PARSED_FILE'; payload: { id: string; fileName: string; parsed: ParsedFile; text: string } }
  | { type: 'SET_LIVE_FILE'; payload: { fileId: string; live: boolean } }
  /** `meta`, when given, replaces the file's metadata in the same step as the network. */
  | { type: 'UPDATE_LIVE_NETWORK'; payload: { fileId: string; network: TouchstoneNetwork; meta?: FileMetadata } }
  | { type: 'UPDATE_LIVE_TRACES'; payload: { fileId: string; reading: RawFileRecord } };

export const defaultFileState: FileState = {
  files: [],
  rawFileData: {},
  rawBinaryData: {},
  binaryConfigByFileId: {},
  vis: {},
  wizardQueue: [],
  importErrors: [],
};

let importErrorCounter = 0;

function withImportError(state: FileState, fileName: string, message: string, wizardFallback?: WizardEntry): FileState {
  importErrorCounter += 1;
  return {
    ...state,
    importErrors: [
      ...state.importErrors,
      { id: `import-error-${importErrorCounter}`, fileName, message, ...(wizardFallback ? { wizardFallback } : {}) },
    ],
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

// Touchstone files get their traces later (selection reconcile), so a network alone counts as data.
function hasImportedData(parsed: ParsedFile): boolean {
  return parsed.traces.length > 0 || (parsed.displayTraces?.length ?? 0) > 0 || Boolean(parsed.touchstoneNetwork);
}

function nonEmptyPreviewLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0).slice(0, 100);
}

function initializeNetworkFile(file: RawFileRecord): RawFileRecord {
  if (!file.touchstoneNetwork || (file.displayTraces?.length ?? 0) > 0) return file;
  const source = buildNetworkDatasetFromTouchstone(file.touchstoneNetwork,file.fileName,file.id);
  const identified = {...file,datasets:[source]};
  const selection = makeDefaultTouchstoneState(identified);
  const initialized = reconcileTouchstoneFileSelections(identified, selection);
  return {...initialized, matrixOpen:true, touchstoneControls:{activeFamily:selection.activeFamily,activeViewByFamily:selection.activeViewByFamily}};
}

export const FileStateContext = createContext<FileState | null>(null);
export const FileDispatchContext = createContext<React.Dispatch<FileAction> | null>(null);

export function fileReducer(state: FileState, action: FileAction): FileState {
  switch (action.type) {
    case 'QUEUE_WIZARD': {
      const { id, fileName, rawText, targetPaneId } = action.payload;

      let parsed: ParsedFile;
      try {
        parsed = parseMeasurementFile(rawText, fileName, classify(rawText, fileName));
      } catch (error) {
        return withImportError(state, fileName, errorMessage(error));
      }

      if (parsed.format === 'needs-import-wizard') {
        const wizardEntry: WizardEntry = {
          id,
          fileName,
          rawText,
          previewLines: parsed.previewLines ?? [],
          suggestedConfig: parsed.suggestedConfig,
          targetPaneId,
        };
        return {
          ...state,
          wizardQueue: [...state.wizardQueue, wizardEntry],
        };
      } else {
        if (!hasImportedData(parsed)) {
          return withImportError(state, fileName, 'No data found in this file.');
        }
        const newRecord: RawFileRecord = initializeNetworkFile({
          id,
          fileName,
          meta: parsed.meta,
          traces: parsed.traces,
          datasets: parsed.datasets,
          displayTraces: parsed.displayTraces,
          columnIdentities: parsed.columnIdentities,
          wizardConfig: parsed.suggestedConfig,
          format: parsed.format,
          touchstoneNetwork: parsed.touchstoneNetwork,
          targetPaneId: targetPaneId ?? undefined,
        });
        const newVis = { ...state.vis };
        parsed.traces.forEach(t => { newVis[t.name] = true; });

        return {
          ...state,
          files: [...state.files, newRecord],
          rawFileData: { ...state.rawFileData, [id]: rawText },
          vis: newVis
        };
      }
    }
    case 'RESOLVE_WIZARD': {
      const { id, config } = action.payload;
      const entryIdx = state.wizardQueue.findIndex(e => e.id === id);
      if (entryIdx === -1) return state;

      const entry = state.wizardQueue[entryIdx]!;
      const newQueue = [...state.wizardQueue];
      newQueue.splice(entryIdx, 1);

      let parsed: ParsedFile;
      try {
        parsed = parseTabularFile(entry.rawText, entry.fileName, config);
      } catch (error) {
        return withImportError({ ...state, wizardQueue: newQueue }, entry.fileName, errorMessage(error));
      }
      if (!hasImportedData(parsed)) {
        return withImportError(
          { ...state, wizardQueue: newQueue },
          entry.fileName,
          'No data rows matched these settings. Check the delimiter, start row and columns.',
        );
      }

      // A re-import reuses the file id: replace the old record only now, so Skip keeps it.
      const previous = state.files.find((file) => String(file.id) === String(id));
      // Display traces remain available when a series is hidden, while file.traces
      // may have been rebuilt from only the visible projections.
      const previousTraces = previous?.datasets && previous.displayTraces
        ? adaptDisplayTracesToLegacyTraces(previous.datasets, previous.displayTraces, previous).map((trace) => {
            const original = previous.traces.find((item) => item.name === trace.name);
            const id = trace.id.startsWith('display-') ? trace.id.slice('display-'.length) : (original?.id ?? trace.id);
            return { ...trace, id };
          })
        : [...(previous?.traces ?? [])];
      const remaining = [...previousTraces];
      const traces = parsed.traces.map((trace) => {
        const index = remaining.findIndex((old) => old.dn === trace.dn);
        if (index < 0) return trace;
        const old = remaining.splice(index, 1)[0];
        return old ? { ...trace, id: old.id, name: old.name, sourceTraceIds: [old.id] } : trace;
      });
      const datasets = traces.map((trace) => buildSeriesDatasetFromTrace(trace, config.domain === 'time' ? 'waveform' : 'spectrum'));
      const displayTraces = datasets.flatMap((dataset, index) => {
        const trace = traces[index];
        const series = dataset.series[0];
        if (!trace || !series) return [];
        const display = buildScalarDisplayTraceFromSeriesDataset(dataset, series, trace);
        const old = previous?.displayTraces?.find((item) => item.id === display.id);
        return [{ ...display, hidden: old?.hidden, interpolation: old?.interpolation }];
      });
      const newVis = { ...state.vis };
      remaining.forEach((trace) => { delete newVis[trace.name]; });
      traces.forEach((trace) => { if (newVis[trace.name] === undefined) newVis[trace.name] = true; });

      const newRecord: RawFileRecord = {
        id,
        fileName: entry.fileName,
        meta: parsed.meta,
        traces,
        datasets,
        displayTraces,
        columnIdentities: parsed.columnIdentities,
        format: parsed.format,
        touchstoneNetwork: undefined,
        targetPaneId: entry.targetPaneId ?? undefined,
        wizardConfig: config,
      };

      return {
        ...state,
        files: previous
          ? state.files.map((file) => (file === previous ? newRecord : file))
          : [...state.files, newRecord],
        rawFileData: { ...state.rawFileData, [id]: entry.rawText },
        wizardQueue: newQueue,
        vis: newVis,
      };
    }
    case 'RERUN_WIZARD': {
      const { fileId, fileName } = action.payload;
      if (state.wizardQueue.some((entry) => entry.id === fileId)) return state;
      const file = state.files.find(item => String(item.id) === fileId);
      const binary = state.rawBinaryData?.[fileId];
      if (binary) {
        const newEntry: WizardEntry = {
          id: fileId,
          fileName,
          rawText: state.rawFileData[fileId] ?? '',
          previewLines: [],
          rawBinary: binary,
          binaryConfig: state.binaryConfigByFileId?.[fileId],
          targetPaneId: file?.targetPaneId,
          mode: 'edit',
        };
        return { ...state, wizardQueue: [...state.wizardQueue, newEntry] };
      }
      const text = state.rawFileData[fileId];
      if (!text) return state; // can't rerun without text

      // Prefer the actual previous choice; older files get the columns they actually imported.
      const suggestedConfig = file?.wizardConfig ?? lastImportConfig(text, file?.columnIdentities?.map(column => column.index), file?.traces[0]?.domain);

      const newEntry: WizardEntry = {
        id: fileId,
        fileName,
        rawText: text,
        previewLines: nonEmptyPreviewLines(text),
        suggestedConfig,
        targetPaneId: file?.targetPaneId,
        mode: 'edit',
      };

      return {
        ...state,
        wizardQueue: [...state.wizardQueue, newEntry]
      };
    }
    case 'SWITCH_WIZARD_TO_TEXT': {
      const targetId = action.payload.id;
      const entry = state.wizardQueue.find((item) => item.id === targetId);
      if (!entry) return state;
      const decodedText = entry.rawText || (entry.rawBinary ? decodeMeasurementText(new Uint8Array(entry.rawBinary)) ?? new TextDecoder('utf-8', { fatal: false }).decode(entry.rawBinary) : '');
      const detected = detectTabular(decodedText);
      const nextEntry: WizardEntry = {
        ...entry,
        wizardView: 'text',
        rawText: decodedText,
        previewLines: nonEmptyPreviewLines(decodedText),
        suggestedConfig: entry.suggestedConfig ?? detected.config,
      };
      return {
        ...state,
        wizardQueue: state.wizardQueue.map((item) => (item.id === targetId ? nextEntry : item)),
      };
    }
    case 'SWITCH_WIZARD_TO_BINARY': {
      const targetId = action.payload.id;
      const entry = state.wizardQueue.find((item) => item.id === targetId);
      if (!entry) return state;
      let buffer = entry.rawBinary;
      if (!buffer) {
        const encoded = new TextEncoder().encode(entry.rawText);
        buffer = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
      }
      const detectedScope = detectBinarySignature(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, BINARY_SNIFF_BYTES)));
      const baseBinaryConfig = entry.binaryConfig ?? defaultBinaryConfig(entry.fileName, buffer.byteLength, detectedScope);
      const binaryConfig = action.payload.mode
        ? { ...baseBinaryConfig, mode: action.payload.mode }
        : baseBinaryConfig;
      const nextEntry: WizardEntry = {
        ...entry,
        wizardView: 'binary',
        rawBinary: buffer,
        binaryConfig,
      };
      return {
        ...state,
        wizardQueue: state.wizardQueue.map((item) => (item.id === targetId ? nextEntry : item)),
      };
    }
    case 'SKIP_WIZARD': {
      const newQueue = state.wizardQueue.filter(e => e.id !== action.payload.id);
      return { ...state, wizardQueue: newQueue };
    }
    case 'SKIP_ALL_WIZARD':
      return { ...state, wizardQueue: [] };
    case 'REPORT_IMPORT_ERROR':
      return withImportError(state, action.payload.fileName, action.payload.message, action.payload.wizardFallback);
    case 'OPEN_IMPORT_ERROR_WIZARD': {
      const target = state.importErrors.find((error) => error.id === action.payload.id);
      if (!target?.wizardFallback) return state;
      const entry = target.wizardFallback;
      const alreadyQueued = state.wizardQueue.some((item) => item.id === entry.id);
      return {
        ...state,
        importErrors: state.importErrors.filter((error) => error.id !== action.payload.id),
        wizardQueue: alreadyQueued ? state.wizardQueue : [...state.wizardQueue, entry],
      };
    }
    case 'DISMISS_IMPORT_ERROR':
      return { ...state, importErrors: state.importErrors.filter((error) => error.id !== action.payload.id) };
    case 'REMOVE_FILE': {
      const fileId = action.payload.fileId;
      const newFiles = state.files.filter(f => String(f.id) !== String(fileId));
      
      const newRawFileData = { ...state.rawFileData };
      delete newRawFileData[fileId];
      const newRawBinaryData = { ...(state.rawBinaryData ?? {}) };
      delete newRawBinaryData[fileId];
      const newBinaryConfigs = { ...(state.binaryConfigByFileId ?? {}) };
      delete newBinaryConfigs[fileId];

      // Remove from visibility dict? We can leave them to allow garbage collection, 
      // or optionally clean up `vis` for those traceNames.
      const tracesToRemove = state.files.find(f => String(f.id) === String(fileId))?.traces ?? [];
      const newVis = { ...state.vis };
      tracesToRemove.forEach(tr => { delete newVis[tr.name]; });
      const targetId = String(fileId);
      const liveIds = state.liveFileIds;
      const nextLiveIds = liveIds?.includes(targetId)
        ? liveIds.filter(id => id !== targetId)
        : liveIds;

      return {
        ...state,
        files: newFiles,
        ...(nextLiveIds !== undefined ? { liveFileIds: nextLiveIds } : {}),
        rawFileData: newRawFileData,
        rawBinaryData: newRawBinaryData,
        binaryConfigByFileId: newBinaryConfigs,
        vis: newVis
      };
    }
    case 'SET_MATRIX_OPEN': {
      const { fileId, open } = action.payload;
      const file = state.files.find(item => String(item.id) === fileId);
      if (!file || file.matrixOpen === open) return state;
      return { ...state, files: state.files.map(item => item === file ? { ...item, matrixOpen: open } : item) };
    }
    case 'SET_TOUCHSTONE_CONTROLS': {
      const file = state.files.find(item => String(item.id) === action.payload.fileId);
      if (!file?.touchstoneNetwork) return state;
      return {...state,files:state.files.map(item => item === file ? {...file,touchstoneControls:action.payload.controls} : item)};
    }
    case 'SET_MIXED_MODE_CONFIG': {
      const { fileId, config } = action.payload;
      const file = state.files.find(item => String(item.id) === fileId);
      if (!file?.touchstoneNetwork) return state;
      const { file: nextFile, removedTraceNames } = recomputeMixedModeFile(file, config);
      if (nextFile === file) return state;
      const nextVis = removedTraceNames.length ? { ...state.vis } : state.vis;
      for (const name of removedTraceNames) delete nextVis[name];
      return {
        ...state,
        files: state.files.map(item => item === file ? nextFile : item),
        vis: nextVis,
      };
    }
    case 'APPEND_TOUCHSTONE_VIEW': {
      const {fileId,family,row,col,view} = action.payload;
      const file = state.files.find(item => String(item.id) === fileId);
      if (!file?.touchstoneNetwork) return state;
      const selection = touchstoneStateFromFile(file);
      const nextFile = appendTouchstoneDisplayTrace(file, selection, family, row, col, view);
      if (nextFile === file) return state;
      const activeViewByFamily = {...selection.activeViewByFamily,[family]:view};
      return {...state,files:state.files.map(item => item === file ? {...nextFile,touchstoneControls:{activeFamily:family,activeViewByFamily}} : item)};
    }
    case 'DELETE_RAW_TRACE': {
      const {fileId,traceId} = action.payload;
      const file = state.files.find(item => String(item.id) === fileId);
      const trace = file?.traces.find(item => item.id === traceId);
      if (!file || !trace || (file.datasets?.length ?? 0) > 0) return state;
      const vis = {...state.vis}; delete vis[trace.name];
      return {...state, files:state.files.map(item => item === file ? {...file,traces:file.traces.filter(t => t.id !== traceId)} : item),vis};
    }
    case 'DELETE_DISPLAY_TRACE': {
      const {fileId, displayTraceId} = action.payload;
      const file = state.files.find(item => String(item.id) === fileId);
      const display = file?.displayTraces?.find(item => item.id === displayTraceId);
      if (!file || !display || !file.datasets) return state;
      const displayTraces = (file.displayTraces ?? []).filter(item => item.id !== displayTraceId);
      const columnIdentities = file.columnIdentities?.filter((_, index) => file.displayTraces?.[index]?.id !== displayTraceId);
      const nextFile = {...file, displayTraces, columnIdentities, traces:adaptDisplayTracesToLegacyTraces(file.datasets, displayTraces.filter(item => !item.hidden), file)};
      const vis = {...state.vis}; delete vis[display.compat?.legacyTraceName ?? display.id];
      return {...state, files:state.files.map(item => item === file ? nextFile : item), vis};
    }
    case 'SET_DISPLAY_TRACE_HIDDEN': {
      const { fileId, displayTraceId, hidden } = action.payload;
      const targetFile = state.files.find((file) => String(file.id) === String(fileId));
      if (!targetFile?.displayTraces || !targetFile.datasets) {
        return state;
      }

      const nextDisplayTraces = targetFile.displayTraces.map((displayTrace) =>
        displayTrace.id === displayTraceId ? { ...displayTrace, hidden } : displayTrace,
      );
      const visibleDisplayTraces = nextDisplayTraces.filter((displayTrace) => !displayTrace.hidden);
      const nextFile: RawFileRecord = {
        ...targetFile,
        displayTraces: nextDisplayTraces,
        traces: adaptDisplayTracesToLegacyTraces(targetFile.datasets, visibleDisplayTraces, targetFile),
      };
      const nextVis = { ...state.vis };
      const toggledTrace = targetFile.displayTraces.find((displayTrace) => displayTrace.id === displayTraceId) ?? null;
      const legacyTraceName = toggledTrace?.compat?.legacyTraceName ?? toggledTrace?.id ?? null;
      if (legacyTraceName) {
        if (hidden) {
          delete nextVis[legacyTraceName];
        } else {
          nextVis[legacyTraceName] = true;
        }
      }

      return {
        ...state,
        files: state.files.map((file) => (String(file.id) === String(fileId) ? nextFile : file)),
        vis: nextVis,
      };
    }
    case 'RENAME_FILE': {
      const { fileId, name } = action.payload;
      const file = state.files.find(item => String(item.id) === fileId);
      const nextName = name.trim();
      if (!file || !nextName || nextName === file.fileName) return state;
      const rename = (value: string) => value === file.fileName ? nextName : value.startsWith(`${file.fileName} `) ? nextName + value.slice(file.fileName.length) : value;
      return { ...state, files: state.files.map(item => item !== file ? item : { ...item, fileName: nextName,
        traces: item.traces.map(trace => ({ ...trace, file: nextName, dn: trace.automaticDisplayName !== undefined && trace.dn !== trace.automaticDisplayName ? trace.dn : rename(trace.dn), ...(trace.automaticDisplayName !== undefined ? { automaticDisplayName: rename(trace.automaticDisplayName) } : {}) })),
        displayTraces: item.displayTraces?.map(display => { const current = display.compat?.legacyDisplayName ?? display.label; const automatic = display.compat?.automaticDisplayName; const label = automatic !== undefined && current !== automatic ? current : rename(current); return { ...display, label, compat: { ...display.compat, legacyDisplayName: label, ...(automatic !== undefined ? { automaticDisplayName: rename(automatic) } : {}) } }; }),
      }) };
    }
    case 'RENAME_RAW_TRACE': {
      const { traceId, label } = action.payload;
      return { ...state, files: state.files.map(file => ({ ...file, traces: file.traces.map(trace => trace.id === traceId ? { ...trace, automaticDisplayName: trace.automaticDisplayName ?? trace.dn, dn: label } : trace) })) };
    }
    case 'SET_TRACE_UNIT': {
      const { traceId, axis, unit } = action.payload;
      return { ...state, files: state.files.map(file => {
        // Network traces take their units from the Touchstone format itself.
        if (file.datasets?.length && file.displayTraces) {
          if (!file.displayTraces.some(display => display.id === traceId && display.valueType === 'scalar' && display.family !== 'network')) return file;
          const displayTraces = file.displayTraces.map(display => display.id === traceId && display.valueType === 'scalar'
            ? { ...display, [axis === 'x' ? 'xUnit' : 'yUnit']: unit } : display);
          return { ...file, displayTraces, traces: adaptDisplayTracesToLegacyTraces(file.datasets, displayTraces.filter(display => !display.hidden), file) };
        }
        if (!file.traces.some(trace => trace.id === traceId)) return file;
        return { ...file, traces: file.traces.map(trace => trace.id === traceId ? withTraceUnit(trace, axis, unit) : trace) };
      }) };
    }
    case 'RENAME_DISPLAY_TRACE': {
      const { fileId, displayTraceId, label } = action.payload;
      return { ...state, files: state.files.map(file => String(file.id) !== fileId ? file : {
        ...file, displayTraces: file.displayTraces?.map(display => display.id !== displayTraceId ? display : {
          ...display, label, compat: { ...display.compat, automaticDisplayName: display.compat?.automaticDisplayName ?? display.compat?.legacyDisplayName ?? display.label, legacyDisplayName: label },
        }),
      }) };
    }
    case 'SET_DISPLAY_TRACE_INTERPOLATION': {
      const { fileId, displayTraceId, interpolation } = action.payload;
      const targetFile = state.files.find((file) => String(file.id) === String(fileId));
      if (!targetFile?.displayTraces || !targetFile.datasets) {
        return state;
      }

      const nextDisplayTraces = targetFile.displayTraces.map((displayTrace) =>
        displayTrace.id === displayTraceId ? { ...displayTrace, interpolation } : displayTrace,
      );
      const visibleDisplayTraces = nextDisplayTraces.filter((displayTrace) => !displayTrace.hidden);
      const nextFile: RawFileRecord = {
        ...targetFile,
        displayTraces: nextDisplayTraces,
        traces: adaptDisplayTracesToLegacyTraces(targetFile.datasets, visibleDisplayTraces, targetFile),
      };

      return {
        ...state,
        files: state.files.map((file) => (String(file.id) === String(fileId) ? nextFile : file)),
      };
    }
    case 'SHOW_DISPLAY_TRACES': {
      const { fileId, displayTraceIds } = action.payload;
      const targetFile = state.files.find((file) => String(file.id) === String(fileId));
      if (!targetFile?.displayTraces || !targetFile.datasets) {
        return state;
      }

      const source = initializeNetworkFile(targetFile);
      const ids = new Set(displayTraceIds);
      if (source === targetFile && !targetFile.displayTraces.some((display) => display.hidden && ids.has(display.id))) return state;
      const nextDisplayTraces = (source.displayTraces ?? []).map((display) => (display.hidden && ids.has(display.id) ? { ...display, hidden: false } : display));
      const visibleDisplayTraces = nextDisplayTraces.filter((display) => !display.hidden);
      const nextFile: RawFileRecord = {
        ...source,
        displayTraces: nextDisplayTraces,
        traces: adaptDisplayTracesToLegacyTraces(source.datasets ?? [], visibleDisplayTraces, source),
      };
      const nextVis = { ...state.vis };
      visibleDisplayTraces.forEach((display) => {
        nextVis[display.compat?.legacyTraceName ?? display.id] ??= true;
      });

      return {
        ...state,
        files: state.files.map((file) => (String(file.id) === String(fileId) ? nextFile : file)),
        vis: nextVis,
      };
    }
    case 'SET_VISIBILITY': {
      const { traceName, visible } = action.payload;
      return {
        ...state,
        vis: { ...state.vis, [traceName]: visible }
      };
    }
    case 'ADD_PARSED_FILE': {
      // Direct insertion of a known parsed file layout
      const { id, fileName, parsed, text } = action.payload;
      const newRecord: RawFileRecord = initializeNetworkFile({
        id,
        fileName,
        meta: parsed.meta,
        traces: parsed.traces,
        datasets: parsed.datasets,
        displayTraces: parsed.displayTraces,
        columnIdentities: parsed.columnIdentities,
        wizardConfig: parsed.suggestedConfig,
        format: parsed.format,
        touchstoneNetwork: parsed.touchstoneNetwork,
      });
      const newVis = { ...state.vis };
      parsed.traces.forEach(t => { newVis[t.name] = true; });

      return {
        ...state,
        files: [...state.files, newRecord],
        rawFileData: { ...state.rawFileData, [id]: text },
        vis: newVis,
      };
    }
    case 'RESTORE_FILES': {
      return { ...action.payload, importErrors: state.importErrors };
    }
    case 'SET_LIVE_FILE': {
      const { fileId, live } = action.payload;
      const current = state.liveFileIds ?? [];
      if (live) {
        if (!state.files.some(file => String(file.id) === fileId) || current.includes(fileId)) {
          return state;
        }
        return { ...state, liveFileIds: [...current, fileId] };
      }
      if (!current.includes(fileId)) {
        return state;
      }
      return { ...state, liveFileIds: current.filter(id => id !== fileId) };
    }
    case 'UPDATE_LIVE_NETWORK':
    case 'UPDATE_LIVE_TRACES': {
      const { fileId } = action.payload;
      if (!(state.liveFileIds ?? []).includes(fileId)) {
        return state;
      }
      const file = state.files.find(item => String(item.id) === fileId);
      if (!file) {
        return state;
      }
      const updated = action.type === 'UPDATE_LIVE_NETWORK'
        ? updateNetworkFile(file, action.payload.network)
        : updatePluginTraceFile(file, action.payload.reading);
      if (updated === file) {
        return state;
      }
      // Network and metadata change together so the file never describes another reading.
      const meta = action.type === 'UPDATE_LIVE_NETWORK' ? action.payload.meta : undefined;
      const nextFile = meta !== undefined ? { ...updated, meta } : updated;
      return {
        ...state,
        files: state.files.map(item => (item === file ? nextFile : item)),
      };
    }
    default:
      return state;
  }
}

export function FileStoreProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(fileReducer, defaultFileState);

  return (
    <FileDispatchContext.Provider value={dispatch}>
      <FileStateContext.Provider value={state}>
        {children}
      </FileStateContext.Provider>
    </FileDispatchContext.Provider>
  );
}

export function useFileState(): FileState {
  const context = useContext(FileStateContext);
  if (!context) {
    throw new Error('useFileState must be used within a FileStoreProvider');
  }
  return context;
}

export function useFileDispatch(): React.Dispatch<FileAction> {
  const context = useContext(FileDispatchContext);
  if (!context) {
    throw new Error('useFileDispatch must be used within a FileStoreProvider');
  }
  return context;
}
