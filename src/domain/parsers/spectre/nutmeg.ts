// ============================================================================
// Mergen Scope — Nutmeg (.raw) Decoder (Binary and ASCII Values, Multi-Plot)
// ============================================================================
// Pure domain module (no React, no DOM).
// Supports Spectre big-endian and ngspice little-endian binary payloads (decided
// by checking which byte order produces a finite, ordered sweep with sensible
// exponents), ASCII Values: plots, real and complex flags, multi-plot files,
// Spectre's missing newline between No. Points: and Variables:, and refuses
// LTspice .raw files with a clear reason.
// ============================================================================

import { detectNutmegHead } from "./detect.ts";
import {
  classifySweepDomain,
  LTSPICE_UNSUPPORTED_REASON,
  MAX_DECLARATIONS,
  MAX_NAME_LENGTH,
  MAX_PLOTS,
  normalizeSpectreSignalUnit,
  normalizeSpectreSweep,
  UNSUPPORTED_SWEEP_REASON,
} from "./types.ts";
import type {
  SpectreAnalysisInfo,
  SpectreInspectResult,
  SpectreReadResult,
  SpectreSignalInfo,
  SpectreSignalValues,
} from "./types.ts";

const asciiDecoder = new TextDecoder("latin1");

interface NutmegVariable {
  readonly index: number;
  readonly name: string;
  readonly rawType: string;
  readonly unit: string | null;
}

interface NutmegPlotHeader {
  readonly plotIndex: number;
  readonly title: string;
  readonly date: string;
  readonly plotname: string;
  readonly command: string;
  readonly flags: readonly string[];
  readonly complex: boolean;
  readonly numVariables: number;
  readonly numPoints: number;
  readonly variables: readonly NutmegVariable[];
  readonly mode: "binary" | "values";
  /** Byte offset in the buffer immediately following "Binary:\n" or "Values:\n". */
  readonly dataStart: number;
  /** Byte offset where this plot's data ends (exclusive). */
  readonly dataEnd: number;
  /** Detected byte order for binary plots (null when ASCII Values: or undetermined). */
  readonly littleEndian: boolean | null;
  readonly byteOrderError?: string;
}

// ---------------------------------------------------------------------------
// Line reader over Uint8Array (preserves exact byte offsets for Binary: plots)
// ---------------------------------------------------------------------------

interface ByteLine {
  readonly text: string;
  readonly start: number;
  readonly nextPos: number;
}

function readAsciiLine(bytes: Uint8Array, pos: number): ByteLine | null {
  if (pos >= bytes.byteLength) return null;
  let end = pos;
  while (end < bytes.byteLength && bytes[end] !== 0x0a) {
    end += 1;
  }
  const lineEnd = end > pos && bytes[end - 1] === 0x0d ? end - 1 : end;
  const text = asciiDecoder.decode(bytes.subarray(pos, lineEnd));
  const nextPos = end < bytes.byteLength ? end + 1 : end;
  return { text, start: pos, nextPos };
}

function inferAnalysisTypeFromPlotname(plotname: string, sweepDomain: "time" | "frequency" | null): string {
  const lower = plotname.toLowerCase();
  if (lower.includes("transient") || /\btran\b/.test(lower)) return "tran";
  if (lower.includes("ac ") || lower.startsWith("ac") || /\bac\b/.test(lower)) return "ac";
  if (lower.includes("noise")) return "noise";
  if (lower.includes("operating point") || /\bop\b/.test(lower)) return "op";
  if (lower.includes("dc ") || lower.startsWith("dc") || /\bdc\b/.test(lower)) return "dc";
  if (sweepDomain === "time") return "tran";
  if (sweepDomain === "frequency") return "ac";
  return "nutmeg";
}

// ---------------------------------------------------------------------------
// Byte-order detection for binary plots
// ---------------------------------------------------------------------------

const MIN_SENSIBLE_ABS = 1e-30;
const MAX_SENSIBLE_ABS = 1e30;

function isSensibleFloat(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (value === 0) return true;
  const abs = Math.abs(value);
  return abs >= MIN_SENSIBLE_ABS && abs <= MAX_SENSIBLE_ABS;
}

function checkByteOrder(
  view: DataView,
  dataStart: number,
  dataEnd: number,
  numVars: number,
  numPoints: number,
  complex: boolean,
  littleEndian: boolean,
): boolean {
  const valueBytes = complex ? 16 : 8;
  const stride = numVars * valueBytes;
  const availablePoints = Math.min(numPoints, Math.floor((dataEnd - dataStart) / stride));
  if (availablePoints <= 0) return false;

  const sampleCount = Math.min(availablePoints, 64);
  let prev = Number.NEGATIVE_INFINITY;
  let first = Number.NaN;
  let last = Number.NaN;

  for (let i = 0; i < sampleCount; i++) {
    const v = view.getFloat64(dataStart + i * stride, littleEndian);
    if (!isSensibleFloat(v)) return false;
    if (i === 0) first = v;
    if (v < prev) return false;
    prev = v;
    last = v;
  }

  // Also check the final point of the plot when longer than 64 points.
  if (availablePoints > sampleCount) {
    const finalV = view.getFloat64(dataStart + (availablePoints - 1) * stride, littleEndian);
    if (!isSensibleFloat(finalV) || finalV < prev) return false;
    last = finalV;
  }

  if (availablePoints >= 2 && !(last > first)) {
    return false;
  }

  // For single-point plots where sweep might be 0 in both endians, also verify signal values are sensible.
  if (availablePoints === 1 && first === 0 && numVars > 1) {
    for (let vIdx = 1; vIdx < Math.min(numVars, 8); vIdx++) {
      const off = dataStart + vIdx * valueBytes;
      const re = view.getFloat64(off, littleEndian);
      if (!isSensibleFloat(re)) return false;
      if (complex) {
        const im = view.getFloat64(off + 8, littleEndian);
        if (!isSensibleFloat(im)) return false;
      }
    }
  }

  return true;
}

function detectBinaryByteOrder(
  view: DataView,
  dataStart: number,
  dataEnd: number,
  numVars: number,
  numPoints: number,
  complex: boolean,
): { ok: true; littleEndian: boolean } | { ok: false; error: string } {
  const beOk = checkByteOrder(view, dataStart, dataEnd, numVars, numPoints, complex, false);
  const leOk = checkByteOrder(view, dataStart, dataEnd, numVars, numPoints, complex, true);
  if (beOk && !leOk) return { ok: true, littleEndian: false };
  if (leOk && !beOk) return { ok: true, littleEndian: true };
  if (beOk && leOk) {
    return {
      ok: false,
      error: "Could not determine Nutmeg binary byte order unambiguously from the sweep values.",
    };
  }
  return {
    ok: false,
    error: "Nutmeg binary sweep values are not finite and ordered in either big-endian or little-endian byte order.",
  };
}

// ---------------------------------------------------------------------------
// Parse all plot headers in a Nutmeg file (without decoding signal values)
// ---------------------------------------------------------------------------

function isPlotHeaderStart(line: string): boolean {
  return /^(?:Title|Date|Plotname|Flags|No\.\s*Variables|No\.\s*Points|Command)\s*:/i.test(line.trim());
}

function parseNutmegPlots(buffer: ArrayBuffer): { ok: true; plots: readonly NutmegPlotHeader[] } | { ok: false; error: string; ltspice?: boolean } {
  const bytes = new Uint8Array(buffer);
  const headCheck = detectNutmegHead(bytes.subarray(0, Math.min(bytes.byteLength, 8192)));
  if (headCheck === "ltspice") {
    return { ok: false, error: LTSPICE_UNSUPPORTED_REASON, ltspice: true };
  }
  if (headCheck !== "nutmeg-binary" && headCheck !== "nutmeg-ascii") {
    return { ok: false, error: "Not a recognized Nutmeg .raw file." };
  }

  const view = new DataView(buffer);
  const plots: NutmegPlotHeader[] = [];
  let pos = 0;

  while (pos < bytes.byteLength) {
    // Skip blank lines between plots.
    let firstLine: ByteLine | null = null;
    while (pos < bytes.byteLength) {
      const line = readAsciiLine(bytes, pos);
      if (!line) break;
      pos = line.nextPos;
      if (line.text.trim().length > 0) {
        firstLine = line;
        break;
      }
    }
    if (!firstLine) break;

    if (plots.length >= MAX_PLOTS) {
      return { ok: false, error: `Nutmeg file exceeds the maximum of ${MAX_PLOTS} plots.` };
    }

    let title = "";
    let date = "";
    let plotname = "";
    let command = "";
    let flags: string[] = [];
    let numVariables = -1;
    let numPoints = -1;
    let inVariables = false;
    const variables: NutmegVariable[] = [];
    let mode: "binary" | "values" | null = null;
    let dataStart = 0;

    const processHeaderLine = (rawText: string, lineNextPos: number): string | null => {
      const trimmed = rawText.trim();
      if (!trimmed) return null;

      if (inVariables) {
        if (/^Binary\s*:/i.test(trimmed)) {
          mode = "binary";
          dataStart = lineNextPos;
          return null;
        }
        if (/^Values\s*:/i.test(trimmed)) {
          mode = "values";
          dataStart = lineNextPos;
          return null;
        }
        // Variable line: <index> <name> <type> [extra...]
        const parts = trimmed.split(/\s+/);
        if (parts.length < 2) {
          return `Malformed Nutmeg variable declaration: "${trimmed}".`;
        }
        const idx = Number(parts[0]);
        const varName = parts[1] ?? "";
        const rawType = parts[2] ?? "notype";
        if (idx !== variables.length) { // The index says where the values are, so it must count from 0.
          return `Invalid Nutmeg variable index "${parts[0]}".`;
        }
        if (varName.length > MAX_NAME_LENGTH) {
          return `Nutmeg variable name exceeds maximum length of ${MAX_NAME_LENGTH}.`;
        }
        if (variables.length >= MAX_DECLARATIONS) {
          return `Nutmeg variable count exceeds limit of ${MAX_DECLARATIONS}.`;
        }
        variables.push({
          index: idx,
          name: varName,
          rawType,
          unit: normalizeSpectreSignalUnit(rawType),
        });
        return null;
      }

      if (/^Title\s*:/i.test(trimmed)) {
        title = trimmed.replace(/^Title\s*:/i, "").trim();
      } else if (/^Date\s*:/i.test(trimmed)) {
        date = trimmed.replace(/^Date\s*:/i, "").trim();
      } else if (/^Plotname\s*:/i.test(trimmed)) {
        plotname = trimmed.replace(/^Plotname\s*:/i, "").trim();
      } else if (/^Command\s*:/i.test(trimmed)) {
        command = trimmed.replace(/^Command\s*:/i, "").trim();
        if (/ltspice/i.test(command)) {
          return LTSPICE_UNSUPPORTED_REASON;
        }
      } else if (/^Flags\s*:/i.test(trimmed)) {
        const rest = trimmed.replace(/^Flags\s*:/i, "").trim();
        flags = rest ? rest.toLowerCase().split(/\s+/) : [];
      } else if (/^No\.\s*Variables\s*:/i.test(trimmed)) {
        const valStr = trimmed.replace(/^No\.\s*Variables\s*:/i, "").trim();
        const n = /^\d+$/.test(valStr) ? Number(valStr) : -1;
        if (!Number.isSafeInteger(n) || n < 0 || n > MAX_DECLARATIONS) {
          return `Invalid Nutmeg No. Variables value (${valStr}).`;
        }
        numVariables = n;
      } else if (/^No\.\s*Points\s*:/i.test(trimmed)) {
        // Spectre sometimes omits the newline between "No. Points: <n>" and "Variables:".
        const afterLabel = trimmed.replace(/^No\.\s*Points\s*:/i, "").trim();
        const mergedMatch = /^(\d+)\s*Variables\s*:\s*(.*)$/i.exec(afterLabel);
        if (mergedMatch) {
          const n = Number(mergedMatch[1]);
          if (!Number.isSafeInteger(n) || n < 0) {
            return `Invalid Nutmeg No. Points value (${mergedMatch[1]}).`;
          }
          numPoints = n;
          inVariables = true;
          const trailing = (mergedMatch[2] ?? "").trim();
          if (trailing) {
            return processHeaderLine(trailing, lineNextPos);
          }
        } else {
          const n = /^\d+$/.test(afterLabel) ? Number(afterLabel) : -1;
          if (!Number.isSafeInteger(n) || n < 0) {
            return `Invalid Nutmeg No. Points value (${afterLabel}).`;
          }
          numPoints = n;
        }
      } else if (/^Variables\s*:/i.test(trimmed)) {
        inVariables = true;
        const trailing = trimmed.replace(/^Variables\s*:/i, "").trim();
        if (trailing) {
          return processHeaderLine(trailing, lineNextPos);
        }
      } else if (/^Binary\s*:/i.test(trimmed)) {
        mode = "binary";
        dataStart = lineNextPos;
      } else if (/^Values\s*:/i.test(trimmed)) {
        mode = "values";
        dataStart = lineNextPos;
      }
      return null;
    };

    const firstErr = processHeaderLine(firstLine.text, firstLine.nextPos);
    if (firstErr) {
      return { ok: false, error: firstErr, ltspice: firstErr === LTSPICE_UNSUPPORTED_REASON };
    }

    while (mode === null && pos < bytes.byteLength) {
      const line = readAsciiLine(bytes, pos);
      if (!line) break;
      pos = line.nextPos;
      const err = processHeaderLine(line.text, line.nextPos);
      if (err) {
        return { ok: false, error: err, ltspice: err === LTSPICE_UNSUPPORTED_REASON };
      }
    }

    if (mode === null) {
      if (plots.length > 0) break;
      return { ok: false, error: "Nutmeg header is missing Binary: or Values: section." };
    }

    if (numVariables <= 0) {
      numVariables = variables.length;
    }
    if (variables.length !== numVariables || numVariables === 0) {
      return { ok: false, error: `Nutmeg variable count mismatch (declared ${numVariables}, found ${variables.length}).` };
    }
    if (numPoints < 0) {
      return { ok: false, error: "Nutmeg header is missing No. Points." };
    }

    const complex = flags.includes("complex");
    let dataEnd = bytes.byteLength;
    let littleEndian: boolean | null = null;
    let byteOrderError: string | undefined;

    if (mode === "binary") {
      const valueBytes = complex ? 16 : 8;
      const expectedBytes = numPoints * numVariables * valueBytes;
      if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) {
        return { ok: false, error: "Nutmeg binary payload size overflows safe bounds." };
      }
      dataEnd = Math.min(bytes.byteLength, dataStart + expectedBytes);
      pos = dataEnd;

      if (numPoints > 0 && dataEnd > dataStart) {
        const bo = detectBinaryByteOrder(view, dataStart, dataEnd, numVariables, numPoints, complex);
        if (bo.ok) {
          littleEndian = bo.littleEndian;
        } else {
          byteOrderError = bo.error;
        }
      }
    } else {
      // ASCII Values: scan line starts ONLY to locate the next plot header (without parsing numbers!).
      let scan = dataStart;
      while (scan < bytes.byteLength) {
        const line = readAsciiLine(bytes, scan);
        if (!line) break;
        if (isPlotHeaderStart(line.text)) {
          dataEnd = line.start;
          pos = line.start;
          break;
        }
        scan = line.nextPos;
        if (scan >= bytes.byteLength) {
          dataEnd = bytes.byteLength;
          pos = bytes.byteLength;
        }
      }
    }

    plots.push({
      plotIndex: plots.length,
      title,
      date,
      plotname,
      command,
      flags,
      complex,
      numVariables,
      numPoints,
      variables,
      mode,
      dataStart,
      dataEnd,
      littleEndian,
      ...(byteOrderError ? { byteOrderError } : {}),
    });
  }

  if (plots.length === 0) {
    return { ok: false, error: "No plots found in Nutmeg file." };
  }

  return { ok: true, plots };
}

// ---------------------------------------------------------------------------
// Public inspect()
// ---------------------------------------------------------------------------

export function inspectNutmeg(buffer: ArrayBuffer, fallbackName = ""): SpectreInspectResult {
  const parsed = parseNutmegPlots(buffer);
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      ...(parsed.ltspice ? { rejectedFormat: "ltspice" as const } : {}),
    };
  }

  const firstPlot = parsed.plots[0];
  if (!firstPlot) return { ok: false, error: "No plots found in Nutmeg file." };
  const format = firstPlot.mode === "binary" ? "nutmeg-binary" : "nutmeg-ascii";
  const analyses: SpectreAnalysisInfo[] = parsed.plots.map((plot) => {
    const sweepVar = plot.variables[0];
    const sweepClassified = sweepVar
      ? classifySweepDomain(sweepVar.name, sweepVar.rawType, plot.plotname)
      : { domain: null, unit: null };
    const analysisType = inferAnalysisTypeFromPlotname(plot.plotname, sweepClassified.domain);

    const signals: SpectreSignalInfo[] = plot.variables.slice(1).map((v) => ({
      name: v.name,
      unit: v.unit,
      complex: plot.complex,
      supported: true,
    }));

    const headerProps: Record<string, string | number> = {};
    if (plot.title) headerProps["Title"] = plot.title;
    if (plot.date) headerProps["Date"] = plot.date;
    if (plot.plotname) headerProps["Plotname"] = plot.plotname;
    if (plot.flags.length) headerProps["Flags"] = plot.flags.join(" ");
    if (plot.littleEndian !== null) {
      headerProps["Byte Order"] = plot.littleEndian ? "Little-endian" : "Big-endian";
    }

    const warnings: string[] = [];
    let openable = true;
    let disabledReason: string | undefined;

    if (plot.byteOrderError) {
      openable = false;
      disabledReason = plot.byteOrderError;
    } else if (!sweepVar || sweepClassified.domain === null) {
      openable = false;
      disabledReason = UNSUPPORTED_SWEEP_REASON;
    } else if (signals.length === 0) {
      openable = false;
      disabledReason = "No signals in this plot.";
    } else if (plot.numPoints <= 0) {
      openable = false;
      disabledReason = "This plot has no sweep points.";
    }

    const baseName = plot.plotname || fallbackName || `Plot ${plot.plotIndex + 1}`;
    return {
      format: plot.mode === "binary" ? "nutmeg-binary" : "nutmeg-ascii",
      plotIndex: plot.plotIndex,
      analysisType,
      analysisName: baseName,
      description: plot.title || plot.plotname,
      ...(plot.title ? { design: plot.title } : {}),
      sweep: sweepVar
        ? {
            name: sweepVar.name,
            unit: sweepClassified.unit,
            domain: sweepClassified.domain,
          }
        : null,
      pointCount: plot.numPoints,
      signals,
      selectableCount: signals.length,
      hasComplexSignals: plot.complex && signals.length > 0,
      openable,
      ...(disabledReason ? { disabledReason } : {}),
      warnings,
      headerProps,
    };
  });

  // If every single plot failed byte-order detection, surface that as a file error when inspecting directly.
  if (parsed.plots.every((p) => p.byteOrderError !== undefined) && firstPlot.byteOrderError) {
    return { ok: false, error: firstPlot.byteOrderError };
  }

  return { ok: true, format, analyses };
}

// ---------------------------------------------------------------------------
// Lazy range-based inspect() — never reads full payload of large Nutmeg files
// ---------------------------------------------------------------------------

export interface NutmegRangeReader {
  readonly size: number;
  readonly readRange: (start: number, end: number) => Promise<ArrayBuffer>;
}

const NUTMEG_HEADER_INITIAL_BYTES = 16_384;
const NUTMEG_HEADER_MAX_BYTES = 16 * 1024 * 1024;
const NUTMEG_BYTEORDER_RANGE_MAX_BYTES = 262_144;

async function detectBinaryByteOrderRange(
  reader: NutmegRangeReader,
  dataStart: number,
  dataEnd: number,
  numVars: number,
  numPoints: number,
  complex: boolean,
): Promise<{ readonly ok: true; readonly littleEndian: boolean } | { readonly ok: false; readonly error: string }> {
  const valueBytes = complex ? 16 : 8;
  const stride = numVars * valueBytes;
  const availablePoints = Math.min(numPoints, Math.floor((dataEnd - dataStart) / stride));
  if (availablePoints <= 0) {
    return { ok: false, error: "Nutmeg binary plot has no complete sweep points." };
  }

  const sampleCount = Math.min(availablePoints, 64);
  const headSpan = sampleCount * stride;

  // Read sweep sample bytes: one small contiguous read when stride is modest,
  // or individual 8-byte range reads when stride is very wide (thousands of variables).
  const sweepSamples: ArrayBuffer[] = [];
  if (headSpan <= NUTMEG_BYTEORDER_RANGE_MAX_BYTES) {
    const headBuf = await reader.readRange(dataStart, dataStart + headSpan);
    const dv = new DataView(headBuf);
    const tailBuf = availablePoints > sampleCount
      ? await reader.readRange(
        dataStart + (availablePoints - 1) * stride,
        dataStart + (availablePoints - 1) * stride + 8,
      )
      : null;
    const tailDv = tailBuf && tailBuf.byteLength >= 8 ? new DataView(tailBuf) : null;

    const testEndian = (le: boolean): boolean => {
      let prev = Number.NEGATIVE_INFINITY;
      let first = Number.NaN;
      let last = Number.NaN;
      for (let i = 0; i < sampleCount; i++) {
        const v = dv.getFloat64(i * stride, le);
        if (!isSensibleFloat(v)) return false;
        if (i === 0) first = v;
        if (v < prev) return false;
        prev = v;
        last = v;
      }
      if (tailDv) {
        const fv = tailDv.getFloat64(0, le);
        if (!isSensibleFloat(fv) || fv < prev) return false;
        last = fv;
      }
      if (availablePoints >= 2 && !(last > first)) return false;
      if (availablePoints === 1 && first === 0 && numVars > 1) {
        for (let vIdx = 1; vIdx < Math.min(numVars, 8); vIdx++) {
          const off = vIdx * valueBytes;
          if (!isSensibleFloat(dv.getFloat64(off, le))) return false;
          if (complex && !isSensibleFloat(dv.getFloat64(off + 8, le))) return false;
        }
      }
      return true;
    };

    const beOk = testEndian(false);
    const leOk = testEndian(true);
    if (beOk && !leOk) return { ok: true, littleEndian: false };
    if (leOk && !beOk) return { ok: true, littleEndian: true };
    if (beOk && leOk) {
      return { ok: false, error: "Could not determine Nutmeg binary byte order unambiguously from the sweep values." };
    }
    return {
      ok: false,
      error: "Nutmeg binary sweep values are not finite and ordered in either big-endian or little-endian byte order.",
    };
  }

  for (let i = 0; i < sampleCount; i++) {
    sweepSamples.push(await reader.readRange(dataStart + i * stride, dataStart + i * stride + 8));
  }
  const finalBuf = availablePoints > sampleCount
    ? await reader.readRange(
      dataStart + (availablePoints - 1) * stride,
      dataStart + (availablePoints - 1) * stride + 8,
    )
    : null;
  const singleRowVars = availablePoints === 1 && numVars > 1
    ? await reader.readRange(dataStart, dataStart + Math.min(numVars, 8) * valueBytes)
    : null;

  const testEndian = (le: boolean): boolean => {
    let prev = Number.NEGATIVE_INFINITY;
    let first = Number.NaN;
    let last = Number.NaN;
    for (let i = 0; i < sweepSamples.length; i++) {
      const sb = sweepSamples[i];
      if (!sb || sb.byteLength < 8) return false;
      const v = new DataView(sb).getFloat64(0, le);
      if (!isSensibleFloat(v)) return false;
      if (i === 0) first = v;
      if (v < prev) return false;
      prev = v;
      last = v;
    }
    if (finalBuf) {
      if (finalBuf.byteLength < 8) return false;
      const fv = new DataView(finalBuf).getFloat64(0, le);
      if (!isSensibleFloat(fv) || fv < prev) return false;
      last = fv;
    }
    if (availablePoints >= 2 && !(last > first)) return false;
    if (availablePoints === 1 && first === 0 && singleRowVars) {
      const dv = new DataView(singleRowVars);
      const count = Math.min(numVars, 8);
      for (let vIdx = 1; vIdx < count; vIdx++) {
        const off = vIdx * valueBytes;
        if (off + valueBytes > singleRowVars.byteLength) break;
        if (!isSensibleFloat(dv.getFloat64(off, le))) return false;
        if (complex && !isSensibleFloat(dv.getFloat64(off + 8, le))) return false;
      }
    }
    return true;
  };

  const beOk = testEndian(false);
  const leOk = testEndian(true);
  if (beOk && !leOk) return { ok: true, littleEndian: false };
  if (leOk && !beOk) return { ok: true, littleEndian: true };
  if (beOk && leOk) {
    return { ok: false, error: "Could not determine Nutmeg binary byte order unambiguously from the sweep values." };
  }
  return {
    ok: false,
    error: "Nutmeg binary sweep values are not finite and ordered in either big-endian or little-endian byte order.",
  };
}

/**
 * Inspect a Nutmeg file by reading only plot headers (and a tiny sweep sample
 * for binary byte-order detection), jumping over binary payloads by their
 * declared sizes. Never reads full payloads of large files.
 */
export async function inspectNutmegLazy(
  reader: NutmegRangeReader,
  fallbackName = "",
  isCancelled?: () => boolean,
): Promise<SpectreInspectResult> {
  const initialBuf = await reader.readRange(0, Math.min(reader.size, 8192));
  if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };

  const headCheck = detectNutmegHead(new Uint8Array(initialBuf));
  if (headCheck === "ltspice") {
    return { ok: false, error: LTSPICE_UNSUPPORTED_REASON, rejectedFormat: "ltspice" };
  }
  if (headCheck !== "nutmeg-binary" && headCheck !== "nutmeg-ascii") {
    return { ok: false, error: "Not a recognized Nutmeg .raw file." };
  }

  const plots: NutmegPlotHeader[] = [];
  let pos = 0;

  while (pos < reader.size) {
    if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
    if (plots.length >= MAX_PLOTS) {
      return { ok: false, error: `Nutmeg file exceeds the maximum of ${MAX_PLOTS} plots.` };
    }

    // Progressively read header bytes starting at `pos` until `Binary:` or `Values:` is found.
    let headerChunkSize = Math.min(reader.size - pos, NUTMEG_HEADER_INITIAL_BYTES);
    let parsedHeader: {
      readonly title: string;
      readonly date: string;
      readonly plotname: string;
      readonly command: string;
      readonly flags: readonly string[];
      readonly numVariables: number;
      readonly numPoints: number;
      readonly variables: readonly NutmegVariable[];
      readonly mode: "binary" | "values";
      readonly dataStart: number;
    } | null = null;
    let sawOnlyWhitespace = false;

    while (true) {
      const chunkBuf = await reader.readRange(pos, Math.min(reader.size, pos + headerChunkSize));
      if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
      const bytes = new Uint8Array(chunkBuf);
      let cursor = 0;

      // Skip leading blank lines.
      let firstLine: ByteLine | null = null;
      while (cursor < bytes.byteLength) {
        const line = readAsciiLine(bytes, cursor);
        if (!line) break;
        cursor = line.nextPos;
        if (line.text.trim().length > 0) {
          firstLine = line;
          break;
        }
      }
      if (!firstLine) {
        if (pos + chunkBuf.byteLength >= reader.size) {
          sawOnlyWhitespace = true;
          break;
        }
        pos += chunkBuf.byteLength;
        break;
      }

      let title = "";
      let date = "";
      let plotname = "";
      let command = "";
      let flags: string[] = [];
      let numVariables = -1;
      let numPoints = -1;
      let inVariables = false;
      const variables: NutmegVariable[] = [];
      let mode: "binary" | "values" | null = null;
      let dataStartLocal = 0;

      const processLine = (rawText: string, nextLocal: number): string | null => {
        const trimmed = rawText.trim();
        if (!trimmed) return null;
        if (inVariables) {
          if (/^Binary\s*:/i.test(trimmed)) {
            mode = "binary";
            dataStartLocal = nextLocal;
            return null;
          }
          if (/^Values\s*:/i.test(trimmed)) {
            mode = "values";
            dataStartLocal = nextLocal;
            return null;
          }
          const parts = trimmed.split(/\s+/);
          if (parts.length < 2) {
            return `Malformed Nutmeg variable declaration: "${trimmed}".`;
          }
          const idx = Number(parts[0]);
          const varName = parts[1] ?? "";
          const rawType = parts[2] ?? "notype";
          if (idx !== variables.length) { // The index says where the values are, so it must count from 0.
            return `Invalid Nutmeg variable index "${parts[0]}".`;
          }
          if (varName.length > MAX_NAME_LENGTH) {
            return `Nutmeg variable name exceeds maximum length of ${MAX_NAME_LENGTH}.`;
          }
          if (variables.length >= MAX_DECLARATIONS) {
            return `Nutmeg variable count exceeds limit of ${MAX_DECLARATIONS}.`;
          }
          variables.push({
            index: idx,
            name: varName,
            rawType,
            unit: normalizeSpectreSignalUnit(rawType),
          });
          return null;
        }

        if (/^Title\s*:/i.test(trimmed)) {
          title = trimmed.replace(/^Title\s*:/i, "").trim();
        } else if (/^Date\s*:/i.test(trimmed)) {
          date = trimmed.replace(/^Date\s*:/i, "").trim();
        } else if (/^Plotname\s*:/i.test(trimmed)) {
          plotname = trimmed.replace(/^Plotname\s*:/i, "").trim();
        } else if (/^Command\s*:/i.test(trimmed)) {
          command = trimmed.replace(/^Command\s*:/i, "").trim();
          if (/ltspice/i.test(command)) return LTSPICE_UNSUPPORTED_REASON;
        } else if (/^Flags\s*:/i.test(trimmed)) {
          const rest = trimmed.replace(/^Flags\s*:/i, "").trim();
          flags = rest ? rest.toLowerCase().split(/\s+/) : [];
        } else if (/^No\.\s*Variables\s*:/i.test(trimmed)) {
          const valStr = trimmed.replace(/^No\.\s*Variables\s*:/i, "").trim();
          const n = /^\d+$/.test(valStr) ? Number(valStr) : -1;
          if (!Number.isSafeInteger(n) || n < 0 || n > MAX_DECLARATIONS) {
            return `Invalid Nutmeg No. Variables value (${valStr}).`;
          }
          numVariables = n;
        } else if (/^No\.\s*Points\s*:/i.test(trimmed)) {
          const afterLabel = trimmed.replace(/^No\.\s*Points\s*:/i, "").trim();
          const mergedMatch = /^(\d+)\s*Variables\s*:\s*(.*)$/i.exec(afterLabel);
          if (mergedMatch) {
            const n = Number(mergedMatch[1]);
            if (!Number.isSafeInteger(n) || n < 0) {
              return `Invalid Nutmeg No. Points value (${mergedMatch[1]}).`;
            }
            numPoints = n;
            inVariables = true;
            const trailing = (mergedMatch[2] ?? "").trim();
            if (trailing) return processLine(trailing, nextLocal);
          } else {
            const n = /^\d+$/.test(afterLabel) ? Number(afterLabel) : -1;
            if (!Number.isSafeInteger(n) || n < 0) {
              return `Invalid Nutmeg No. Points value (${afterLabel}).`;
            }
            numPoints = n;
          }
        } else if (/^Variables\s*:/i.test(trimmed)) {
          inVariables = true;
          const trailing = trimmed.replace(/^Variables\s*:/i, "").trim();
          if (trailing) return processLine(trailing, nextLocal);
        } else if (/^Binary\s*:/i.test(trimmed)) {
          mode = "binary";
          dataStartLocal = nextLocal;
        } else if (/^Values\s*:/i.test(trimmed)) {
          mode = "values";
          dataStartLocal = nextLocal;
        }
        return null;
      };

      const err0 = processLine(firstLine.text, firstLine.nextPos);
      if (err0) {
        return {
          ok: false,
          error: err0,
          ...(err0 === LTSPICE_UNSUPPORTED_REASON ? { rejectedFormat: "ltspice" as const } : {}),
        };
      }

      // Parse all complete lines within chunk (leave a potentially cut trailing line unless at EOF).
      const atEof = pos + chunkBuf.byteLength >= reader.size;
      let parseErr: string | null = null;
      while (mode === null && cursor < bytes.byteLength) {
        const line = readAsciiLine(bytes, cursor);
        if (!line) break;
        if (!atEof && line.nextPos >= bytes.byteLength && bytes[bytes.byteLength - 1] !== 0x0a) {
          break;
        }
        cursor = line.nextPos;
        const err = processLine(line.text, line.nextPos);
        if (err) {
          parseErr = err;
          break;
        }
      }
      if (parseErr) {
        return {
          ok: false,
          error: parseErr,
          ...(parseErr === LTSPICE_UNSUPPORTED_REASON ? { rejectedFormat: "ltspice" as const } : {}),
        };
      }

      if (mode !== null) {
        parsedHeader = {
          title,
          date,
          plotname,
          command,
          flags,
          numVariables: numVariables <= 0 ? variables.length : numVariables,
          numPoints,
          variables,
          mode,
          dataStart: pos + dataStartLocal,
        };
        break;
      }

      if (atEof || headerChunkSize >= NUTMEG_HEADER_MAX_BYTES) {
        if (plots.length > 0) {
          sawOnlyWhitespace = true;
          break;
        }
        return { ok: false, error: "Nutmeg header is missing Binary: or Values: section." };
      }
      headerChunkSize = Math.min(reader.size - pos, Math.min(NUTMEG_HEADER_MAX_BYTES, headerChunkSize * 4));
    }

    if (sawOnlyWhitespace) break;
    if (!parsedHeader) continue;

    if (parsedHeader.variables.length !== parsedHeader.numVariables || parsedHeader.numVariables === 0) {
      return {
        ok: false,
        error: `Nutmeg variable count mismatch (declared ${parsedHeader.numVariables}, found ${parsedHeader.variables.length}).`,
      };
    }
    if (parsedHeader.numPoints < 0) {
      return { ok: false, error: "Nutmeg header is missing No. Points." };
    }

    const complex = parsedHeader.flags.includes("complex");
    let dataEnd = reader.size;
    let littleEndian: boolean | null = null;
    let byteOrderError: string | undefined;

    if (parsedHeader.mode === "binary") {
      const valueBytes = complex ? 16 : 8;
      const expectedBytes = parsedHeader.numPoints * parsedHeader.numVariables * valueBytes;
      if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) {
        return { ok: false, error: "Nutmeg binary payload size overflows safe bounds." };
      }
      dataEnd = Math.min(reader.size, parsedHeader.dataStart + expectedBytes);
      if (parsedHeader.numPoints > 0 && dataEnd > parsedHeader.dataStart) {
        const bo = await detectBinaryByteOrderRange(
          reader,
          parsedHeader.dataStart,
          dataEnd,
          parsedHeader.numVariables,
          parsedHeader.numPoints,
          complex,
        );
        if (isCancelled?.()) return { ok: false, error: "Inspection cancelled." };
        if (bo.ok) {
          littleEndian = bo.littleEndian;
        } else {
          byteOrderError = bo.error;
        }
      }
      pos = dataEnd;
    } else {
      // Large ASCII Values: file — do NOT read the values body during folder listing/inspection!
      // Stop after inspecting the first plot header so memory stays bounded.
      dataEnd = reader.size;
      pos = reader.size;
    }

    plots.push({
      plotIndex: plots.length,
      title: parsedHeader.title,
      date: parsedHeader.date,
      plotname: parsedHeader.plotname,
      command: parsedHeader.command,
      flags: parsedHeader.flags,
      complex,
      numVariables: parsedHeader.numVariables,
      numPoints: parsedHeader.numPoints,
      variables: parsedHeader.variables,
      mode: parsedHeader.mode,
      dataStart: parsedHeader.dataStart,
      dataEnd,
      littleEndian,
      ...(byteOrderError ? { byteOrderError } : {}),
    });
  }

  const firstPlot = plots[0];
  if (!firstPlot) return { ok: false, error: "No plots found in Nutmeg file." };
  const format = firstPlot.mode === "binary" ? "nutmeg-binary" : "nutmeg-ascii";

  const analyses: SpectreAnalysisInfo[] = plots.map((plot) => {
    const sweepVar = plot.variables[0];
    const sweepClassified = sweepVar
      ? classifySweepDomain(sweepVar.name, sweepVar.rawType, plot.plotname)
      : { domain: null, unit: null };
    const analysisType = inferAnalysisTypeFromPlotname(plot.plotname, sweepClassified.domain);

    const signals: SpectreSignalInfo[] = plot.variables.slice(1).map((v) => ({
      name: v.name,
      unit: v.unit,
      complex: plot.complex,
      supported: true,
    }));

    const headerProps: Record<string, string | number> = {};
    if (plot.title) headerProps["Title"] = plot.title;
    if (plot.date) headerProps["Date"] = plot.date;
    if (plot.plotname) headerProps["Plotname"] = plot.plotname;
    if (plot.flags.length) headerProps["Flags"] = plot.flags.join(" ");
    if (plot.littleEndian !== null) {
      headerProps["Byte Order"] = plot.littleEndian ? "Little-endian" : "Big-endian";
    }

    let openable = true;
    let disabledReason: string | undefined;
    if (plot.byteOrderError) {
      openable = false;
      disabledReason = plot.byteOrderError;
    } else if (!sweepVar || sweepClassified.domain === null) {
      openable = false;
      disabledReason = UNSUPPORTED_SWEEP_REASON;
    } else if (signals.length === 0) {
      openable = false;
      disabledReason = "No signals in this plot.";
    } else if (plot.numPoints <= 0) {
      openable = false;
      disabledReason = "This plot has no sweep points.";
    }

    const baseName = plot.plotname || fallbackName || `Plot ${plot.plotIndex + 1}`;
    return {
      format: plot.mode === "binary" ? "nutmeg-binary" : "nutmeg-ascii",
      plotIndex: plot.plotIndex,
      analysisType,
      analysisName: baseName,
      description: plot.title || plot.plotname,
      ...(plot.title ? { design: plot.title } : {}),
      sweep: sweepVar
        ? {
            name: sweepVar.name,
            unit: sweepClassified.unit,
            domain: sweepClassified.domain,
          }
        : null,
      pointCount: plot.numPoints,
      signals,
      selectableCount: signals.length,
      hasComplexSignals: plot.complex && signals.length > 0,
      openable,
      ...(disabledReason ? { disabledReason } : {}),
      warnings: [],
      headerProps,
    };
  });

  if (plots.every((p) => p.byteOrderError !== undefined) && firstPlot.byteOrderError) {
    return { ok: false, error: firstPlot.byteOrderError };
  }

  return { ok: true, format, analyses };
}

// ---------------------------------------------------------------------------
// Public readSignals()
// ---------------------------------------------------------------------------

function parseComplexAsciiToken(raw: string): readonly [number, number] | null {
  const comma = raw.indexOf(",");
  if (comma < 0) return null;
  const re = Number(raw.slice(0, comma).trim());
  const im = Number(raw.slice(comma + 1).trim());
  if (Number.isNaN(re) && !/^[+-]?nan$/i.test(raw.slice(0, comma).trim())) return null;
  if (Number.isNaN(im) && !/^[+-]?nan$/i.test(raw.slice(comma + 1).trim())) return null;
  return [re, im];
}

export function readNutmegSignals(
  buffer: ArrayBuffer,
  info: SpectreAnalysisInfo,
  names: readonly string[],
): SpectreReadResult {
  const parsed = parseNutmegPlots(buffer);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const plot = parsed.plots[info.plotIndex];
  if (!plot) return { ok: false, error: `Plot index ${info.plotIndex} not found in Nutmeg file.` };

  const varByName = new Map<string, NutmegVariable>();
  for (let i = 1; i < plot.variables.length; i++) {
    const v = plot.variables[i];
    if (v && !varByName.has(v.name)) varByName.set(v.name, v);
  }

  const selected: NutmegVariable[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const v = varByName.get(name);
    if (!v) return { ok: false, error: `Signal "${name}" was not found in plot "${plot.plotname}".` };
    selected.push(v);
  }
  if (selected.length === 0) return { ok: false, error: "Select at least one signal to open." };

  const warnings: string[] = [];
  let truncated = false;

  if (plot.mode === "binary") {
    if (plot.byteOrderError || plot.littleEndian === null) {
      return { ok: false, error: plot.byteOrderError ?? "Could not determine Nutmeg binary byte order." };
    }
    const le = plot.littleEndian;
    const view = new DataView(buffer);
    const valueBytes = plot.complex ? 16 : 8;
    const stride = plot.numVariables * valueBytes;
    const availPoints = Math.min(plot.numPoints, Math.floor((plot.dataEnd - plot.dataStart) / stride));
    if (availPoints < plot.numPoints) {
      truncated = true;
      warnings.push(`Nutmeg binary plot is truncated: expected ${plot.numPoints} points, decoded ${availPoints}.`);
    }
    if (availPoints <= 0) {
      return { ok: false, error: "No complete points in Nutmeg binary plot." };
    }

    const x = new Float64Array(availPoints);
    if (plot.complex) {
      const reArrays = selected.map(() => new Float64Array(availPoints));
      const imArrays = selected.map(() => new Float64Array(availPoints));
      for (let pt = 0; pt < availPoints; pt++) {
        const base = plot.dataStart + pt * stride;
        // In complex plots the sweep is stored as a complex number; use its real part.
        x[pt] = view.getFloat64(base, le);
        for (let s = 0; s < selected.length; s++) {
          const sel = selected[s];
          const reArr = reArrays[s];
          const imArr = imArrays[s];
          if (!sel || !reArr || !imArr) continue;
          const off = base + sel.index * 16;
          reArr[pt] = view.getFloat64(off, le);
          imArr[pt] = view.getFloat64(off + 8, le);
        }
      }
      const rawSignals: SpectreSignalValues[] = selected.map((v, s) => ({
        name: v.name,
        unit: v.unit,
        complex: true,
        re: reArrays[s] ?? new Float64Array(availPoints),
        im: imArrays[s] ?? new Float64Array(availPoints),
      }));
      const norm = normalizeSpectreSweep(x, rawSignals);
      return {
        ok: true,
        x: norm.x,
        signals: norm.signals,
        droppedDuplicateX: norm.droppedDuplicateX,
        droppedNonFiniteX: norm.droppedNonFiniteX,
        truncated,
        warnings,
      };
    }

    const valArrays = selected.map(() => new Float64Array(availPoints));
    for (let pt = 0; pt < availPoints; pt++) {
      const base = plot.dataStart + pt * stride;
      x[pt] = view.getFloat64(base, le);
      for (let s = 0; s < selected.length; s++) {
        const sel = selected[s];
        const valArr = valArrays[s];
        if (!sel || !valArr) continue;
        valArr[pt] = view.getFloat64(base + sel.index * 8, le);
      }
    }
    const rawSignals: SpectreSignalValues[] = selected.map((v, s) => ({
      name: v.name,
      unit: v.unit,
      complex: false,
      values: valArrays[s] ?? new Float64Array(availPoints),
    }));
    const norm = normalizeSpectreSweep(x, rawSignals);
    return {
      ok: true,
      x: norm.x,
      signals: norm.signals,
      droppedDuplicateX: norm.droppedDuplicateX,
      droppedNonFiniteX: norm.droppedNonFiniteX,
      truncated,
      warnings,
    };
  }

  // ASCII Values: section
  const bytes = new Uint8Array(buffer);
  const selectedSlotByVarIndex = new Map<number, number>();
  for (let s = 0; s < selected.length; s++) {
    const sel = selected[s];
    if (sel) selectedSlotByVarIndex.set(sel.index, s);
  }

  const xArr: number[] = [];
  const realCols = plot.complex ? null : selected.map(() => [] as number[]);
  const reCols = plot.complex ? selected.map(() => [] as number[]) : null;
  const imCols = plot.complex ? selected.map(() => [] as number[]) : null;

  let pos = plot.dataStart;
  let currentVar = 0;
  let rowX = Number.NaN;
  const rowReal = new Float64Array(selected.length);
  const rowRe = new Float64Array(selected.length);
  const rowIm = new Float64Array(selected.length);

  while (pos < plot.dataEnd) {
    const line = readAsciiLine(bytes, pos);
    if (!line) break;
    pos = line.nextPos;
    const trimmed = line.text.trim();
    if (!trimmed) continue;

    // For variable 0, the line begins with the point index followed by whitespace and value 0.
    let valueText = trimmed;
    if (currentVar === 0) {
      const firstWs = trimmed.search(/\s/);
      if (firstWs < 0) {
        truncated = true;
        break;
      }
      valueText = trimmed.slice(firstWs + 1).trim();
    }

    if (plot.complex) {
      const pair = parseComplexAsciiToken(valueText);
      if (!pair) {
        truncated = true;
        warnings.push("Stopped at malformed complex value in Nutmeg Values: section.");
        break;
      }
      if (currentVar === 0) {
        rowX = pair[0];
      } else {
        const slot = selectedSlotByVarIndex.get(currentVar);
        if (slot !== undefined) {
          rowRe[slot] = pair[0];
          rowIm[slot] = pair[1];
        }
      }
    } else {
      const val = Number(valueText);
      if (Number.isNaN(val) && !/^[+-]?nan$/i.test(valueText)) {
        truncated = true;
        warnings.push("Stopped at malformed numeric value in Nutmeg Values: section.");
        break;
      }
      if (currentVar === 0) {
        rowX = val;
      } else {
        const slot = selectedSlotByVarIndex.get(currentVar);
        if (slot !== undefined) {
          rowReal[slot] = val;
        }
      }
    }

    currentVar += 1;
    if (currentVar === plot.numVariables) {
      xArr.push(rowX);
      if (plot.complex && reCols && imCols) {
        for (let s = 0; s < selected.length; s++) {
          reCols[s]?.push(rowRe[s] ?? Number.NaN);
          imCols[s]?.push(rowIm[s] ?? Number.NaN);
        }
      } else if (realCols) {
        for (let s = 0; s < selected.length; s++) {
          realCols[s]?.push(rowReal[s] ?? Number.NaN);
        }
      }
      currentVar = 0;
    }
  }

  // Without a final newline the last number of a short file may be half written.
  if (currentVar === 0 && xArr.length > 0 && xArr.length < plot.numPoints && pos >= bytes.length && (bytes[bytes.length - 1] ?? 0) > 32) {
    xArr.pop();
    for (const cols of [realCols, reCols, imCols]) cols?.forEach((col) => col.pop());
  }

  if (currentVar > 0 || xArr.length < plot.numPoints) {
    truncated = true;
    warnings.push(`Nutmeg ASCII plot is truncated: expected ${plot.numPoints} points, decoded ${xArr.length}.`);
  }
  if (xArr.length === 0) {
    return { ok: false, error: "No complete points could be decoded from this Nutmeg Values: plot." };
  }

  const rawSignals: SpectreSignalValues[] = selected.map((v, s) => {
    if (plot.complex) {
      return {
        name: v.name,
        unit: v.unit,
        complex: true,
        re: Float64Array.from(reCols?.[s] ?? []),
        im: Float64Array.from(imCols?.[s] ?? []),
      };
    }
    return {
      name: v.name,
      unit: v.unit,
      complex: false,
      values: Float64Array.from(realCols?.[s] ?? []),
    };
  });

  const norm = normalizeSpectreSweep(Float64Array.from(xArr), rawSignals);
  return {
    ok: true,
    x: norm.x,
    signals: norm.signals,
    droppedDuplicateX: norm.droppedDuplicateX,
    droppedNonFiniteX: norm.droppedNonFiniteX,
    truncated,
    warnings,
  };
}
