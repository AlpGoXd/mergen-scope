import { useCallback, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { WorkspaceSnapshotV5 } from '../types/workspace-v5';
import { syncParserFileCounter } from '../domain/parsers/rs-dat';
import { syncTraceIdCounter } from '../domain/trace-model';
import { useAggregateWorkspace } from '../stores/aggregate-workspace-store';
import { useOptionalWorkGuard } from '../stores/work-guard-store';
import type { OpenDataCommand } from '../stores/aggregate-workspace-store';
import type { WizardEntry } from '../stores/file-store';
import { useAsk } from '../stores/dialog-store';
import { replaceWorkspaceText, sameNameText, warnHugeFileText, warnLargeFileText, warnPluginLargeFileText } from '../domain/confirm-text';
import { classifyReadBinary, classifyReadFile, maxTraceSerial, workspaceCounts } from '../domain/open-file-read';
import type { ReadFileResult } from '../domain/open-file-read';
import { BINARY_SNIFF_BYTES, BINARY_TEXT_SNIFF_BYTES, detectBinarySignature } from '../domain/parsers/binary-detect';
import { detectSpectreFormat, LTSPICE_UNSUPPORTED_REASON, SPECTRE_SNIFF_BYTES } from '../domain/parsers/spectre';
import { isStrictRawBinaryExtension } from '../domain/parsers/raw-binary';
import { decodeMeasurementText } from '../domain/text-decoding';
import { copyName } from '../domain/open-files-plan';
import { classifyFileSize } from '../domain/file-size-policy';
import { MAX_PARSER_INPUT_BYTES } from '../domain/plugin-api';
import {
  buildDataFileAccept,
  isAppRecognizedRead,
  isJsonFileName,
  matchingParsersForFile,
  pluginDataToParsedFile,
  pluginStopMessage,
  runPluginParsers,
  staleWorkspaceDropMessage,
} from '../domain/plugin-parser';
import { listParsers, openPluginRunner } from '../plugins/registry';
import { usePaneLimit } from '../stores/pane-store';
import { useOptionalPlugins } from '../stores/plugin-store';
import { useOptionalPluginParseRuntime } from '../stores/plugin-parse-store';
import { useOptionalSpectreImportActions } from '../stores/spectre-import-store';
import { useOptionalToast } from '../stores/toast-store';
import type { WebkitDirectoryEntry } from './drop-transfer';
import type { OpenChoice } from '../types/open-files-plan';

export const DATA_FILE_ACCEPT = [
  '.csv', '.tsv', '.txt', '.dat',
  '.bin', '.trc', '.isf', '.wav', '.npy', '.wfm', '.raw', '.pcm', '.sigmf-data',
  '.ac', '.tran', '.dc', '.pss', '.pnoise', '.psf', '.psfascii',
  '.cfile', '.cf32', '.fc32', '.sc16', '.cs16', '.cu8', '.cs8', '.iq', '.f32', '.f64', '.i32', '.u32', '.i16', '.s16', '.u16', '.u8',
  ...Array.from({ length: 16 }, (_, i) => `.s${i + 1}p`),
  '.ts',
].join(',');

let issuedImportId = 0;
function nextImportId(): string { issuedImportId += 1; return `import-${Date.now()}-${issuedImportId}`; }

export { workspaceCounts };

/** File-picker `accept` attribute including enabled parser plugin extensions. */
export function useDataFileAccept(): string {
  const plugins = useOptionalPlugins();
  const enabled = plugins?.enabled;
  return useMemo(() => buildDataFileAccept(DATA_FILE_ACCEPT, enabled ? listParsers(enabled) : []), [enabled]);
}

function wizardFallbackFromRead(
  result: ReadFileResult,
  targetPaneId?: string,
  drop?: boolean,
): WizardEntry | undefined {
  if (result.kind !== 'data') return undefined;
  const { input } = result;
  const format = input.parsed?.format;
  if (format !== 'needs-import-wizard' && format !== 'needs-binary-wizard') return undefined;
  return {
    id: input.id,
    fileName: input.name,
    rawText: input.text,
    previewLines: input.parsed?.previewLines ?? [],
    suggestedConfig: input.parsed?.suggestedConfig,
    ...(input.rawBinary ? { rawBinary: input.rawBinary } : {}),
    ...(input.binaryConfig ? { binaryConfig: input.binaryConfig } : {}),
    ...(input.binaryWarning ? { binaryWarning: input.binaryWarning } : {}),
    targetPaneId,
    pendingBatch: {
      id: input.id,
      inputs: [input],
      targetPaneId,
      ...(drop ? { drop: true } : {}),
    },
  };
}

type InitialReadItem =
  | ReadFileResult
  | { readonly kind: 'spectre'; readonly file: File }
  | { readonly kind: 'spectre-error'; readonly name: string; readonly message: string }
  | {
      readonly kind: 'plugin-candidate';
      readonly id: string;
      readonly file: File;
      readonly fallback: ReadFileResult;
      readonly bytes?: Uint8Array;
    };

function itemName(item: InitialReadItem): string | null {
  switch (item.kind) {
    case 'data': return item.input.name;
    case 'invalid-workspace': return item.name;
    case 'workspace': return 'Workspace';
    case 'plugin-candidate': return item.file.name;
    case 'spectre': return item.file.name;
    case 'spectre-error': return item.name;
  }
}

/** Read and parse first; the aggregate reducer plans against the latest workspace. */
export function useFileImport() {
  const workspace = useAggregateWorkspace();
  const ask = useAsk();
  const toast = useOptionalToast();
  const guard = useOptionalWorkGuard();
  const spectreActions = useOptionalSpectreImportActions();
  const parseRuntime = useOptionalPluginParseRuntime();
  const stateRef = useRef(workspace.state);
  stateRef.current = workspace.state;
  const { maxGrid } = usePaneLimit();
  const maxGridRef = useRef(maxGrid);
  maxGridRef.current = maxGrid;

  return useCallback(async (
    files: FileList | readonly File[],
    targetPaneId?: string,
    workspaceRoute = false,
    drop = false,
    directories: readonly WebkitDirectoryEntry[] = [],
  ): Promise<void> => {
    // Capture workspace identity before any awaits so results from a previous workspace are dropped.
    const startWorkspaceIdentity = stateRef.current.workspaceIdentity;
    const isStaleWorkspace = () => stateRef.current.workspaceIdentity !== startWorkspaceIdentity;
    let staleReported = false;
    const reportStaleDrop = (fileNames: readonly string[], folderNames: readonly string[] = []): void => {
      if (staleReported || (fileNames.length === 0 && folderNames.length === 0)) return;
      staleReported = true;
      toast?.show({ message: staleWorkspaceDropMessage(fileNames, folderNames) });
    };

    // File inputs are cleared and drag data can become inaccessible once the event ends.
    const opened = Array.from(files);
    // A .js file is a plugin, unless an enabled plugin reads .js files as data. Offer it for installation.
    const isPlugin = (file: File) => !workspaceRoute && /\.js$/i.test(file.name)
      && matchingParsersForFile(parseRuntime?.getEnabledParsers() ?? [], file.name).length === 0;
    const pluginFiles = opened.filter(isPlugin);
    const offered = pluginFiles.length > 0 && parseRuntime?.offerPluginFiles(pluginFiles) === true;
    const batch = offered ? opened.filter(file => !pluginFiles.includes(file)) : opened;
    const droppedDirs = Array.from(directories);
    const accepted: File[] = [];
    for (const file of batch) {
      const bytes = file.size;
      const classification = classifyFileSize(bytes);
      if (classification !== 'ok') {
        const question = classification === 'warn' ? warnLargeFileText(file.name, bytes) : warnHugeFileText(file.name, bytes);
        if (await ask(question) !== 'confirm') continue;
      }
      accepted.push(file);
      if (isStaleWorkspace()) {
        reportStaleDrop(accepted.map((item) => item.name), droppedDirs.map((dir) => dir.name));
        return;
      }
    }
    if (!accepted.length && !droppedDirs.length) return;

    const initialParsers = !workspaceRoute && parseRuntime ? parseRuntime.getEnabledParsers() : [];

    const read: InitialReadItem[] = await Promise.all(accepted.map(async (file): Promise<InitialReadItem> => {
      const id = nextImportId();
      const isJsonLike = isJsonFileName(file.name);
      const hasMatchingPlugins = !workspaceRoute && !isJsonLike
        && matchingParsersForFile(initialParsers, file.name).length > 0;
      const withinPluginSizeLimit = typeof file.size !== 'number' || file.size <= MAX_PARSER_INPUT_BYTES;

      const wrapIfPluginCandidate = (classified: ReadFileResult, bytes?: Uint8Array): InitialReadItem => {
        if (hasMatchingPlugins && !isAppRecognizedRead(classified)) {
          return { kind: 'plugin-candidate', id, file, fallback: classified, ...(bytes ? { bytes } : {}) };
        }
        return classified;
      };

      try {
        if (!workspaceRoute && typeof file.slice === 'function' && typeof file.arrayBuffer === 'function') {
          const sniffBytes = new Uint8Array(await file.slice(0, BINARY_TEXT_SNIFF_BYTES).arrayBuffer());
          if (!isJsonLike) {
            const spectreHead = sniffBytes.subarray(0, Math.min(sniffBytes.byteLength, SPECTRE_SNIFF_BYTES));
            const spectreKind = detectSpectreFormat(spectreHead);
            if (spectreKind === 'ltspice') {
              return { kind: 'spectre-error', name: file.name, message: LTSPICE_UNSUPPORTED_REASON };
            }
            if (spectreKind !== null && spectreActions) {
              return { kind: 'spectre', file };
            }
          }
          const head = sniffBytes.subarray(0, Math.min(sniffBytes.byteLength, BINARY_SNIFF_BYTES));
          if (detectBinarySignature(head) || isStrictRawBinaryExtension(file.name)) {
            const buffer = await file.arrayBuffer();
            const classified = classifyReadBinary(file.name, buffer, id);
            return wrapIfPluginCandidate(classified, new Uint8Array(buffer));
          }
          if (!isJsonLike) {
            const buffer = await file.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            const text = decodeMeasurementText(bytes);
            if (text === null) return wrapIfPluginCandidate(classifyReadBinary(file.name, buffer, id), bytes);
            // An enabled plugin parser that matches this extension gets the bytes that were just read.
            return wrapIfPluginCandidate(
              classifyReadFile(file.name, text, workspaceRoute, id),
              hasMatchingPlugins && withinPluginSizeLimit ? bytes : undefined,
            );
          }
        }
        const text = await file.text();
        if (!workspaceRoute && !isJsonLike && text.includes(String.fromCharCode(0)) && typeof file.arrayBuffer === 'function') {
          const buffer = await file.arrayBuffer();
          return wrapIfPluginCandidate(classifyReadBinary(file.name, buffer, id), new Uint8Array(buffer));
        }
        const classified = classifyReadFile(file.name, text, workspaceRoute, id);
        return wrapIfPluginCandidate(
          classified,
          hasMatchingPlugins && withinPluginSizeLimit && typeof file.arrayBuffer !== 'function'
            ? new TextEncoder().encode(text)
            : undefined,
        );
      } catch (error) {
        if (isJsonLike || workspaceRoute) return { kind: 'invalid-workspace', name: file.name };
        return {
          kind: 'data',
          input: { id, name: file.name, text: '', parsed: null, error: error instanceof Error ? error.message : 'Could not read this file.' },
        };
      }
    }));

    // Flush any queued user commands before checking workspace state or opening dialogs.
    flushSync(() => {});
    if (isStaleWorkspace()) {
      reportStaleDrop(accepted.map((item) => item.name), droppedDirs.map((dir) => dir.name));
      return;
    }

    for (const item of read) {
      if (item.kind === 'spectre-error') {
        workspace.dispatch({ slice: 'files', action: { type: 'REPORT_IMPORT_ERROR', payload: { fileName: item.name, message: item.message } } });
      }
    }

    const spectreItems = read.flatMap(item => item.kind === 'spectre' ? [item.file] : []);
    if (spectreItems.length > 0 || droppedDirs.length > 0) {
      if (spectreActions) {
        void spectreActions.openSpectreMixed(spectreItems, droppedDirs, targetPaneId, drop || droppedDirs.length > 0, true);
      } else {
        for (const dir of droppedDirs) {
          workspace.dispatch({ slice: 'files', action: { type: 'REPORT_IMPORT_ERROR', payload: {
            fileName: dir.name,
            message: 'Simulation folder import is not available.',
          } } });
        }
      }
    }

    const nonSpectreItems = read.filter((item) => item.kind !== 'spectre' && item.kind !== 'spectre-error');
    const nonSpectre: ReadFileResult[] = [];
    const pluginErrors: { readonly fileName: string; readonly message: string; readonly wizardFallback?: WizardEntry }[] = [];
    const cancelledIndices = new Set<number>();

    const remainingNonSpectreNames = (): string[] => nonSpectreItems.flatMap((entry, idx) => {
      if (cancelledIndices.has(idx)) return [];
      const name = itemName(entry);
      return name ? [name] : [];
    });

    for (let idx = 0; idx < nonSpectreItems.length; idx++) {
      const item = nonSpectreItems[idx];
      if (!item) continue;
      if (item.kind !== 'plugin-candidate') {
        nonSpectre.push(item);
        continue;
      }
      if (isStaleWorkspace()) {
        reportStaleDrop(remainingNonSpectreNames());
        return;
      }

      const currentParsers = parseRuntime
        ? matchingParsersForFile(parseRuntime.getEnabledParsers(), item.file.name)
        : [];
      if (currentParsers.length === 0) {
        nonSpectre.push(item.fallback);
        continue;
      }

      const firstParser = currentParsers[0];
      const allowLarge = item.file.size > MAX_PARSER_INPUT_BYTES
        && await ask(warnPluginLargeFileText(item.file.name, item.file.size, firstParser?.pluginName ?? 'The plugin')) === 'confirm';
      const job = parseRuntime?.beginJob(item.file.name, firstParser?.plugin.id, firstParser?.pluginName);
      let outcome;
      try {
        outcome = await runPluginParsers({
          fileName: item.file.name,
          fileSize: typeof item.file.size === 'number' ? item.file.size : undefined,
          readBytes: async () => {
            if (item.bytes) return item.bytes;
            if (typeof item.file.arrayBuffer === 'function') {
              return new Uint8Array(await item.file.arrayBuffer());
            }
            return new TextEncoder().encode(await item.file.text());
          },
          allowLarge,
          parsers: currentParsers,
          openRunner: (plugin) => openPluginRunner(plugin),
          signal: job?.signal,
          onParserChange: (parser) => job?.setParser(parser.plugin.id, parser.pluginName),
          onProgress: (progress) => job?.setProgress(progress),
          getStopReason: (pluginId) => job?.getStopReason(pluginId),
          isPluginEnabled: (pluginId) => !parseRuntime || parseRuntime.getEnabledParsers().some((entry) => entry.plugin.id === pluginId),
        });
      } finally {
        job?.finish();
      }

      if (outcome.kind === 'cancelled') {
        // Cancel in the progress toast names this one file: skip only it and continue with the rest.
        cancelledIndices.add(idx);
        if (isStaleWorkspace()) {
          reportStaleDrop(remainingNonSpectreNames());
          return;
        }
        continue;
      }

      if (isStaleWorkspace()) {
        reportStaleDrop(remainingNonSpectreNames());
        return;
      }

      switch (outcome.kind) {
        case 'parsed': {
          const parsed = pluginDataToParsedFile(outcome.data, item.id, item.file.name, outcome.pluginName);
          nonSpectre.push({ kind: 'data', input: { id: item.id, name: item.file.name, text: '', parsed } });
          break;
        }
        case 'unmatched':
          nonSpectre.push(item.fallback);
          break;
        case 'too-large': {
          const wizardFallback = wizardFallbackFromRead(item.fallback, targetPaneId, drop);
          pluginErrors.push({
            fileName: item.file.name,
            message: outcome.message,
            ...(wizardFallback ? { wizardFallback } : {}),
          });
          break;
        }
        case 'failed': {
          const wizardFallback = wizardFallbackFromRead(item.fallback, targetPaneId, drop);
          pluginErrors.push({
            fileName: item.file.name,
            message: `${outcome.pluginName}: ${outcome.reason}`,
            ...(wizardFallback ? { wizardFallback } : {}),
          });
          break;
        }
        case 'plugin-stopped': {
          const wizardFallback = wizardFallbackFromRead(item.fallback, targetPaneId, drop);
          pluginErrors.push({
            fileName: item.file.name,
            message: pluginStopMessage(outcome.pluginName, outcome.reason),
            ...(wizardFallback ? { wizardFallback } : {}),
          });
          break;
        }
      }
    }

    flushSync(() => {});
    if (isStaleWorkspace()) {
      reportStaleDrop(remainingNonSpectreNames());
      return;
    }

    for (const err of pluginErrors) {
      workspace.historyDispatch({
        type: 'change',
        record: false,
        command: { slice: 'files', action: { type: 'REPORT_IMPORT_ERROR', payload: err } },
      });
    }

    if (nonSpectre.length === 0) return;

    const invalid = nonSpectre.find(item => item.kind === 'invalid-workspace');
    if (invalid?.kind === 'invalid-workspace') {
      workspace.dispatch({ slice: 'files', action: { type: 'REPORT_IMPORT_ERROR', payload: {
        fileName: invalid.name,
        message: 'Not a valid workspace. The current workspace was left unchanged.',
      } } });
      return;
    }
    const workspaces = nonSpectre.filter(item => item.kind === 'workspace');
    if (workspaces.length > 1) {
      workspace.dispatch({ slice: 'files', action: { type: 'REPORT_IMPORT_ERROR', payload: {
        fileName: 'Workspace',
        message: 'Open only one workspace at a time.',
      } } });
      return;
    }
    const loaded = workspaces[0];
    let workspaceInput: { snapshot: WorkspaceSnapshotV5; legacy: boolean; choice?: 'replace' | 'cancel' } | undefined;
    if (loaded?.kind === 'workspace') {
      const counts = workspaceCounts(stateRef.current);
      const hasWork = counts !== null;
      if (counts && await ask(replaceWorkspaceText(counts, accepted.find(file => isJsonFileName(file.name))?.name)) !== 'confirm') return;
      if (isStaleWorkspace()) {
        reportStaleDrop(remainingNonSpectreNames());
        return;
      }
      workspaceInput = { snapshot: loaded.snapshot, legacy: loaded.legacy, choice: hasWork ? 'replace' : undefined };
      const traces = [...loaded.snapshot.files.flatMap(file => file.traces), ...loaded.snapshot.derivedTraces];
      syncTraceIdCounter(traces);
      syncParserFileCounter(maxTraceSerial(traces));
    }
    const inputs: OpenDataCommand[] = nonSpectre.flatMap(item => item.kind === 'data' ? [item.input] : []);
    const baseFiles = workspaceInput?.snapshot.files ?? stateRef.current.files.files;
    const names = new Set(baseFiles.map(file => file.fileName));
    const chosen: OpenDataCommand[] = [];
    for (const input of inputs) {
      if (isStaleWorkspace()) {
        reportStaleDrop(remainingNonSpectreNames());
        return;
      }
      const currentFiles = workspaceInput?.snapshot.files ?? stateRef.current.files.files;
      for (const file of currentFiles) names.add(file.fileName);
      let choice: OpenChoice | undefined;
      if (names.has(input.name)) {
        const answer = await ask(sameNameText(input.name, copyName(input.name, names)));
        if (answer === 'cancel') return;
        if (isStaleWorkspace()) {
          reportStaleDrop(remainingNonSpectreNames());
          return;
        }
        choice = answer === 'confirm' ? 'replace' : 'copy';
      }
      const existing = (workspaceInput?.snapshot.files ?? stateRef.current.files.files).find(file => file.fileName === input.name);
      chosen.push({ ...input, choice, expectedFileId: choice === 'replace' && existing ? String(existing.id) : undefined });
      names.add(input.name);
    }
    if (isStaleWorkspace()) {
      reportStaleDrop(remainingNonSpectreNames());
      return;
    }
    if (workspaceInput) guard?.openingWorkspace(accepted, chosen.length);
    workspace.historyDispatch({
      type: 'change',
      toastMessage: [`Opened ${chosen.length} file${chosen.length === 1 ? '' : 's'}`, ...chosen.flatMap(input => {
        const warning = input.parsed?.meta['Import warning'];
        return typeof warning === 'string' ? [`${input.name}: ${warning}`] : [];
      })].join('. '),
      toastKind: 'opened',
      command: { slice: 'open-data', inputs: chosen, targetPaneId, drop, maxGrid: maxGridRef.current, workspace: workspaceInput },
    });
  }, [workspace.historyDispatch, workspace.dispatch, ask, toast, spectreActions, parseRuntime]);
}
