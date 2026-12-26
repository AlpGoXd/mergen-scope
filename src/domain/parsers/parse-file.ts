// ============================================================================
// Mergen Scope — Measurement File Parser (dispatcher)
// ============================================================================
// Ported from: app-modules/parser-helpers.js (parseMeasurementFile)
// ============================================================================

import type { ParsedFile, FileClassification } from "../../types/file.ts";
import { classify, looksLikeRsDatText, looksLikeTouchstoneText, startsWithTouchstoneOptions, TOUCHSTONE_OPTION_TOKEN } from "./classifier.ts";
import { parseRSDat } from "./rs-dat.ts";
import { parseTouchstoneFile } from "./touchstone.ts";
import { parseTabularFile } from "./tabular.ts";
import { detectTabular, firstContentLines } from "./tabular-detect.ts";

export { looksLikeRsDatText, looksLikeTouchstoneText, TOUCHSTONE_OPTION_TOKEN };

// ---------------------------------------------------------------------------
// Format detection helpers
// ---------------------------------------------------------------------------

function isTouchstoneFileName(fileName: string): boolean {
  return /\.(s\d+p)$/i.test(String(fileName ?? ""));
}

function detectImportedFileFormat(text: string, fileName: string): string {
  if (isTouchstoneFileName(fileName)) return "touchstone";
  if (looksLikeTouchstoneText(text)) return "touchstone";
  return "rs-dat";
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

/** Parse a measurement file, dispatching to the appropriate parser. */
export function parseMeasurementFile(
  text: string,
  fileName: string,
  fileProfile?: FileClassification | null,
): ParsedFile {
  const profile = fileProfile ?? classify(text, fileName);
  const isDatFile = /\.dat$/i.test(String(fileName ?? ""));

  // Prefer the dedicated R&S DAT parser for .dat files to avoid
  // misclassification into multi-column tabular imports.
  if (profile.format === "tabular" && !isDatFile) {
    return parseTabularFile(text, fileName, null);
  }

  const detectedFormat = detectImportedFileFormat(text, fileName);
  if (detectedFormat === "touchstone") {
    return parseTouchstoneFile(text, fileName);
  }

  return parseRSDat(text, fileName);
}

// ---------------------------------------------------------------------------
// Opening files from the UI: the content decides, never the extension
// ---------------------------------------------------------------------------

/** A recognised file signature, or null when the file needs the import wizard. */
export function detectFileSignature(text: string, fileName = ""): "rs-dat" | "touchstone" | null {
  if (looksLikeTouchstoneText(text) || (isTouchstoneFileName(fileName) && startsWithTouchstoneOptions(text))) return "touchstone";
  if (looksLikeRsDatText(text)) return "rs-dat";
  return null;
}

/** Parse a file opened by the user: signatures import directly, everything else goes to the wizard. */
export function parseForImport(text: string, fileName: string): ParsedFile {
  const signature = detectFileSignature(text, fileName);
  if (signature === "touchstone") return parseTouchstoneFile(text, fileName);
  if (signature === "rs-dat") {
    const parsed = parseRSDat(text, fileName);
    if (parsed.traces.length > 0) return parsed;
    // Not that format after all: the wizard can still read a table in it.
    if (detectTabular(text).config.yCols.length === 0) return parsed;
  }
  return {
    format: "needs-import-wizard",
    text,
    fileName,
    suggestedConfig: detectTabular(text).config,
    previewLines: firstContentLines(text, 100),
    meta: {},
    traces: [],
  };
}
