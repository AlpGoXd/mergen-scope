// ============================================================================
// Mergen Scope — Spectre Simulation Results Dialog Store
// ============================================================================
// Split into two contexts so opening or closing a dialog session NEVER redraws
// chart panes or callers that only hold the stable open actions:
//   - SpectreImportActionsContext: stable action callbacks (useMemo on dispatch)
//   - SpectreImportSessionContext: active session (subscribed only by the modal)
// Uses a monotonic request token taken before the first await and invalidated
// on close or newer opens to prevent stale async races.
// ============================================================================

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import {
  inspectSingleSpectreFile,
  inspectSpectreFolder,
} from '../domain/parsers/spectre';
import type { SpectreAnalysisEntry, SpectreFolderFile } from '../domain/parsers/spectre';
import {
  fileToSpectreHandle,
  folderFilesFromInput,
  readDroppedDirectory,
} from '../hooks/drop-transfer';
import type { WebkitDirectoryEntry } from '../hooks/drop-transfer';
import { useAggregateWorkspace } from './aggregate-workspace-store';

export interface SpectreImportSession {
  readonly id: number;
  readonly sourceLabel: string;
  readonly folderName: string | null;
  readonly entries: readonly SpectreAnalysisEntry[];
  readonly warnings: readonly string[];
  readonly targetPaneId?: string;
  readonly drop?: boolean;
}

export interface SpectreImportActions {
  readonly openSpectreFile: (
    file: File,
    targetPaneId?: string,
    drop?: boolean,
    alreadyWarnedLarge?: boolean,
  ) => Promise<void>;
  readonly openSpectreFiles: (
    files: readonly File[],
    targetPaneId?: string,
    drop?: boolean,
    alreadyWarnedLarge?: boolean,
  ) => Promise<void>;
  readonly openSpectreFolderInput: (fileList: FileList | readonly File[], targetPaneId?: string) => Promise<void>;
  readonly openSpectreDirectoryEntries: (
    directories: readonly WebkitDirectoryEntry[],
    targetPaneId?: string,
    drop?: boolean,
  ) => Promise<void>;
  readonly openSpectreFolderFiles: (
    files: readonly SpectreFolderFile[],
    folderName: string | null,
    targetPaneId?: string,
    drop?: boolean,
  ) => Promise<void>;
  readonly closeSession: () => void;
}

const SpectreImportActionsContext = createContext<SpectreImportActions | null>(null);
const SpectreImportSessionContext = createContext<SpectreImportSession | null>(null);

function disambiguateFileDisplayName(entry: SpectreAnalysisEntry, fileName: string, multipleFiles: boolean): string {
  if (!multipleFiles) return entry.displayName;
  if (entry.displayName === fileName || entry.displayName.includes(fileName)) return entry.displayName;
  return `${entry.displayName} · ${fileName}`;
}

export function SpectreImportProvider({ children }: { children: React.ReactNode }) {
  const { dispatch: workspaceDispatch } = useAggregateWorkspace();
  const [session, setSession] = useState<SpectreImportSession | null>(null);
  // Request token taken BEFORE the first await and invalidated on close or a newer open.
  const requestSeqRef = useRef(0);

  const reportError = useCallback((fileName: string, message: string) => {
    workspaceDispatch({
      slice: 'files',
      action: { type: 'REPORT_IMPORT_ERROR', payload: { fileName, message } },
    });
  }, [workspaceDispatch]);

  const closeSession = useCallback(() => {
    requestSeqRef.current += 1;
    setSession(null);
  }, []);

  const openSpectreFiles = useCallback(async (
    files: readonly File[],
    targetPaneId?: string,
    drop = false,
    alreadyWarnedLarge = false,
  ) => {
    if (files.length === 0) return;
    requestSeqRef.current += 1;
    const reqId = requestSeqRef.current;
    const isCancelled = () => requestSeqRef.current !== reqId;

    const combinedEntries: SpectreAnalysisEntry[] = [];
    const combinedWarnings: string[] = [];
    const errors: { readonly fileName: string; readonly message: string }[] = [];
    const multipleFiles = files.length > 1;

    for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
      const file = files[fileIdx];
      if (!file) continue;
      if (isCancelled()) return;

      const handle = fileToSpectreHandle(file);
      const inspected = await inspectSingleSpectreFile(handle, isCancelled);
      if (isCancelled()) return;

      if (!inspected.ok) {
        errors.push({ fileName: file.name, message: inspected.error });
        continue;
      }

      for (const entry of inspected.entries) {
        const displayName = disambiguateFileDisplayName(entry, file.name, multipleFiles);
        combinedEntries.push({
          ...entry,
          id: multipleFiles ? `file-${fileIdx}:${entry.id}` : entry.id,
          displayName,
          ...(alreadyWarnedLarge ? { largeFileWarning: false } : {}),
        });
      }
      for (const w of inspected.warnings) combinedWarnings.push(w);
    }

    if (isCancelled()) return;

    for (const err of errors) {
      reportError(err.fileName, err.message);
    }
    if (combinedEntries.length === 0) return;

    const firstFile = files[0];
    const sourceLabel = files.length === 1 && firstFile
      ? firstFile.name
      : `${files.length} files`;

    setSession({
      id: reqId,
      sourceLabel,
      folderName: null,
      entries: combinedEntries,
      warnings: combinedWarnings,
      ...(targetPaneId ? { targetPaneId } : {}),
      ...(drop ? { drop: true } : {}),
    });
  }, [reportError]);

  const openSpectreFile = useCallback(async (
    file: File,
    targetPaneId?: string,
    drop = false,
    alreadyWarnedLarge = false,
  ) => {
    await openSpectreFiles([file], targetPaneId, drop, alreadyWarnedLarge);
  }, [openSpectreFiles]);

  const openSpectreFolderFiles = useCallback(async (
    files: readonly SpectreFolderFile[],
    folderName: string | null,
    targetPaneId?: string,
    drop = false,
  ) => {
    requestSeqRef.current += 1;
    const reqId = requestSeqRef.current;
    const isCancelled = () => requestSeqRef.current !== reqId;

    const inspected = await inspectSpectreFolder(files, folderName, isCancelled);
    if (isCancelled()) return;

    if (!inspected.ok) {
      reportError(folderName ?? 'Simulation folder', inspected.error);
      return;
    }

    setSession({
      id: reqId,
      sourceLabel: folderName ?? 'Simulation results',
      folderName: inspected.folderName,
      entries: inspected.entries,
      warnings: inspected.warnings,
      ...(targetPaneId ? { targetPaneId } : {}),
      ...(drop ? { drop: true } : {}),
    });
  }, [reportError]);

  const openSpectreFolderInput = useCallback(async (
    fileList: FileList | readonly File[],
    targetPaneId?: string,
  ) => {
    const { folderName, files } = folderFilesFromInput(fileList);
    if (files.length === 0) return;
    await openSpectreFolderFiles(files, folderName, targetPaneId, false);
  }, [openSpectreFolderFiles]);

  const openSpectreDirectoryEntries = useCallback(async (
    directories: readonly WebkitDirectoryEntry[],
    targetPaneId?: string,
    drop = true,
  ) => {
    if (directories.length === 0) return;
    requestSeqRef.current += 1;
    const reqId = requestSeqRef.current;
    const isCancelled = () => requestSeqRef.current !== reqId;

    const combinedEntries: SpectreAnalysisEntry[] = [];
    const combinedWarnings: string[] = [];
    const errors: { readonly fileName: string; readonly message: string }[] = [];
    const succeededFolderNames: string[] = [];
    const multipleDirs = directories.length > 1;

    for (let dirIdx = 0; dirIdx < directories.length; dirIdx++) {
      const dir = directories[dirIdx];
      if (!dir) continue;
      if (isCancelled()) return;

      const read = await readDroppedDirectory(dir, isCancelled);
      if (isCancelled()) return;

      if (!read.ok) {
        if (!read.cancelled) errors.push({ fileName: dir.name, message: read.error });
        continue;
      }

      const inspected = await inspectSpectreFolder(read.files, read.folderName, isCancelled);
      if (isCancelled()) return;

      if (!inspected.ok) {
        errors.push({ fileName: read.folderName, message: inspected.error });
        continue;
      }

      succeededFolderNames.push(read.folderName);
      for (const entry of inspected.entries) {
        combinedEntries.push({
          ...entry,
          id: multipleDirs ? `dir-${dirIdx}:${entry.id}` : entry.id,
          displayName: multipleDirs ? `${read.folderName}/${entry.displayName}` : entry.displayName,
        });
      }
      for (const w of inspected.warnings) combinedWarnings.push(w);
    }

    if (isCancelled()) return;

    for (const err of errors) {
      reportError(err.fileName, err.message);
    }
    if (combinedEntries.length === 0) return;

    const singleFolder = succeededFolderNames.length === 1 ? (succeededFolderNames[0] ?? null) : null;
    const sourceLabel = singleFolder ?? `${succeededFolderNames.length} folders`;

    setSession({
      id: reqId,
      sourceLabel,
      folderName: singleFolder,
      entries: combinedEntries,
      warnings: combinedWarnings,
      ...(targetPaneId ? { targetPaneId } : {}),
      ...(drop ? { drop: true } : {}),
    });
  }, [reportError]);

  const actions = useMemo<SpectreImportActions>(() => ({
    openSpectreFile,
    openSpectreFiles,
    openSpectreFolderInput,
    openSpectreDirectoryEntries,
    openSpectreFolderFiles,
    closeSession,
  }), [
    openSpectreFile,
    openSpectreFiles,
    openSpectreFolderInput,
    openSpectreDirectoryEntries,
    openSpectreFolderFiles,
    closeSession,
  ]);

  return (
    <SpectreImportActionsContext.Provider value={actions}>
      <SpectreImportSessionContext.Provider value={session}>
        {children}
      </SpectreImportSessionContext.Provider>
    </SpectreImportActionsContext.Provider>
  );
}

export function useOptionalSpectreImportActions(): SpectreImportActions | null {
  return useContext(SpectreImportActionsContext);
}

export function useOptionalSpectreImportSession(): SpectreImportSession | null {
  return useContext(SpectreImportSessionContext);
}
