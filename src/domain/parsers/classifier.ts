// ============================================================================
// Mergen Scope — File Classifier
// ============================================================================
// Ported from: app-modules/file-classifier.js (83 lines)
// ============================================================================

import type { FileClassification, FileDomain, FileFormat } from "../../types/file.ts";
import { firstContentLines } from "./tabular-detect.ts";

// ---------------------------------------------------------------------------
// Column domain guessing
// ---------------------------------------------------------------------------

/** Guess the domain (frequency/time) from a column header name. */
export function guessColumnDomain(headerName: string): "frequency" | "time" | null {
  const h = String(headerName ?? "").toLowerCase().trim();
  if (h.indexOf("freq") !== -1 || h.indexOf("hz") !== -1 || h.indexOf("mhz") !== -1) return "frequency";
  if (h.indexOf("time") !== -1 || h.indexOf("s") === 0 || h.indexOf("ms") === 0 || h.indexOf("ns") === 0 || h === "t") return "time";
  return null;
}

// ---------------------------------------------------------------------------
// Touchstone content detection
// ---------------------------------------------------------------------------

// A bare "#" is a valid default option line; other "#..." lines (instrument comments) are not Touchstone.
export const TOUCHSTONE_OPTION_TOKEN =
  /^(?:hz|khz|mhz|ghz|s|y|z|h|g|db|ma|ri|r|[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?)$/i;

/** The first `count` lines that are neither blank nor a "!" comment, without splitting the whole file. */
function firstNonCommentLines(text: string, count: number): string[] {
  const source = String(text ?? "");
  const out: string[] = [];
  for (let from = 0; from <= source.length && out.length < count;) {
    const at = source.indexOf("\n", from);
    const line = source.slice(from, at < 0 ? undefined : at).replace(/^\uFEFF/, "").trim();
    from = at < 0 ? source.length + 1 : at + 1;
    if (line && line.charAt(0) !== "!") out.push(line);
  }
  return out;
}

function isTouchstoneOptionLine(line: string): boolean {
  if (/^#!/.test(line)) return false;
  const tokens = line.slice(1).replace(/!.*$/, "").trim().split(/\s+/).filter(Boolean);
  return tokens.every((token) => TOUCHSTONE_OPTION_TOKEN.test(token));
}

/** A Touchstone data line: a frequency and pairs of numbers, so an odd count of plain numbers and nothing else. */
function isTouchstoneDataLine(line: string): boolean {
  const cells = line.replace(/!.*$/, "").trim().split(/\s+/);
  return cells.length >= 3 && cells.length % 2 === 1 && cells.every((cell) => Number.isFinite(Number(cell)));
}

/** True when the first non-comment line matches Touchstone v1/v2 syntax. A "#" line also starts many CSV
 * banners ("#", "# Hz dB"), so the line after it must be Touchstone data. */
export function looksLikeTouchstoneText(text: string): boolean {
  const [first, second] = firstNonCommentLines(text, 2);
  if (!first) return false;
  if (/^\[Version\]/i.test(first)) return true;
  if (
    /^\[(Number of Ports|Two-Port Data Order|Number of Frequencies|Number of Noise Frequencies|Reference|Matrix Format|Mixed-Mode Order|Begin Information|Network Data|Noise Data|End)\]/i.test(
      first,
    )
  ) {
    return true;
  }
  if (/^#/.test(first)) return isTouchstoneOptionLine(first) && (second === undefined ? first.length > 1 : second.startsWith("[") || isTouchstoneDataLine(second));
  return false;
}

/** True when the first non-comment line is a Touchstone option line, whatever follows. Enough for a file named .sNp. */
export function startsWithTouchstoneOptions(text: string): boolean {
  const [first] = firstNonCommentLines(text, 1);
  return first !== undefined && first.startsWith("#") && isTouchstoneOptionLine(first);
}

const RS_DAT_KEYS = /^(type|version|date|mode|center freq|start|stop|span|ref level|rbw|vbw|swt|x-axis|y-axis|x-unit|y-unit|trace|trace mode|detector|values)$/i;

/** An R&S instrument export: a "Key;Value;" header with x-Unit or Values. The brand name alone is not a signature. */
export function looksLikeRsDatText(text: string): boolean {
  const lines = firstContentLines(text, 60);
  const branded = lines[0]?.includes("R&S") === true;
  let keys = 0;
  let anchor = false;
  for (const line of lines) {
    const key = line.split(";")[0]?.trim() ?? "";
    if (!line.includes(";") || !RS_DAT_KEYS.test(key)) continue;
    keys += 1;
    if (/^(x-unit|values)$/i.test(key)) anchor = true;
  }
  return (anchor && keys >= 3) || (branded && keys >= 2);
}

// ---------------------------------------------------------------------------
// File classification
// ---------------------------------------------------------------------------

/** Classify a file based on its text content and file name. */
export function classify(fileText: string, fileName: string): FileClassification {
  const ext = String(fileName ?? "").split(".").pop()?.toLowerCase() ?? "";
  // Only route .ts files to Touchstone when content looks like Touchstone (not TypeScript source).
  const isTouchstone = /^s\d+p$/.test(ext) || (ext === "ts" && looksLikeTouchstoneText(fileText));

  if (isTouchstone) {
    return { domain: "network" as FileDomain, format: "touchstone" as FileFormat, confidence: 1.0 };
  }

  // Rough binary check
  if (String(fileText ?? "").indexOf("\0") !== -1) {
    return { domain: "unknown" as FileDomain, format: "binary" as FileFormat, confidence: 1.0 };
  }

  const lines = String(fileText ?? "").split(/\r?\n/).slice(0, 100);

  // Default heuristics
  let likelyDomain: FileDomain = "frequency";
  let conf = 0.5;

  // Fast R&S DAT detector
  if (lines[0]?.includes("R&S") && looksLikeRsDatText(fileText)) {
    return { domain: "frequency", format: "rs-dat", confidence: 0.95 };
  }

  // Attempt to guess via headers
  for (let i = 0; i < Math.min(20, lines.length); i++) {
    const line = lines[i]!;
    const parts = line.split(/[;,\t]/);
    if (parts.length >= 2) {
      const col0Domain = guessColumnDomain(parts[0]!);
      if (col0Domain) {
        likelyDomain = col0Domain;
        conf = 0.8;
        break;
      }
    }
  }

  const isTabular = ext === "csv" || ext === "tsv" || ext === "txt" || ext === "dat";

  return {
    domain: likelyDomain,
    format: isTabular ? "tabular" : "unknown",
    confidence: conf,
  };
}

