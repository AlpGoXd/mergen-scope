// ============================================================================
// Mergen Scope — Teledyne LeCroy Binary Waveform Parser (.trc / WAVEDESC)
// ============================================================================
// Parses LECROY_2_3 WAVEDESC binary trace files (with or without an IEEE-488.2
// SCPI prefix before "WAVEDESC"). Pure domain module, strict bounds checks.
// ============================================================================

import type { RawTrace, TraceDomain } from "../../types/trace.ts";
import type { ColumnIdentity, FileMetadata, MetadataEntry, ParsedFile } from "../../types/file.ts";
import { makeTrace } from "../trace-model.ts";
import { buildScalarDisplayTraceFromSeriesDataset, buildSeriesDatasetFromTrace } from "../dataset-builders.ts";
import { incrementFileCounter } from "./rs-dat.ts";
import { normalizeTraceData, cutOffWarning } from "./helpers.ts";
import { reduceBinarySeries } from "./binary-reduce.ts";
import type { BinaryParseOptions, BinarySampleSlice, ScopeProbeResult } from "./binary-reduce.ts";

export type { BinaryParseOptions, BinarySampleSlice, ScopeProbeResult };

export type BinaryParseResult =
  | { readonly ok: true; readonly parsed: ParsedFile; readonly summaryText: string }
  | { readonly ok: false; readonly error: string };

const MIN_WAVEDESC_BYTES = 346;
/** Sequence captures open one trace per segment; more than this would stall the browser. */
const MAX_SEGMENT_TRACES = 64;

function findWavedescOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.byteLength - 8, 64);
  const magic = "WAVEDESC";
  for (let offset = 0; offset <= limit; offset++) {
    let ok = true;
    for (let i = 0; i < magic.length; i++) {
      if (bytes[offset + i] !== magic.charCodeAt(i)) { ok = false; break; }
    }
    if (ok) return offset;
  }
  return -1;
}

function readAscii(view: DataView, offset: number, length: number): string {
  const end = Math.min(view.byteLength, offset + length);
  let out = "";
  for (let i = offset; i < end; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
  }
  return out.trim();
}

function sourceChannelLabel(sourceCode: number): string {
  switch (sourceCode) {
    case 0: return "C1";
    case 1: return "C2";
    case 2: return "C3";
    case 3: return "C4";
    default: return "C1";
  }
}

function normalizeUnit(raw: string, fallback: string | null): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^hz$/i.test(trimmed)) return "Hz";
  if (/^(?:s|sec|seconds?)$/i.test(trimmed)) return "s";
  if (/^(?:v|volts?)$/i.test(trimmed)) return "V";
  if (/^(?:a|amps?|amperes?)$/i.test(trimmed)) return "A";
  if (/^dbm$/i.test(trimmed)) return "dBm";
  if (/^db$/i.test(trimmed)) return "dB";
  return trimmed;
}

interface LeCroyHeaderInfo {
  readonly view: DataView;
  readonly littleEndian: boolean;
  readonly templateName: string;
  readonly commType: number;
  readonly dataOffset: number;
  readonly instrumentName: string;
  readonly startIdx: number;
  readonly sampleCount: number;
  /** Samples the header declares; more than sampleCount when the file is cut off. */
  readonly declaredCount: number;
  readonly verticalGain: number;
  readonly verticalOffset: number;
  readonly horizInterval: number;
  readonly horizOffset: number;
  readonly vertUnitRaw: string;
  readonly horizUnitRaw: string;
  readonly waveSource: number;
  /** 1 for a single record. */
  readonly segments: number;
  /** Stored samples per segment. */
  readonly segmentLength: number;
  /** TRIGTIME entries, or null when the file has no complete table. */
  readonly triggers: readonly { readonly time: number; readonly offset: number }[] | null;
}

function inspectLeCroyTrc(buffer: ArrayBuffer): { readonly ok: true; readonly info: LeCroyHeaderInfo } | { readonly ok: false; readonly error: string } {
  const bytes = new Uint8Array(buffer);
  const base = findWavedescOffset(bytes);
  if (base < 0 || base + MIN_WAVEDESC_BYTES > buffer.byteLength) {
    return { ok: false, error: "LeCroy .trc WAVEDESC header is missing or truncated." };
  }

  const view = new DataView(buffer);
  // COMM_ORDER @ +34: 0 = Big-Endian (HIFIRST), 1 = Little-Endian (LOFIRST).
  const commOrderLE = view.getUint16(base + 34, true);
  const commOrderBE = view.getUint16(base + 34, false);
  const littleEndian = commOrderLE === 1 ? true : commOrderBE === 0 ? false : true;

  const templateName = readAscii(view, base + 16, 16);
  const commType = view.getInt16(base + 32, littleEndian);
  if (commType !== 0 && commType !== 1) {
    return { ok: false, error: `Unsupported LeCroy sample format (COMM_TYPE=${commType}).` };
  }
  const bytesPerPoint = commType === 0 ? 1 : 2;

  const waveDescriptorLen = view.getInt32(base + 36, littleEndian);
  const userTextLen = view.getInt32(base + 40, littleEndian);
  const trigTimeLen = view.getInt32(base + 48, littleEndian);
  const risTimeLen = view.getInt32(base + 52, littleEndian);
  const resDesc1Len = view.getInt32(base + 44, littleEndian);
  const resArray1Len = view.getInt32(base + 56, littleEndian);
  const waveArray1Len = view.getInt32(base + 60, littleEndian);

  if (
    waveDescriptorLen < MIN_WAVEDESC_BYTES
    || userTextLen < 0
    || trigTimeLen < 0
    || risTimeLen < 0
    || resDesc1Len < 0
    || resArray1Len < 0
    || waveArray1Len <= 0
  ) {
    return { ok: false, error: "Invalid block lengths in LeCroy WAVEDESC header." };
  }

  const trigTimeOffset = base + waveDescriptorLen + userTextLen + resDesc1Len;
  const dataOffset = trigTimeOffset + trigTimeLen + risTimeLen + resArray1Len;
  if (dataOffset < base || dataOffset >= buffer.byteLength) {
    return { ok: false, error: "LeCroy waveform data array exceeds file bounds." };
  }

  const instrumentName = readAscii(view, base + 76, 16);
  const waveArrayCount = view.getInt32(base + 116, littleEndian);
  const firstValid = view.getInt32(base + 124, littleEndian);
  const lastValid = view.getInt32(base + 128, littleEndian);
  const verticalGain = view.getFloat32(base + 156, littleEndian);
  const verticalOffset = view.getFloat32(base + 160, littleEndian);
  const horizInterval = view.getFloat32(base + 176, littleEndian);
  const horizOffset = view.getFloat64(base + 180, littleEndian);
  const vertUnitRaw = readAscii(view, base + 196, 48);
  const horizUnitRaw = readAscii(view, base + 244, 48);
  const waveSource = base + 346 <= buffer.byteLength ? view.getInt16(base + 344, littleEndian) : 0;

  if (!Number.isFinite(verticalGain) || !Number.isFinite(verticalOffset) || !Number.isFinite(horizInterval) || horizInterval === 0 || !Number.isFinite(horizOffset)) {
    return { ok: false, error: "LeCroy scaling parameters are invalid or non-finite." };
  }

  const maxAvailable = Math.floor(waveArray1Len / bytesPerPoint);
  const totalCount = waveArrayCount > 0 ? Math.min(waveArrayCount, maxAvailable) : maxAvailable;
  const startIdx = firstValid >= 0 && firstValid < totalCount ? firstValid : 0;
  const endIdx = lastValid > startIdx && lastValid < totalCount ? lastValid : totalCount - 1;
  const declaredCount = endIdx - startIdx + 1;
  // A cut-off file keeps its whole samples; segment boundaries stay where the header puts them.
  const present = Math.floor((buffer.byteLength - dataOffset) / bytesPerPoint);
  const sampleCount = Math.min(endIdx, present - 1) - startIdx + 1;
  if (sampleCount < 2) {
    return { ok: false, error: "LeCroy .trc file has fewer than two valid sample points." };
  }

  // Sequence mode: DATA_ARRAY_1 holds SUBARRAY_COUNT (@ +144) equal segments, one trigger each. TRIGTIME
  // holds 16 bytes per segment: trigger time from the first trigger, then trigger-to-first-sample offset.
  const declaredSegments = Math.max(view.getInt32(base + 144, littleEndian), Math.floor(trigTimeLen / 16), 1);
  const segments = declaredSegments <= totalCount / 2 ? declaredSegments : 1;
  let triggers: { time: number; offset: number }[] | null = null;
  if (segments > 1 && trigTimeLen >= segments * 16) {
    triggers = [];
    for (let k = 0; k < segments; k++) {
      const time = view.getFloat64(trigTimeOffset + k * 16, littleEndian);
      const offset = view.getFloat64(trigTimeOffset + k * 16 + 8, littleEndian);
      if (!Number.isFinite(time) || !Number.isFinite(offset)) { triggers = null; break; }
      triggers.push({ time, offset });
    }
  }

  return {
    ok: true,
    info: {
      view,
      littleEndian,
      templateName,
      commType,
      dataOffset,
      instrumentName,
      startIdx,
      sampleCount,
      declaredCount,
      verticalGain,
      verticalOffset,
      horizInterval,
      horizOffset,
      vertUnitRaw,
      horizUnitRaw,
      waveSource,
      segments,
      segmentLength: Math.floor(totalCount / segments),
      triggers,
    },
  };
}

/** Header-only probe returning total sample count without allocating sample arrays. */
export function probeLeCroyTrcPoints(buffer: ArrayBuffer): ScopeProbeResult {
  const inspected = inspectLeCroyTrc(buffer);
  if (!inspected.ok) return { ok: false, error: inspected.error };
  return { ok: true, totalPoints: inspected.info.sampleCount };
}

/** Parse a Teledyne LeCroy .trc (WAVEDESC / LECROY_2_3) binary trace file. */
export function parseLeCroyTrc(
  buffer: ArrayBuffer,
  fileName: string,
  options: BinaryParseOptions = {},
): BinaryParseResult {
  const inspected = inspectLeCroyTrc(buffer);
  if (!inspected.ok) return { ok: false, error: inspected.error };
  const info = inspected.info;

  const rawStart = options.slice?.start;
  const rawCount = options.slice?.count;
  const sliceStart = rawStart !== undefined && Number.isFinite(rawStart)
    ? Math.max(0, Math.min(info.sampleCount, Math.floor(rawStart)))
    : 0;
  const sliceCount = rawCount !== undefined && Number.isFinite(rawCount) && rawCount > 0
    ? Math.min(Math.floor(rawCount), info.sampleCount - sliceStart)
    : info.sampleCount - sliceStart;
  if (sliceCount < 2) {
    return { ok: false, error: "Selected sample window has fewer than two samples." };
  }
  const winStart = info.startIdx + sliceStart;
  const declaredSlice = rawCount !== undefined && Number.isFinite(rawCount) && rawCount > 0
    ? Math.min(Math.floor(rawCount), info.declaredCount - sliceStart)
    : info.declaredCount - sliceStart;

  const readSample = (index: number): number => {
    const raw = info.commType === 0
      ? info.view.getInt8(info.dataOffset + index)
      : info.view.getInt16(info.dataOffset + index * 2, info.littleEndian);
    return raw * info.verticalGain - info.verticalOffset;
  };

  const xUnit = normalizeUnit(info.horizUnitRaw, "s") ?? "s";
  const yUnit = normalizeUnit(info.vertUnitRaw, "V");
  const isFrequency = xUnit.toLowerCase() === "hz";
  const domain: TraceDomain = isFrequency ? "frequency" : "time";
  const family = isFrequency ? "spectrum" : "waveform";
  const label = sourceChannelLabel(info.waveSource);
  const fileSerial = incrementFileCounter();
  const prefix = `${fileName.replace(/\.[^.]+$/, "")} `;

  // The part of each segment that lies inside the selected window of the data array.
  const winEnd = winStart + sliceCount;
  const parts: { readonly segment: number; readonly from: number; readonly to: number }[] = [];
  let segmentsInWindow = 0;
  for (let segment = 0; segment < info.segments; segment++) {
    const from = info.segments > 1 ? Math.max(winStart, segment * info.segmentLength) : winStart;
    const to = info.segments > 1 ? Math.min(winEnd, (segment + 1) * info.segmentLength) : winEnd;
    if (to - from < 2) continue;
    segmentsInWindow++;
    if (parts.length < MAX_SEGMENT_TRACES) parts.push({ segment, from, to });
  }

  const traces: RawTrace[] = [];
  const columnIdentities: ColumnIdentity[] = [];
  let decimationNote: string | null = null;
  for (const { segment, from, to } of parts) {
    const segmentStart = info.segments > 1 ? segment * info.segmentLength : 0;
    const offset = info.triggers?.[segment]?.offset ?? info.horizOffset;
    const xAt = options.xAt;
    const reduced = reduceBinarySeries({
      count: to - from,
      xStart: (from - segmentStart) * info.horizInterval + offset,
      dt: info.horizInterval,
      readY: (i) => readSample(from + i),
      reduction: options.reduction,
      // A replaced X axis stays indexed by the sample's place in the whole selected window.
      xAt: xAt ? (i) => xAt(from - winStart + i, declaredSlice) : undefined,
    });
    const normalized = normalizeTraceData(reduced.points);
    if (normalized.length < 2) continue;
    decimationNote = reduced.decimationNote ?? decimationNote;
    const traceLabel = info.segments > 1 ? `${label} seg ${segment + 1}` : label;
    traces.push({
      ...makeTrace(prefix, fileName, traceLabel, fileSerial),
      domain,
      family,
      isUniform: reduced.isUniform,
      ...(reduced.envelopeOf !== undefined ? { envelopeOf: reduced.envelopeOf } : {}),
      dn: `${fileName} ${traceLabel}`,
      units: { x: xUnit, y: yUnit },
      data: normalized,
    });
    columnIdentities.push({ index: columnIdentities.length, header: traceLabel });
  }
  if (traces.length === 0) {
    return { ok: false, error: "LeCroy .trc file has no finite waveform data." };
  }

  const warnings: string[] = [];
  if (info.sampleCount < info.declaredCount) warnings.push(cutOffWarning(info.sampleCount, info.declaredCount));
  if (info.segments > 1) {
    warnings.push(info.triggers
      ? `LeCroy sequence capture: each of the ${info.segments} segments is a separate trace, timed from its own trigger. The gaps between triggers are not drawn.`
      : `LeCroy sequence capture with no usable trigger-time table: the ${info.segments} segments are separate traces, assumed equal in length and all starting at the header's horizontal offset. Their timing may be wrong.`);
    if (segmentsInWindow > parts.length) {
      warnings.push(`Only ${parts.length} of ${segmentsInWindow} segments are shown, starting at segment ${(parts[0]?.segment ?? 0) + 1}. Set the sample window in the import settings to see later ones.`);
    }
  }

  const meta: Record<string, MetadataEntry> = {
    Format: `Teledyne LeCroy Binary (${info.templateName || "WAVEDESC"})`,
    Channel: label,
    Points: String(info.sampleCount),
    Encoding: info.commType === 0 ? "Int8" : "Int16",
    "Byte Order": info.littleEndian ? "Little-Endian" : "Big-Endian",
  };
  if (info.instrumentName) meta["Instrument"] = info.instrumentName;
  if (!isFrequency && info.horizInterval > 0) meta["Sample Rate"] = { value: 1 / info.horizInterval, unit: "Hz" };
  if (decimationNote) meta["Decimation"] = decimationNote;
  if (info.segments > 1) {
    meta["Segments"] = `${info.segments} of ${info.segmentLength} samples`;
    if (info.triggers) {
      meta["Trigger Times"] = parts.map(({ segment }) => `${segment + 1}: ${info.triggers?.[segment]?.time ?? "?"} s`).join(", ");
    }
  }
  if (warnings.length > 0) meta["Import warning"] = warnings.join(" ");

  const datasets = traces.map((trace) => buildSeriesDatasetFromTrace(trace, family));
  const displayTraces = datasets.flatMap((dataset, index) => {
    const series = dataset.series[0];
    const trace = traces[index];
    return series && trace ? [buildScalarDisplayTraceFromSeriesDataset(dataset, series, trace)] : [];
  });

  const summaryText = [
    `Format: ${String(meta["Format"])}`,
    ...(info.instrumentName ? [`Instrument: ${info.instrumentName}`] : []),
    `Channel: ${label} · ${info.sampleCount} pts (${info.commType === 0 ? "Int8" : "Int16"}, ${info.littleEndian ? "LE" : "BE"})`,
    `X: offset=${info.horizOffset} ${xUnit}, interval=${info.horizInterval} ${xUnit}`,
    `Y: gain=${info.verticalGain}, offset=${info.verticalOffset} (${yUnit ?? "unitless"})`,
    ...warnings.map((warning) => `Warning: ${warning}`),
  ].join("\n");

  const parsed: ParsedFile = {
    format: "lecroy-trc",
    meta: meta as FileMetadata,
    traces,
    datasets,
    displayTraces,
    columnIdentities,
    rawText: summaryText,
  };
  return { ok: true, parsed, summaryText };
}
