// ============================================================================
// Mergen Scope — Formatting Functions
// ============================================================================
// Ported from: app-modules/ui-helpers.js (185 lines)
// Pure domain functions only — no React, no DOM.
// ============================================================================

// ---------------------------------------------------------------------------
// Canonical scalar formatting and parsing live with the unit rules. Keep this
// re-export as a convenient public surface for formatting callers.
import { angleAxisUnit, isLogUnit, isUnitlessAxisUnit, normalizeUnitName } from "./units";
import type { Trace } from '../types/trace';
export { formatEng, parseEngInput, parseFrequencyToken } from "./units";
export type {
  ParseEngInputFailureReason,
  ParseEngInputOptions,
  ParseEngInputResult,
} from "./units";

/** An integer with a narrow no-break space between thousands. */
export function formatCount(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isSecondUnit(unit: string | null | undefined): boolean {
  const key = String(unit ?? "").trim().toLowerCase();
  return key === "s" || key === "sec" || key === "secs" || key === "second" || key === "seconds";
}

function isSiemensUnit(unit: string | null | undefined): boolean {
  const raw = String(unit ?? "").trim();
  const key = raw.toLowerCase();
  return raw === "S" || key === "siemens";
}

function isOhmUnit(unit: string | null | undefined): boolean {
  const key = String(unit ?? "").trim().toLowerCase();
  return key === "ohm" || key === "ohms" || key === "omega";
}

function trimFixedNumber(text: string): string {
  let s = String(text ?? "");
  if (s.indexOf(".") === -1) return s;
  s = s.replace(/(\.[0-9]*?)0+$/, "$1");
  s = s.replace(/\.$/, "");
  return s;
}

// ---------------------------------------------------------------------------
// Engineering prefix table
// ---------------------------------------------------------------------------

interface PrefixEntry {
  readonly factor: number;
  readonly prefix: string;
}

const PREFIX_TABLE: readonly PrefixEntry[] = [
  { factor: 1e12, prefix: "T" },
  { factor: 1e9, prefix: "G" },
  { factor: 1e6, prefix: "M" },
  { factor: 1e3, prefix: "k" },
  { factor: 1, prefix: "" },
  { factor: 1e-3, prefix: "m" },
  { factor: 1e-6, prefix: "u" },
  { factor: 1e-9, prefix: "n" },
  { factor: 1e-12, prefix: "p" },
  { factor: 1e-15, prefix: "f" },
  { factor: 1e-18, prefix: "a" },
];

function choosePrefixEntry(referenceValue: number): PrefixEntry {
  const absVal = Math.abs(referenceValue);
  let choice = PREFIX_TABLE[PREFIX_TABLE.length - 1]!;
  for (const entry of PREFIX_TABLE) {
    if (absVal >= entry.factor) {
      choice = entry;
      break;
    }
  }
  return choice;
}

function clampDecimals(value: number): number {
  return Math.max(1, Math.min(9, value));
}

export function getAdaptiveDecimalsForSpan(
  visibleSpan: number,
  scaleFactor = 1,
): number {
  const scaledSpan = Math.abs(visibleSpan) / Math.max(Math.abs(scaleFactor), 1e-30);
  if (!Number.isFinite(scaledSpan) || scaledSpan <= 0) {
    return 3;
  }
  return clampDecimals(-Math.floor(Math.log10(scaledSpan)) + 3);
}

/** Significant digits of a single value: enough for 1 kHz at 2.4 GHz and beyond, short of float noise. */
const VALUE_DIGITS = 10;

/** One value on a scale, with its own digits. The visible span never decides how many are shown. */
function formatValueText(value: number): string {
  return String(Number(value.toPrecision(VALUE_DIGITS)));
}

export function formatAdaptiveEngineeringValue(
  value: number,
  baseUnit: string,
  visibleSpan: number,
): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "--";

  const span = Number.isFinite(visibleSpan) ? Math.abs(visibleSpan) : 0;
  // Float noise around the origin of the view is zero.
  const exact = Math.abs(n) <= span * 1e-12 ? 0 : Number(n.toPrecision(VALUE_DIGITS));
  const choice = choosePrefixEntry(exact !== 0 ? exact : span || 1);
  return `${formatValueText(exact / choice.factor)} ${choice.prefix}${baseUnit}`;
}

function formatFixedEngineeringValue(
  value: number,
  factor: number,
  digits: number,
  suffix: string,
): string {
  const scaled = value / factor;
  const rawText = trimFixedNumber(scaled.toFixed(digits));
  const text = rawText === "-0" ? "0" : rawText;
  return `${text}${suffix}`;
}

export function formatPerDivision(step: number, unit?: string | null): string {
  if (!Number.isFinite(step)) return "—";
  const db = String(unit ?? "").trim().toLowerCase().startsWith("db");
  const choice = db || step === 0 ? { factor: 1, prefix: "" } : choosePrefixEntry(step);
  const text = trimFixedNumber((step / choice.factor).toFixed(9));
  return `${text === "-0" ? "0" : text}${choice.prefix}/div`;
}

function hasAdjacentDuplicateLabels(labels: readonly string[]): boolean {
  for (let index = 1; index < labels.length; index += 1) {
    if (labels[index] === labels[index - 1]) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Frequency formatting
// ---------------------------------------------------------------------------

/** Format a frequency value in Hz with automatic SI prefix. */
export function fmtF(hz: number): string {
  if (typeof hz !== "number" || !Number.isFinite(hz)) return "--";
  const a = Math.abs(hz);
  if (a >= 1e9) return `${(hz / 1e9).toFixed(6)} GHz`;
  if (a >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (a >= 1e3) return `${(hz / 1e3).toFixed(3)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

// ---------------------------------------------------------------------------
// Engineering value formatting
// ---------------------------------------------------------------------------

/** Format a value using engineering notation (SI prefixes). */
export function formatEngineeringValue(
  value: number,
  baseUnit: string,
  digits: number,
): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "--";
  if (n === 0) return `0 ${baseUnit}`;

  const choice = choosePrefixEntry(n);

  const scaled = n / choice.factor;
  let txt = trimFixedNumber(scaled.toFixed(digits));
  // Never print a nonzero value as zero (below the smallest prefix, or digits = 0).
  if (Number(txt) === 0) txt = String(Number(scaled.toPrecision(3)));
  return `${txt} ${choice.prefix}${baseUnit}`;
}

// ---------------------------------------------------------------------------
// Scalar with unit formatting
// ---------------------------------------------------------------------------

/** Options for formatScalarWithUnit. */
export interface FormatScalarOptions {
  readonly digits?: number;
  readonly valueOnly?: boolean;
  readonly disableEngineering?: boolean;
  readonly preferredUnit?: string;
}

const PREFIXED_UNIT = /^(V|A|W|F|H|V\/√Hz|A\/√Hz|W\/Hz)$/;

/** Fixed decimals after an SI prefix chosen from the value itself. */
function formatPrefixed(value: number, unit: string, digits: number): string {
  let choice = choosePrefixEntry(value);
  // A value that rounds up to 1000 moves to the next prefix.
  if (Math.abs(Number((value / choice.factor).toFixed(digits))) >= 1000) choice = choosePrefixEntry(choice.factor * 1000);
  const scaled = value / choice.factor;
  // Below the smallest prefix the fixed decimals would print zero.
  const text = Math.abs(scaled) < 1e-3 ? scaled.toPrecision(3) : scaled.toFixed(digits);
  return `${text} ${choice.prefix}${unit}`;
}

/** Format a scalar value with its unit, auto-selecting SI prefixes for time/impedance. */
export function formatScalarWithUnit(
  value: number,
  unit: string | null | undefined,
  opts?: FormatScalarOptions,
): string {
  const options = opts ?? {};
  const n = Number(value);
  const unitText = String(unit ?? "").trim();
  const digits = Number.isFinite(Number(options.digits))
    ? Math.max(0, Math.floor(Number(options.digits)))
    : 3;

  if (!Number.isFinite(n)) return "--";

  // Siemens / Ohm → engineering notation
  if (!options.disableEngineering && (isSiemensUnit(unitText) || isOhmUnit(unitText))) {
    const base = isSiemensUnit(unitText) ? "S" : "Ohm";
    const eng = formatEngineeringValue(n, base, digits);
    if (options.valueOnly) return eng.split(" ")[0] ?? eng;
    return eng;
  }

  // Seconds → auto-scaled time units
  if (isSecondUnit(unitText) && !options.disableEngineering && !options.preferredUnit && n !== 0 && Math.abs(n) < 1e-12) {
    const eng = formatPrefixed(n, "s", digits);
    return options.valueOnly ? (n * 1e12).toPrecision(3) : eng;
  }
  if (isSecondUnit(unitText) && !options.disableEngineering) {
    const absVal = Math.abs(n);
    const preferred = String(options.preferredUnit ?? "").trim().toLowerCase();
    let factor = 1;
    let displayUnit = "s";
    let displayDigits = 6;

    if (["ms", "us", "ns", "ps", "s"].includes(preferred)) {
      displayUnit = preferred;
      factor = displayUnit === "ms" ? 1e3
        : displayUnit === "us" ? 1e6
        : displayUnit === "ns" ? 1e9
        : displayUnit === "ps" ? 1e12
        : 1;
      displayDigits = displayUnit === "s" ? 6 : 3;
    } else {
      if (absVal >= 1e-3 && absVal < 1) { factor = 1e3; displayUnit = "ms"; displayDigits = 3; }
      else if (absVal >= 1e-6 && absVal < 1e-3) { factor = 1e6; displayUnit = "us"; displayDigits = 3; }
      else if (absVal >= 1e-9 && absVal < 1e-6) { factor = 1e9; displayUnit = "ns"; displayDigits = 3; }
      else if (absVal > 0 && absVal < 1e-9) { factor = 1e12; displayUnit = "ps"; displayDigits = 3; }
    }

    let scaled = (n * factor).toFixed(displayDigits);
    if (n !== 0 && Number(scaled) === 0) scaled = (n * factor).toPrecision(3);
    return options.valueOnly ? scaled : `${scaled} ${displayUnit}`;
  }

  // Linear SI units take a prefix, so 0.4 mV never reads "0.000 V".
  if (!options.disableEngineering && !options.valueOnly && n !== 0 && PREFIXED_UNIT.test(unitText)) {
    return formatPrefixed(n, unitText, digits);
  }

  // Default numeric formatting. Values too small for the fixed decimals keep significant digits,
  // except on log, percent and degree scales, where the decimals are the resolution.
  const tiny = n !== 0 && Math.abs(n) < 10 ** (1 - digits) && !/^(db|%|°|deg)/i.test(unitText);
  const base = tiny ? n.toPrecision(Math.max(1, digits)) : n.toFixed(digits);
  if (options.valueOnly) return base;
  return unitText ? `${base} ${unitText}` : base;
}

const FREQUENCY_UNIT_SCALE: Readonly<Record<string, number>> = {
  hz: 1,
  khz: 1e3,
  mhz: 1e6,
  ghz: 1e9,
  thz: 1e12,
};

const TIME_UNIT_SCALE: Readonly<Record<string, number>> = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  ms: 1e-3,
  us: 1e-6,
  ns: 1e-9,
  ps: 1e-12,
};

/** Format a scalar value with automatic unit scaling for frequency and time units. */
export function formatWithUnit(value: number, unit: string | null | undefined): string {
  if (!Number.isFinite(value)) {
    return "--";
  }

  const normalized = String(unit ?? "").trim().toLowerCase();
  const freqScale = FREQUENCY_UNIT_SCALE[normalized];
  if (freqScale !== undefined) {
    return formatAdaptiveEngineeringValue(value * freqScale, "Hz", 0);
  }

  const timeScale = TIME_UNIT_SCALE[normalized];
  if (timeScale !== undefined) {
    return formatScalarWithUnit(value * timeScale, "s", { digits: 3 });
  }

  return formatScalarWithUnit(value, unit, { digits: 3 });
}

function isHzUnit(unit: string | null | undefined): boolean {
  return String(unit ?? "").trim().toLowerCase() === "hz";
}

function prefixableXUnit(unit: string | null | undefined): string | null {
  const raw = String(unit ?? "").trim();
  if (!raw) return null;
  if (isHzUnit(raw)) return "Hz";
  if (isSecondUnit(raw)) return "s";
  if (isOhmUnit(raw) || raw === "Ω" || raw === "Ω") return "Ω";
  if (/^(V|A|W|F|H|S)$/.test(raw)) return raw;
  return null;
}

export interface XAxisFormat {
  readonly domain?: "frequency" | "time" | null;
  readonly unit?: string | null;
  /** Stored X units per displayed picosecond. */
  readonly psFactor?: number;
}

export function uiPicosecondFactor(traces: readonly Trace[]): number | undefined {
  const period = traces[0]?.parameters?.['bitLengthS'];
  if (typeof period !== 'number' || !Number.isFinite(period) || period <= 0
    || !traces.every(trace => normalizeUnitName(trace.units.x) === 'ui' && trace.parameters?.['bitLengthS'] === period)) return undefined;
  const factor = 1e-12 / period;
  return Number.isFinite(factor) && Number.isFinite(5 / factor) ? factor : undefined;
}

export function traceXAxisFormat(trace?: (Pick<Trace, 'domain' | 'units'> & Partial<Pick<Trace, 'parameters'>>) | null, uiPsFactor?: number): XAxisFormat {
  const domain = trace?.domain ?? 'frequency';
  const unit = trace?.units.x ?? (domain === 'time' ? 's' : 'Hz');
  const normalized = normalizeUnitName(unit);
  const psFactor = normalized === 'ui' ? uiPsFactor
    : normalized === 's' && trace?.parameters?.['transform'] === 'jitter-histogram' ? 1e-12 : undefined;
  return { domain, unit: normalized === 'ui' ? 'UI' : unit, psFactor };
}

export function formatAdaptiveXAxisValue(
  value: number,
  visibleSpan: number,
  options?: XAxisFormat,
): string {
  if (!Number.isFinite(value)) return '--';
  if (options?.psFactor) return `${formatValueText(value / options.psFactor)} ps`;
  const domain = options?.domain ?? null;
  const unit = options?.unit ?? null;
  const angle = angleAxisUnit(unit);

  if (angle) return `${formatValueText(value)}${angle === 'rad' ? ' rad' : angle}`;
  if (isUnitlessAxisUnit(unit)) return formatValueText(value);

  const trimmedUnit = String(unit ?? "").trim();
  if (normalizeUnitName(trimmedUnit) === 'ui') return `${formatValueText(value)} UI`;
  if (trimmedUnit) {
    const prefixable = isLogUnit(trimmedUnit) ? null : prefixableXUnit(trimmedUnit);
    if (prefixable) return formatAdaptiveEngineeringValue(value, prefixable, visibleSpan);
    return `${formatValueText(value)} ${trimmedUnit}`;
  }

  if (domain === "frequency") {
    return formatAdaptiveEngineeringValue(value, "Hz", visibleSpan);
  }

  if (domain === "time") {
    return formatAdaptiveEngineeringValue(value, "s", visibleSpan);
  }

  return formatValueText(value);
}

/**
 * Y-axis tick formatter for a visible value range: one SI prefix for the whole axis
 * (1423 → "1.423k", 0.005 → "5m"); the unit itself stays on the axis title.
 * dB-family units are logarithmic, so they keep plain numbers.
 */
export function jitterYAxisQuantity(trace: Trace | null | undefined): string | undefined {
  if (trace?.units.y !== 's') return undefined;
  const transform = trace.parameters?.['transform'];
  if (transform === 'tie') return 'TIE';
  if (transform === 'jitter-spectrum') return 'RMS jitter';
  return undefined;
}

export function makeYAxisTickFormatter(
  range: { readonly min: number; readonly max: number } | null,
  unit: string | null | undefined,
  fixedFactor?: number,
): (value: number) => string {
  if (String(unit ?? "").trim().toLowerCase().startsWith("db")) {
    return (value) => (Number.isFinite(value) ? value.toFixed(1) : "");
  }
  const reference = range ? Math.max(Math.abs(range.min), Math.abs(range.max)) : 0;
  const choice = fixedFactor ? { factor: fixedFactor, prefix: "" }
    : reference > 0 ? choosePrefixEntry(reference) : { factor: 1, prefix: "" };
  const span = range ? range.max - range.min : 0;
  const digits = getAdaptiveDecimalsForSpan(span, choice.factor);
  return (value) => {
    if (!Number.isFinite(value)) return "";
    const text = trimFixedNumber((value / choice.factor).toFixed(digits));
    return `${text === "-0" ? "0" : text}${choice.prefix}`;
  };
}

export function formatAdaptiveXAxisTickLabels(
  values: readonly number[],
  visibleSpan: number,
  options?: XAxisFormat,
): string[] {
  const domain = options?.domain ?? null;
  const unit = options?.unit ?? null;
  const angle = angleAxisUnit(unit);
  const unitless = isUnitlessAxisUnit(unit);
  const finiteValues = values.filter((value) => Number.isFinite(value));
  if (!finiteValues.length) {
    return values.map(() => "--");
  }

  const trimmedUnit = String(unit ?? "").trim();
  const isLog = !angle && !unitless && trimmedUnit !== "" && isLogUnit(trimmedUnit);
  const explicitPrefixable = !angle && !unitless && !isLog ? prefixableXUnit(trimmedUnit) : null;
  const customNonPrefixable = !angle && !unitless && !isLog && trimmedUnit !== "" && !explicitPrefixable;

  if (!angle && !unitless && !isLog && !explicitPrefixable && !customNonPrefixable && domain !== "frequency" && domain !== "time") {
    return values.map((value) => formatScalarWithUnit(value, unit, { digits: 3 }));
  }

  const baseUnit = explicitPrefixable ?? (domain === "time" ? "s" : "Hz");
  const reference = finiteValues.reduce((max, value) => Math.max(max, Math.abs(value)), Math.abs(visibleSpan));
  const usePlainScale = Boolean(angle) || unitless || isLog || customNonPrefixable;
  const choice = options?.psFactor ? { factor: options.psFactor, prefix: "" }
    : usePlainScale ? { factor: 1, prefix: "" } : choosePrefixEntry(Math.max(reference, 1e-18));
  const suffix = options?.psFactor ? ' ps' : angle === 'rad' ? ' rad'
    : angle ? angle
    : unitless || isLog || customNonPrefixable ? ""
    : baseUnit === "s" ? `${choice.prefix}${baseUnit}`
    : choice.prefix;

  let digits = getAdaptiveDecimalsForSpan(visibleSpan, choice.factor);
  let labels = finiteValues.map((value) => formatFixedEngineeringValue(value, choice.factor, digits, suffix));

  while (digits < 9 && hasAdjacentDuplicateLabels(labels)) {
    digits += 1;
    labels = finiteValues.map((value) => formatFixedEngineeringValue(value, choice.factor, digits, suffix));
  }

  let cursor = 0;
  return values.map((value) => {
    if (!Number.isFinite(value)) return "--";
    const label = labels[cursor];
    cursor += 1;
    return label ?? "--";
  });
}
