// ============================================================================
// Mergen Scope — Import units (tabular import wizard)
// ============================================================================
// A unit the source column is written in. Picking one sets the multiplier that
// converts the column to the base unit the trace is stored in.
// ============================================================================

import type { TraceDomain } from "../types/trace.ts";

export interface ImportUnit {
  /** Unit as written in the file (also the stored WizardConfig value). */
  readonly id: string;
  /** Multiplier from this unit to `base`. */
  readonly factor: number;
  /** Unit the trace is stored in after conversion ('' = no unit). */
  readonly base: string;
  /** Spoken name for menus, e.g. "seconds". */
  readonly name: string;
}

export type XUnitCategory = "frequency" | "time" | "angle" | "electrical" | "other";

export interface ImportXUnit extends ImportUnit {
  /** Physical group shown in the X-axis unit picker. */
  readonly category: XUnitCategory;
  /** Compatible internal TraceDomain for workspace persistence ('time' for time units, 'frequency' otherwise). */
  readonly domain: TraceDomain;
}

export interface XUnitGroup {
  readonly id: XUnitCategory;
  readonly label: string;
  readonly units: readonly ImportXUnit[];
}

export const X_UNIT_GROUPS: readonly XUnitGroup[] = [
  {
    id: "frequency",
    label: "Frequency",
    units: [
      { id: "Hz", factor: 1, base: "Hz", name: "hertz", category: "frequency", domain: "frequency" },
      { id: "kHz", factor: 1e3, base: "Hz", name: "kilohertz", category: "frequency", domain: "frequency" },
      { id: "MHz", factor: 1e6, base: "Hz", name: "megahertz", category: "frequency", domain: "frequency" },
      { id: "GHz", factor: 1e9, base: "Hz", name: "gigahertz", category: "frequency", domain: "frequency" },
      { id: "THz", factor: 1e12, base: "Hz", name: "terahertz", category: "frequency", domain: "frequency" },
      { id: "mHz", factor: 1e-3, base: "Hz", name: "millihertz", category: "frequency", domain: "frequency" },
    ],
  },
  {
    id: "time",
    label: "Time",
    units: [
      { id: "s", factor: 1, base: "s", name: "seconds", category: "time", domain: "time" },
      { id: "ms", factor: 1e-3, base: "s", name: "milliseconds", category: "time", domain: "time" },
      { id: "µs", factor: 1e-6, base: "s", name: "microseconds", category: "time", domain: "time" },
      { id: "ns", factor: 1e-9, base: "s", name: "nanoseconds", category: "time", domain: "time" },
      { id: "ps", factor: 1e-12, base: "s", name: "picoseconds", category: "time", domain: "time" },
      { id: "min", factor: 60, base: "s", name: "minutes", category: "time", domain: "time" },
      { id: "h", factor: 3600, base: "s", name: "hours", category: "time", domain: "time" },
    ],
  },
  {
    id: "angle",
    label: "Angle",
    units: [
      { id: "°", factor: 1, base: "°", name: "degrees", category: "angle", domain: "frequency" },
      { id: "rad", factor: 1, base: "rad", name: "radians", category: "angle", domain: "frequency" },
    ],
  },
  {
    id: "electrical",
    label: "Electrical / RF",
    units: [
      { id: "V", factor: 1, base: "V", name: "volts", category: "electrical", domain: "frequency" },
      { id: "mV", factor: 1e-3, base: "V", name: "millivolts", category: "electrical", domain: "frequency" },
      { id: "A", factor: 1, base: "A", name: "amperes", category: "electrical", domain: "frequency" },
      { id: "mA", factor: 1e-3, base: "A", name: "milliamperes", category: "electrical", domain: "frequency" },
      { id: "W", factor: 1, base: "W", name: "watts", category: "electrical", domain: "frequency" },
      { id: "mW", factor: 1e-3, base: "W", name: "milliwatts", category: "electrical", domain: "frequency" },
      { id: "dBm", factor: 1, base: "dBm", name: "dB milliwatt", category: "electrical", domain: "frequency" },
      { id: "dB", factor: 1, base: "dB", name: "decibels", category: "electrical", domain: "frequency" },
      { id: "Ohm", factor: 1, base: "Ohm", name: "ohms", category: "electrical", domain: "frequency" },
    ],
  },
  {
    id: "other",
    label: "Other",
    units: [
      { id: "", factor: 1, base: "", name: "no unit", category: "other", domain: "frequency" },
    ],
  },
];

export const ALL_X_UNITS: readonly ImportXUnit[] = X_UNIT_GROUPS.flatMap((group) => group.units);

/** Backward-compatible domain-keyed X unit lookup. */
export const X_UNITS: Readonly<Record<TraceDomain, readonly ImportXUnit[]>> = {
  time: ALL_X_UNITS.filter((unit) => unit.domain === "time"),
  frequency: ALL_X_UNITS.filter((unit) => unit.domain === "frequency"),
};

export const Y_UNITS: readonly ImportUnit[] = [
  { id: "V", factor: 1, base: "V", name: "volts" },
  { id: "mV", factor: 1e-3, base: "V", name: "millivolts" },
  { id: "µV", factor: 1e-6, base: "V", name: "microvolts" },
  { id: "A", factor: 1, base: "A", name: "amperes" },
  { id: "mA", factor: 1e-3, base: "A", name: "milliamperes" },
  { id: "W", factor: 1, base: "W", name: "watts" },
  { id: "mW", factor: 1e-3, base: "W", name: "milliwatts" },
  { id: "dB", factor: 1, base: "dB", name: "decibels" },
  { id: "dBi", factor: 1, base: "dBi", name: "gain relative to isotropic" },
  { id: "dBm", factor: 1, base: "dBm", name: "dB milliwatt" },
  { id: "dBV", factor: 1, base: "dBV", name: "dB volt" },
  { id: "Ohm", factor: 1, base: "Ohm", name: "ohms" },
  { id: "nV", factor: 1e-9, base: "V", name: "nanovolts" },
  { id: "kV", factor: 1e3, base: "V", name: "kilovolts" },
  { id: "MV", factor: 1e6, base: "V", name: "megavolts" },
  { id: "µA", factor: 1e-6, base: "A", name: "microamperes" },
  { id: "nA", factor: 1e-9, base: "A", name: "nanoamperes" },
  { id: "pA", factor: 1e-12, base: "A", name: "picoamperes" },
  { id: "kA", factor: 1e3, base: "A", name: "kiloamperes" },
  { id: "µW", factor: 1e-6, base: "W", name: "microwatts" },
  { id: "nW", factor: 1e-9, base: "W", name: "nanowatts" },
  { id: "kW", factor: 1e3, base: "W", name: "kilowatts" },
  { id: "MW", factor: 1e6, base: "W", name: "megawatts" },
  { id: "dBµV", factor: 1, base: "dBµV", name: "dB microvolt" },
  { id: "dBmV", factor: 1, base: "dBmV", name: "dB millivolt" },
  { id: "dBc", factor: 1, base: "dBc", name: "dB relative to carrier" },
  { id: "dBFS", factor: 1, base: "dBFS", name: "dB full scale" },
  { id: "mOhm", factor: 1e-3, base: "Ohm", name: "milliohms" },
  { id: "kOhm", factor: 1e3, base: "Ohm", name: "kilohms" },
  { id: "MOhm", factor: 1e6, base: "Ohm", name: "megohms" },
  { id: "°", factor: 1, base: "°", name: "degrees" },
  { id: "rad", factor: 1, base: "rad", name: "radians" },
  ...X_UNIT_GROUPS.filter((group) => group.id === "frequency" || group.id === "time")
    .flatMap((group) => group.units.map(({ id, factor, base, name }) => ({ id, factor, base, name }))),
  { id: "", factor: 1, base: "", name: "no unit" },
];

/** Menu label: "seconds (s)"; the unitless entry reads "no unit". */
export function unitLabel(unit: ImportUnit): string {
  return unit.id ? `${unit.name} (${unit.id})` : unit.name;
}

export function baseXUnit(domain: TraceDomain): string {
  return domain === "time" ? "s" : "Hz";
}

/** Find any supported X unit by id (or legacy (domain, id) call). */
export function findXUnit(id: string | undefined): ImportXUnit | undefined;
export function findXUnit(domain: TraceDomain, id: string | undefined): ImportXUnit | undefined;
export function findXUnit(first: string | undefined, second?: string | undefined): ImportXUnit | undefined {
  const id = arguments.length >= 2 ? second : first;
  return id === undefined ? undefined : ALL_X_UNITS.find((unit) => unit.id === id);
}

export function findYUnit(id: string | undefined): ImportUnit | undefined {
  return id === undefined ? undefined : Y_UNITS.find((unit) => unit.id === id);
}

/** Unit the converted X values are stored in; "no unit" ("") stores "unitless" so traces can share a pane. */
export function storedXUnit(id: string | undefined, domain: TraceDomain): string {
  if (id === undefined) return baseXUnit(domain);
  const found = findXUnit(id);
  if (found) return found.base === "" ? "unitless" : found.base;
  return id.trim() === "" ? "unitless" : id.trim();
}

/** Unit the converted Y values are stored in; a custom unit not in the list is kept as written. */
export function storedYUnit(id: string): string | null {
  const base = findYUnit(id)?.base ?? id;
  return base === "" ? null : base;
}

// ---------------------------------------------------------------------------
// Units named in a column header
// ---------------------------------------------------------------------------

/** A header that names time, so "S" and "mS" can only be seconds and "min" is a duration. */
const TIME_WORD = /(?:^|[^a-z])(?:time|zeit|timestamp|elapsed|t)(?=$|[^a-z])/i;

const DB_UNITS: Readonly<Record<string, string>> = {
  db: "dB", dbm: "dBm", dbi: "dBi", dbv: "dBV", dbc: "dBc", dbfs: "dBFS", dbmv: "dBmV", "dbµv": "dBµV", dbuv: "dBµV",
};
const SPELLED_UNITS: Readonly<Record<string, string>> = {
  hertz: "Hz", volt: "V", volts: "V", millivolt: "mV", millivolts: "mV", amp: "A", amps: "A", ampere: "A", amperes: "A",
  milliamp: "mA", milliamps: "mA", watt: "W", watts: "W", milliwatt: "mW", milliwatts: "mW", ohm: "Ohm", ohms: "Ohm",
  sec: "s", secs: "s", second: "s", seconds: "s", msec: "ms", millisecond: "ms", milliseconds: "ms",
  usec: "µs", "µsec": "µs", microsecond: "µs", microseconds: "µs", nsec: "ns", nanosecond: "ns", nanoseconds: "ns",
  psec: "ps", picosecond: "ps", picoseconds: "ps", minute: "min", minutes: "min", mins: "min", hour: "h", hours: "h", hr: "h", hrs: "h",
  "°": "°", deg: "°", degs: "°", degree: "°", degrees: "°", rad: "rad", radian: "rad", radians: "rad",
};

interface TokenUnit {
  readonly id: string;
  /** Upper/lower case decides between milli and mega, and files often get it wrong. */
  readonly caseMatters?: boolean;
}

/** The unit one word stands for. `loud` headers are all capitals, so their case says nothing. */
function unitOfToken(raw: string, timeNamed: boolean, loud: boolean): TokenUnit | null {
  const token = raw.replace(/\u03BC/g, "\u00B5").replace(/[\u2126\u03A9]/g, "Ohm");
  const lower = token.toLowerCase();
  const db = DB_UNITS[lower];
  if (db) return { id: db };
  const spelled = SPELLED_UNITS[lower];
  if (spelled) return { id: spelled };
  if (lower === "min" || lower === "h") return timeNamed ? { id: lower } : null;

  const hertz = /^([mkgt]?)hz$/i.exec(token);
  if (hertz) {
    const prefix = hertz[1] ?? "";
    if (prefix === "") return { id: "Hz" };
    // "mhz" and "MHZ" are megahertz written carelessly; only "mHz" spells millihertz.
    if (/^mHz$/.test(token)) return { id: "mHz", caseMatters: true };
    return { id: `${prefix.toLowerCase() === "k" ? "k" : prefix.toUpperCase()}Hz` };
  }

  const seconds = /^([mµunp]?)s$/i.exec(token);
  if (seconds) {
    // A capital S is siemens unless the column is a time or the whole header is capitals.
    if (token.endsWith("S") && !timeNamed && !loud) return null;
    const prefix = (seconds[1] ?? "").toLowerCase();
    return { id: `${prefix === "u" ? "µ" : prefix}s` };
  }

  const scaled = /^([pnuµmk]?)(v|a|w|ohms?)$/i.exec(token);
  if (scaled) {
    const quantity = (scaled[2] ?? "").toLowerCase();
    const base = quantity.startsWith("ohm") ? "Ohm" : quantity.toUpperCase();
    const written = scaled[1] ?? "";
    if (written === "P" || written === "N") return null; // "Pa" is pascal, "NA" is not available.
    if (written === "M" && !loud) return { id: `M${base}`, caseMatters: true };
    const prefix = written.toLowerCase() === "u" ? "µ" : written.toLowerCase();
    const id = `${prefix}${base}`;
    if (!Y_UNITS.some((unit) => unit.id === id)) return null;
    return written === "M" ? { id, caseMatters: true } : { id };
  }
  return null;
}

export interface HeaderUnit {
  /** Unit the header names, or null when it names none that is known here. */
  readonly unit: string | null;
  /** Unit text that was found but is not one of ours, e.g. "V/Hz" or "bar". */
  readonly unknown: string | null;
  /** True for a unit whose milli/mega prefix hangs on upper or lower case only. */
  readonly caseMatters: boolean;
  /** The unit stands in brackets or is the whole header, so it cannot be an ordinary word. */
  readonly marked: boolean;
}

/** True when the slash divides units ("V/Hz", "S/s", "dBc/Hz"), not a quantity by its unit ("Time/ms"). */
function dividesUnits(left: string, right: string, timeNamed: boolean): boolean {
  const divisor = /^\s*(?:rt|sqrt|√)?\s*\(?\s*([a-zµ°]+)/i.exec(right)?.[1];
  if (!divisor || !(divisor.toLowerCase() === "div" || unitOfToken(divisor, true, false))) return false;
  if (left.includes("/")) return true;
  const dividend = left.trim().split(/[\s_,;:([]+/).pop() ?? "";
  return /^(?:[kMG]?S|[kMG]?Sa|counts?|samples?)$/i.test(dividend) || unitOfToken(dividend, timeNamed, false) !== null;
}

/** Read the unit out of a column header: "(ms)", "[dBm]", "freq_ghz", "C1 in V", "Time / ms". */
export function headerUnit(header: string): HeaderUnit {
  const text = String(header ?? "").trim();
  const none: HeaderUnit = { unit: null, unknown: null, caseMatters: false, marked: false };
  const timeNamed = TIME_WORD.test(text.replace(/[([][^)\]]*[)\]]/g, " "));
  const loud = !/[a-zµ]/.test(text) && /[A-Z]{2}/.test(text.replace(/[([][^)\]]*[)\]]/g, " "));
  const found = (token: TokenUnit, marked: boolean): HeaderUnit => ({ unit: token.id, unknown: null, caseMatters: token.caseMatters === true, marked });

  // SPICE names such as "V(out)" and "I(R1)" hold a node or a part, not a unit, in the brackets.
  const spice = /^([vi])[a-z]?\(([^)]*)\)$/i.exec(text);
  if (spice) {
    const base = (spice[1] ?? "").toLowerCase() === "v" ? "V" : "A";
    const inner = unitOfToken(spice[2] ?? "", false, loud);
    return inner && inner.id.endsWith(base) && !inner.id.startsWith("d") ? found(inner, true) : { ...none, unit: base, marked: true };
  }

  let unknown: string | null = null;
  for (const match of text.matchAll(/[([]([^)\]]+)[)\]]/g)) {
    const inner = (match[1] ?? "").trim();
    const token = unitOfToken(inner, timeNamed, loud) ?? unitOfToken(inner.replace(/^in\s+/i, ""), timeNamed, loud);
    if (token) return found(token, true);
    if (!/^[\d\s,.:;+-]*$/.test(inner)) unknown = inner;
  }
  // A unit next to a longer note: "(V, filtered)", "[dB re 1V]".
  if (unknown !== null && !unknown.includes("/")) {
    const first = unitOfToken(/^[^\s,;]+/.exec(unknown)?.[0] ?? "", timeNamed, loud);
    if (first) return found(first, true);
    if (unknown.length > 6 && /\s/.test(unknown)) unknown = null; // a remark, not a unit
  }

  const bare = text.replace(/[([][^)\]]*[)\]]/g, " ").trim();
  const slash = bare.lastIndexOf("/");
  if (unknown === null && slash > 0 && dividesUnits(bare.slice(0, slash), bare.slice(slash + 1), timeNamed)) {
    return { ...none, unknown: /\S+$/.exec(bare)?.[0] ?? bare };
  }
  const whole = unitOfToken(bare, timeNamed || /^s$/i.test(bare), loud);
  if (whole && bare !== "a" && bare !== "A") return found(whole, true);

  const tokens = bare.split(/([\s_,;:=./|-]+)/);
  for (let i = tokens.length - 1; i >= 0; i -= 2) {
    const word = tokens[i] ?? "";
    if (word === "") continue;
    const token = unitOfToken(word, timeNamed, loud);
    if (!token) continue;
    if (word.length === 1) {
      // One letter is a unit only where it is written like one: "C1 in V", "ch1_v", "Time/s", "Time s".
      const joint = tokens[i - 1] ?? "";
      const before = (tokens[i - 2] ?? "").toLowerCase();
      const named = token.id === "s" ? timeNamed : token.id === "V" || (token.id === "A" ? /curr|^i|amp/i : /pow|^p/i).test(bare);
      if (i !== tokens.length - 1 || !(before === "in" || joint.includes("/") || ((joint.includes("_") || joint.includes(",") || token.id === "s" || /^v$/i.test(word)) && named))) continue;
    }
    // "deg" and "rad" are ordinary parts of a name for X; the caller decides with `marked`.
    return unknown === null ? found(token, false) : { ...found(token, false), unknown: null };
  }
  return { ...none, unknown };
}

export interface DetectedXUnit {
  readonly domain: TraceDomain;
  readonly category: XUnitCategory;
  readonly unit: string;
}

/**
 * Primary X-axis unit named in a column header (frequency, time, angle),
 * e.g. "Time (ms)" → ms, "Freq [GHz]" → GHz, "Azimuth (°)" → °. Rates such as "S/s" or "V/Hz" are not units of X.
 */
export function detectXUnit(header: string): DetectedXUnit | null {
  const { unit, marked } = headerUnit(header);
  const found = findXUnit(unit ?? undefined);
  if (!found || found.category === "electrical" || found.category === "other") return null;
  if (found.category === "angle" && !marked) return null;
  return { domain: found.domain, category: found.category, unit: found.id };
}

/**
 * Electrical / RF unit named in a column header when used as an X sweep axis
 * (e.g. "Vgs (V)", "Pin [dBm]", "Bias (mA)"). Requires bracketed unit or explicit sweep unit token.
 */
export function detectElectricalXUnit(header: string): DetectedXUnit | null {
  const { unit, marked } = headerUnit(header);
  const found = findXUnit(unit ?? undefined);
  if (!found || found.category !== "electrical") return null;
  // A single letter outside brackets may be part of a name ("Channel A").
  if (!marked && found.id.length === 1) return null;
  return { domain: "frequency", category: "electrical", unit: found.id };
}

/** Y unit named in a column header, e.g. "CH1 (V)" → V, "Power dBm" → dBm; null when none is known. */
export function detectYUnit(header: string): string | null {
  return headerUnit(header).unit;
}
