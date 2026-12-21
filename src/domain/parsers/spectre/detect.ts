// ============================================================================
// Mergen Scope — Content-Based Detection for Spectre PSF and Nutmeg Files
// ============================================================================
// Never inspects file extensions; detects strictly from leading bytes.
// ============================================================================

import type { SpectreFormat } from "./types.ts";

/** Bytes needed to reliably detect PSF binary, PSF ASCII, PSFXL, Nutmeg, or LTspice .raw. */
export const SPECTRE_SNIFF_BYTES = 4096;

export type DetectedSpectreKind = SpectreFormat | "ltspice" | null;

const VALID_PSFBIN_HEADER_CODES = new Set([0x0, 0x200, 0x300, 0x400, 0x500]);

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.byteLength) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** Check for PSFXL data file magic: "\0!ngpsf-" */
export function looksLikePsfxlData(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 8 && bytes[0] === 0x00 && matchesAscii(bytes, 1, "!ngpsf-");
}

/**
 * Check for PSF binary header:
 * - word 0 is a valid section header code (0x0, 0x200, 0x300, 0x400, 0x500)
 * - word 1 is a link chunk (0x15 forward link) with a valid aligned offset > 12,
 *   followed (after optional 0x16 backward link) by a property chunk (0x21/0x22/0x23),
 *   and typically "PSFversion" as the first string property.
 */
export function looksLikePsfBinary(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 28) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const code = view.getUint32(0, false);
  if (!VALID_PSFBIN_HEADER_CODES.has(code)) return false;

  let pos = 4;
  let sawForward = false;
  while (pos + 8 <= bytes.byteLength) {
    const tag = view.getUint32(pos, false);
    if (tag === 0x15) {
      const fwd = view.getUint32(pos + 4, false);
      if (fwd < 16 || (fwd & 3) !== 0) return false;
      sawForward = true;
      pos += 8;
    } else if (tag === 0x16) {
      const bwd = view.getUint32(pos + 4, false);
      if (bwd < 12 || (bwd & 3) !== 0) return false;
      pos += 8;
    } else {
      break;
    }
  }
  if (!sawForward || pos + 12 > bytes.byteLength) return false;

  const firstProp = view.getUint32(pos, false);
  if (firstProp !== 0x21 && firstProp !== 0x22 && firstProp !== 0x23) return false;

  // Check first property key string length is plausible and printable ASCII.
  const keyLen = view.getUint32(pos + 4, false);
  if (keyLen === 0 || keyLen > 256 || pos + 8 + keyLen > bytes.byteLength) return false;
  if (firstProp === 0x21 && matchesAscii(bytes, pos + 8, "PSFversion")) return true;
  // Allow other valid PSF headers whose first property is printable ASCII.
  for (let i = 0; i < keyLen; i++) {
    const ch = bytes[pos + 8 + i] ?? 0;
    if (ch === 0) break;
    if (ch < 0x20 || ch > 0x7e) return false;
  }
  return true;
}

/** Check for UTF-16 encoded LTspice .raw header ("Title:" in UTF-16LE or UTF-16BE, with or without BOM). */
function looksLikeUtf16Ltspice(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  let offset = 0;
  let littleEndian: boolean | null = null;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    offset = 2;
    littleEndian = true;
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    offset = 2;
    littleEndian = false;
  } else if (bytes[0] === 0x54 && bytes[1] === 0x00 && bytes[2] === 0x69 && bytes[3] === 0x00) {
    // "Ti" in UTF-16LE without BOM
    offset = 0;
    littleEndian = true;
  } else if (bytes[0] === 0x00 && bytes[1] === 0x54 && bytes[2] === 0x00 && bytes[3] === 0x69) {
    offset = 0;
    littleEndian = false;
  } else {
    return false;
  }

  const maxChars = Math.min(256, Math.floor((bytes.byteLength - offset) / 2));
  let text = "";
  for (let i = 0; i < maxChars; i++) {
    const lo = bytes[offset + i * 2] ?? 0;
    const hi = bytes[offset + i * 2 + 1] ?? 0;
    const code = littleEndian ? lo | (hi << 8) : (lo << 8) | hi;
    text += String.fromCharCode(code);
  }
  return /^\s*Title\s*:/i.test(text) && /(?:Date|Plotname|Flags|No\.\s*Variables)\s*:/i.test(text);
}

/** Decode ASCII prefix safely up to first NUL or byte limit. */
function decodeAsciiHead(bytes: Uint8Array, limit = SPECTRE_SNIFF_BYTES): string {
  const end = Math.min(bytes.byteLength, limit);
  let out = "";
  for (let i = 0; i < end; i++) {
    const b = bytes[i] ?? 0;
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

/** Check for PSF ASCII text header ("HEADER" followed by quoted key/value pairs). */
export function looksLikePsfAscii(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 10) return false;
  // Must not start with binary NUL bytes.
  if (bytes[0] === 0) return false;
  const head = decodeAsciiHead(bytes, Math.min(bytes.byteLength, 2048));
  const lines = head.split(/\r?\n/);
  let firstNonEmpty = -1;
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? "").trim().length > 0) {
      firstNonEmpty = i;
      break;
    }
  }
  if (firstNonEmpty < 0) return false;
  if ((lines[firstNonEmpty] ?? "").trim() !== "HEADER") return false;
  // Next non-empty line should start with a quoted property name (e.g. "PSFversion" ...).
  for (let i = firstNonEmpty + 1; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed) continue;
    return trimmed.startsWith('"');
  }
  return false;
}

/**
 * Check for Nutmeg raw file (ASCII or binary payload) or LTspice .raw file.
 * Returns "ltspice", "nutmeg-binary", "nutmeg-ascii", or null.
 */
export function detectNutmegHead(bytes: Uint8Array): "ltspice" | "nutmeg-binary" | "nutmeg-ascii" | null {
  if (looksLikeUtf16Ltspice(bytes)) return "ltspice";
  if (bytes.byteLength < 24 || bytes[0] === 0) return null;

  const head = decodeAsciiHead(bytes, Math.min(bytes.byteLength, 8192));
  const lines = head.split(/\r?\n/);

  // First non-empty line must be one of the standard Nutmeg header fields.
  let first = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) {
      first = trimmed;
      break;
    }
  }
  if (!/^(?:Title|Date|Plotname|Flags|No\.\s*Variables|No\.\s*Points|Command)\s*:/i.test(first)) {
    return null;
  }

  let hasTitleOrPlot = false;
  let hasFlags = false;
  let hasNoVars = false;
  let hasNoPoints = false;
  let hasVariables = false;
  let dataKind: "binary" | "values" | null = null;
  let isLtspice = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^Command\s*:.*ltspice/i.test(line)) {
      isLtspice = true;
    }
    if (/^(?:Title|Plotname)\s*:/i.test(line)) hasTitleOrPlot = true;
    else if (/^Flags\s*:/i.test(line)) hasFlags = true;
    else if (/^No\.\s*Variables\s*:/i.test(line)) hasNoVars = true;
    else if (/^No\.\s*Points\s*:/i.test(line)) {
      hasNoPoints = true;
      if (/Variables\s*:/i.test(line)) hasVariables = true;
    } else if (/^Variables\s*:/i.test(line)) hasVariables = true;
    else if (/^Binary\s*:/i.test(line)) {
      dataKind = "binary";
      break;
    } else if (/^Values\s*:/i.test(line)) {
      dataKind = "values";
      break;
    }
  }

  const headerMatches = (hasTitleOrPlot && (hasFlags || hasNoVars || hasNoPoints))
    || (hasNoVars && hasNoPoints);
  if (!headerMatches) return null;
  if (isLtspice) return "ltspice";
  if (dataKind === "binary") return "nutmeg-binary";
  if (dataKind === "values") return "nutmeg-ascii";
  // Large Variables: list can exceed the initial 8 KB sniff window; still recognize as Nutmeg.
  if (hasVariables || (hasNoVars && hasNoPoints && hasFlags)) return "nutmeg-binary";
  return null;
}

/** Detect whether leading bytes belong to a Spectre PSF or Nutmeg simulation file (or LTspice .raw). */
export function detectSpectreFormat(bytes: Uint8Array): DetectedSpectreKind {
  if (looksLikePsfxlData(bytes)) return "psfxl";
  if (looksLikePsfBinary(bytes)) return "psfbin";
  if (looksLikePsfAscii(bytes)) return "psfascii";
  return detectNutmegHead(bytes);
}
