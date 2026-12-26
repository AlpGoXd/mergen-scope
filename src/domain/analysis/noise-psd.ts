// ============================================================================
// Mergen Scope — Noise PSD Analysis
// ============================================================================
// Ported from: app-modules/analysis-helpers.js (noisePSD, ENBW)
// ============================================================================

import type { DataPoint } from "../../types/trace.ts";
import type { FileMetadata } from "../../types/file.ts";
import { parseEngInput } from "../units.ts";

export interface NoiseStats {
  readonly rbw: number;
  readonly peak?: DataPoint | null;
  readonly min?: DataPoint | null;
  readonly avg?: number;
  readonly src?: string | null;
}

export interface NoiseTraceRef {
  readonly id?: string | number | null;
  readonly name?: string | null;
  readonly dn?: string | null;
}

export interface SavedNoiseResult {
  readonly id: number;
  readonly functionType: 'noise-psd';
  readonly traceLabel: string;
  readonly sourceTraceId: string | number | null;
  readonly sourceTraceName: string | null;
  readonly parameters: {
    readonly filter: string;
    readonly filterLabel: string;
    readonly rbw: number;
    readonly enbw: number;
    readonly correction: number;
  };
  readonly values: {
    readonly peak: number;
    readonly peakFreq: number;
    readonly min: number;
    readonly minFreq: number;
    readonly avg: number;
  };
}

// ---------------------------------------------------------------------------
// ENBW filter constants
// ---------------------------------------------------------------------------

/** Equivalent Noise Bandwidth correction factors. */
export interface ENBWEntry {
  readonly k: number;
  readonly label: string;
}

/**
 * Equivalent noise bandwidth / -3 dB bandwidth. 5-pole sync: Agilent AN 1303 "Spectrum Analyzer Measurements
 * and Noise", table "NBW / -3 dB BW" (integrating |H|^2 gives 1.114). Gaussian: sqrt(pi / (4 ln 2)) = 1.0645.
 * The often quoted 1.128 is the 4-pole sync filter, not the Gaussian.
 */
export const ENBW: Readonly<Record<string, ENBWEntry>> = {
  gaussian: { k: 1.064, label: "Gaussian" },
  flattop: { k: 1.0, label: "Flat-top" },
  fivepole: { k: 1.111, label: "5-pole Sync" },
};

/** The resolution bandwidth in Hz written in a file's header (R&S "RBW;3000;Hz"), if it has a usable one. */
export function rbwFromMeta(meta: FileMetadata | undefined): number | undefined {
  const entry = meta?.["RBW"];
  if (typeof entry !== "object" || !entry.unit) return undefined;
  const parsed = parseEngInput(`${entry.value} ${entry.unit}`, { baseUnit: "Hz" });
  return parsed.ok && parsed.value > 0 ? parsed.value : undefined;
}

// ---------------------------------------------------------------------------
// Noise PSD computation
// ---------------------------------------------------------------------------

/**
 * Compute noise power spectral density from trace data.
 * Subtracts the RBW-dependent correction factor from each amplitude.
 */
export function noisePSD(
  data: readonly DataPoint[],
  rbw: number,
  filterType: string,
): DataPoint[] {
  const entry = ENBW[filterType] ?? ENBW["gaussian"]!;
  const correction = 10 * Math.log10(entry.k * rbw);
  return data.map((d) => ({ freq: d.freq, amp: d.amp - correction }));
}

/** 
 * Create a serializable saved noise result from computation stats.
 * Ported from analysis-helpers.js.
 */
export function makeSavedNoiseResult(
  npsdStats: NoiseStats,
  noiseFilter: string, 
  trace: NoiseTraceRef
): SavedNoiseResult | null {
  if (!npsdStats || !trace) return null;
  const entry = ENBW[noiseFilter] ?? ENBW["gaussian"]!;
  return {
    id: Date.now() + Math.random(),
    functionType: "noise-psd",
    traceLabel: trace.dn || trace.name || "",
    sourceTraceId: trace.id || null,
    sourceTraceName: trace.name || null,
    parameters: {
      filter: noiseFilter,
      filterLabel: entry.label,
      rbw: npsdStats.rbw,
      enbw: entry.k * npsdStats.rbw,
      correction: 10 * Math.log10(entry.k * npsdStats.rbw)
    },
    values: {
      peak: npsdStats.peak?.amp ?? 0,
      peakFreq: npsdStats.peak?.freq ?? 0,
      min: npsdStats.min?.amp ?? 0,
      minFreq: npsdStats.min?.freq ?? 0,
      avg: npsdStats.avg ?? 0
    }
  };
}
