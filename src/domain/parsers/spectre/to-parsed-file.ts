// ============================================================================
// Mergen Scope — Convert Decoded Spectre Signals into a ParsedFile
// ============================================================================
// Pure domain module (no React, no DOM). Builds normal traces, datasets,
// displayTraces, columnIdentities (keyed by signal name for replacement),
// and metadata ready for the standard `open-data` path.
// ============================================================================

import type { ColumnIdentity, FileMetadata, MetadataEntry, ParsedFile } from "../../../types/file.ts";
import type { DataPoint, RawTrace } from "../../../types/trace.ts";
import { buildScalarDisplayTraceFromSeriesDataset, buildSeriesDatasetFromTrace } from "../../dataset-builders.ts";
import { isUniformDataPoints } from "../../interpolation.ts";
import { makeTrace } from "../../trace-model.ts";
import { cutOffWarning } from "../helpers.ts";
import { incrementFileCounter } from "../rs-dat.ts";
import type { SpectreSweptParam } from "./folder.ts";
import type {
  SpectreAnalysisInfo,
  SpectreComplexDisplay,
  SpectreFormat,
  SpectreReadResult,
} from "./types.ts";

/** Floor in dB used when a complex magnitude is 0 (matches dataset-builders.ts). */
export const SPECTRE_DB_FLOOR = -300;

function formatLabel(format: SpectreFormat): string {
  switch (format) {
    case "psfbin": return "Spectre PSF binary";
    case "psfascii": return "Spectre PSF ASCII";
    case "nutmeg-binary": return "Nutmeg binary";
    case "nutmeg-ascii": return "Nutmeg ASCII";
    case "psfxl": return "Spectre PSFXL";
  }
}

function complexDbUnit(signalUnit: string | null): string {
  return signalUnit === "V" ? "dBV" : "dB";
}

function magnitudeToDb(re: number, im: number): number {
  const mag = Math.hypot(re, im);
  return mag > 0 ? 20 * Math.log10(mag) : SPECTRE_DB_FLOOR;
}

function complexPhaseDeg(re: number, im: number): number {
  const deg = Math.atan2(im, re) * (180 / Math.PI);
  return Object.is(deg, -0) ? 0 : deg;
}

export interface BuildSpectreParsedFileOptions {
  readonly fileName: string;
  readonly analysis: SpectreAnalysisInfo;
  readonly decoded: Extract<SpectreReadResult, { readonly ok: true }>;
  readonly complexDisplay: SpectreComplexDisplay;
  readonly sweptParams?: readonly SpectreSweptParam[];
  readonly logHeaderProps?: Readonly<Record<string, string | number>>;
}

export type BuildSpectreParsedFileResult =
  | { readonly ok: true; readonly parsed: ParsedFile; readonly summaryText: string }
  | { readonly ok: false; readonly error: string };

/**
 * Convert decoded Spectre signals into a standard Mergen Scope `ParsedFile`
 * with `format: "spectre"`.
 */
export function buildSpectreParsedFile(options: BuildSpectreParsedFileOptions): BuildSpectreParsedFileResult {
  const { fileName, analysis, decoded, complexDisplay, sweptParams = [], logHeaderProps } = options;
  const domain = analysis.sweep?.domain;
  if (!domain) {
    return { ok: false, error: "Only time and frequency results can be opened." };
  }

  const xUnit = domain === "time" ? "s" : "Hz";
  const family = domain === "time" ? "waveform" : "spectrum";
  const fileSerial = incrementFileCounter();
  const prefix = `${fileName} `;

  const traces: RawTrace[] = [];
  const columnIdentities: ColumnIdentity[] = [];
  let droppedNonFiniteY = 0;

  const pushTrace = (label: string, yUnit: string | null, points: DataPoint[]): void => {
    if (points.length === 0) return;
    const trace: RawTrace = {
      ...makeTrace(prefix, fileName, label, fileSerial),
      domain,
      family,
      isUniform: isUniformDataPoints(points),
      dn: `${fileName} ${label}`,
      units: { x: xUnit, y: yUnit },
      data: points,
    };
    traces.push(trace);
    columnIdentities.push({ index: traces.length - 1, header: label });
  };

  const x = decoded.x;
  const n = x.length;

  for (const sig of decoded.signals) {
    if (!sig.complex) {
      const pts: DataPoint[] = [];
      for (let i = 0; i < n; i++) {
        const xv = x[i] ?? Number.NaN;
        const yv = sig.values[i] ?? Number.NaN;
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) {
          droppedNonFiniteY += 1;
          continue;
        }
        pts.push({ freq: xv, amp: yv });
      }
      pushTrace(sig.name, sig.unit, pts);
      continue;
    }

    // Complex signal conversion according to the user's Show choice.
    if (complexDisplay === "mag-db") {
      const pts: DataPoint[] = [];
      for (let i = 0; i < n; i++) {
        const xv = x[i] ?? Number.NaN;
        const re = sig.re[i] ?? Number.NaN;
        const im = sig.im[i] ?? Number.NaN;
        if (!Number.isFinite(xv) || !Number.isFinite(re) || !Number.isFinite(im)) {
          droppedNonFiniteY += 1;
          continue;
        }
        pts.push({ freq: xv, amp: magnitudeToDb(re, im) });
      }
      pushTrace(sig.name, complexDbUnit(sig.unit), pts);
    } else if (complexDisplay === "phase") {
      const pts: DataPoint[] = [];
      for (let i = 0; i < n; i++) {
        const xv = x[i] ?? Number.NaN;
        const re = sig.re[i] ?? Number.NaN;
        const im = sig.im[i] ?? Number.NaN;
        if (!Number.isFinite(xv) || !Number.isFinite(re) || !Number.isFinite(im)) {
          droppedNonFiniteY += 1;
          continue;
        }
        pts.push({ freq: xv, amp: complexPhaseDeg(re, im) });
      }
      pushTrace(sig.name, "Degrees", pts);
    } else if (complexDisplay === "mag-db-phase") {
      const dbPts: DataPoint[] = [];
      const phasePts: DataPoint[] = [];
      for (let i = 0; i < n; i++) {
        const xv = x[i] ?? Number.NaN;
        const re = sig.re[i] ?? Number.NaN;
        const im = sig.im[i] ?? Number.NaN;
        if (!Number.isFinite(xv) || !Number.isFinite(re) || !Number.isFinite(im)) {
          droppedNonFiniteY += 1;
          continue;
        }
        dbPts.push({ freq: xv, amp: magnitudeToDb(re, im) });
        phasePts.push({ freq: xv, amp: complexPhaseDeg(re, im) });
      }
      pushTrace(`${sig.name} dB`, complexDbUnit(sig.unit), dbPts);
      pushTrace(`${sig.name} phase`, "Degrees", phasePts);
    } else {
      const rePts: DataPoint[] = [];
      const imPts: DataPoint[] = [];
      for (let i = 0; i < n; i++) {
        const xv = x[i] ?? Number.NaN;
        const re = sig.re[i] ?? Number.NaN;
        const im = sig.im[i] ?? Number.NaN;
        if (!Number.isFinite(xv) || !Number.isFinite(re) || !Number.isFinite(im)) {
          droppedNonFiniteY += 1;
          continue;
        }
        rePts.push({ freq: xv, amp: re });
        imPts.push({ freq: xv, amp: im });
      }
      pushTrace(`${sig.name} re`, sig.unit, rePts);
      pushTrace(`${sig.name} im`, sig.unit, imPts);
    }
  }

  if (traces.length === 0) {
    return { ok: false, error: "Selected signals contain no finite numeric points." };
  }

  // Assemble metadata (simulator, version, analysis, description, design, swept values, dropped points).
  const meta: Record<string, MetadataEntry> = {};
  const summaryLines: string[] = [];
  const addMeta = (key: string, value: string | undefined): void => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    meta[key] = trimmed;
    summaryLines.push(`${key}: ${trimmed}`);
  };

  addMeta("Format", formatLabel(analysis.format));
  const simulator = analysis.simulator ?? (typeof logHeaderProps?.["simulator"] === "string" ? logHeaderProps["simulator"] : undefined);
  const version = analysis.version ?? (typeof logHeaderProps?.["version"] === "string" ? logHeaderProps["version"] : undefined);
  const design = analysis.design ?? (typeof logHeaderProps?.["design"] === "string" ? logHeaderProps["design"] : undefined);
  addMeta("Simulator", simulator);
  addMeta("Version", version);
  addMeta("Analysis", analysis.analysisType ? `${analysis.analysisName} (${analysis.analysisType})` : analysis.analysisName);
  addMeta("Description", analysis.description);
  addMeta("Design", design);
  if (sweptParams.length > 0) {
    addMeta("Swept Values", sweptParams.map((p) => `${p.name} = ${p.value}`).join(", "));
  }
  addMeta("Points", String(x.length));
  addMeta("Signals", String(decoded.signals.length));

  const droppedParts: string[] = [];
  if (decoded.droppedDuplicateX > 0) {
    droppedParts.push(`${decoded.droppedDuplicateX} repeated X ${decoded.droppedDuplicateX === 1 ? "point" : "points"} (kept last)`);
  }
  if (decoded.droppedNonFiniteX > 0) {
    droppedParts.push(`${decoded.droppedNonFiniteX} non-finite X ${decoded.droppedNonFiniteX === 1 ? "point" : "points"}`);
  }
  if (droppedNonFiniteY > 0) {
    droppedParts.push(`${droppedNonFiniteY} non-finite signal ${droppedNonFiniteY === 1 ? "sample" : "samples"}`);
  }
  if (droppedParts.length > 0) {
    addMeta("Dropped Points", droppedParts.join("; "));
  }
  if (decoded.warnings.length > 0) {
    addMeta("Notes", decoded.warnings.join(" "));
  }
  if (decoded.truncated) {
    const read = x.length + decoded.droppedDuplicateX + decoded.droppedNonFiniteX;
    const expected = analysis.pointCount ?? 0;
    addMeta("Import warning", expected > read
      ? cutOffWarning(read, expected, "points")
      : `The file is cut off or incomplete: ${read.toLocaleString("en-US")} complete points were read. Nothing was filled in.`);
  }

  const datasets = traces.map((trace) => buildSeriesDatasetFromTrace(trace, family));
  const displayTraces = [];
  for (let i = 0; i < traces.length; i++) {
    const trace = traces[i];
    const dataset = datasets[i];
    const firstSeries = dataset?.series[0];
    if (!trace || !dataset || !firstSeries) continue;
    displayTraces.push(buildScalarDisplayTraceFromSeriesDataset(dataset, firstSeries, trace));
  }

  const summaryText = summaryLines.join("\n");
  const parsed: ParsedFile = {
    format: "spectre",
    meta: meta as FileMetadata,
    traces,
    datasets,
    displayTraces,
    columnIdentities,
    rawText: summaryText,
  };

  return { ok: true, parsed, summaryText };
}
