// ============================================================================
// Mergen Scope — Cadence Spectre PSF ASCII Decoder
// ============================================================================
// Pure domain module (no React, no DOM). Single-pass scanner with strict
// bounds checks (no backtracking regexes on whole text).
// ============================================================================

import {
  classifySweepDomain,
  MAX_DECLARATIONS,
  MAX_NAME_LENGTH,
  MAX_NESTING_DEPTH,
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

// ---------------------------------------------------------------------------
// Single-pass tokenizer
// ---------------------------------------------------------------------------

type TokenKind = "string" | "word" | "lparen" | "rparen" | "eof";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly start: number;
}

const MAX_STRING_VALUE_LENGTH = 65_536;

class PsfAsciiScanner {
  private readonly text: string;
  private readonly len: number;
  private pos: number;
  private peeked: Token | null = null;
  public error: string | null = null;

  constructor(text: string, startPos = 0) {
    this.text = text;
    this.len = text.length;
    this.pos = startPos;
  }

  public getPosition(): number {
    return this.peeked ? this.peeked.start : this.pos;
  }

  public peek(): Token {
    if (this.peeked === null) {
      this.peeked = this.readNext();
    }
    return this.peeked;
  }

  public next(): Token {
    if (this.peeked !== null) {
      const tok = this.peeked;
      this.peeked = null;
      return tok;
    }
    return this.readNext();
  }

  private skipWhitespace(): void {
    while (this.pos < this.len) {
      const ch = this.text.charCodeAt(this.pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0x0c) {
        this.pos += 1;
      } else {
        break;
      }
    }
  }

  private readNext(): Token {
    this.skipWhitespace();
    if (this.pos >= this.len) {
      return { kind: "eof", value: "", start: this.pos };
    }
    const start = this.pos;
    const ch = this.text.charCodeAt(this.pos);

    if (ch === 0x28) {
      this.pos += 1;
      return { kind: "lparen", value: "(", start };
    }
    if (ch === 0x29) {
      this.pos += 1;
      return { kind: "rparen", value: ")", start };
    }
    if (ch === 0x22) {
      // Quoted string: inside quotes a backslash is literal (e.g. M1\&2) EXCEPT \".
      this.pos += 1;
      let out = "";
      let chunkStart = this.pos;
      while (this.pos < this.len) {
        const c = this.text.charCodeAt(this.pos);
        if (c === 0x5c && this.pos + 1 < this.len && this.text.charCodeAt(this.pos + 1) === 0x22) {
          out += this.text.slice(chunkStart, this.pos) + '"';
          this.pos += 2;
          chunkStart = this.pos;
          if (out.length > MAX_STRING_VALUE_LENGTH) {
            this.error = `PSF ASCII string exceeds maximum length (${MAX_STRING_VALUE_LENGTH}).`;
            return { kind: "eof", value: "", start };
          }
          continue;
        }
        if (c === 0x22) {
          out += this.text.slice(chunkStart, this.pos);
          this.pos += 1;
          if (out.length > MAX_STRING_VALUE_LENGTH) {
            this.error = `PSF ASCII string exceeds maximum length (${MAX_STRING_VALUE_LENGTH}).`;
            return { kind: "eof", value: "", start };
          }
          return { kind: "string", value: out, start };
        }
        this.pos += 1;
      }
      this.error = "Unterminated quoted string in PSF ASCII file.";
      return { kind: "eof", value: "", start };
    }

    // Bare word (keyword or number); terminates on whitespace, (, ), or ".
    while (this.pos < this.len) {
      const c = this.text.charCodeAt(this.pos);
      if (
        c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c
        || c === 0x28 || c === 0x29 || c === 0x22
      ) {
        break;
      }
      this.pos += 1;
    }
    return { kind: "word", value: this.text.slice(start, this.pos), start };
  }
}

// ---------------------------------------------------------------------------
// Internal parsed schema types
// ---------------------------------------------------------------------------

interface AsciiTypeDef {
  readonly name: string;
  readonly kind: "real" | "complex" | "struct" | "array" | "string" | "unsupported";
  readonly unit: string | null;
  readonly reason?: string;
}

interface AsciiTraceDef {
  readonly name: string;
  readonly typeName: string;
  readonly unit: string | null;
  readonly complex: boolean;
  readonly supported: boolean;
  readonly skipReason?: string;
}

interface AsciiGroupDef {
  readonly name: string;
  readonly members: readonly AsciiTraceDef[];
}

interface ParsedAsciiHeaderSchema {
  readonly headerProps: Record<string, string | number>;
  readonly types: Map<string, AsciiTypeDef>;
  readonly sweeps: readonly { readonly name: string; readonly unit: string | null }[];
  readonly traces: readonly AsciiTraceDef[];
  readonly traceByName: Map<string, AsciiTraceDef>;
  readonly groupByName: Map<string, AsciiGroupDef>;
  readonly hasValueSection: boolean;
  readonly valueStartPos: number;
  readonly warnings: readonly string[];
}

const SECTION_KEYWORDS = new Set(["HEADER", "TYPE", "SWEEP", "TRACE", "VALUE", "END"]);

function isSectionKeyword(tok: Token): boolean {
  return tok.kind === "word" && SECTION_KEYWORDS.has(tok.value);
}

function validateName(name: string, label: string): string | null {
  if (name.length > MAX_NAME_LENGTH) {
    return `${label} exceeds maximum length of ${MAX_NAME_LENGTH} characters.`;
  }
  return null;
}

function skipBalancedParens(scanner: PsfAsciiScanner, depth: number): string | null {
  if (depth > MAX_NESTING_DEPTH) {
    return `Nesting depth exceeds limit of ${MAX_NESTING_DEPTH}.`;
  }
  const open = scanner.next();
  if (open.kind !== "lparen") return "Expected '(' in PSF ASCII.";
  while (true) {
    const tok = scanner.peek();
    if (scanner.error) return scanner.error;
    if (tok.kind === "eof") return "Unexpected end of file inside parentheses.";
    if (tok.kind === "rparen") {
      scanner.next();
      return null;
    }
    if (tok.kind === "lparen") {
      const err = skipBalancedParens(scanner, depth + 1);
      if (err) return err;
    } else {
      scanner.next();
    }
  }
}

function parseProps(scanner: PsfAsciiScanner, depth: number): { props: Record<string, string | number>; error?: string } {
  const props: Record<string, string | number> = {};
  const tok = scanner.peek();
  if (tok.kind !== "word" || tok.value !== "PROP") {
    return { props };
  }
  if (depth > MAX_NESTING_DEPTH) {
    return { props, error: `Nesting depth exceeds limit of ${MAX_NESTING_DEPTH}.` };
  }
  scanner.next(); // consume PROP
  const lp = scanner.next();
  if (lp.kind !== "lparen") {
    return { props, error: "Expected '(' after PROP." };
  }
  let count = 0;
  while (true) {
    const t = scanner.peek();
    if (scanner.error) return { props, error: scanner.error };
    if (t.kind === "eof") return { props, error: "Unexpected end of file in PROP(...)." };
    if (t.kind === "rparen") {
      scanner.next();
      return { props };
    }
    count += 1;
    if (count > MAX_DECLARATIONS) {
      return { props, error: `Property count exceeds limit of ${MAX_DECLARATIONS}.` };
    }
    const keyTok = scanner.next();
    if (keyTok.kind !== "string") {
      return { props, error: "Expected quoted property name in PROP(...)." };
    }
    const nameErr = validateName(keyTok.value, "Property name");
    if (nameErr) return { props, error: nameErr };

    const valTok = scanner.peek();
    if (valTok.kind === "string") {
      scanner.next();
      props[keyTok.value] = valTok.value;
    } else if (valTok.kind === "word") {
      scanner.next();
      const num = Number(valTok.value);
      props[keyTok.value] = Number.isNaN(num) ? valTok.value : num;
    } else if (valTok.kind === "lparen") {
      const err = skipBalancedParens(scanner, depth + 1);
      if (err) return { props, error: err };
    } else {
      return { props, error: "Unexpected token in PROP(...) value." };
    }
  }
}

function parseTypeSpec(
  scanner: PsfAsciiScanner,
  depth: number,
  declCount: { value: number },
): { kind: AsciiTypeDef["kind"]; reason?: string; error?: string } {
  if (depth > MAX_NESTING_DEPTH) {
    return { kind: "unsupported", error: `Type nesting depth exceeds limit of ${MAX_NESTING_DEPTH}.` };
  }
  const first = scanner.next();
  if (scanner.error) return { kind: "unsupported", error: scanner.error };
  if (first.kind === "eof") return { kind: "unsupported", error: "Unexpected end of file in TYPE declaration." };

  if (first.kind === "word") {
    switch (first.value) {
      case "FLOAT": {
        const sub = scanner.peek();
        if (sub.kind === "word" && (sub.value === "DOUBLE" || sub.value === "SINGLE")) scanner.next();
        return { kind: "real" };
      }
      case "COMPLEX": {
        const sub = scanner.peek();
        if (sub.kind === "word" && (sub.value === "DOUBLE" || sub.value === "SINGLE")) scanner.next();
        return { kind: "complex" };
      }
      case "INT": {
        const sub = scanner.peek();
        if (sub.kind === "word" && (sub.value === "BYTE" || sub.value === "LONG" || sub.value === "SHORT")) scanner.next();
        return { kind: "real" };
      }
      case "STRING": {
        const sub = scanner.peek();
        if (sub.kind === "word") scanner.next(); // "*" or byte length
        return { kind: "string", reason: "String signals are not supported" };
      }
      case "ARRAY": {
        const lp = scanner.peek();
        if (lp.kind !== "lparen") return { kind: "array", error: "Expected '(' after ARRAY." };
        const skipErr = skipBalancedParens(scanner, depth + 1);
        if (skipErr) return { kind: "array", error: skipErr };
        const elem = parseTypeSpec(scanner, depth + 1, declCount);
        if (elem.error) return { kind: "array", error: elem.error };
        return { kind: "array", reason: "Array signals are not supported" };
      }
      case "STRUCT": {
        const lp = scanner.next();
        if (lp.kind !== "lparen") return { kind: "struct", error: "Expected '(' after STRUCT." };
        while (true) {
          const tok = scanner.peek();
          if (scanner.error) return { kind: "struct", error: scanner.error };
          if (tok.kind === "eof") return { kind: "struct", error: "Unexpected end of file in STRUCT(...)." };
          if (tok.kind === "rparen") {
            scanner.next();
            return { kind: "struct", reason: "Struct signals are not supported" };
          }
          declCount.value += 1;
          if (declCount.value > MAX_DECLARATIONS) {
            return { kind: "struct", error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
          }
          const memberName = scanner.next();
          if (memberName.kind !== "string") {
            return { kind: "struct", error: "Expected quoted member name inside STRUCT(...)." };
          }
          const nameErr = validateName(memberName.value, "Struct member name");
          if (nameErr) return { kind: "struct", error: nameErr };
          const memberType = parseTypeSpec(scanner, depth + 1, declCount);
          if (memberType.error) return { kind: "struct", error: memberType.error };
          const memberProps = parseProps(scanner, depth + 1);
          if (memberProps.error) return { kind: "struct", error: memberProps.error };
        }
      }
      default:
        return { kind: "unsupported", reason: `Unsupported PSF type "${first.value}"` };
    }
  }
  return { kind: "unsupported", reason: "Unsupported PSF type specification" };
}

function parseAsciiHeaderSchema(text: string): { ok: true; schema: ParsedAsciiHeaderSchema } | { ok: false; error: string } {
  const scanner = new PsfAsciiScanner(text);
  const headerProps: Record<string, string | number> = {};
  const types = new Map<string, AsciiTypeDef>();
  const sweeps: { name: string; unit: string | null }[] = [];
  const traces: AsciiTraceDef[] = [];
  const traceByName = new Map<string, AsciiTraceDef>();
  const groupByName = new Map<string, AsciiGroupDef>();
  const warnings: string[] = [];
  const declCount = { value: 0 };

  let hasValueSection = false;
  let valueStartPos = text.length;
  let sawHeader = false;

  const firstTok = scanner.peek();
  if (firstTok.kind !== "word" || firstTok.value !== "HEADER") {
    return { ok: false, error: "Not a PSF ASCII file (missing HEADER section)." };
  }

  while (true) {
    const secTok = scanner.peek();
    if (scanner.error) return { ok: false, error: scanner.error };
    if (secTok.kind === "eof") break;
    if (secTok.kind !== "word") {
      return { ok: false, error: `Unexpected token "${secTok.value}" while expecting a PSF section header.` };
    }

    const section = scanner.next().value;
    if (section === "HEADER") {
      sawHeader = true;
      while (true) {
        const t = scanner.peek();
        if (scanner.error) return { ok: false, error: scanner.error };
        if (t.kind === "eof" || isSectionKeyword(t)) break;
        declCount.value += 1;
        if (declCount.value > MAX_DECLARATIONS) {
          return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
        }
        const keyTok = scanner.next();
        if (keyTok.kind !== "string") {
          return { ok: false, error: "Expected quoted property name in HEADER." };
        }
        const nameErr = validateName(keyTok.value, "Header property name");
        if (nameErr) return { ok: false, error: nameErr };
        const valTok = scanner.peek();
        if (valTok.kind === "string") {
          scanner.next();
          headerProps[keyTok.value] = valTok.value;
        } else if (valTok.kind === "word") {
          scanner.next();
          const num = Number(valTok.value);
          headerProps[keyTok.value] = Number.isNaN(num) ? valTok.value : num;
        } else if (valTok.kind === "lparen") {
          const skipErr = skipBalancedParens(scanner, 1);
          if (skipErr) return { ok: false, error: skipErr };
        } else {
          return { ok: false, error: `Expected value for HEADER property "${keyTok.value}".` };
        }
      }
    } else if (section === "TYPE") {
      while (true) {
        const t = scanner.peek();
        if (scanner.error) return { ok: false, error: scanner.error };
        if (t.kind === "eof" || isSectionKeyword(t)) break;
        declCount.value += 1;
        if (declCount.value > MAX_DECLARATIONS) {
          return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
        }
        const nameTok = scanner.next();
        if (nameTok.kind !== "string") {
          return { ok: false, error: "Expected quoted type name in TYPE section." };
        }
        const nameErr = validateName(nameTok.value, "Type name");
        if (nameErr) return { ok: false, error: nameErr };
        const spec = parseTypeSpec(scanner, 1, declCount);
        if (spec.error) return { ok: false, error: spec.error };
        const propRes = parseProps(scanner, 1);
        if (propRes.error) return { ok: false, error: propRes.error };
        const rawUnit = typeof propRes.props["units"] === "string" ? propRes.props["units"] : null;
        types.set(nameTok.value, {
          name: nameTok.value,
          kind: spec.kind,
          unit: normalizeSpectreSignalUnit(rawUnit),
          reason: spec.reason,
        });
      }
    } else if (section === "SWEEP") {
      while (true) {
        const t = scanner.peek();
        if (scanner.error) return { ok: false, error: scanner.error };
        if (t.kind === "eof" || isSectionKeyword(t)) break;
        declCount.value += 1;
        if (declCount.value > MAX_DECLARATIONS) {
          return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
        }
        const nameTok = scanner.next();
        const typeTok = scanner.next();
        if (nameTok.kind !== "string" || typeTok.kind !== "string") {
          return { ok: false, error: "Expected quoted sweep name and type name in SWEEP section." };
        }
        const nameErr = validateName(nameTok.value, "Sweep name");
        if (nameErr) return { ok: false, error: nameErr };
        const propRes = parseProps(scanner, 1);
        if (propRes.error) return { ok: false, error: propRes.error };
        const typeDef = types.get(typeTok.value);
        const propUnit = typeof propRes.props["units"] === "string" ? normalizeSpectreSignalUnit(propRes.props["units"]) : null;
        sweeps.push({ name: nameTok.value, unit: propUnit ?? typeDef?.unit ?? null });
      }
    } else if (section === "TRACE") {
      const readOneTrace = (): { trace?: AsciiTraceDef; error?: string } => {
        declCount.value += 1;
        if (declCount.value > MAX_DECLARATIONS) {
          return { error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
        }
        const nameTok = scanner.next();
        const typeTok = scanner.next();
        if (nameTok.kind !== "string" || typeTok.kind !== "string") {
          return { error: "Expected quoted trace name and type name in TRACE section." };
        }
        const nameErr = validateName(nameTok.value, "Signal name");
        if (nameErr) return { error: nameErr };
        const propRes = parseProps(scanner, 1);
        if (propRes.error) return { error: propRes.error };
        const typeDef = types.get(typeTok.value);
        const propUnit = typeof propRes.props["units"] === "string" ? normalizeSpectreSignalUnit(propRes.props["units"]) : null;
        const unit = propUnit ?? typeDef?.unit ?? null;
        const supported = typeDef ? (typeDef.kind === "real" || typeDef.kind === "complex") : false;
        const skipReason = typeDef
          ? typeDef.reason
          : `Unknown signal type "${typeTok.value}"`;
        const trace: AsciiTraceDef = {
          name: nameTok.value,
          typeName: typeTok.value,
          unit,
          complex: typeDef?.kind === "complex",
          supported,
          ...(skipReason ? { skipReason } : {}),
        };
        traces.push(trace);
        if (!traceByName.has(trace.name)) traceByName.set(trace.name, trace);
        return { trace };
      };

      while (true) {
        const t = scanner.peek();
        if (scanner.error) return { ok: false, error: scanner.error };
        if (t.kind === "eof" || isSectionKeyword(t)) break;

        // Peek ahead: could be `"groupName" GROUP <n> ...` or `"traceName" "typeName" [PROP(...)]`.
        const nameTok = scanner.next();
        if (nameTok.kind !== "string") {
          return { ok: false, error: "Expected quoted trace or group name in TRACE section." };
        }
        const nameErr = validateName(nameTok.value, "Signal name");
        if (nameErr) return { ok: false, error: nameErr };

        const second = scanner.peek();
        if (second.kind === "word" && second.value === "GROUP") {
          scanner.next(); // consume GROUP
          const countTok = scanner.next();
          const count = countTok.kind === "word" && /^\d+$/.test(countTok.value) ? Number(countTok.value) : -1;
          if (!Number.isSafeInteger(count) || count < 0 || count > MAX_DECLARATIONS) {
            return { ok: false, error: `Invalid GROUP member count in TRACE section.` };
          }
          const members: AsciiTraceDef[] = [];
          for (let i = 0; i < count; i++) {
            const res = readOneTrace();
            if (res.error) return { ok: false, error: res.error };
            if (res.trace) members.push(res.trace);
          }
          const groupProps = parseProps(scanner, 1);
          if (groupProps.error) return { ok: false, error: groupProps.error };
          groupByName.set(nameTok.value, { name: nameTok.value, members });
        } else if (second.kind === "string") {
          declCount.value += 1;
          if (declCount.value > MAX_DECLARATIONS) {
            return { ok: false, error: `Declaration count exceeds limit of ${MAX_DECLARATIONS}.` };
          }
          const typeTok = scanner.next();
          const propRes = parseProps(scanner, 1);
          if (propRes.error) return { ok: false, error: propRes.error };
          const typeDef = types.get(typeTok.value);
          const propUnit = typeof propRes.props["units"] === "string" ? normalizeSpectreSignalUnit(propRes.props["units"]) : null;
          const unit = propUnit ?? typeDef?.unit ?? null;
          const supported = typeDef ? (typeDef.kind === "real" || typeDef.kind === "complex") : false;
          const skipReason = typeDef ? typeDef.reason : `Unknown signal type "${typeTok.value}"`;
          const trace: AsciiTraceDef = {
            name: nameTok.value,
            typeName: typeTok.value,
            unit,
            complex: typeDef?.kind === "complex",
            supported,
            ...(skipReason ? { skipReason } : {}),
          };
          traces.push(trace);
          if (!traceByName.has(trace.name)) traceByName.set(trace.name, trace);
        } else {
          return { ok: false, error: `Unexpected token "${second.value}" in TRACE section.` };
        }
      }
    } else if (section === "VALUE") {
      // Stop right here during header inspection so signal values are never decoded in inspect().
      hasValueSection = true;
      valueStartPos = scanner.getPosition();
      break;
    } else if (section === "END") {
      break;
    } else {
      return { ok: false, error: `Unknown PSF ASCII section "${section}".` };
    }
  }

  if (!sawHeader) {
    return { ok: false, error: "Not a PSF ASCII file (missing HEADER section)." };
  }

  return {
    ok: true,
    schema: {
      headerProps,
      types,
      sweeps,
      traces,
      traceByName,
      groupByName,
      hasValueSection,
      valueStartPos,
      warnings,
    },
  };
}

// ---------------------------------------------------------------------------
// Public inspect()
// ---------------------------------------------------------------------------

export function inspectPsfAscii(buffer: ArrayBuffer, fallbackName = ""): SpectreInspectResult {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  const parsed = parseAsciiHeaderSchema(text);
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

  const signals: SpectreSignalInfo[] = schema.traces.map((t) => ({
    name: t.name,
    unit: t.unit,
    complex: t.complex,
    supported: t.supported,
    ...(t.skipReason ? { skipReason: t.skipReason } : {}),
  }));
  const selectableCount = signals.filter((s) => s.supported).length;
  const hasComplexSignals = signals.some((s) => s.supported && s.complex);

  let openable = true;
  let disabledReason: string | undefined;
  if (!sweep || sweep.domain === null) {
    openable = false;
    disabledReason = UNSUPPORTED_SWEEP_REASON;
  } else if (selectableCount === 0) {
    openable = false;
    disabledReason = "No supported numeric signals in this analysis.";
  } else if (!schema.hasValueSection) {
    openable = false;
    disabledReason = "This file contains no signal values.";
  }

  const pointCount = intProp("PSF sweep points");

  const analysis: SpectreAnalysisInfo = {
    format: "psfascii",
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

  return { ok: true, format: "psfascii", analyses: [analysis] };
}

// ---------------------------------------------------------------------------
// Public readSignals()
// ---------------------------------------------------------------------------

function skipAsciiValue(scanner: PsfAsciiScanner, depth: number): string | null {
  const tok = scanner.peek();
  if (scanner.error) return scanner.error;
  if (tok.kind === "eof") return "Unexpected end of file in VALUE section.";
  if (tok.kind === "lparen") {
    return skipBalancedParens(scanner, depth);
  }
  scanner.next();
  return null;
}

function readRealNumber(scanner: PsfAsciiScanner): { value: number; ok: boolean; error?: string } {
  const tok = scanner.next();
  if (scanner.error) return { value: Number.NaN, ok: false, error: scanner.error };
  if (tok.kind !== "word") return { value: Number.NaN, ok: false, error: `Expected number, got "${tok.value}".` };
  const val = Number(tok.value);
  if (Number.isNaN(val) && !/^[+-]?nan$/i.test(tok.value)) {
    return { value: Number.NaN, ok: false, error: `Invalid numeric value "${tok.value}".` };
  }
  return { value: val, ok: true };
}

function readComplexNumber(scanner: PsfAsciiScanner): { re: number; im: number; ok: boolean; error?: string } {
  const lp = scanner.next();
  if (scanner.error) return { re: Number.NaN, im: Number.NaN, ok: false, error: scanner.error };
  if (lp.kind !== "lparen") return { re: Number.NaN, im: Number.NaN, ok: false, error: "Expected '(' for complex value." };
  const reRes = readRealNumber(scanner);
  if (!reRes.ok) return { re: Number.NaN, im: Number.NaN, ok: false, error: reRes.error };
  const imRes = readRealNumber(scanner);
  if (!imRes.ok) return { re: Number.NaN, im: Number.NaN, ok: false, error: imRes.error };
  const rp = scanner.next();
  if (scanner.error) return { re: Number.NaN, im: Number.NaN, ok: false, error: scanner.error };
  if (rp.kind !== "rparen") return { re: Number.NaN, im: Number.NaN, ok: false, error: "Expected ')' after complex value." };
  return { re: reRes.value, im: imRes.value, ok: true };
}

export function readPsfAsciiSignals(
  buffer: ArrayBuffer,
  _info: SpectreAnalysisInfo,
  names: readonly string[],
): SpectreReadResult {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  const parsed = parseAsciiHeaderSchema(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { schema } = parsed;

  const sweep = schema.sweeps[0];
  if (!sweep) return { ok: false, error: "This PSF ASCII file has no sweep variable." };
  if (!schema.hasValueSection) return { ok: false, error: "This PSF ASCII file has no VALUE section." };

  const requestedTraces: AsciiTraceDef[] = [];
  const reqIndexByName = new Map<string, number>();
  for (const name of names) {
    if (reqIndexByName.has(name)) continue;
    const tr = schema.traceByName.get(name);
    if (!tr) return { ok: false, error: `Signal "${name}" was not found in this file.` };
    if (!tr.supported) return { ok: false, error: `Signal "${name}" cannot be opened: ${tr.skipReason ?? "unsupported type"}.` };
    reqIndexByName.set(name, requestedTraces.length);
    requestedTraces.push(tr);
  }
  if (requestedTraces.length === 0) {
    return { ok: false, error: "Select at least one signal to open." };
  }

  const xArr: number[] = [];
  const realCols: (number[] | null)[] = requestedTraces.map((t) => (t.complex ? null : []));
  const reCols: (number[] | null)[] = requestedTraces.map((t) => (t.complex ? [] : null));
  const imCols: (number[] | null)[] = requestedTraces.map((t) => (t.complex ? [] : null));

  const scanner = new PsfAsciiScanner(text, schema.valueStartPos);
  const sweepName = sweep.name;
  let truncated = false;
  const warnings: string[] = [...schema.warnings];

  // Current row staging buffer (committed only when complete).
  const rowReal = new Float64Array(requestedTraces.length);
  const rowRe = new Float64Array(requestedTraces.length);
  const rowIm = new Float64Array(requestedTraces.length);
  let rowAssigned = new Uint8Array(requestedTraces.length);
  let inRow = false;
  let currentX = Number.NaN;

  const commitRow = (): void => {
    if (!inRow) return;
    // Commit only if every requested signal received a value in this sweep point.
    for (let i = 0; i < requestedTraces.length; i++) {
      if (rowAssigned[i] === 0) {
        truncated = true;
        return;
      }
    }
    xArr.push(currentX);
    for (let i = 0; i < requestedTraces.length; i++) {
      const t = requestedTraces[i];
      if (!t) continue;
      if (t.complex) {
        reCols[i]?.push(rowRe[i] ?? Number.NaN);
        imCols[i]?.push(rowIm[i] ?? Number.NaN);
      } else {
        realCols[i]?.push(rowReal[i] ?? Number.NaN);
      }
    }
  };

  while (true) {
    const tok = scanner.peek();
    if (scanner.error) {
      truncated = true;
      warnings.push(`Stopped reading early: ${scanner.error}`);
      commitRow();
      break;
    }
    if (tok.kind === "eof") {
      // No END: the file stops early. Without a final newline its last number may be half written.
      truncated = true;
      warnings.push("The file ends without its END marker.");
      if (/[\s)]$/.test(text)) commitRow();
      break;
    }
    if (tok.kind === "word" && tok.value === "END") {
      commitRow();
      break;
    }
    if (tok.kind !== "string") {
      truncated = true;
      warnings.push(`Unexpected token "${tok.value}" in VALUE section; kept complete points read so far.`);
      break;
    }

    const nameTok = scanner.next();
    if (nameTok.value === sweepName) {
      if (inRow) commitRow();
      const numRes = readRealNumber(scanner);
      if (!numRes.ok) {
        truncated = true;
        warnings.push("File ended mid-sweep point; kept complete points read so far.");
        break;
      }
      currentX = numRes.value;
      rowAssigned = new Uint8Array(requestedTraces.length);
      inRow = true;
      // Optional PROP(...) on sweep value
      const propRes = parseProps(scanner, 1);
      if (propRes.error) {
        truncated = true;
        warnings.push(`Stopped reading early: ${propRes.error}`);
        break;
      }
      continue;
    }

    if (!inRow) {
      // Skip stray value before first sweep point
      const skipErr = skipAsciiValue(scanner, 1);
      if (skipErr) {
        truncated = true;
        warnings.push(`Stopped reading early: ${skipErr}`);
        break;
      }
      const propRes = parseProps(scanner, 1);
      if (propRes.error) {
        truncated = true;
        warnings.push(`Stopped reading early: ${propRes.error}`);
        break;
      }
      continue;
    }

    // Check if this is a group value `"groupName" ( val1 val2 ... )`.
    const group = schema.groupByName.get(nameTok.value);
    if (group && scanner.peek().kind === "lparen") {
      scanner.next(); // consume '('
      let groupOk = true;
      for (const member of group.members) {
        const reqIdx = reqIndexByName.get(member.name);
        if (reqIdx !== undefined) {
          if (member.complex) {
            const c = readComplexNumber(scanner);
            if (!c.ok) { groupOk = false; break; }
            rowRe[reqIdx] = c.re;
            rowIm[reqIdx] = c.im;
            rowAssigned[reqIdx] = 1;
          } else {
            const r = readRealNumber(scanner);
            if (!r.ok) { groupOk = false; break; }
            rowReal[reqIdx] = r.value;
            rowAssigned[reqIdx] = 1;
          }
        } else {
          const skipErr = skipAsciiValue(scanner, 2);
          if (skipErr) { groupOk = false; break; }
        }
      }
      if (!groupOk) {
        truncated = true;
        warnings.push("File ended mid-group record; kept complete points read so far.");
        break;
      }
      const closeTok = scanner.next();
      if (closeTok.kind !== "rparen") {
        truncated = true;
        warnings.push("Incomplete group record; kept complete points read so far.");
        break;
      }
      const propRes = parseProps(scanner, 1);
      if (propRes.error) {
        truncated = true;
        warnings.push(`Stopped reading early: ${propRes.error}`);
        break;
      }
      continue;
    }

    const reqIdx = reqIndexByName.get(nameTok.value);
    const reqTrace = reqIdx !== undefined ? requestedTraces[reqIdx] : undefined;
    if (reqIdx !== undefined && reqTrace) {
      if (reqTrace.complex) {
        const c = readComplexNumber(scanner);
        if (!c.ok) {
          truncated = true;
          warnings.push("File ended mid-point; kept complete points read so far.");
          break;
        }
        rowRe[reqIdx] = c.re;
        rowIm[reqIdx] = c.im;
        rowAssigned[reqIdx] = 1;
      } else {
        const r = readRealNumber(scanner);
        if (!r.ok) {
          truncated = true;
          warnings.push("File ended mid-point; kept complete points read so far.");
          break;
        }
        rowReal[reqIdx] = r.value;
        rowAssigned[reqIdx] = 1;
      }
    } else {
      const skipErr = skipAsciiValue(scanner, 1);
      if (skipErr) {
        truncated = true;
        warnings.push("File ended mid-point; kept complete points read so far.");
        break;
      }
    }
    const propRes = parseProps(scanner, 1);
    if (propRes.error) {
      truncated = true;
      warnings.push(`Stopped reading early: ${propRes.error}`);
      break;
    }
  }

  if (xArr.length === 0) {
    return { ok: false, error: "No complete sweep points could be decoded from this PSF ASCII file." };
  }

  const rawSignals: SpectreSignalValues[] = requestedTraces.map((tr, i) => {
    if (tr.complex) {
      return {
        name: tr.name,
        unit: tr.unit,
        complex: true,
        re: Float64Array.from(reCols[i] ?? []),
        im: Float64Array.from(imCols[i] ?? []),
      };
    }
    return {
      name: tr.name,
      unit: tr.unit,
      complex: false,
      values: Float64Array.from(realCols[i] ?? []),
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

// ---------------------------------------------------------------------------
// PSF ASCII logFile parser (Spectre results directory manifest)
// ---------------------------------------------------------------------------

export interface LogFileAnalysisEntry {
  readonly id: string;
  readonly analysisType: string;
  readonly dataFile: string;
  readonly format: string;
  readonly parent: string;
  readonly sweepVariables: readonly string[];
  readonly description: string;
  readonly props: Readonly<Record<string, string | number>>;
}

export interface ParsedLogFile {
  readonly headerProps: Readonly<Record<string, string | number>>;
  readonly entries: readonly LogFileAnalysisEntry[];
}

export function parsePsfAsciiLogFile(text: string): { ok: true; log: ParsedLogFile } | { ok: false; error: string } {
  const parsed = parseAsciiHeaderSchema(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { schema } = parsed;
  if (!schema.hasValueSection) {
    return { ok: true, log: { headerProps: schema.headerProps, entries: [] } };
  }

  const scanner = new PsfAsciiScanner(text, schema.valueStartPos);
  const entries: LogFileAnalysisEntry[] = [];

  while (true) {
    const tok = scanner.peek();
    if (scanner.error) return { ok: false, error: scanner.error };
    if (tok.kind === "eof") break;
    if (tok.kind === "word" && tok.value === "END") break;

    if (entries.length >= MAX_DECLARATIONS) {
      return { ok: false, error: `logFile entries exceed limit of ${MAX_DECLARATIONS}.` };
    }

    const idTok = scanner.next();
    if (idTok.kind !== "string") {
      return { ok: false, error: `Unexpected token "${idTok.value}" in logFile VALUE section.` };
    }
    const nameErr = validateName(idTok.value, "logFile analysis name");
    if (nameErr) return { ok: false, error: nameErr };

    const typeTok = scanner.next();
    if (typeTok.kind !== "string") {
      return { ok: false, error: `Expected type name for logFile entry "${idTok.value}".` };
    }

    if (typeTok.value !== "analysisInst") {
      const skipErr = skipAsciiValue(scanner, 1);
      if (skipErr) return { ok: false, error: skipErr };
      const p = parseProps(scanner, 1);
      if (p.error) return { ok: false, error: p.error };
      continue;
    }

    // Read analysisInst struct: ( analysisType dataFile format parent ( sweepVar... ) description )
    const lp = scanner.next();
    if (lp.kind !== "lparen") return { ok: false, error: `Expected '(' for analysisInst "${idTok.value}".` };
    const analysisTypeTok = scanner.next();
    const dataFileTok = scanner.next();
    const formatTok = scanner.next();
    const parentTok = scanner.next();
    if (
      analysisTypeTok.kind !== "string"
      || dataFileTok.kind !== "string"
      || formatTok.kind !== "string"
      || parentTok.kind !== "string"
    ) {
      return { ok: false, error: `Malformed analysisInst fields for "${idTok.value}".` };
    }

    const swLp = scanner.next();
    if (swLp.kind !== "lparen") return { ok: false, error: `Expected '(' for sweepVariable array in "${idTok.value}".` };
    const sweepVariables: string[] = [];
    while (true) {
      const sv = scanner.peek();
      if (scanner.error) return { ok: false, error: scanner.error };
      if (sv.kind === "eof") return { ok: false, error: "Unexpected EOF in sweepVariable array." };
      if (sv.kind === "rparen") {
        scanner.next();
        break;
      }
      const item = scanner.next();
      if (item.kind === "string" || item.kind === "word") {
        sweepVariables.push(item.value);
      } else {
        return { ok: false, error: `Unexpected token in sweepVariable array for "${idTok.value}".` };
      }
    }

    const descTok = scanner.next();
    if (descTok.kind !== "string") {
      return { ok: false, error: `Expected description string for "${idTok.value}".` };
    }
    const rp = scanner.next();
    if (rp.kind !== "rparen") {
      return { ok: false, error: `Expected ')' at end of analysisInst "${idTok.value}".` };
    }

    const propRes = parseProps(scanner, 1);
    if (propRes.error) return { ok: false, error: propRes.error };

    entries.push({
      id: idTok.value,
      analysisType: analysisTypeTok.value,
      dataFile: dataFileTok.value,
      format: formatTok.value,
      parent: parentTok.value,
      sweepVariables,
      description: descTok.value,
      props: propRes.props,
    });
  }

  return { ok: true, log: { headerProps: schema.headerProps, entries } };
}
