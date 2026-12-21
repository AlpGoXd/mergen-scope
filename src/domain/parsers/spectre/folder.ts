// ============================================================================
// Mergen Scope — Spectre Results Folder & logFile Discovery
// ============================================================================
// Pure domain module (no React, no DOM). Reads only file heads (and logFile)
// to list analyses; full files are read only when an analysis is opened.
// ============================================================================

import { classifyFileSize, refuseLargeFileMessage } from "../../file-size-policy.ts";
import { detectSpectreFormat, SPECTRE_SNIFF_BYTES } from "./detect.ts";
import { inspectSpectreFile } from "./index.ts";
import { inspectNutmegLazy } from "./nutmeg.ts";
import { parsePsfAsciiLogFile } from "./psf-ascii.ts";
import type { LogFileAnalysisEntry } from "./psf-ascii.ts";
import {
  classifySweepDomain,
  LTSPICE_UNSUPPORTED_REASON,
  MAX_FOLDER_FILES,
  MAX_NESTING_DEPTH,
  PSFXL_UNSUPPORTED_REASON,
  UNSUPPORTED_SWEEP_REASON,
} from "./types.ts";
import type { SpectreAnalysisInfo } from "./types.ts";

// ---------------------------------------------------------------------------
// Abstract file handle (browser File or Node fs adapter in tests)
// ---------------------------------------------------------------------------

export interface SpectreFolderFile {
  readonly name: string;
  readonly relativePath: string;
  readonly size: number;
  readonly readHead: (maxBytes: number) => Promise<ArrayBuffer>;
  readonly readRange?: (start: number, end: number) => Promise<ArrayBuffer>;
  readonly readAll: () => Promise<ArrayBuffer>;
}

export interface SpectreSweptParam {
  readonly name: string;
  readonly value: string;
}

export interface SpectreAnalysisEntry {
  /** Unique stable ID within the opened dialog session. */
  readonly id: string;
  /** Display name shown in the dialog (e.g. "myac", "ac1 · R1:r = 1000"). */
  readonly displayName: string;
  /** File name when opened into Mergen Scope (e.g. "<folder>/<analysis>" or "<fileName>"). */
  readonly openFileName: string;
  /** Underlying file handle to read on demand. */
  readonly file: SpectreFolderFile;
  /** Plot index inside the file (0 for PSF; 0..N-1 for multi-plot Nutmeg). */
  readonly plotIndex: number;
  /** Analysis metadata & signals once inspected (null only if inspection failed or deferred). */
  readonly info: SpectreAnalysisInfo | null;
  readonly analysisType: string;
  readonly description: string;
  readonly pointCount: number | null;
  readonly signalCount: number | null;
  readonly openable: boolean;
  readonly disabledReason?: string;
  readonly sweptParams: readonly SpectreSweptParam[];
  readonly logHeaderProps?: Readonly<Record<string, string | number>>;
  /** True when the file exceeds the 50 MB warning threshold (asks before reading full file). */
  readonly largeFileWarning: boolean;
}

export type SpectreFolderInspectResult =
  | {
      readonly ok: true;
      readonly folderName: string | null;
      readonly entries: readonly SpectreAnalysisEntry[];
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

// ---------------------------------------------------------------------------
// Path safety helpers
// ---------------------------------------------------------------------------

/** Normalize a relative path inside a folder and reject any path escaping it. */
export function sanitizeRelativePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) return null;
  if (/^[a-zA-Z]:/.test(trimmed)) return null;
  const normalized = trimmed.replace(/\\/g, "/");
  const segments = normalized.split("/");
  const clean: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    clean.push(seg);
  }
  return clean.length > 0 ? clean.join("/") : null;
}

// ---------------------------------------------------------------------------
// Header-only inspection (avoids reading 200 MB value sections!)
// ---------------------------------------------------------------------------

const INITIAL_HEADER_BYTES = 65_536;
const MAX_HEADER_PREFIX_BYTES = 16 * 1024 * 1024; // 16 MB safety cap for huge 200k-signal headers

/** Find where section 4 (values) starts in a psfbin header prefix by walking forward links. */
function findPsfBinValuesStart(head: ArrayBuffer): number | null {
  if (head.byteLength < 16) return null;
  const view = new DataView(head);
  let pos = 4;
  let secCode = view.getUint32(0, false);
  let prevStart = 0;

  for (let iter = 0; iter < 12; iter++) {
    let fwd = -1;
    while (pos + 8 <= head.byteLength) {
      const tag = view.getUint32(pos, false);
      if (tag === 0x15) {
        fwd = view.getUint32(pos + 4, false);
        pos += 8;
      } else if (tag === 0x16) {
        pos += 8;
      } else {
        break;
      }
    }
    if (secCode === 4) {
      return pos;
    }
    if (fwd < 4 || (fwd & 3) !== 0 || fwd <= prevStart) return null;
    if (fwd > head.byteLength) {
      // Need at least up to fwd + 16 to inspect the next section's header links.
      return fwd + 64;
    }
    const nextCode = view.getUint32(fwd - 4, false);
    if (nextCode === 0x0f) return fwd;
    prevStart = fwd - 4;
    secCode = nextCode;
    pos = fwd;
  }
  return null;
}

/**
 * Inspect a Spectre/Nutmeg file reading only as much of the file head/ranges as
 * needed to parse metadata and signal declarations (never reading full payloads
 * of large files before the user confirms opening them).
 */
export async function inspectSpectreFileLazy(
  file: SpectreFolderFile,
  fallbackName = file.name,
  isCancelled?: () => boolean,
): Promise<ReturnType<typeof inspectSpectreFile>> {
  const sniffLen = Math.min(file.size, SPECTRE_SNIFF_BYTES);
  const sniffBuf = await file.readHead(sniffLen);
  if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
  const kind = detectSpectreFormat(new Uint8Array(sniffBuf));

  if (kind === null) {
    return { ok: false, error: "File is not a recognized Cadence Spectre (PSF) or Nutmeg simulation result." };
  }
  if (kind === "ltspice") {
    return { ok: false, error: LTSPICE_UNSUPPORTED_REASON, rejectedFormat: "ltspice" };
  }
  if (kind === "psfxl") {
    return inspectSpectreFile(sniffBuf, fallbackName, file.size);
  }

  // Small files (<= 256 KB): read whole file in one shot.
  if (file.size <= 256 * 1024) {
    const full = await file.readAll();
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
    return inspectSpectreFile(full, fallbackName, file.size);
  }

  // Large Nutmeg files: walk headers (and binary plots by header size) using range reads;
  // never call readAll() during inspection / folder listing.
  if (kind === "nutmeg-binary" || kind === "nutmeg-ascii") {
    const readRange = file.readRange
      ?? (async (start: number, end: number) => {
        const clampedEnd = Math.min(file.size, Math.min(end, MAX_HEADER_PREFIX_BYTES));
        const head = await file.readHead(clampedEnd);
        return head.slice(Math.min(start, head.byteLength), Math.min(end, head.byteLength));
      });
    return inspectNutmegLazy({ size: file.size, readRange }, fallbackName, isCancelled);
  }

  // PSF binary: follow section forward links to read only sections 0..3 + a tiny slice of section 4.
  if (kind === "psfbin") {
    let readSize = Math.min(file.size, INITIAL_HEADER_BYTES);
    for (let attempt = 0; attempt < 6; attempt++) {
      const prefix = await file.readHead(readSize);
      if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
      const needed = findPsfBinValuesStart(prefix);
      if (needed !== null && needed <= prefix.byteLength) {
        const finalLen = Math.min(file.size, Math.max(prefix.byteLength, needed + 64));
        const finalBuf = finalLen > prefix.byteLength ? await file.readHead(finalLen) : prefix;
        if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
        return inspectSpectreFile(finalBuf, fallbackName, file.size);
      }
      if (needed !== null && needed > readSize && needed <= MAX_HEADER_PREFIX_BYTES) {
        readSize = Math.min(file.size, needed + 4096);
        continue;
      }
      const nextSize = Math.min(file.size, Math.min(MAX_HEADER_PREFIX_BYTES, readSize * 4));
      if (nextSize <= readSize) {
        return inspectSpectreFile(prefix, fallbackName, file.size);
      }
      readSize = nextSize;
    }
    const fallbackBuf = await file.readHead(Math.min(file.size, MAX_HEADER_PREFIX_BYTES));
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
    return inspectSpectreFile(fallbackBuf, fallbackName, file.size);
  }

  // PSF ASCII: read progressively until VALUE section marker appears (without reading the VALUE body).
  let readSize = Math.min(file.size, INITIAL_HEADER_BYTES);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  while (true) {
    const prefix = await file.readHead(readSize);
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
    const text = decoder.decode(prefix);
    if (/(?:^|\r?\n)VALUE(?:\r?\n|\s|$)/.test(text) || readSize >= file.size || readSize >= MAX_HEADER_PREFIX_BYTES) {
      return inspectSpectreFile(prefix, fallbackName, file.size);
    }
    readSize = Math.min(file.size, Math.min(MAX_HEADER_PREFIX_BYTES, readSize * 4));
  }
}

// ---------------------------------------------------------------------------
// logFile parametric naming & sweep value collection
// ---------------------------------------------------------------------------

function formatSweepParamValue(val: string | number): string {
  if (typeof val === "string") return val;
  if (!Number.isFinite(val)) return String(val);
  // Compact clean formatting: 1000.00 -> "1000", 1.00000e-06 -> "1e-6".
  const rounded = Number(val.toPrecision(12));
  return String(rounded);
}

/**
 * Derive a clean short analysis name from a logFile entry ID and analysis type.
 * Examples:
 * - "myac-ac", "ac" -> "myac"
 * - "mysweep-000_ac1-ac", "ac" -> "ac1"
 * - "mysweep-000_mynestedsweep-000_ac2-ac", "ac" -> "ac2"
 * - "swp_t-001_swp_r-001_tran1-tran", "tran" -> "tran1"
 */
function shortLeafAnalysisName(entryId: string, analysisType: string, hasParent: boolean): string {
  let base = entryId;
  if (analysisType && base.endsWith(`-${analysisType}`)) {
    base = base.slice(0, -(analysisType.length + 1));
  }
  if (hasParent) {
    // Strip leading "<parent>-NNN_" sweep instance prefixes.
    const match = /(?:^|_)([^_-][^_]*)$/.exec(base);
    // Walk past any `<name>-<digits>_` prefixes from left to right.
    let rest = base;
    while (true) {
      const prefix = /^[^_]+-\d+_(.+)$/.exec(rest);
      if (!prefix?.[1]) break;
      rest = prefix[1];
    }
    if (rest && rest !== base) return rest;
    if (match?.[1]) return match[1];
  }
  return base || entryId;
}

/** Collect swept parameter name/value pairs from outer parent -> inner leaf. */
function collectSweptParams(
  entry: LogFileAnalysisEntry,
  byId: ReadonlyMap<string, LogFileAnalysisEntry>,
): readonly SpectreSweptParam[] {
  // Build chain [leaf, parent, grandparent, ...]
  const chain: LogFileAnalysisEntry[] = [entry];
  const visited = new Set<string>([entry.id]);
  let cur = entry;
  for (let depth = 0; depth < MAX_NESTING_DEPTH; depth++) {
    if (!cur.parent) break;
    if (visited.has(cur.parent)) break;
    const parentEntry = byId.get(cur.parent);
    if (!parentEntry) break;
    visited.add(parentEntry.id);
    chain.push(parentEntry);
    cur = parentEntry;
  }

  // Walk from outermost ancestor down to the leaf: each child carries the value of its parent's sweepVariable.
  const params: SpectreSweptParam[] = [];
  for (let i = chain.length - 1; i >= 1; i--) {
    const parentNode = chain[i];
    const childNode = chain[i - 1];
    if (!parentNode || !childNode) continue;
    for (const sweepVar of parentNode.sweepVariables) {
      const val = childNode.props[sweepVar];
      if (val !== undefined) {
        params.push({ name: sweepVar, value: formatSweepParamValue(val) });
      }
    }
  }
  return params;
}

// ---------------------------------------------------------------------------
// Public folder / single-file discovery
// ---------------------------------------------------------------------------

/** Inspect a single Spectre or Nutmeg file into dialog entries (one per plot). */
export async function inspectSingleSpectreFile(
  file: SpectreFolderFile,
  isCancelled?: () => boolean,
): Promise<SpectreFolderInspectResult> {
  const sizeClass = classifyFileSize(file.size);
  if (sizeClass === "refuse") {
    return { ok: false, error: refuseLargeFileMessage(file.size) };
  }

  const inspected = await inspectSpectreFileLazy(file, file.name, isCancelled);
  if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
  if (!inspected.ok) {
    return { ok: false, error: inspected.error };
  }

  const multiPlot = inspected.analyses.length > 1;
  const entries: SpectreAnalysisEntry[] = inspected.analyses.map((analysis) => {
    const displayName = multiPlot
      ? `${analysis.analysisName} (#${analysis.plotIndex + 1})`
      : analysis.analysisName || file.name;
    const openFileName = multiPlot ? `${file.name} · ${analysis.analysisName}` : file.name;
    return {
      id: `${file.relativePath}#${analysis.plotIndex}`,
      displayName,
      openFileName,
      file,
      plotIndex: analysis.plotIndex,
      info: analysis,
      analysisType: analysis.analysisType,
      description: analysis.description,
      pointCount: analysis.pointCount,
      signalCount: analysis.selectableCount,
      openable: analysis.openable,
      ...(analysis.disabledReason ? { disabledReason: analysis.disabledReason } : {}),
      sweptParams: [],
      largeFileWarning: sizeClass === "warn",
    };
  });

  return { ok: true, folderName: null, entries, warnings: [] };
}

/**
 * Inspect a folder of Spectre results:
 * - Uses `logFile` when present to name analyses and collect parametric sweep values.
 * - Ignores `logFile` paths that try to escape the folder or aren't among the opened files.
 * - Without `logFile`, sniffs each file's leading bytes and lists recognized simulation files.
 */
export async function inspectSpectreFolder(
  files: readonly SpectreFolderFile[],
  folderName: string | null,
  isCancelled?: () => boolean,
): Promise<SpectreFolderInspectResult> {
  if (files.length === 0) {
    return { ok: false, error: "The selected folder contains no files." };
  }
  if (files.length > MAX_FOLDER_FILES) {
    return { ok: false, error: `Too many files in folder (${files.length.toLocaleString("en-US")}). At most ${MAX_FOLDER_FILES.toLocaleString("en-US")} files can be inspected at once.` };
  }

  const warnings: string[] = [];

  // Index opened files by sanitized relative path and by top-level filename.
  const byRelPath = new Map<string, SpectreFolderFile>();
  const byBaseName = new Map<string, SpectreFolderFile>();
  const allFileNames = new Set<string>();

  for (const f of files) {
    const safeRel = sanitizeRelativePath(f.relativePath) ?? sanitizeRelativePath(f.name);
    if (!safeRel) continue;
    byRelPath.set(safeRel, f);
    allFileNames.add(safeRel);
    if (!safeRel.includes("/")) {
      byBaseName.set(safeRel, f);
    }
  }

  const hasCompanionPsfxl = (relPath: string): boolean => allFileNames.has(`${relPath}.psfxl`);
  const formatOpenName = (analysisLabel: string): string =>
    folderName ? `${folderName}/${analysisLabel}` : analysisLabel;

  // Look for a root `logFile` (case-exact preferred, then case-insensitive).
  const logFileHandle = byBaseName.get("logFile")
    ?? files.find((f) => !f.relativePath.includes("/") && f.name.toLowerCase() === "logfile");

  if (logFileHandle && classifyFileSize(logFileHandle.size) !== "refuse") {
    const logBuf = await logFileHandle.readAll();
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
    const logText = new TextDecoder("utf-8", { fatal: false }).decode(logBuf);
    const parsedLog = parsePsfAsciiLogFile(logText);

    if (parsedLog.ok && parsedLog.log.entries.length > 0) {
      const logEntries = parsedLog.log.entries;
      const byId = new Map<string, LogFileAnalysisEntry>();
      const parentIds = new Set<string>();
      for (const e of logEntries) {
        byId.set(e.id, e);
        if (e.parent) parentIds.add(e.parent);
      }

      const results: SpectreAnalysisEntry[] = [];
      const seenDataFiles = new Set<string>();

      for (const logEntry of logEntries) {
        // Skip intermediate sweep / montecarlo parent container nodes when they are sweep parents.
        const isSweepParent =
          parentIds.has(logEntry.id)
          || logEntry.analysisType === "sweep"
          || logEntry.analysisType === "montecarlo"
          || logEntry.props["sweep_tree_type"] === "sweepNode";
        if (isSweepParent) continue;

        const safeDataPath = sanitizeRelativePath(logEntry.dataFile);
        if (!safeDataPath) continue;
        const fileHandle = byRelPath.get(safeDataPath) ?? byBaseName.get(safeDataPath);
        if (!fileHandle) continue;

        seenDataFiles.add(safeDataPath);

        const sweptParams = collectSweptParams(logEntry, byId);
        const baseName = shortLeafAnalysisName(logEntry.id, logEntry.analysisType, Boolean(logEntry.parent));
        const sweepSuffix = sweptParams.length > 0
          ? ` · ${sweptParams.map((p) => `${p.name} = ${p.value}`).join(", ")}`
          : "";
        const displayName = `${baseName}${sweepSuffix}`;

        const sizeClass = classifyFileSize(fileHandle.size);
        if (sizeClass === "refuse") {
          results.push({
            id: logEntry.id,
            displayName,
            openFileName: formatOpenName(displayName),
            file: fileHandle,
            plotIndex: 0,
            info: null,
            analysisType: logEntry.analysisType,
            description: logEntry.description,
            pointCount: null,
            signalCount: null,
            openable: false,
            disabledReason: refuseLargeFileMessage(fileHandle.size),
            sweptParams,
            logHeaderProps: parsedLog.log.headerProps,
            largeFileWarning: false,
          });
          continue;
        }

        const psfxlCompanion = hasCompanionPsfxl(safeDataPath);
        const inspected = await inspectSpectreFileLazy(fileHandle, baseName, isCancelled);
        if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };

        if (psfxlCompanion || (inspected.ok && inspected.format === "psfxl")) {
          const info = inspected.ok ? inspected.analyses[0] ?? null : null;
          results.push({
            id: logEntry.id,
            displayName,
            openFileName: formatOpenName(displayName),
            file: fileHandle,
            plotIndex: 0,
            info: info ? { ...info, format: "psfxl", openable: false, disabledReason: PSFXL_UNSUPPORTED_REASON } : null,
            analysisType: logEntry.analysisType || info?.analysisType || "tran",
            description: logEntry.description || info?.description || "",
            pointCount: info?.pointCount ?? null,
            signalCount: info ? info.selectableCount : null,
            openable: false,
            disabledReason: PSFXL_UNSUPPORTED_REASON,
            sweptParams,
            logHeaderProps: parsedLog.log.headerProps,
            largeFileWarning: sizeClass === "warn",
          });
          continue;
        }

        if (!inspected.ok) {
          // Even if the file couldn't be parsed, check if logFile says it's non-time/freq (e.g. info/dc)
          const logSweep = logEntry.sweepVariables[0];
          const logClassified = logSweep
            ? classifySweepDomain(logSweep, null, logEntry.analysisType)
            : { domain: null, unit: null };
          const reason = logClassified.domain === null ? UNSUPPORTED_SWEEP_REASON : inspected.error;
          results.push({
            id: logEntry.id,
            displayName,
            openFileName: formatOpenName(displayName),
            file: fileHandle,
            plotIndex: 0,
            info: null,
            analysisType: logEntry.analysisType,
            description: logEntry.description,
            pointCount: null,
            signalCount: null,
            openable: false,
            disabledReason: reason,
            sweptParams,
            logHeaderProps: parsedLog.log.headerProps,
            largeFileWarning: sizeClass === "warn",
          });
          continue;
        }

        for (const analysis of inspected.analyses) {
          const multiPlot = inspected.analyses.length > 1;
          const entryDisplay = multiPlot ? `${displayName} (#${analysis.plotIndex + 1})` : displayName;
          results.push({
            id: multiPlot ? `${logEntry.id}#${analysis.plotIndex}` : logEntry.id,
            displayName: entryDisplay,
            openFileName: formatOpenName(entryDisplay),
            file: fileHandle,
            plotIndex: analysis.plotIndex,
            info: analysis,
            analysisType: logEntry.analysisType || analysis.analysisType,
            description: logEntry.description || analysis.description,
            pointCount: analysis.pointCount,
            signalCount: analysis.selectableCount,
            openable: analysis.openable,
            ...(analysis.disabledReason ? { disabledReason: analysis.disabledReason } : {}),
            sweptParams,
            logHeaderProps: parsedLog.log.headerProps,
            largeFileWarning: sizeClass === "warn",
          });
        }
      }

      if (results.length > 0) {
        return { ok: true, folderName, entries: results, warnings };
      }
      warnings.push("logFile referenced no files present in the opened folder; scanned folder contents instead.");
    }
  }

  // Fallback without logFile (or when logFile matched nothing): sniff each file by content.
  const entries: SpectreAnalysisEntry[] = [];
  // Sort deterministically by relative path.
  const sortedFiles = [...files].sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  for (const fileHandle of sortedFiles) {
    const safeRel = sanitizeRelativePath(fileHandle.relativePath) ?? sanitizeRelativePath(fileHandle.name);
    if (!safeRel) continue;
    // Skip logFile itself and PSFXL companion files (.psfxl / .sig) when their stub file is present.
    if (fileHandle.name.toLowerCase() === "logfile") continue;
    if (safeRel.endsWith(".psfxl") && allFileNames.has(safeRel.slice(0, -".psfxl".length))) continue;
    if (safeRel.endsWith(".sig") && allFileNames.has(safeRel.slice(0, -".sig".length))) continue;

    const sizeClass = classifyFileSize(fileHandle.size);
    const sniffBuf = await fileHandle.readHead(Math.min(fileHandle.size, SPECTRE_SNIFF_BYTES));
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
    const kind = detectSpectreFormat(new Uint8Array(sniffBuf));
    if (kind === null) continue;

    if (sizeClass === "refuse") {
      entries.push({
        id: safeRel,
        displayName: fileHandle.name,
        openFileName: formatOpenName(fileHandle.name),
        file: fileHandle,
        plotIndex: 0,
        info: null,
        analysisType: "unknown",
        description: "",
        pointCount: null,
        signalCount: null,
        openable: false,
        disabledReason: refuseLargeFileMessage(fileHandle.size),
        sweptParams: [],
        largeFileWarning: false,
      });
      continue;
    }

    if (kind === "ltspice") {
      entries.push({
        id: safeRel,
        displayName: fileHandle.name,
        openFileName: formatOpenName(fileHandle.name),
        file: fileHandle,
        plotIndex: 0,
        info: null,
        analysisType: "raw",
        description: "",
        pointCount: null,
        signalCount: null,
        openable: false,
        disabledReason: LTSPICE_UNSUPPORTED_REASON,
        sweptParams: [],
        largeFileWarning: sizeClass === "warn",
      });
      continue;
    }

    const psfxlCompanion = hasCompanionPsfxl(safeRel);
    const inspected = await inspectSpectreFileLazy(fileHandle, fileHandle.name, isCancelled);
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };

    if (psfxlCompanion || (inspected.ok && inspected.format === "psfxl")) {
      const info = inspected.ok ? inspected.analyses[0] ?? null : null;
      const displayName = info?.analysisName || fileHandle.name;
      entries.push({
        id: safeRel,
        displayName,
        openFileName: formatOpenName(displayName),
        file: fileHandle,
        plotIndex: 0,
        info: info ? { ...info, format: "psfxl", openable: false, disabledReason: PSFXL_UNSUPPORTED_REASON } : null,
        analysisType: info?.analysisType || "tran",
        description: info?.description || "",
        pointCount: info?.pointCount ?? null,
        signalCount: info ? info.selectableCount : null,
        openable: false,
        disabledReason: PSFXL_UNSUPPORTED_REASON,
        sweptParams: [],
        largeFileWarning: sizeClass === "warn",
      });
      continue;
    }

    if (!inspected.ok) continue;

    for (const analysis of inspected.analyses) {
      const multiPlot = inspected.analyses.length > 1;
      const baseLabel = analysis.analysisName || fileHandle.name;
      const displayName = multiPlot ? `${baseLabel} (#${analysis.plotIndex + 1})` : baseLabel;
      entries.push({
        id: `${safeRel}#${analysis.plotIndex}`,
        displayName,
        openFileName: formatOpenName(displayName),
        file: fileHandle,
        plotIndex: analysis.plotIndex,
        info: analysis,
        analysisType: analysis.analysisType,
        description: analysis.description,
        pointCount: analysis.pointCount,
        signalCount: analysis.selectableCount,
        openable: analysis.openable,
        ...(analysis.disabledReason ? { disabledReason: analysis.disabledReason } : {}),
        sweptParams: [],
        largeFileWarning: sizeClass === "warn",
      });
    }
  }

  if (entries.length === 0) {
    return {
      ok: false,
      error: folderName
        ? `No Spectre or Nutmeg simulation results were found in "${folderName}".`
        : "No Spectre or Nutmeg simulation results were found in this folder.",
    };
  }

  return { ok: true, folderName, entries, warnings };
}
