// ============================================================================
// Mergen Scope — Spectre Simulation Results Unified Decoder Entry Point
// ============================================================================
// Pure domain module (no React, no DOM). Dispatches by content only.
// ============================================================================

import { detectSpectreFormat, SPECTRE_SNIFF_BYTES } from "./detect.ts";
import { inspectNutmeg, readNutmegSignals } from "./nutmeg.ts";
import { inspectPsfAscii, readPsfAsciiSignals } from "./psf-ascii.ts";
import { inspectPsfBinary, readPsfBinarySignals } from "./psf-binary.ts";
import { LTSPICE_UNSUPPORTED_REASON, PSFXL_UNSUPPORTED_REASON } from "./types.ts";
import type {
  SpectreAnalysisInfo,
  SpectreInspectResult,
  SpectreReadResult,
} from "./types.ts";

export { detectSpectreFormat, SPECTRE_SNIFF_BYTES } from "./detect.ts";
export type { DetectedSpectreKind } from "./detect.ts";
export { parsePsfAsciiLogFile } from "./psf-ascii.ts";
export type { LogFileAnalysisEntry, ParsedLogFile } from "./psf-ascii.ts";
export {
  inspectSingleSpectreFile,
  inspectSpectreFileLazy,
  inspectSpectreFolder,
  sanitizeRelativePath,
} from "./folder.ts";
export type {
  SpectreAnalysisEntry,
  SpectreFolderFile,
  SpectreFolderInspectResult,
  SpectreSweptParam,
} from "./folder.ts";
export { buildSpectreParsedFile, SPECTRE_DB_FLOOR } from "./to-parsed-file.ts";
export type { BuildSpectreParsedFileOptions, BuildSpectreParsedFileResult } from "./to-parsed-file.ts";
export {
  filterSpectreSignals,
  SPECTRE_SIGNAL_RENDER_CAP,
  summarizeSpectreSelection,
  toggleSelectShownSignals,
  tracesPerComplexSignal,
} from "./picker.ts";
export type { SpectreSelectionSummary } from "./picker.ts";
export * from "./types.ts";

/**
 * Inspect any Spectre PSF binary, PSF ASCII, PSFXL, or Nutmeg file by content.
 * Does not decode signal values.
 */
export function inspectSpectreFile(
  buffer: ArrayBuffer,
  fallbackName = "",
  totalByteLength?: number,
): SpectreInspectResult {
  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, SPECTRE_SNIFF_BYTES));
  const kind = detectSpectreFormat(head);

  if (kind === "ltspice") {
    return { ok: false, error: LTSPICE_UNSUPPORTED_REASON, rejectedFormat: "ltspice" };
  }
  if (kind === "psfxl") {
    return {
      ok: true,
      format: "psfxl",
      analyses: [{
        format: "psfxl",
        plotIndex: 0,
        analysisType: "tran",
        analysisName: fallbackName || "Analysis",
        description: "",
        sweep: null,
        pointCount: null,
        signals: [],
        selectableCount: 0,
        hasComplexSignals: false,
        openable: false,
        disabledReason: PSFXL_UNSUPPORTED_REASON,
        warnings: [],
        headerProps: {},
      }],
    };
  }
  if (kind === "psfbin") {
    return inspectPsfBinary(buffer, fallbackName, totalByteLength);
  }
  if (kind === "psfascii") {
    return inspectPsfAscii(buffer, fallbackName);
  }
  if (kind === "nutmeg-binary" || kind === "nutmeg-ascii") {
    return inspectNutmeg(buffer, fallbackName);
  }
  return { ok: false, error: "File is not a recognized Cadence Spectre (PSF) or Nutmeg simulation result." };
}

/**
 * Decode the requested signal values from a Spectre PSF or Nutmeg file.
 */
export function readSpectreSignals(
  buffer: ArrayBuffer,
  info: SpectreAnalysisInfo,
  names: readonly string[],
): SpectreReadResult {
  switch (info.format) {
    case "psfbin":
      return readPsfBinarySignals(buffer, info, names);
    case "psfascii":
      return readPsfAsciiSignals(buffer, info, names);
    case "nutmeg-binary":
    case "nutmeg-ascii":
      return readNutmegSignals(buffer, info, names);
    case "psfxl":
      return { ok: false, error: PSFXL_UNSUPPORTED_REASON };
  }
}
