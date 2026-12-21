// ============================================================================
// Mergen Scope — Cadence Spectre / Nutmeg Simulation Results: Shared Types
// ============================================================================
// Pure domain types and bounds limits (no React, no DOM).
// ============================================================================

export const MAX_NESTING_DEPTH = 16;
export const MAX_DECLARATIONS = 200_000;
export const MAX_NAME_LENGTH = 1_024;
export const MAX_PLOTS = 1_000;
export const MAX_FOLDER_FILES = 5_000;
export const MAX_SELECTED_SIGNALS = 64;

/** Recognized simulation result formats. */
export type SpectreFormat =
  | "psfbin"
  | "psfascii"
  | "nutmeg-binary"
  | "nutmeg-ascii"
  | "psfxl";

/** How complex signals are converted into scalar traces. */
export type SpectreComplexDisplay = "mag-db" | "phase" | "mag-db-phase" | "re-im";

/** Sweep axis domain supported by Mergen Scope. */
export type SpectreSweepDomain = "time" | "frequency";

export const UNSUPPORTED_SWEEP_REASON = "Only time and frequency results can be opened";
export const PSFXL_UNSUPPORTED_REASON =
  "This result uses the PSFXL format, which isn't supported yet. Run Spectre with -format psfbin or psfascii.";
export const LTSPICE_UNSUPPORTED_REASON =
  "LTspice .raw files are not supported yet. Export or run Spectre with PSF (psfbin/psfascii) or Nutmeg format.";

export interface SpectreSignalInfo {
  readonly name: string;
  readonly unit: string | null;
  readonly complex: boolean;
  readonly supported: boolean;
  readonly skipReason?: string;
}

export interface SpectreSweepInfo {
  readonly name: string;
  readonly unit: string | null;
  readonly domain: SpectreSweepDomain | null;
}

export interface SpectreAnalysisInfo {
  readonly format: SpectreFormat;
  /** Zero-based plot index (0 for PSF; 0..N-1 for multi-plot Nutmeg files). */
  readonly plotIndex: number;
  readonly analysisType: string;
  readonly analysisName: string;
  readonly description: string;
  readonly simulator?: string;
  readonly version?: string;
  readonly design?: string;
  readonly sweep: SpectreSweepInfo | null;
  /** Known sweep point count from headers/geometry, or null when unknown without decoding values. */
  readonly pointCount: number | null;
  readonly signals: readonly SpectreSignalInfo[];
  readonly selectableCount: number;
  readonly hasComplexSignals: boolean;
  readonly openable: boolean;
  readonly disabledReason?: string;
  readonly warnings: readonly string[];
  readonly headerProps: Readonly<Record<string, string | number>>;
}

export type SpectreInspectResult =
  | {
      readonly ok: true;
      readonly format: SpectreFormat;
      readonly analyses: readonly SpectreAnalysisInfo[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly rejectedFormat?: "ltspice" | "psfxl";
    };

export type SpectreSignalValues =
  | {
      readonly name: string;
      readonly unit: string | null;
      readonly complex: false;
      readonly values: Float64Array;
    }
  | {
      readonly name: string;
      readonly unit: string | null;
      readonly complex: true;
      readonly re: Float64Array;
      readonly im: Float64Array;
    };

export type SpectreReadResult =
  | {
      readonly ok: true;
      readonly x: Float64Array;
      readonly signals: readonly SpectreSignalValues[];
      readonly droppedDuplicateX: number;
      readonly droppedNonFiniteX: number;
      readonly truncated: boolean;
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

// ---------------------------------------------------------------------------
// Unit & domain helpers (shared across all three decoders)
// ---------------------------------------------------------------------------

/** Normalize a raw Spectre / Nutmeg signal unit into canonical display units. */
export function normalizeSpectreSignalUnit(rawUnit: string | null | undefined): string | null {
  const trimmed = (rawUnit ?? "").trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "v" || lower === "volt" || lower === "volts" || lower === "voltage") return "V";
  if (lower === "a" || lower === "amp" || lower === "amps" || lower === "ampere" || lower === "amperes" || lower === "current") return "A";
  if (lower === "s" || lower === "sec" || lower === "secs" || lower === "second" || lower === "seconds" || lower === "time") return "s";
  if (lower === "hz" || lower === "hertz" || lower === "frequency" || lower === "freq") return "Hz";
  if (lower === "w" || lower === "watt" || lower === "watts" || lower === "power") return "W";
  if (lower === "ohm" || lower === "ohms" || lower === "impedance") return "Ω";
  if (lower === "v/sqrt(hz)") return "V/√Hz";
  if (lower === "a/sqrt(hz)") return "A/√Hz";
  if (lower === "v^2/hz") return "V²/Hz";
  if (lower === "notype" || lower === "none" || lower === "unitless") return null;
  return trimmed;
}

/** Determine whether a sweep variable represents time or frequency. */
export function classifySweepDomain(
  sweepName: string,
  sweepUnit: string | null,
  analysisType: string,
): { readonly domain: SpectreSweepDomain | null; readonly unit: string | null } {
  const unitLower = (sweepUnit ?? "").trim().toLowerCase();
  const nameLower = sweepName.trim().toLowerCase();
  const typeLower = analysisType.trim().toLowerCase();

  // Explicit unit check first (never misclassify a voltage/current/temp sweep).
  if (unitLower === "s" || unitLower === "sec" || unitLower === "secs" || unitLower === "second" || unitLower === "seconds" || unitLower === "time") {
    return { domain: "time", unit: "s" };
  }
  if (unitLower === "hz" || unitLower === "hertz" || unitLower === "frequency" || unitLower === "freq") {
    return { domain: "frequency", unit: "Hz" };
  }
  if (unitLower && unitLower !== "notype" && unitLower !== "none" && unitLower !== "unitless") {
    // Explicit non-time, non-frequency unit (e.g. V, A, C, Ohm).
    return { domain: null, unit: normalizeSpectreSignalUnit(sweepUnit) };
  }

  // Fallback to sweep variable name.
  if (nameLower === "time" || nameLower === "t" || nameLower.startsWith("time")) {
    return { domain: "time", unit: "s" };
  }
  if (nameLower === "freq" || nameLower === "frequency" || nameLower.startsWith("freq")) {
    return { domain: "frequency", unit: "Hz" };
  }

  // Fallback to known analysis types when sweep exists without explicit unit/name.
  if (typeLower === "tran" || typeLower === "td.pss" || typeLower === "transient") {
    return { domain: "time", unit: "s" };
  }
  if (typeLower === "ac" || typeLower === "fd.pss" || typeLower === "pnoise" || typeLower === "noise" || typeLower === "sp" || typeLower === "xf") {
    return { domain: "frequency", unit: "Hz" };
  }

  return { domain: null, unit: normalizeSpectreSignalUnit(sweepUnit) };
}

/**
 * Deduplicate and order sweep X values so X is strictly increasing:
 * - Non-finite X points are dropped.
 * - If X is not already non-decreasing, points are stably sorted ascending by X.
 * - Repeated X values keep the LAST occurrence and count how many duplicates were dropped.
 */
export function normalizeSpectreSweep(
  rawX: Float64Array,
  rawSignals: readonly SpectreSignalValues[],
): {
  readonly x: Float64Array;
  readonly signals: readonly SpectreSignalValues[];
  readonly droppedDuplicateX: number;
  readonly droppedNonFiniteX: number;
} {
  const n = rawX.length;
  if (n === 0) {
    return { x: new Float64Array(0), signals: rawSignals, droppedDuplicateX: 0, droppedNonFiniteX: 0 };
  }

  // Fast path: check if already finite and strictly increasing.
  let fastOk = true;
  let prev = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const xv = rawX[i] ?? Number.NaN;
    if (!Number.isFinite(xv) || xv <= prev) {
      fastOk = false;
      break;
    }
    prev = xv;
  }
  if (fastOk) {
    return { x: rawX, signals: rawSignals, droppedDuplicateX: 0, droppedNonFiniteX: 0 };
  }

  // Collect finite indices.
  const indices: number[] = [];
  let droppedNonFiniteX = 0;
  let sorted = true;
  let lastFinite = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const xv = rawX[i] ?? Number.NaN;
    if (!Number.isFinite(xv)) {
      droppedNonFiniteX += 1;
      continue;
    }
    if (xv < lastFinite) sorted = false;
    lastFinite = xv;
    indices.push(i);
  }

  if (!sorted) {
    // JS Array.prototype.sort is guaranteed stable since ES2019, so equal X preserves original order.
    indices.sort((a, b) => (rawX[a] ?? 0) - (rawX[b] ?? 0));
  }

  // Keep the last occurrence for repeated X values.
  const kept: number[] = [];
  let droppedDuplicateX = 0;
  for (const idx of indices) {
    const xv = rawX[idx] ?? 0;
    const prevIdx = kept[kept.length - 1];
    if (prevIdx !== undefined && (rawX[prevIdx] ?? 0) === xv) {
      kept[kept.length - 1] = idx;
      droppedDuplicateX += 1;
    } else {
      kept.push(idx);
    }
  }

  const outLen = kept.length;
  const outX = new Float64Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = kept[i] ?? 0;
    outX[i] = rawX[src] ?? 0;
  }

  const outSignals: SpectreSignalValues[] = rawSignals.map((sig) => {
    if (sig.complex) {
      const re = new Float64Array(outLen);
      const im = new Float64Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const src = kept[i] ?? 0;
        re[i] = sig.re[src] ?? Number.NaN;
        im[i] = sig.im[src] ?? Number.NaN;
      }
      return { name: sig.name, unit: sig.unit, complex: true, re, im };
    }
    const values = new Float64Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const src = kept[i] ?? 0;
      values[i] = sig.values[src] ?? Number.NaN;
    }
    return { name: sig.name, unit: sig.unit, complex: false, values };
  });

  return { x: outX, signals: outSignals, droppedDuplicateX, droppedNonFiniteX };
}
