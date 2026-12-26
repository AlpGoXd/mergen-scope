// ============================================================================
// Mergen Scope — Cadence Spectre PSF Binary (psfbin) Decoder
// ============================================================================
// Pure domain module (no React, no DOM). Big-endian, walks forward links
// (never requires the end table or Clarissa trailer). Strict bounds checks
// against untrusted/hostile input.
// ============================================================================

import {
  classifySweepDomain,
  MAX_DECLARATIONS,
  MAX_NAME_LENGTH,
  MAX_NESTING_DEPTH,
  normalizeSpectreSignalUnit,
  normalizeSpectreSweep,
  PSFXL_UNSUPPORTED_REASON,
  UNSUPPORTED_SWEEP_REASON,
} from "./types.ts";
import type {
  SpectreAnalysisInfo,
  SpectreInspectResult,
  SpectreReadResult,
  SpectreSignalInfo,
  SpectreSignalValues,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Chunk codes & type codes
// ---------------------------------------------------------------------------

const CHUNK_DECL = 0x10;
const CHUNK_GROUP = 0x11;
const CHUNK_STRUCT_END = 0x12;
const CHUNK_PADDING = 0x14;
const CHUNK_FWD_LINK = 0x15;
const CHUNK_BWD_LINK = 0x16;
const CHUNK_PROP_STR = 0x21;
const CHUNK_PROP_INT = 0x22;
const CHUNK_PROP_DBL = 0x23;
const CHUNK_PSFXL_INDEX = 0x24;

const PSFXL_INDEX_PAYLOAD_BYTES = 48; // u64 offset, u64 npoints, 4x f64 bounds

const TYPE_INT8 = 1;
const TYPE_INT32 = 5;
const TYPE_FLOAT32 = 9;
const TYPE_COMPLEX_FLOAT32 = 10;
const TYPE_FLOAT64 = 11;
const TYPE_COMPLEX_FLOAT64 = 12;
const TYPE_STRUCT = 16;

const VALID_HEADER_CODES = new Set([0x0, 0x200, 0x300, 0x400, 0x500]);
const MAX_STRING_BYTES = 65_536;
const MAX_SECTIONS = 16;

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

// ---------------------------------------------------------------------------
// Internal schema types
// ---------------------------------------------------------------------------

interface BinTypeDef {
  readonly id: number;
  readonly name: string;
  readonly code: number;
  readonly isArray: boolean;
  readonly isStruct: boolean;
  readonly byteSize: number; // exact value size in bytes (0 if unknown unsupported type)
  readonly supported: boolean;
  readonly complex: boolean;
  readonly unit: string | null;
  readonly skipReason?: string;
}

interface BinSweepDef {
  readonly id: number;
  readonly name: string;
  readonly typeId: number;
  readonly typeCode: number;
  readonly byteSize: number;
  readonly unit: string | null;
}

interface BinTraceDef {
  readonly id: number;
  readonly flatIndex: number;
  readonly name: string;
  readonly typeId: number;
  readonly typeCode: number;
  readonly byteSize: number;
  readonly complex: boolean;
  readonly supported: boolean;
  readonly unit: string | null;
  readonly skipReason?: string;
}

type BinTopLevelTraceItem =
  | { readonly kind: "trace"; readonly trace: BinTraceDef }
  | {
      readonly kind: "group";
      readonly id: number;
      readonly name: string;
      readonly members: readonly BinTraceDef[];
      readonly totalByteSize: number;
    };

interface BinSectionSpan {
  readonly code: number;
  readonly bodyStart: number;
  readonly contentEnd: number;
  readonly sectionEnd: number;
  /** Unclamped section end from the forward link (fwd - 4), or null if absent/0xffffffff/invalid. */
  readonly rawForwardEnd: number | null;
}

interface ParsedBinSchema {
  readonly headerProps: Record<string, string | number>;
  readonly typesById: Map<number, BinTypeDef>;
  readonly sweeps: readonly BinSweepDef[];
  readonly flatTraces: readonly BinTraceDef[];
  readonly topLevelItems: readonly BinTopLevelTraceItem[];
  readonly hasPsfxlIndex: boolean;
  readonly valuesSection: BinSectionSpan | null;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// Bounded big-endian reader helpers
// ---------------------------------------------------------------------------

interface ReaderCursor {
  pos: number;
  readonly end: number;
  readonly view: DataView;
  readonly bytes: Uint8Array;
}

function readU32(c: ReaderCursor): number | null {
  if (c.pos + 4 > c.end) return null;
  const v = c.view.getUint32(c.pos, false);
  c.pos += 4;
  return v;
}

function readI32(c: ReaderCursor): number | null {
  if (c.pos + 4 > c.end) return null;
  const v = c.view.getInt32(c.pos, false);
  c.pos += 4;
  return v;
}

function readF64(c: ReaderCursor): number | null {
  if (c.pos + 8 > c.end) return null;
  const v = c.view.getFloat64(c.pos, false);
  c.pos += 8;
  return v;
}

function readPsfString(c: ReaderCursor, maxLen: number): { ok: true; value: string } | { ok: false; error: string } {
  const len = readU32(c);
  if (len === null) return { ok: false, error: "Truncated string length in PSF binary file." };
  if (len > MAX_STRING_BYTES) {
    return { ok: false, error: `PSF binary string length (${len}) exceeds safety limit.` };
  }
  const padded = (len + 3) & ~3;
  if (c.pos + padded > c.end) {
    return { ok: false, error: "PSF binary string extends past end of section." };
  }
  const slice = c.bytes.subarray(c.pos, c.pos + len);
  c.pos += padded;
  let nul = slice.indexOf(0);
  if (nul < 0) nul = len;
  const text = utf8Decoder.decode(slice.subarray(0, nul));
  if (text.length > maxLen) {
    return { ok: false, error: `PSF binary identifier exceeds maximum length of ${maxLen}.` };
  }
  return { ok: true, value: text };
}

function readProps(
  c: ReaderCursor,
  declCount: { value: number },
): { ok: true; props: Record<string, string | number> } | { ok: false; error: string } {
  const props: Record<string, string | number> = {};
  while (c.pos + 4 <= c.end) {
    const tag = c.view.getUint32(c.pos, false);
    if (tag !== CHUNK_PROP_STR && tag !== CHUNK_PROP_INT && tag !== CHUNK_PROP_DBL) break;
    c.pos += 4;
    declCount.value += 1;
    if (declCount.value > MAX_DECLARATIONS) {
      return { ok: false, error: `Property count exceeds limit of ${MAX_DECLARATIONS}.` };
    }
    const keyRes = readPsfString(c, MAX_NAME_LENGTH);
    if (!keyRes.ok) return keyRes;

    if (tag === CHUNK_PROP_STR) {
      const valRes = readPsfString(c, MAX_STRING_BYTES);
      if (!valRes.ok) return valRes;
      props[keyRes.value] = valRes.value;
    } else if (tag === CHUNK_PROP_INT) {
      const v = readI32(c);
      if (v === null) return { ok: false, error: "Truncated integer property in PSF binary file." };
      props[keyRes.value] = v;
    } else {
      const v = readF64(c);
      if (v === null) return { ok: false, error: "Truncated double property in PSF binary file." };
      props[keyRes.value] = v;
    }
  }
  return { ok: true, props };
}

function primitiveByteSize(code: number): { size: number; complex: boolean; supported: boolean; reason?: string } {
  switch (code) {
    case TYPE_INT8: return { size: 4, complex: false, supported: true };
    case TYPE_INT32: return { size: 4, complex: false, supported: true };
    case TYPE_FLOAT32: return { size: 4, complex: false, supported: true };
    case TYPE_COMPLEX_FLOAT32: return { size: 8, complex: true, supported: true };
    case TYPE_FLOAT64: return { size: 8, complex: false, supported: true };
    case TYPE_COMPLEX_FLOAT64: return { size: 16, complex: true, supported: true };
    default:
      return { size: 0, complex: false, supported: false, reason: `Unsupported PSF binary type code (${code})` };
  }
}

function readTypeDecl(
  c: ReaderCursor,
  depth: number,
  declCount: { value: number },
  maxTypeBytes: number,
): { ok: true; type: BinTypeDef } | { ok: false; error: string } {
  if (depth > MAX_NESTING_DEPTH) {
    return { ok: false, error: `Type nesting depth exceeds limit of ${MAX_NESTING_DEPTH}.` };
  }
  declCount.value += 1;
  if (declCount.value > MAX_DECLARATIONS) {
    return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
  }

  const tag = readU32(c);
  if (tag !== CHUNK_DECL) {
    return { ok: false, error: `Expected type declaration chunk (0x10), got 0x${(tag ?? 0).toString(16)}.` };
  }
  const id = readU32(c);
  if (id === null) return { ok: false, error: "Truncated type ID." };
  const nameRes = readPsfString(c, MAX_NAME_LENGTH);
  if (!nameRes.ok) return nameRes;

  const ndims = readU32(c);
  if (ndims === null) return { ok: false, error: "Truncated array dimension count." };
  if (ndims > MAX_NESTING_DEPTH) {
    return { ok: false, error: `Array dimension count (${ndims}) exceeds limit of ${MAX_NESTING_DEPTH}.` };
  }
  let elemCount = 1;
  for (let i = 0; i < ndims; i++) {
    const dim = readU32(c);
    if (dim === null) return { ok: false, error: "Truncated array dimension." };
    if (dim === 0 || dim > maxTypeBytes) {
      return { ok: false, error: `Invalid array dimension (${dim}) in PSF binary type "${nameRes.value}".` };
    }
    elemCount *= dim;
    if (!Number.isSafeInteger(elemCount) || elemCount > maxTypeBytes) {
      return { ok: false, error: `Array size overflow in PSF binary type "${nameRes.value}".` };
    }
  }

  const code = readU32(c);
  if (code === null) return { ok: false, error: "Truncated type code." };

  let baseSize = 0;
  let complex = false;
  let supported = false;
  let skipReason: string | undefined;
  const isStruct = code === TYPE_STRUCT;
  const isArray = ndims > 0;

  if (isStruct) {
    while (true) {
      if (c.pos + 4 > c.end) return { ok: false, error: `Unterminated struct type "${nameRes.value}".` };
      const nextWord = c.view.getUint32(c.pos, false);
      if (nextWord === CHUNK_STRUCT_END) {
        c.pos += 4;
        break;
      }
      const memberRes = readTypeDecl(c, depth + 1, declCount, maxTypeBytes);
      if (!memberRes.ok) return memberRes;
      if (memberRes.type.byteSize <= 0) {
        return { ok: false, error: `Struct "${nameRes.value}" contains a member of unknown size.` };
      }
      baseSize += memberRes.type.byteSize;
      if (!Number.isSafeInteger(baseSize) || baseSize > maxTypeBytes) {
        return { ok: false, error: `Struct "${nameRes.value}" size exceeds file size.` };
      }
    }
    supported = false;
    skipReason = "Struct signals are not supported";
  } else {
    const prim = primitiveByteSize(code);
    baseSize = prim.size;
    complex = prim.complex;
    supported = prim.supported;
    skipReason = prim.reason;
  }

  const propRes = readProps(c, declCount);
  if (!propRes.ok) return propRes;

  let totalSize = baseSize;
  if (isArray) {
    totalSize = baseSize * elemCount;
    if (!Number.isSafeInteger(totalSize) || totalSize > maxTypeBytes) {
      return { ok: false, error: `Array type "${nameRes.value}" size (${totalSize} B) exceeds file size.` };
    }
    supported = false;
    skipReason = "Array signals are not supported";
  }

  const rawUnit = typeof propRes.props["units"] === "string" ? propRes.props["units"] : null;
  return {
    ok: true,
    type: {
      id,
      name: nameRes.value,
      code,
      isArray,
      isStruct,
      byteSize: totalSize,
      supported,
      complex: supported && complex,
      unit: normalizeSpectreSignalUnit(rawUnit),
      ...(skipReason ? { skipReason } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Walk sections via forward links (never requires end table)
// ---------------------------------------------------------------------------

function walkSections(
  buffer: ArrayBuffer,
  totalByteLength = buffer.byteLength,
): { ok: true; sections: readonly BinSectionSpan[] } | { ok: false; error: string } {
  const byteLength = buffer.byteLength;
  const fullLength = Math.max(byteLength, totalByteLength);
  if (byteLength < 16) return { ok: false, error: "File is too small to be a PSF binary file." };
  const view = new DataView(buffer);
  const headerCode = view.getUint32(0, false);
  if (!VALID_HEADER_CODES.has(headerCode)) {
    return { ok: false, error: `Unrecognized PSF binary header code (0x${headerCode.toString(16)}).` };
  }

  const sections: BinSectionSpan[] = [];
  let sectionCode = headerCode;
  let pos = 4;
  let prevSectionStart = 0;

  for (let iter = 0; iter < MAX_SECTIONS; iter++) {
    let fwd: number | null = null;
    let bwd: number | null = null;

    while (pos + 8 <= byteLength) {
      const tag = view.getUint32(pos, false);
      if (tag === CHUNK_FWD_LINK) {
        if (fwd !== null) return { ok: false, error: "Duplicate forward link in PSF binary section." };
        fwd = view.getUint32(pos + 4, false);
        pos += 8;
      } else if (tag === CHUNK_BWD_LINK) {
        if (bwd !== null) return { ok: false, error: "Duplicate backward link in PSF binary section." };
        bwd = view.getUint32(pos + 4, false);
        pos += 8;
      } else {
        break;
      }
    }

    const bodyStart = pos;
    const isValues = sectionCode === 4;

    let sectionEnd = byteLength;
    let rawForwardEnd: number | null = null;
    let hasValidNext = false;
    let nextPos = -1;

    if (fwd !== null) {
      // Forward link points just past the next section's 4-byte code word.
      if (fwd === 0xffffffff) {
        // Seen in PSFXL stubs / open value sections with no following end table.
        sectionEnd = byteLength;
      } else if (fwd < 4 || (fwd & 3) !== 0) {
        if (isValues) {
          sectionEnd = byteLength;
        } else {
          return { ok: false, error: `Invalid PSF binary forward link (0x${fwd.toString(16)}).` };
        }
      } else if (fwd <= prevSectionStart || fwd - 4 < bodyStart) {
        return { ok: false, error: "PSF binary forward link does not advance monotonically." };
      } else if (fwd > byteLength) {
        if (isValues) {
          // Either a truncated file or a prefix read of a larger file.
          if (fwd - 4 <= fullLength) {
            rawForwardEnd = fwd - 4;
          }
          sectionEnd = byteLength;
        } else {
          return { ok: false, error: `PSF binary forward link (${fwd}) points past end of file (${byteLength}).` };
        }
      } else {
        sectionEnd = fwd - 4;
        rawForwardEnd = fwd - 4;
        hasValidNext = true;
        nextPos = fwd;
      }
    }

    let contentEnd = sectionEnd;
    if (bwd !== null) {
      if ((bwd & 3) !== 0 || bwd < bodyStart || bwd > sectionEnd) {
        if (!isValues) {
          return { ok: false, error: `Invalid PSF binary backward link (${bwd}) for section ${sectionCode}.` };
        }
      } else {
        contentEnd = bwd;
      }
    }

    sections.push({
      code: sectionCode,
      bodyStart,
      contentEnd,
      sectionEnd,
      rawForwardEnd,
    });

    if (!hasValidNext || nextPos < 4 || nextPos > byteLength) break;
    const nextCode = view.getUint32(nextPos - 4, false);
    if (nextCode === 0x0f) break; // End table reached; stop cleanly.
    prevSectionStart = nextPos - 4;
    sectionCode = nextCode;
    pos = nextPos;
  }

  return { ok: true, sections };
}

function parseBinSchema(
  buffer: ArrayBuffer,
  totalByteLength = buffer.byteLength,
): { ok: true; schema: ParsedBinSchema } | { ok: false; error: string } {
  const walked = walkSections(buffer, totalByteLength);
  if (!walked.ok) return walked;

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const declCount = { value: 0 };
  const warnings: string[] = [];

  let headerProps: Record<string, string | number> = {};
  const typesById = new Map<number, BinTypeDef>();
  const sweeps: BinSweepDef[] = [];
  const flatTraces: BinTraceDef[] = [];
  const topLevelItems: BinTopLevelTraceItem[] = [];
  let hasPsfxlIndex = false;
  let valuesSection: BinSectionSpan | null = null;

  for (let sIdx = 0; sIdx < walked.sections.length; sIdx++) {
    const sec = walked.sections[sIdx];
    if (!sec) continue;
    const cursor: ReaderCursor = { pos: sec.bodyStart, end: sec.contentEnd, view, bytes };

    if (sIdx === 0) {
      const propRes = readProps(cursor, declCount);
      if (!propRes.ok) return propRes;
      headerProps = propRes.props;
      continue;
    }

    if (sec.code === 1) {
      // Types section
      while (cursor.pos < cursor.end) {
        const res = readTypeDecl(cursor, 0, declCount, Math.max(buffer.byteLength, 1024));
        if (!res.ok) return res;
        typesById.set(res.type.id, res.type);
      }
    } else if (sec.code === 2) {
      // Sweeps section
      while (cursor.pos < cursor.end) {
        declCount.value += 1;
        if (declCount.value > MAX_DECLARATIONS) {
          return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
        }
        const tag = readU32(cursor);
        if (tag !== CHUNK_DECL) {
          return { ok: false, error: `Expected sweep declaration (0x10), got 0x${(tag ?? 0).toString(16)}.` };
        }
        const id = readU32(cursor);
        if (id === null) return { ok: false, error: "Truncated sweep ID." };
        const nameRes = readPsfString(cursor, MAX_NAME_LENGTH);
        if (!nameRes.ok) return nameRes;
        const typeId = readU32(cursor);
        if (typeId === null) return { ok: false, error: "Truncated sweep type ID." };
        if (cursor.pos + 4 <= cursor.end && view.getUint32(cursor.pos, false) === CHUNK_PSFXL_INDEX) {
          hasPsfxlIndex = true;
          cursor.pos += 4 + PSFXL_INDEX_PAYLOAD_BYTES;
          if (cursor.pos > cursor.end) return { ok: false, error: "Truncated PSFXL index record in sweep." };
        }
        const propRes = readProps(cursor, declCount);
        if (!propRes.ok) return propRes;
        const t = typesById.get(typeId);
        const propUnit = typeof propRes.props["units"] === "string" ? normalizeSpectreSignalUnit(propRes.props["units"]) : null;
        sweeps.push({
          id,
          name: nameRes.value,
          typeId,
          typeCode: t?.code ?? TYPE_FLOAT64,
          byteSize: t?.byteSize ?? 8,
          unit: propUnit ?? t?.unit ?? null,
        });
      }
    } else if (sec.code === 3) {
      // Traces section
      const readOneTrace = (): { ok: true; trace: BinTraceDef } | { ok: false; error: string } => {
        declCount.value += 1;
        if (declCount.value > MAX_DECLARATIONS) {
          return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
        }
        const tag = readU32(cursor);
        if (tag !== CHUNK_DECL) {
          return { ok: false, error: `Expected trace declaration (0x10), got 0x${(tag ?? 0).toString(16)}.` };
        }
        const id = readU32(cursor);
        if (id === null) return { ok: false, error: "Truncated trace ID." };
        const nameRes = readPsfString(cursor, MAX_NAME_LENGTH);
        if (!nameRes.ok) return nameRes;
        const typeId = readU32(cursor);
        if (typeId === null) return { ok: false, error: "Truncated trace type ID." };
        if (cursor.pos + 4 <= cursor.end && view.getUint32(cursor.pos, false) === CHUNK_PSFXL_INDEX) {
          hasPsfxlIndex = true;
          cursor.pos += 4 + PSFXL_INDEX_PAYLOAD_BYTES;
          if (cursor.pos > cursor.end) return { ok: false, error: "Truncated PSFXL index record in trace." };
        }
        const propRes = readProps(cursor, declCount);
        if (!propRes.ok) return propRes;
        const t = typesById.get(typeId);
        const propUnit = typeof propRes.props["units"] === "string" ? normalizeSpectreSignalUnit(propRes.props["units"]) : null;
        const trace: BinTraceDef = {
          id,
          flatIndex: flatTraces.length,
          name: nameRes.value,
          typeId,
          typeCode: t?.code ?? 0,
          byteSize: t?.byteSize ?? 0,
          complex: t?.complex ?? false,
          supported: t?.supported ?? false,
          unit: propUnit ?? t?.unit ?? null,
          ...(t ? (t.skipReason ? { skipReason: t.skipReason } : {}) : { skipReason: `Unknown type ID (${typeId})` }),
        };
        flatTraces.push(trace);
        return { ok: true, trace };
      };

      while (cursor.pos < cursor.end) {
        if (cursor.pos + 4 > cursor.end) return { ok: false, error: "Truncated trace section." };
        const peekTag = view.getUint32(cursor.pos, false);
        if (peekTag === CHUNK_GROUP) {
          cursor.pos += 4;
          declCount.value += 1;
          if (declCount.value > MAX_DECLARATIONS) {
            return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
          }
          const groupId = readU32(cursor);
          if (groupId === null) return { ok: false, error: "Truncated group ID." };
          const groupName = readPsfString(cursor, MAX_NAME_LENGTH);
          if (!groupName.ok) return groupName;
          const count = readU32(cursor);
          if (count === null) return { ok: false, error: "Truncated group member count." };
          if (count > MAX_DECLARATIONS || count * 16 > cursor.end - cursor.pos) {
            return { ok: false, error: `Invalid group member count (${count}) exceeds section bounds.` };
          }
          const members: BinTraceDef[] = [];
          let totalByteSize = 0;
          for (let i = 0; i < count; i++) {
            const trRes = readOneTrace();
            if (!trRes.ok) return trRes;
            members.push(trRes.trace);
            totalByteSize += trRes.trace.byteSize;
          }
          topLevelItems.push({
            kind: "group",
            id: groupId,
            name: groupName.value,
            members,
            totalByteSize,
          });
        } else if (peekTag === CHUNK_DECL) {
          const trRes = readOneTrace();
          if (!trRes.ok) return trRes;
          topLevelItems.push({ kind: "trace", trace: trRes.trace });
        } else {
          return { ok: false, error: `Unexpected chunk 0x${peekTag.toString(16)} in trace section.` };
        }
      }
    } else if (sec.code === 4) {
      valuesSection = sec;
    }
  }

  return {
    ok: true,
    schema: {
      headerProps,
      typesById,
      sweeps,
      flatTraces,
      topLevelItems,
      hasPsfxlIndex,
      valuesSection,
      warnings,
    },
  };
}

// ---------------------------------------------------------------------------
// Scalar value readers
// ---------------------------------------------------------------------------

function readScalarReal(view: DataView, pos: number, typeCode: number): number {
  switch (typeCode) {
    case TYPE_FLOAT64: return view.getFloat64(pos, false);
    case TYPE_FLOAT32: return view.getFloat32(pos, false);
    case TYPE_INT32: return view.getInt32(pos, false);
    case TYPE_INT8: return view.getInt32(pos, false); // sign-extended in 32-bit slot
    default: return Number.NaN;
  }
}

function readScalarComplex(view: DataView, pos: number, typeCode: number): readonly [number, number] {
  if (typeCode === TYPE_COMPLEX_FLOAT64) {
    return [view.getFloat64(pos, false), view.getFloat64(pos + 8, false)];
  }
  if (typeCode === TYPE_COMPLEX_FLOAT32) {
    return [view.getFloat32(pos, false), view.getFloat32(pos + 4, false)];
  }
  return [Number.NaN, Number.NaN];
}

function estimateRowBytes(sweep: BinSweepDef, topLevelItems: readonly BinTopLevelTraceItem[]): number {
  let rowBytes = 8 + sweep.byteSize;
  for (const item of topLevelItems) {
    if (item.kind === "trace") {
      if (item.trace.byteSize <= 0) return 0;
      rowBytes += 8 + item.trace.byteSize;
    } else {
      if (item.members.some((m) => m.byteSize <= 0)) return 0;
      rowBytes += 8 + item.totalByteSize;
    }
  }
  return rowBytes;
}

// ---------------------------------------------------------------------------
// Public inspect()
// ---------------------------------------------------------------------------

export function inspectPsfBinary(
  buffer: ArrayBuffer,
  fallbackName = "",
  totalByteLength?: number,
): SpectreInspectResult {
  const fullLength = totalByteLength !== undefined ? Math.max(buffer.byteLength, totalByteLength) : buffer.byteLength;
  const isPartialPrefix = totalByteLength !== undefined && buffer.byteLength < totalByteLength;
  const parsed = parseBinSchema(buffer, fullLength);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { schema } = parsed;

  const strProp = (key: string): string | undefined => {
    const v = schema.headerProps[key];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const intProp = (key: string): number | null => {
    const v = schema.headerProps[key];
    return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
  };

  const analysisType = strProp("analysis type") ?? "";
  const analysisName = strProp("analysis name") ?? fallbackName;
  const description = strProp("analysis description") ?? "";
  const simulator = strProp("simulator");
  const version = strProp("version");
  const design = strProp("design");

  const primarySweep = schema.sweeps[0];
  let sweep: SpectreAnalysisInfo["sweep"] = null;
  if (primarySweep) {
    const classified = classifySweepDomain(primarySweep.name, primarySweep.unit, analysisType);
    sweep = {
      name: primarySweep.name,
      unit: classified.unit,
      domain: classified.domain,
    };
  }

  const signals: SpectreSignalInfo[] = schema.flatTraces.map((t) => ({
    name: t.name,
    unit: t.unit,
    complex: t.complex,
    supported: t.supported,
    ...(t.skipReason ? { skipReason: t.skipReason } : {}),
  }));
  const selectableCount = signals.filter((s) => s.supported).length;
  const hasComplexSignals = signals.some((s) => s.supported && s.complex);

  // Detect PSFXL stub via 0x24 index records in trace declarations.
  if (schema.hasPsfxlIndex) {
    const analysis: SpectreAnalysisInfo = {
      format: "psfxl",
      plotIndex: 0,
      analysisType: analysisType || "tran",
      analysisName: analysisName || "Analysis",
      description,
      ...(simulator ? { simulator } : {}),
      ...(version ? { version } : {}),
      ...(design ? { design } : {}),
      sweep,
      pointCount: null,
      signals,
      selectableCount,
      hasComplexSignals,
      openable: false,
      disabledReason: PSFXL_UNSUPPORTED_REASON,
      warnings: schema.warnings,
      headerProps: schema.headerProps,
    };
    return { ok: true, format: "psfxl", analyses: [analysis] };
  }

  const headerPoints = intProp("PSF sweep points");
  const windowSize = intProp("PSF window size") ?? 0;
  let pointCount: number | null = headerPoints;
  if ((pointCount === null || pointCount === 0) && primarySweep && schema.valuesSection && windowSize === 0) {
    const rowBytes = estimateRowBytes(primarySweep, schema.topLevelItems);
    // Never estimate pointCount from a truncated prefix slice: use the real section end
    // when available from the forward link (or full buffer), else leave pointCount null.
    const realSectionEnd = isPartialPrefix
      ? schema.valuesSection.rawForwardEnd
      : schema.valuesSection.sectionEnd;
    if (realSectionEnd !== null && rowBytes > 0 && realSectionEnd > schema.valuesSection.bodyStart) {
      pointCount = Math.floor((realSectionEnd - schema.valuesSection.bodyStart) / rowBytes);
    } else if (isPartialPrefix && pointCount === 0) {
      pointCount = null;
    }
  }

  const realValuesEnd = isPartialPrefix
    ? (schema.valuesSection?.rawForwardEnd ?? fullLength)
    : (schema.valuesSection?.sectionEnd ?? 0);

  let openable = true;
  let disabledReason: string | undefined;
  if (!sweep || sweep.domain === null) {
    openable = false;
    disabledReason = UNSUPPORTED_SWEEP_REASON;
  } else if (selectableCount === 0) {
    openable = false;
    disabledReason = "No supported numeric signals in this analysis.";
  } else if (!schema.valuesSection || realValuesEnd <= schema.valuesSection.bodyStart) {
    openable = false;
    disabledReason = "This file contains no signal values.";
  }

  const analysis: SpectreAnalysisInfo = {
    format: "psfbin",
    plotIndex: 0,
    analysisType: analysisType || (sweep?.domain === "time" ? "tran" : sweep?.domain === "frequency" ? "ac" : "unknown"),
    analysisName: analysisName || analysisType || "Analysis",
    description,
    ...(simulator ? { simulator } : {}),
    ...(version ? { version } : {}),
    ...(design ? { design } : {}),
    sweep,
    pointCount,
    signals,
    selectableCount,
    hasComplexSignals,
    openable,
    ...(disabledReason ? { disabledReason } : {}),
    warnings: schema.warnings,
    headerProps: schema.headerProps,
  };

  return { ok: true, format: "psfbin", analyses: [analysis] };
}

// ---------------------------------------------------------------------------
// Public readSignals()
// ---------------------------------------------------------------------------

interface SelectedTraceTarget {
  readonly outIdx: number;
  readonly trace: BinTraceDef;
}

function readWindowedValues(
  view: DataView,
  valStart: number,
  valEnd: number,
  windowSize: number,
  expectedPoints: number,
  sweep: BinSweepDef,
  flatTraces: readonly BinTraceDef[],
  selected: readonly SelectedTraceTarget[],
  baseWarnings: readonly string[],
): SpectreReadResult {
  if (windowSize < 16 || (windowSize & 3) !== 0 || windowSize > view.byteLength) {
    return { ok: false, error: `Invalid PSF window size (${windowSize}).` };
  }
  if (sweep.byteSize <= 0) {
    return { ok: false, error: "Unsupported sweep data type in windowed PSF binary file." };
  }

  // First pass: walk window headers only (jumping by full window stride) to find complete windows.
  interface WindowDesc {
    readonly start: number;
    readonly count: number;
    readonly cap: number;
    readonly totalBytes: number;
  }
  const windows: WindowDesc[] = [];
  let pos = valStart;
  let totalPoints = 0;
  let truncated = false;
  const warnings = [...baseWarnings];

  const computeBlockSize = (cap: number, elemSize: number): number => {
    const needed = cap * elemSize;
    if (needed <= windowSize) return windowSize;
    return Math.ceil(needed / windowSize) * windowSize;
  };

  while (pos + 8 <= valEnd) {
    const tag = view.getUint32(pos, false);
    if (tag === CHUNK_PADDING) {
      const padLen = view.getUint32(pos + 4, false);
      if (padLen > valEnd - (pos + 8)) {
        truncated = true;
        warnings.push("File ended inside window padding; kept complete points read so far.");
        break;
      }
      pos += 8 + padLen;
      continue;
    }
    if (tag !== CHUNK_DECL) {
      // Unused buffer tail or end table marker (e.g. 0x0f).
      break;
    }

    const k = view.getUint32(pos + 4, false);
    const n = k & 0xffff;
    const rawCap = k >>> 16;
    const maxCapFromWindow = Math.floor((windowSize - 8) / sweep.byteSize);
    const cap = rawCap > 0 ? rawCap : maxCapFromWindow;

    if (n === 0 || n > cap || 8 + n * sweep.byteSize > windowSize) {
      if (windows.length === 0) {
        return { ok: false, error: `Invalid windowed record point count (${n}) in PSF binary file.` };
      }
      truncated = true;
      warnings.push("Stopped at an invalid window header; kept complete points read so far.");
      break;
    }

    let windowBytes = windowSize; // sweep block
    for (const tr of flatTraces) {
      if (tr.byteSize <= 0) {
        return { ok: false, error: `Trace "${tr.name}" has an unsupported data type with unknown size.` };
      }
      windowBytes += computeBlockSize(cap, tr.byteSize);
    }

    if (pos + windowBytes > valEnd) {
      truncated = true;
      warnings.push("File appears truncated mid-window; kept all complete points decoded before the cut.");
      // The points of the last window that every selected signal still has.
      let complete = Math.min(n, Math.floor((valEnd - (pos + 8)) / sweep.byteSize));
      let rel = windowSize;
      const wanted = new Set(selected.map((s) => s.trace.flatIndex));
      for (const tr of flatTraces) {
        const block = computeBlockSize(cap, tr.byteSize);
        if (wanted.has(tr.flatIndex)) {
          const lead = cap * tr.byteSize <= block ? block - cap * tr.byteSize : 8;
          complete = Math.min(complete, Math.floor((valEnd - (pos + rel + lead)) / tr.byteSize));
        }
        rel += block;
      }
      if (complete > 0) {
        windows.push({ start: pos, count: complete, cap, totalBytes: windowBytes });
        totalPoints += complete;
      }
      break;
    }

    windows.push({ start: pos, count: n, cap, totalBytes: windowBytes });
    totalPoints += n;
    pos += windowBytes;
  }

  if (expectedPoints > 0 && totalPoints < expectedPoints && !truncated) {
    truncated = true;
    warnings.push(`Expected ${expectedPoints.toLocaleString("en-US")} sweep points, but decoded ${totalPoints.toLocaleString("en-US")} complete points.`);
  }

  if (totalPoints === 0) {
    return { ok: false, error: "No complete points could be decoded from this windowed PSF binary file." };
  }

  // Precompute output arrays sized to the exact decoded point count.
  const x = new Float64Array(totalPoints);
  const outReal: (Float64Array | null)[] = selected.map((s) => (s.trace.complex ? null : new Float64Array(totalPoints)));
  const outRe: (Float64Array | null)[] = selected.map((s) => (s.trace.complex ? new Float64Array(totalPoints) : null));
  const outIm: (Float64Array | null)[] = selected.map((s) => (s.trace.complex ? new Float64Array(totalPoints) : null));

  // Fast path: when all traces have uniform block size = windowSize (the common case for transients),
  // compute each selected trace's relative offset once.
  const uniformCap = windows[0]?.cap ?? 0;
  const allSameCap = windows.every((w) => w.cap === uniformCap);
  const traceBlockOffsets = new Float64Array(flatTraces.length);
  const traceLeadPads = new Float64Array(flatTraces.length);

  const computeTraceOffsets = (cap: number): void => {
    let rel = windowSize;
    for (let i = 0; i < flatTraces.length; i++) {
      const tr = flatTraces[i];
      if (!tr) continue;
      const bSize = computeBlockSize(cap, tr.byteSize);
      traceBlockOffsets[i] = rel;
      // The cap slots are right-aligned inside the block; the window's n active values occupy slots 0..n-1.
      const pad = cap * tr.byteSize <= bSize ? bSize - cap * tr.byteSize : 8;
      traceLeadPads[i] = pad;
      rel += bSize;
    }
  };
  if (allSameCap) computeTraceOffsets(uniformCap);

  // Second pass: read ONLY sweep and the requested signals.
  let outCursor = 0;
  for (const w of windows) {
    if (!allSameCap) computeTraceOffsets(w.cap);

    // Read sweep X values (start at w.start + 8).
    let sx = w.start + 8;
    if (sweep.typeCode === TYPE_FLOAT64) {
      for (let j = 0; j < w.count; j++) {
        x[outCursor + j] = view.getFloat64(sx, false);
        sx += 8;
      }
    } else {
      for (let j = 0; j < w.count; j++) {
        x[outCursor + j] = readScalarReal(view, sx, sweep.typeCode);
        sx += sweep.byteSize;
      }
    }

    // Read only selected trace blocks.
    for (let s = 0; s < selected.length; s++) {
      const target = selected[s];
      if (!target) continue;
      const tr = target.trace;
      let p = w.start + (traceBlockOffsets[tr.flatIndex] ?? 0) + (traceLeadPads[tr.flatIndex] ?? 0);
      if (tr.complex) {
        const reArr = outRe[s];
        const imArr = outIm[s];
        if (!reArr || !imArr) continue;
        if (tr.typeCode === TYPE_COMPLEX_FLOAT64) {
          for (let j = 0; j < w.count; j++) {
            reArr[outCursor + j] = view.getFloat64(p, false);
            imArr[outCursor + j] = view.getFloat64(p + 8, false);
            p += 16;
          }
        } else {
          for (let j = 0; j < w.count; j++) {
            const [re, im] = readScalarComplex(view, p, tr.typeCode);
            reArr[outCursor + j] = re;
            imArr[outCursor + j] = im;
            p += tr.byteSize;
          }
        }
      } else {
        const valArr = outReal[s];
        if (!valArr) continue;
        if (tr.typeCode === TYPE_FLOAT64) {
          for (let j = 0; j < w.count; j++) {
            valArr[outCursor + j] = view.getFloat64(p, false);
            p += 8;
          }
        } else {
          for (let j = 0; j < w.count; j++) {
            valArr[outCursor + j] = readScalarReal(view, p, tr.typeCode);
            p += tr.byteSize;
          }
        }
      }
    }

    outCursor += w.count;
  }

  const rawSignals: SpectreSignalValues[] = selected.map((s, idx) => {
    if (s.trace.complex) {
      return {
        name: s.trace.name,
        unit: s.trace.unit,
        complex: true,
        re: outRe[idx] ?? new Float64Array(totalPoints),
        im: outIm[idx] ?? new Float64Array(totalPoints),
      };
    }
    return {
      name: s.trace.name,
      unit: s.trace.unit,
      complex: false,
      values: outReal[idx] ?? new Float64Array(totalPoints),
    };
  });

  const normalized = normalizeSpectreSweep(x, rawSignals);
  return {
    ok: true,
    x: normalized.x,
    signals: normalized.signals,
    droppedDuplicateX: normalized.droppedDuplicateX,
    droppedNonFiniteX: normalized.droppedNonFiniteX,
    truncated,
    warnings,
  };
}

function readRowRecordValues(
  view: DataView,
  valStart: number,
  valEnd: number,
  expectedPoints: number,
  sweep: BinSweepDef,
  topLevelItems: readonly BinTopLevelTraceItem[],
  selected: readonly SelectedTraceTarget[],
  baseWarnings: readonly string[],
): SpectreReadResult {
  if (sweep.byteSize <= 0) {
    return { ok: false, error: "Unsupported sweep data type in PSF binary file." };
  }

  // Build lookup tables for ungrouped traces and groups.
  const traceItemById = new Map<number, { readonly trace: BinTraceDef; readonly selectedIdx: number }>();
  const selectedByTraceId = new Map<number, number>();
  for (let i = 0; i < selected.length; i++) {
    const s = selected[i];
    if (s) selectedByTraceId.set(s.trace.id, i);
  }

  interface GroupLookup {
    readonly totalByteSize: number;
    readonly selectedMembers: readonly { readonly selectedIdx: number; readonly byteOffset: number; readonly trace: BinTraceDef }[];
  }
  const groupItemById = new Map<number, GroupLookup>();

  for (const item of topLevelItems) {
    if (item.kind === "trace") {
      traceItemById.set(item.trace.id, {
        trace: item.trace,
        selectedIdx: selectedByTraceId.get(item.trace.id) ?? -1,
      });
    } else {
      let off = 0;
      const selectedMembers: { selectedIdx: number; byteOffset: number; trace: BinTraceDef }[] = [];
      for (const m of item.members) {
        const sIdx = selectedByTraceId.get(m.id);
        if (sIdx !== undefined) {
          selectedMembers.push({ selectedIdx: sIdx, byteOffset: off, trace: m });
        }
        off += m.byteSize;
      }
      groupItemById.set(item.id, { totalByteSize: item.totalByteSize, selectedMembers });
    }
  }

  const xArr: number[] = [];
  const realCols: (number[] | null)[] = selected.map((s) => (s.trace.complex ? null : []));
  const reCols: (number[] | null)[] = selected.map((s) => (s.trace.complex ? [] : null));
  const imCols: (number[] | null)[] = selected.map((s) => (s.trace.complex ? [] : null));

  const rowReal = new Float64Array(selected.length);
  const rowRe = new Float64Array(selected.length);
  const rowIm = new Float64Array(selected.length);
  const rowAssigned = new Uint8Array(selected.length);

  let pos = valStart;
  let truncated = false;
  const warnings = [...baseWarnings];
  let inRow = false;
  let currentX = Number.NaN;

  const commitRow = (): void => {
    if (!inRow) return;
    for (let i = 0; i < selected.length; i++) {
      if (rowAssigned[i] === 0) {
        truncated = true;
        return;
      }
    }
    xArr.push(currentX);
    for (let i = 0; i < selected.length; i++) {
      const sel = selected[i];
      if (!sel) continue;
      if (sel.trace.complex) {
        reCols[i]?.push(rowRe[i] ?? Number.NaN);
        imCols[i]?.push(rowIm[i] ?? Number.NaN);
      } else {
        realCols[i]?.push(rowReal[i] ?? Number.NaN);
      }
    }
  };

  while (pos + 4 <= valEnd) {
    const tag = view.getUint32(pos, false);
    if (tag === 0x0f) {
      commitRow();
      inRow = false;
      break;
    }
    if (tag === CHUNK_PADDING) {
      if (pos + 8 > valEnd) { truncated = true; break; }
      const padLen = view.getUint32(pos + 4, false);
      if (padLen > valEnd - (pos + 8)) { truncated = true; break; }
      pos += 8 + padLen;
      continue;
    }
    if (tag === CHUNK_DECL) {
      if (pos + 8 > valEnd) { truncated = true; break; }
      const id = view.getUint32(pos + 4, false);
      if (id === sweep.id) {
        if (inRow) commitRow();
        if (pos + 8 + sweep.byteSize > valEnd) {
          truncated = true;
          inRow = false;
          warnings.push("File ended mid-sweep record; kept complete points decoded before the cut.");
          break;
        }
        currentX = readScalarReal(view, pos + 8, sweep.typeCode);
        rowAssigned.fill(0);
        inRow = true;
        pos += 8 + sweep.byteSize;
        continue;
      }
      const entry = traceItemById.get(id);
      if (!entry || entry.trace.byteSize <= 0) {
        if (xArr.length === 0) {
          return { ok: false, error: `Unknown or unsupported trace record ID (${id}) in PSF binary values.` };
        }
        truncated = true;
        warnings.push("Encountered unexpected record in values section; kept complete points decoded so far.");
        break;
      }
      if (pos + 8 + entry.trace.byteSize > valEnd) {
        truncated = true;
        inRow = false;
        warnings.push("File appears truncated mid-record; kept complete points decoded before the cut.");
        break;
      }
      if (inRow && entry.selectedIdx >= 0) {
        const sIdx = entry.selectedIdx;
        if (entry.trace.complex) {
          const [re, im] = readScalarComplex(view, pos + 8, entry.trace.typeCode);
          rowRe[sIdx] = re;
          rowIm[sIdx] = im;
        } else {
          rowReal[sIdx] = readScalarReal(view, pos + 8, entry.trace.typeCode);
        }
        rowAssigned[sIdx] = 1;
      }
      pos += 8 + entry.trace.byteSize;
    } else if (tag === CHUNK_GROUP) {
      if (pos + 8 > valEnd) { truncated = true; break; }
      const groupId = view.getUint32(pos + 4, false);
      const group = groupItemById.get(groupId);
      if (!group || group.totalByteSize < 0) {
        if (xArr.length === 0) {
          return { ok: false, error: `Unknown group record ID (${groupId}) in PSF binary values.` };
        }
        truncated = true;
        warnings.push("Encountered unexpected group record; kept complete points decoded so far.");
        break;
      }
      if (pos + 8 + group.totalByteSize > valEnd) {
        truncated = true;
        inRow = false;
        warnings.push("File appears truncated mid-group record; kept complete points decoded before the cut.");
        break;
      }
      if (inRow) {
        const base = pos + 8;
        for (const m of group.selectedMembers) {
          if (m.trace.complex) {
            const [re, im] = readScalarComplex(view, base + m.byteOffset, m.trace.typeCode);
            rowRe[m.selectedIdx] = re;
            rowIm[m.selectedIdx] = im;
          } else {
            rowReal[m.selectedIdx] = readScalarReal(view, base + m.byteOffset, m.trace.typeCode);
          }
          rowAssigned[m.selectedIdx] = 1;
        }
      }
      pos += 8 + group.totalByteSize;
    } else {
      truncated = true;
      warnings.push("Stopped at trailing or incomplete data; kept complete points decoded so far.");
      break;
    }
  }

  if (inRow) commitRow();

  if (expectedPoints > 0 && xArr.length < expectedPoints && !truncated) {
    truncated = true;
    warnings.push(`Expected ${expectedPoints.toLocaleString("en-US")} sweep points, but decoded ${xArr.length.toLocaleString("en-US")} complete points.`);
  }

  if (xArr.length === 0) {
    return { ok: false, error: "No complete points could be decoded from this PSF binary file." };
  }

  const rawSignals: SpectreSignalValues[] = selected.map((s, idx) => {
    if (s.trace.complex) {
      return {
        name: s.trace.name,
        unit: s.trace.unit,
        complex: true,
        re: Float64Array.from(reCols[idx] ?? []),
        im: Float64Array.from(imCols[idx] ?? []),
      };
    }
    return {
      name: s.trace.name,
      unit: s.trace.unit,
      complex: false,
      values: Float64Array.from(realCols[idx] ?? []),
    };
  });

  const normalized = normalizeSpectreSweep(Float64Array.from(xArr), rawSignals);
  return {
    ok: true,
    x: normalized.x,
    signals: normalized.signals,
    droppedDuplicateX: normalized.droppedDuplicateX,
    droppedNonFiniteX: normalized.droppedNonFiniteX,
    truncated,
    warnings,
  };
}

export function readPsfBinarySignals(
  buffer: ArrayBuffer,
  _info: SpectreAnalysisInfo,
  names: readonly string[],
): SpectreReadResult {
  const parsed = parseBinSchema(buffer);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { schema } = parsed;

  if (schema.hasPsfxlIndex) {
    return { ok: false, error: PSFXL_UNSUPPORTED_REASON };
  }
  const sweep = schema.sweeps[0];
  if (!sweep) return { ok: false, error: "This PSF binary file has no sweep variable." };
  if (!schema.valuesSection) return { ok: false, error: "This PSF binary file has no values section." };

  const traceByName = new Map<string, BinTraceDef>();
  for (const tr of schema.flatTraces) {
    if (!traceByName.has(tr.name)) traceByName.set(tr.name, tr);
  }

  const selected: SelectedTraceTarget[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const tr = traceByName.get(name);
    if (!tr) return { ok: false, error: `Signal "${name}" was not found in this file.` };
    if (!tr.supported) return { ok: false, error: `Signal "${name}" cannot be opened: ${tr.skipReason ?? "unsupported type"}.` };
    selected.push({ outIdx: selected.length, trace: tr });
  }
  if (selected.length === 0) return { ok: false, error: "Select at least one signal to open." };

  const view = new DataView(buffer);
  const windowSizeRaw = schema.headerProps["PSF window size"];
  const windowSize = typeof windowSizeRaw === "number" && Number.isInteger(windowSizeRaw) ? windowSizeRaw : 0;
  const expectedRaw = schema.headerProps["PSF sweep points"];
  const expectedPoints = typeof expectedRaw === "number" && Number.isInteger(expectedRaw) && expectedRaw > 0 ? expectedRaw : 0;

  if (windowSize > 0) {
    return readWindowedValues(
      view,
      schema.valuesSection.bodyStart,
      schema.valuesSection.sectionEnd,
      windowSize,
      expectedPoints,
      sweep,
      schema.flatTraces,
      selected,
      schema.warnings,
    );
  }

  return readRowRecordValues(
    view,
    schema.valuesSection.bodyStart,
    schema.valuesSection.sectionEnd,
    expectedPoints,
    sweep,
    schema.topLevelItems,
    selected,
    schema.warnings,
  );
}
