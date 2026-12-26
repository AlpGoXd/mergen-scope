// ============================================================================
// Mergen Scope — Tabular auto-detect (import wizard)
// ============================================================================
// Guesses delimiter, rows to skip, X/Y units, sweep gaps, column roles and a
// 4-factor confidence score from the file content alone. Never checks extension.
// ============================================================================

import type { TraceDomain } from "../../types/trace.ts";
import type { WizardConfig, WizardNetworkCell, WizardNetworkConfig } from "../../types/file.ts";
import {
  baseXUnit,
  detectElectricalXUnit,
  detectXUnit,
  findXUnit,
  findYUnit,
  headerUnit,
} from "../import-units.ts";
import type { XUnitCategory } from "../import-units.ts";

export type WizardDelimiter = NonNullable<WizardConfig["valueDelimiter"]>;
export type Separators = Pick<WizardConfig, "delimiter" | "valueDelimiter">;
type RowLayout = string | Separators;
export const WIZARD_DELIMITERS: readonly WizardDelimiter[] = [",", ";", "\t", " "];

export type ConfidenceLevel = "high" | "medium" | "low";

export interface ConfidenceBreakdown {
  /** Delimiter consistency and numeric row cleanliness (0..1). */
  readonly structure: number;
  /** Certainty of X column quantity and unit (0..1). */
  readonly xAxis: number;
  /** Certainty of Y column names and units (0..1). */
  readonly yAxis: number;
  /** Sweep/data sanity: non-degenerate, monotonic, sweep gaps (0..1). */
  readonly data: number;
}

export interface TabularDetection {
  readonly config: WizardConfig;
  /** Overall confidence tier: high (>=0.80), medium (0.55..0.79), low (<0.55). */
  readonly confidenceLevel: ConfidenceLevel;
  /** 'high' when a column name or unit identifies X; 'low' when numbers were the only clue. */
  readonly domainConfidence: "high" | "low";
  /** Human label for the detected X axis quantity, e.g. "Time", "Frequency", "Angle", "Voltage". */
  readonly detectedXLabel: string;
  /** Concrete, actionable reasons when confidence is below 100%. */
  readonly confidenceReasons: readonly string[];
  /** Individual 0..1 factor scores used to compute config.confidence. */
  readonly confidenceFactors: ConfidenceBreakdown;
}

/** Lines that hold content; the wizard counts rows over these, like parseTabularFile. */
export function contentLines(text: string): string[] {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  // Old Mac and some instrument exports end lines with CR alone.
  const lines = source.includes("\n") ? source.split(/\r?\n/) : source.split("\r");
  return lines.filter((line) => line.trim().length > 0);
}

/** contentLines(text).slice(0, count) without splitting the rest of the file. */
export function firstContentLines(text: string, count: number): string[] {
  const source = String(text ?? "");
  const eol = source.includes("\n") ? "\n" : "\r";
  const out: string[] = [];
  let from = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (out.length < count && from <= source.length) {
    const at = source.indexOf(eol, from);
    const end = at < 0 ? source.length : at;
    const line = source.slice(from, eol === "\n" && at > from && source.charCodeAt(at - 1) === 13 ? at - 1 : end);
    if (line.trim().length > 0) out.push(line);
    if (at < 0) break;
    from = at + 1;
  }
  return out;
}

/** A note, not data: "# …", "! …", "% …", "// …", "; …", also when the line is quoted. */
export function isCommentLine(line: string): boolean {
  return /^\s*"?\s*(?:[#!%]|\/\/|;\s+[^\s\d.+-])/.test(line);
}

function splitFields(text: string, delimiter: string): string[] {
  if (delimiter === " ") return text.trim().split(/\s+/);
  if (!text.includes('"')) return text.split(delimiter).map((cell) => cell.trim());
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '"') {
      if (inQuotes && text.charAt(i + 1) === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

/** Only the first physical field uses the first separator in a mixed row. */
export function splitCells(line: string, layout: RowLayout): string[] {
  const delimiter = typeof layout === "string" ? layout : layout.delimiter;
  const values = typeof layout === "string" ? undefined : layout.valueDelimiter;
  if (!values || values === delimiter) return splitFields(line, delimiter);
  const row = delimiter === " " ? line.trimStart() : line;
  const boundary = delimiter === " " ? row.search(/\s/) : row.indexOf(delimiter);
  if (boundary < 0) return [row.trim()];
  const rest = row.slice(boundary + 1);
  return [row.slice(0, boundary).trim(), ...splitFields(delimiter === " " ? rest.trimStart() : rest, values)];
}

/** Same as splitCells(line, layout)[col], reading only that field when the row needs no quote or whitespace rules. */
export function cellAt(line: string, layout: RowLayout, col: number): string | undefined {
  const delimiter = typeof layout === "string" ? layout : layout.delimiter;
  const values = typeof layout === "string" ? undefined : layout.valueDelimiter;
  if (delimiter === " " || delimiter.length !== 1 || (values && values !== delimiter) || !Number.isInteger(col) || col < 0 || line.includes('"')) {
    return splitCells(line, layout)[col];
  }
  let from = 0;
  for (let i = 0; i < col; i++) {
    const at = line.indexOf(delimiter, from);
    if (at < 0) return undefined;
    from = at + 1;
  }
  const end = line.indexOf(delimiter, from);
  return line.slice(from, end < 0 ? undefined : end).trim();
}

const DECIMAL_COMMA_RE = /^[+-]?(?:\d+,\d*|\d*,\d+)(?:[eE][+-]?\d+)?$/;

/** True when a column header looks like unsplit comma-separated column names (e.g. "Left (V),Right (V)"),
 * ignoring commas inside parentheses/brackets such as "S(1,1) dB". */
function hasPackedCommaHeader(header: string | undefined): boolean {
  if (!header || !header.includes(",")) return false;
  const stripped = header.replace(/[([][^)\]]*[)\]]/g, "");
  return /,(?!\s)/.test(stripped);
}

/** True when the separators leave commas free to be decimal marks inside numeric cells. */
export function allowsDecimalComma(layout?: RowLayout): boolean {
  if (!layout) return false;
  const delimiter = typeof layout === "string" ? layout : layout.delimiter;
  const values = typeof layout === "string" ? undefined : layout.valueDelimiter;
  return (delimiter === ";" || delimiter === "\t" || delimiter === " ") && values !== ",";
}

/** Layout to use for numeric cell parsing in a column, disabling decimal-comma fallback
 * when the column's header is clearly unsplit comma-separated column names. */
export function columnDecimalLayout(layout: RowLayout | undefined, header: string | undefined): RowLayout | undefined {
  if (!allowsDecimalComma(layout)) return layout;
  return hasPackedCommaHeader(header) ? undefined : layout;
}

/** SCPI instruments write 9.91E37 for "not a number" and ±9.9E37 for infinity. */
function isScpiGap(value: number): boolean {
  const size = Math.abs(value);
  return size >= 9.8999e37 && size <= 9.9101e37;
}

/** Parse a numeric table cell. Accepts decimal commas where the separators allow them and a comment after the number. */
export function parseTabularNumber(cell: string, layout?: RowLayout): number {
  const direct = Number(cell);
  if (Number.isFinite(direct)) return (direct === 0 && cell.trim() === "") || isScpiGap(direct) ? Number.NaN : direct;
  const trimmed = cell.trim();
  if (!/^[-+.,\d\u2212]/.test(trimmed)) return Number.NaN;
  // "0.5 # glitch" keeps its reading; a typographic minus is a minus.
  const plain = trimmed.replace(/^(\S+)\s+(?:#|!|\/\/).*$/, "$1").replace(/^\u2212/, "-");
  const value = allowsDecimalComma(layout) && DECIMAL_COMMA_RE.test(plain) ? Number(plain.replace(",", ".")) : plain === trimmed ? Number.NaN : Number(plain);
  return Number.isFinite(value) && !isScpiGap(value) ? value : Number.NaN;
}

/** True when a trimmed cell parses as a finite number under the given row layout. */
export function isTabularNumber(cell: string, layout?: RowLayout): boolean {
  return Number.isFinite(parseTabularNumber(cell, layout));
}

/** A cell is a number only if, once trimmed, it is non-empty and finite (Number("") is 0, so it needs the guard). */
export function isNumber(cell: string): boolean {
  const trimmed = cell.trim();
  return trimmed !== "" && Number.isFinite(Number(trimmed));
}

/** A cell that stands for a missing reading: blank, NaN, infinity, overload, SCPI's 9.91E37. */
function isGapCell(cell: string): boolean {
  if (cell === "") return true;
  if (/^(?:[+-]?(?:nan|inf(?:inity)?)|n\/?a|#n\/a|null|none|ol|overload|-+|\*+)$/i.test(cell)) return true;
  const value = Number(cell);
  return Number.isFinite(value) && isScpiGap(value);
}

/** Cells of a row up to a comment at its end ("1 2 # note"). */
function withoutTrailingNote(cells: readonly string[]): readonly string[] {
  const note = cells.findIndex((cell, idx) => idx > 0 && /^(?:#|\/\/|!)/.test(cell));
  return note < 0 ? cells : cells.slice(0, note);
}

/** A clean data row: at least two numeric cells, and every non-empty cell numeric. */
function isDataRow(cells: readonly string[], layout?: RowLayout): boolean {
  let numeric = 0;
  for (const cell of withoutTrailingNote(cells)) {
    if (cell === "") continue;
    if (!isTabularNumber(cell, layout)) return false;
    numeric += 1;
  }
  return numeric >= 2;
}

/** Positions of the numeric cells of a row. */
function numericCells(cells: readonly string[], layout?: RowLayout): number[] {
  return cells.flatMap((cell, idx) => (isTabularNumber(cell, layout) ? [idx] : []));
}

const SAMPLE_LINES = 60;
/** How far a preamble may reach before the data is no longer looked for. */
const MAX_PREAMBLE_LINES = 10_000;
/** Windows of SAMPLE_LINES searched for clean data rows when the first one has none. */
const SAMPLE_WINDOWS = 40;

/** Prefer one separator when it explains the data. A second separator needs
 * repeated evidence from rows with at least two consistently positioned readings. */
export function detectSeparators(lines: readonly string[]): Separators {
  const notes = lines.slice(0, MAX_PREAMBLE_LINES).filter((line) => !isCommentLine(line));
  const rows = notes.length > 0 ? notes : lines;
  const first = separatorsOf(rows.slice(0, SAMPLE_LINES));
  if (first.rows >= 2) return first.layout;
  // A preamble longer than the sample: look for the data further down.
  for (let i = 1; i < SAMPLE_WINDOWS && i * SAMPLE_LINES < rows.length; i++) {
    const later = separatorsOf(rows.slice(i * SAMPLE_LINES, (i + 1) * SAMPLE_LINES));
    if (later.rows >= 2) return later.layout;
  }
  if (first.rows > 0) return first.layout;
  // No clean rows at all: a column of text may sit between the numbers.
  let best = first.layout;
  let most = 1;
  for (const delimiter of WIZARD_DELIMITERS) {
    const count = rows.slice(0, SAMPLE_LINES * 4).filter((line) => numericCells(splitCells(line, delimiter), delimiter).length >= 2).length;
    if (count > most) { best = { delimiter }; most = count; }
  }
  return best;
}

function separatorsOf(sample: readonly string[]): { readonly layout: Separators; readonly rows: number } {
  let best: Separators = { delimiter: "," };
  let bestRows = -1;
  let bestWidth = 0;
  for (const delimiter of WIZARD_DELIMITERS) {
    const records = sample.map((line) => splitCells(line, delimiter));
    const numeric = records.filter((cells) => isDataRow(cells));
    const rows = numeric.length;
    const width = Math.max(0, ...(rows ? numeric : records).map((cells) => cells.length));
    if (delimiter === " " && !rows) continue;
    if (rows > bestRows || (rows === bestRows && width > bestWidth)) {
      best = { delimiter };
      bestRows = rows;
      bestWidth = width;
    }
  }
  for (const delimiter of WIZARD_DELIMITERS) {
    for (const valueDelimiter of WIZARD_DELIMITERS) {
      if (delimiter === valueDelimiter) continue;
      const layout = { delimiter, valueDelimiter };
      const counts = new Map<number, number>();
      for (const line of sample) {
        const cells = splitCells(line, layout);
        if (cells.length < 3 || !isTabularNumber(cells[0] ?? "") || !isDataRow(cells)) continue;
        counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
      }
      const matches = Math.max(0, ...counts.values());
      if (matches >= 2 && matches > bestRows) {
        best = layout;
        bestRows = matches;
      }
    }
  }

  // The same rows read with decimal commas ("1000000;-10,5", "0,5<tab>1,25").
  for (const delimiter of WIZARD_DELIMITERS) {
    if (!allowsDecimalComma(delimiter)) continue;
    const decimal = sample.map((line) => splitCells(line, delimiter)).filter((cells) => isDataRow(cells, delimiter));
    if (decimal.length === 0 || !decimal.some((cells) => cells.some((cell) => cell.includes(",")))) continue;
    if (decimal.length > bestRows || (decimal.length === bestRows && best.valueDelimiter && commasAreDecimal(sample, delimiter, decimal, best))) {
      best = { delimiter };
      bestRows = decimal.length;
    }
  }
  return { layout: best, rows: Math.max(0, bestRows) };
}

/** "0;1,5" is one reading of 1.5 or two readings, 1 and 5. The column names decide; without them, how the numbers look. */
function commasAreDecimal(sample: readonly string[], delimiter: WizardDelimiter, decimal: readonly (readonly string[])[], packed: Separators): boolean {
  const width = decimal[0]?.length ?? 0;
  if (decimal.some((cells) => cells.length !== width)) return false;
  const skipRows = detectSkipRows(sample, delimiter);
  const names = headerCells(sample, delimiter, skipRows, width);
  if (names) return names.length === width && !names.some(hasPackedCommaHeader);
  return packed.valueDelimiter === "," && width === 2 && !decimal.some((cells) => cells.some((cell) => cell.includes(".")));
}

/** Index of the next line that is not a comment, or -1. */
function nextRow(lines: readonly string[], from: number): number {
  for (let i = from; i < lines.length; i++) if (!isCommentLine(lines[i] ?? "")) return i;
  return -1;
}

/** Rows before the first data row that is followed by another data row (or ends the file). */
export function detectSkipRows(lines: readonly string[], delimiter: RowLayout): number {
  const clean = firstCleanRow(lines, delimiter);
  const start = clean >= 0 ? clean : firstRowWithText(lines, delimiter);
  return start < 0 ? 0 : firstRowOfBlock(lines, delimiter, start);
}

function firstCleanRow(lines: readonly string[], delimiter: RowLayout): number {
  const limit = Math.min(lines.length, MAX_PREAMBLE_LINES);
  for (let i = 0; i < limit; i++) {
    const line = lines[i];
    if (line === undefined || isCommentLine(line)) continue;
    const cells = splitCells(line, delimiter);
    if (!isDataRow(cells, delimiter)) continue;
    const next = nextRow(lines, i + 1);
    if (next < 0 || isDataRow(splitCells(lines[next] ?? "", delimiter), delimiter)) return i;
    // Handle a corrupted/blank second data row right after a matching-width column header.
    if (i > 0) {
      const prevCells = splitCells(lines[i - 1] ?? "", delimiter);
      const matchingHeader = prevCells.length === cells.length && prevCells.some((cell) => cell !== "" && !isTabularNumber(cell, delimiter));
      if (matchingHeader) {
        const lookahead = Math.min(lines.length, i + 6);
        for (let j = i + 2; j < lookahead; j++) {
          const later = lines[j];
          if (later !== undefined && isDataRow(splitCells(later, delimiter), delimiter)) return i;
        }
      }
    }
  }
  return -1;
}

/** First row of a table where some column holds text: it has numbers in the columns that the next two rows share. */
function firstRowWithText(lines: readonly string[], delimiter: RowLayout): number {
  const limit = Math.min(lines.length, MAX_PREAMBLE_LINES);
  const numbersAt = (index: number) => (index < 0 ? undefined : numericCells(splitCells(lines[index] ?? "", delimiter), delimiter));
  for (let i = nextRow(lines, 0); i >= 0 && i < limit; i = nextRow(lines, i + 1)) {
    const own = numbersAt(i) ?? [];
    if (own.length < 2) continue;
    const second = nextRow(lines, i + 1);
    const next = numbersAt(second);
    const after = next ? numbersAt(nextRow(lines, second + 1)) : undefined;
    const shared = next ? (after ? next.filter((col) => after.includes(col)) : next) : own;
    if (shared.length >= 2 && shared.every((col) => own.includes(col))) return i;
  }
  return -1;
}

/** Step back over rows of the same table that were not clean: a blank or -inf reading, or text beside the numbers. */
function firstRowOfBlock(lines: readonly string[], delimiter: RowLayout, start: number): number {
  const own = numericCells(splitCells(lines[start] ?? "", delimiter), delimiter);
  const next = nextRow(lines, start + 1);
  const following = next < 0 ? own : numericCells(splitCells(lines[next] ?? "", delimiter), delimiter);
  const shared = own.filter((col) => following.includes(col));
  const columns = shared.length >= 2 ? shared : own;
  let first = start;
  for (let i = start - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (isCommentLine(line)) continue;
    const cells = splitCells(line, delimiter);
    let numbers = 0;
    const fits = columns.every((col) => {
      const cell = cells[col] ?? "";
      if (isTabularNumber(cell, delimiter)) { numbers += 1; return true; }
      return isGapCell(cell);
    });
    if (!fits || numbers === 0) break;
    first = i;
  }
  return first;
}

/** Some exports use the first separator for every heading and pack only the data rows. */
export function splitHeader(line: string, layout: RowLayout, width: number): string[] {
  if (typeof layout !== "string" && layout.valueDelimiter) {
    const headings = splitCells(line, layout.delimiter);
    if (headings.length === width && width > 2) return headings;
  }
  return splitCells(line, layout);
}

/** Widest data row near the start of the data. */
function dataWidth(lines: readonly string[], layout: RowLayout, skipRows: number): number {
  let width = 0;
  for (const line of lines.slice(skipRows, skipRows + 20)) {
    if (!isCommentLine(line)) width = Math.max(width, splitCells(line, layout).length);
  }
  return width;
}

/** The physical line at `index`, joined with the lines above when a quoted heading runs over several ("Time<newline>(ms)"). */
function headingRecord(lines: readonly string[], index: number): string {
  let record = lines[index] ?? "";
  const open = (text: string) => (text.split('"').length - 1) % 2 === 1;
  if (!open(record)) return record;
  for (let i = index - 1; i >= Math.max(0, index - 10); i--) {
    record = `${lines[i] ?? ""} ${record}`;
    if (!open(record) && /^\s*"/.test(lines[i] ?? "")) return record;
  }
  return lines[index] ?? "";
}

/** Column names for the data that starts at `skipRows`, or undefined when it has none. The row just above
 * the data names the columns; comments, rules ("----,----") and empty rows in between are passed over. */
export function headerCells(lines: readonly string[], layout: RowLayout, skipRows: number, width = dataWidth(lines, layout, skipRows)): string[] | undefined {
  const named = (cells: readonly string[]) => cells.some((cell) => cell !== "" && !isTabularNumber(cell, layout));
  let fromComment: string[] | undefined;
  for (let i = skipRows - 1; i >= Math.max(0, skipRows - 20); i--) {
    const line = lines[i] ?? "";
    if (isCommentLine(line)) {
      // "# time ch1 ch2" names the columns when it has one name for each.
      const cells = splitHeader(line.replace(/^(\s*"?)\s*(?:[#!%;]+|\/\/)\s*/, "$1"), layout, width);
      const asIs = splitHeader(line, layout, width);
      if (asIs[0] === "#" && asIs.length === width && i === skipRows - 1) return asIs; // "#" is an index column.
      if (cells.length === width && width > 1 && named(cells)) {
        if (primaryXFromHeader(cells[0] ?? "", true)) return cells;
        fromComment ??= cells;
      }
      continue;
    }
    const cells = splitHeader(headingRecord(lines, i), layout, width);
    if (cells.every((cell) => /^[-=_+*|:.\s]*$/.test(cell))) continue;
    if (i === skipRows - 1 && named(cells)) return shiftPastRowNames(cells, lines, layout, skipRows, width);
    // Past a comment or a rule, only a full row of names is trusted.
    if (cells.length === width && cells.every((cell) => cell === "" || !isTabularNumber(cell, layout))) return cells;
    break;
  }
  return fromComment;
}

/** R's write.table leaves the row-name column without a heading, so every name sits one column too far left. */
function shiftPastRowNames(cells: string[], lines: readonly string[], layout: RowLayout, skipRows: number, width: number): string[] {
  if (cells.length !== width - 1 || splitCells("a b", layout).length === 1) return cells;
  const names = lines.slice(skipRows, skipRows + 20).filter((line) => !isCommentLine(line)).map((line) => splitCells(line, layout)[0] ?? "");
  const rowNames = names.every((name) => /^".*"$/.test(name)) || (names.length > 1 && names.every((name, idx) => Number(name) === idx + 1));
  return rowNames ? ["", ...cells.map((cell) => cell.replace(/^"(.*)"$/, "$1"))] : cells;
}

/** Column names from the row above the data; without a text row there, columns are numbered. */
export function columnHeaders(lines: readonly string[], delimiter: RowLayout, skipRows: number): string[] {
  const width = dataWidth(lines, delimiter, skipRows);
  const cells = skipRows > 0 ? headerCells(lines, delimiter, skipRows, width) : undefined;
  if (skipRows === 0 && typeof delimiter !== "string" && delimiter.valueDelimiter) {
    return Array.from({ length: width }, (_, idx) => (idx === 0 ? "Column 1" : `Trace ${idx}`));
  }
  const count = Math.max(width, cells?.length ?? 0);
  return Array.from({ length: count }, (_, idx) => cells?.[idx] || `Column ${idx + 1}`);
}

const COLUMN_SAMPLE_ROWS = 50;

/** Columns whose data cells are mostly numbers (empty cells don't count against them). */
export function numericColumns(lines: readonly string[], delimiter: RowLayout, skipRows: number, width: number): number[] {
  const rows: string[][] = [];
  for (let i = skipRows; i < lines.length && rows.length < COLUMN_SAMPLE_ROWS; i++) {
    const line = lines[i] ?? "";
    if (!isCommentLine(line)) rows.push(splitCells(line, delimiter));
  }
  const names = skipRows > 0 ? headerCells(lines, delimiter, skipRows, width) : undefined;
  const out: number[] = [];
  for (let col = 0; col < width; col++) {
    const colLayout = columnDecimalLayout(delimiter, names?.[col]);
    let filled = 0;
    let numeric = 0;
    const take = (cell: string | undefined) => {
      if (cell === undefined || cell === "") return;
      filled += 1;
      if (isTabularNumber(cell, colLayout)) numeric += 1;
    };
    for (const row of rows) take(row[col]);
    // A named channel can start later than the sample: look for its first readings further down.
    if (filled === 0 && names?.[col]) {
      for (let i = skipRows + COLUMN_SAMPLE_ROWS; i < lines.length && filled < COLUMN_SAMPLE_ROWS; i++) {
        const line = lines[i] ?? "";
        const cell = cellAt(line, delimiter, col);
        if (cell && !isCommentLine(line)) take(cell);
      }
    }
    if (filled > 0 && (numeric / filled >= 0.8 || (numeric >= 2 && numeric / filled >= 0.6))) out.push(col);
  }
  return out;
}

const FREQ_NAME = /\b(?:freq(?:uency|uenz)?|hz)\b|ghz|mhz|khz|thz|^f$/i;
const TIME_NAME = /\b(?:time|zeit|timestamp|elapsed)\b|^t$|\bsec(?:onds?)?\b/i;
const ANGLE_NAME = /\b(?:angle|azimuth|az|elevation|el|theta|phi|bearing|heading)\b/i;
/** Results that are measured in seconds, hertz or degrees but are not what was swept. */
const MEASURED_NAME = /\b(?:rise|fall|settling|set-?up|hold|delay|latency|jitter|skew|period|duration|width|recovery|response|propagation|transit|dead|error|deviation|drift|phase)\b/i;
const SWEEP_ELEC_NAME = /\b(?:vgs|vds|vbe|vce|vin|vdd|vbias|bias|pin|p_in|input\s*power|drive|gate|drain|source|sweep|dc\s*bias|control)\b/i;
const OUTPUT_COLUMN_NAME = /^(?:ch\d*|channel\s*\d*|out(?:put)?|vout|iout|pout|gain|level|mag(?:nitude)?|amp(?:litude)?|signal|trace\s*\d*|s\d\d|y\d*)$/i;
const INDEX_NAME = /^(#|n|no\.?|idx|index|sample|samples|sequence|point|points|pt)$/i;

/** "… X" and "… Y" of an X/Y column pair. */
const PAIR_X_NAME = /\S\s+x$/i;
const PAIR_NAME = /\S\s+[xy]$/i;

interface XHeaderMatch {
  readonly domain: TraceDomain;
  readonly category: XUnitCategory;
  readonly unitId: string;
  readonly hasExplicitUnit: boolean;
  readonly quantityLabel: string;
}

function stripUnitAnnotation(header: string): string {
  return header.replace(/[([][^)\]]+[)\]]/g, "").trim();
}

function quantityLabelForUnit(unitId: string, category: XUnitCategory): string {
  if (category === "time") return "Time";
  if (category === "frequency") return "Frequency";
  if (category === "angle") return "Angle";
  if (category === "other") return "Unitless";
  const lower = unitId.toLowerCase();
  if (lower === "v" || lower === "mv") return "Voltage";
  if (lower === "a" || lower === "ma") return "Current";
  if (lower === "w" || lower === "mw" || lower === "dbm") return "Power";
  if (lower === "ohm") return "Impedance";
  if (lower === "db") return "Level";
  return "Electrical";
}

/** The name part of a header, with "_" read as a space so "freq_ghz" names a frequency. */
function plainName(header: string): string {
  return stripUnitAnnotation(header).replace(/_/g, " ").trim();
}

/** A frequency, time or angle column. Away from the first column a unit alone is not enough: "Rise time (ns)" is a result. */
function primaryXFromHeader(header: string, isFirst: boolean): XHeaderMatch | null {
  const name = plainName(header);
  const unit = detectXUnit(header);
  const { unknown } = headerUnit(header);
  const axisName = FREQ_NAME.test(name) || TIME_NAME.test(name) || ANGLE_NAME.test(name) || name === "" || detectXUnit(name) !== null && !name.includes(" ");
  if (!isFirst && (!axisName || MEASURED_NAME.test(name))) return null;
  if (unit) {
    return {
      domain: unit.domain,
      category: unit.category,
      unitId: unit.unit,
      hasExplicitUnit: true,
      quantityLabel: quantityLabelForUnit(unit.unit, unit.category),
    };
  }
  // A unit that is not known here ("Time (days)", "Rate (S/s)") must not become seconds or hertz.
  if (unknown !== null) return null;
  if (FREQ_NAME.test(name)) {
    return { domain: "frequency", category: "frequency", unitId: "Hz", hasExplicitUnit: false, quantityLabel: "Frequency" };
  }
  if (TIME_NAME.test(name)) {
    return { domain: "time", category: "time", unitId: "s", hasExplicitUnit: false, quantityLabel: "Time" };
  }
  if (ANGLE_NAME.test(name)) {
    return { domain: "frequency", category: "angle", unitId: "°", hasExplicitUnit: false, quantityLabel: "Angle" };
  }
  return null;
}

function electricalXFromHeader(header: string, isFirstNumeric: boolean): XHeaderMatch | null {
  const trimmed = header.trim();
  const baseName = stripUnitAnnotation(trimmed);
  // "/vin X" beside "/vin Y" is a pair from one simulation; neither name says what X is.
  const explicitSweep = SWEEP_ELEC_NAME.test(trimmed) && !PAIR_NAME.test(trimmed);
  const elecUnit = detectElectricalXUnit(trimmed);
  if (elecUnit && (explicitSweep || (isFirstNumeric && !OUTPUT_COLUMN_NAME.test(baseName)))) {
    return {
      domain: "frequency",
      category: "electrical",
      unitId: elecUnit.unit,
      hasExplicitUnit: true,
      quantityLabel: quantityLabelForUnit(elecUnit.unit, "electrical"),
    };
  }
  if (explicitSweep) {
    const inferredUnit = /\b(?:pin|p_in|input\s*power|drive)\b/i.test(trimmed) ? "dBm" : "V";
    return {
      domain: "frequency",
      category: "electrical",
      unitId: inferredUnit,
      hasExplicitUnit: false,
      quantityLabel: quantityLabelForUnit(inferredUnit, "electrical"),
    };
  }
  return null;
}

type SParamPart = "ri-re" | "ri-im" | "db-mag" | "ma-mag" | "angle";

interface SParamHeaderMatch {
  readonly row: number;
  readonly col: number;
  readonly part: SParamPart;
  readonly isRad: boolean;
}

const S_CELL_RE = /(?:^|[^a-z0-9])s(?:\(\s*([1-9])\s*,\s*([1-9])\s*\)|([1-9])([1-9]))(?=$|[^a-z0-9]|(?:re|real|im|imag|db|log|logmag|mag|lin|linmag|ang|angle|phase|deg|arg|rad)\b)/i;

function parseSParamHeader(header: string): SParamHeaderMatch | null {
  const match = S_CELL_RE.exec(header);
  if (!match || match.index === undefined) return null;
  const rStr = match[1] ?? match[3];
  const cStr = match[2] ?? match[4];
  if (!rStr || !cStr) return null;
  const row = Number(rStr) - 1;
  const col = Number(cStr) - 1;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return null;

  const sOffset = match[0].search(/s/i);
  const start = match.index + Math.max(0, sOffset);
  const rest = `${header.slice(0, start)} ${header.slice(match.index + match[0].length)}`;
  const tokens = rest.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const hasRe = tokens.some((t) => t === "re" || t === "real");
  const hasIm = tokens.some((t) => t === "im" || t === "imag");
  const hasDb = tokens.some((t) => t === "db" || t === "log" || t === "logmag");
  const hasMa = !hasDb && tokens.some((t) => t === "mag" || t === "lin" || t === "linmag");
  const isRad = tokens.some((t) => t === "rad" || t === "radian" || t === "radians");
  const hasAngle = isRad || tokens.some((t) => t === "ang" || t === "angle" || t === "phase" || t === "deg" || t === "arg");

  const found: SParamPart[] = [];
  if (hasRe) found.push("ri-re");
  if (hasIm) found.push("ri-im");
  if (hasDb) found.push("db-mag");
  if (hasMa) found.push("ma-mag");
  if (hasAngle) found.push("angle");

  if (found.length !== 1) return null;
  const part = found[0];
  if (!part) return null;
  return { row, col, part, isRad };
}

/** Recognize S-parameter column pairs from column headers and build a suggested WizardNetworkConfig. */
export function detectSParameterNetwork(
  headers: readonly string[],
  numeric: readonly number[],
  xCol: number,
): WizardNetworkConfig | undefined {
  interface CellAccum {
    readonly row: number;
    readonly col: number;
    riRe?: number;
    riIm?: number;
    dbMag?: number;
    maMag?: number;
    angle?: number;
    angleRad?: boolean;
  }

  const byCell = new Map<string, CellAccum>();
  let maxPort = 0;

  for (const colIdx of numeric) {
    if (colIdx === xCol) continue;
    const header = headers[colIdx];
    if (!header) continue;
    const parsed = parseSParamHeader(header);
    if (!parsed) continue;
    maxPort = Math.max(maxPort, parsed.row + 1, parsed.col + 1);
    if (parsed.row >= 4 || parsed.col >= 4) continue;
    const key = `${parsed.row}:${parsed.col}`;
    const entry = byCell.get(key) ?? { row: parsed.row, col: parsed.col };
    if (parsed.part === "ri-re" && entry.riRe === undefined) entry.riRe = colIdx;
    else if (parsed.part === "ri-im" && entry.riIm === undefined) entry.riIm = colIdx;
    else if (parsed.part === "db-mag" && entry.dbMag === undefined) entry.dbMag = colIdx;
    else if (parsed.part === "ma-mag" && entry.maMag === undefined) entry.maMag = colIdx;
    else if (parsed.part === "angle" && entry.angle === undefined) {
      entry.angle = colIdx;
      entry.angleRad = parsed.isRad;
    }
    byCell.set(key, entry);
  }

  if (byCell.size === 0) return undefined;

  const entries = [...byCell.values()].sort((a, b) => (a.row - b.row) || (a.col - b.col));
  const candidates: readonly ("RI" | "DB" | "MA")[] = ["RI", "DB", "MA"];
  let bestFormat: "RI" | "MA" | "DB" = "RI";
  let bestCells: WizardNetworkCell[] = [];
  let bestAngleUnit: "deg" | "rad" = "deg";

  for (const fmt of candidates) {
    const usedCols = new Set<number>();
    const cells: WizardNetworkCell[] = [];
    let anyRad = false;
    for (const entry of entries) {
      const first = fmt === "RI" ? entry.riRe : fmt === "DB" ? entry.dbMag : entry.maMag;
      const second = fmt === "RI" ? entry.riIm : entry.angle;
      if (first === undefined || second === undefined || first === second) continue;
      if (usedCols.has(first) || usedCols.has(second)) continue;
      usedCols.add(first);
      usedCols.add(second);
      if (fmt !== "RI" && entry.angleRad) anyRad = true;
      cells.push({ row: entry.row, col: entry.col, first, second });
    }
    if (cells.length > bestCells.length) {
      bestFormat = fmt;
      bestCells = cells;
      bestAngleUnit = fmt === "RI" ? "deg" : anyRad ? "rad" : "deg";
    }
  }

  if (bestCells.length === 0) return undefined;
  const maxMapped = bestCells.reduce((acc, cell) => Math.max(acc, cell.row + 1, cell.col + 1), 1);
  const rawPortCount = Math.min(4, Math.max(1, maxPort || maxMapped, maxMapped));
  const portCount = (rawPortCount === 1 || rawPortCount === 2 || rawPortCount === 3 || rawPortCount === 4)
    ? rawPortCount
    : 1;

  return {
    portCount,
    format: bestFormat,
    angleUnit: bestAngleUnit,
    referenceOhms: 50,
    cells: bestCells,
  };
}

const TIMESTAMP_CELL = /^"?(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}:\d{2}(?::\d{2}))/;

/** What reading every row with the suggested settings would do. */
interface TableScan {
  /** Rows after the header that are not comments and not a text footer. */
  readonly rows: number;
  /** Rows with an X value and at least one Y value. */
  readonly kept: number;
  /** Rows with an X value whose Y cells are only blank or a not-a-number code. */
  readonly gaps: number;
  /** Every numeric X value, in file order. */
  readonly xs: Float64Array;
  /** Lines (1-based, counting content lines) where a second table seems to start. */
  readonly restarts: readonly number[];
}

function scanTable(lines: readonly string[], layout: Separators, skipRows: number, xCol: number, yCols: readonly number[], names: readonly string[] | undefined): TableScan {
  const xLayout = columnDecimalLayout(layout, names?.[xCol]);
  const yLayouts = yCols.map((col) => columnDecimalLayout(layout, names?.[col]));
  const xs = new Float64Array(Math.max(0, lines.length - skipRows));
  const header = names?.join("\u0000");
  const restarts: number[] = [];
  let count = 0;
  let kept = 0;
  let gaps = 0;
  let unread = 0;
  let trailing = 0;
  let heading: { readonly line: number; readonly sure: boolean } | null = null;
  for (let i = skipRows; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const xCell = cellAt(line, layout, xCol);
    const x = xCell === undefined ? Number.NaN : parseTabularNumber(xCell, xLayout);
    if (!Number.isFinite(x)) {
      if (isCommentLine(line)) continue;
      unread += 1;
      trailing = /^\s*"?[^\d\s"+.-]/.test(line) ? trailing + 1 : 0;
      const cells = splitCells(line, layout);
      if (cells.some((cell) => cell !== "") && cells.every((cell) => cell === "" || !isTabularNumber(cell, layout))) {
        const repeated = header !== undefined && cells.join("\u0000") === header;
        heading = { line: i, sure: repeated || cells.filter((cell) => headerUnit(cell).unit !== null).length >= 2 };
      }
      continue;
    }
    let read = false;
    for (let y = 0; y < yCols.length && !read; y++) {
      const cell = cellAt(line, layout, yCols[y] ?? -1);
      read = cell !== undefined && Number.isFinite(parseTabularNumber(cell, yLayouts[y]));
    }
    if (heading && count > 0 && (heading.sure || x <= (xs[count - 1] ?? x))) restarts.push(heading.line + 1);
    heading = null;
    trailing = 0;
    xs[count] = x;
    count += 1;
    if (read) kept += 1;
    else if (yCols.every((col) => isGapCell(cellAt(line, layout, col) ?? ""))) gaps += 1;
    else unread += 1;
  }
  // Text after the last reading is a footer, not lost data.
  return { rows: kept + gaps + unread - trailing, kept, gaps, xs: xs.subarray(0, count), restarts };
}

function evaluateStructure(
  lines: readonly string[],
  separators: Separators,
  skipRows: number,
  xCol: number,
  yCols: readonly number[],
  numeric: readonly number[],
  reasons: string[],
): number {
  const sample = lines.slice(skipRows, skipRows + SAMPLE_LINES * 4).filter((line) => !isCommentLine(line)).slice(0, SAMPLE_LINES);
  if (sample.length === 0 || numeric.length < 2) {
    reasons.push("Could not find at least two numeric columns");
    return 0.1;
  }
  const reads = xCol >= 0 ? [xCol] : [];
  let cleanRows = 0;
  const widthCounts = new Map<number, number>();
  for (const line of sample) {
    const cells = splitCells(line, separators);
    if (reads.every((col) => isTabularNumber(cells[col] ?? "", separators)) && yCols.some((col) => isTabularNumber(cells[col] ?? "", separators))) {
      cleanRows += 1;
      const width = withoutTrailingNote(cells).length;
      widthCounts.set(width, (widthCounts.get(width) ?? 0) + 1);
    }
  }
  const validRatio = cleanRows / sample.length;
  const modalWidthCount = Math.max(0, ...widthCounts.values());
  const consistentRatio = cleanRows > 0 ? modalWidthCount / cleanRows : 0;

  if (validRatio >= 0.95 && consistentRatio >= 0.9) return 1.0;
  if (validRatio >= 0.75 && consistentRatio >= 0.75) {
    reasons.push("Some rows are malformed or have irregular column counts");
    return 0.75;
  }
  if (validRatio >= 0.5 && consistentRatio >= 0.75) {
    reasons.push("Some rows are malformed or incomplete");
    return 0.55;
  }
  reasons.push("Many rows do not match the detected separator");
  return 0.35;
}

function evaluateDataSanity(xs: Float64Array, hasGaps: boolean, reasons: string[]): number {
  if (xs.length < 2) {
    reasons.push("X column has fewer than two numeric values");
    return 0.25;
  }
  let min = Infinity;
  let max = -Infinity;
  let increasing = 0;
  let decreasing = 0;
  let prev = xs[0] ?? 0;
  for (const x of xs) {
    if (x < min) min = x;
    if (x > max) max = x;
    if (x > prev) increasing += 1;
    else if (x < prev) decreasing += 1;
    prev = x;
  }
  if (min === max) {
    reasons.push("All X values are identical");
    return 0.25;
  }
  if (increasing > 0 && decreasing > 0) {
    reasons.push("X values are not monotonic (will be sorted on import)");
    return 0.75;
  }
  if (hasGaps) {
    reasons.push("Sweep gaps detected — check 'Break lines at sweep gaps'");
    return 0.85;
  }
  return 1.0;
}

/** True when the values only rise or only fall; with `ties`, repeats in between are fine. */
function isMonotonic(xs: ArrayLike<number>, ties: boolean): boolean {
  let direction = 0;
  for (let i = 1; i < xs.length; i++) {
    const step = Math.sign((xs[i] ?? 0) - (xs[i - 1] ?? 0));
    if (step === 0) {
      if (ties) continue;
      return false;
    }
    if (direction !== 0 && step !== direction) return false;
    direction = step;
  }
  return ties || direction !== 0;
}

/** Points that disappear because another row has the same X (the import keeps the last one). */
function countRepeatedX(xs: Float64Array): number {
  if (xs.length < 2 || isMonotonic(xs, false)) return 0;
  const sorted = xs.slice().sort();
  let repeated = 0;
  for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) repeated += 1;
  return repeated;
}

function readColumn(lines: readonly string[], layout: Separators, skipRows: number, col: number, name: string | undefined): Float64Array {
  const colLayout = columnDecimalLayout(layout, name);
  const out = new Float64Array(Math.max(0, lines.length - skipRows));
  let count = 0;
  for (let i = skipRows; i < lines.length; i++) {
    const cell = cellAt(lines[i] ?? "", layout, col);
    const value = cell === undefined ? Number.NaN : parseTabularNumber(cell, colLayout);
    if (Number.isFinite(value)) { out[count] = value; count += 1; }
  }
  return out.subarray(0, count);
}

/** Header names that repeat the X column: the same name, or both the X of an X/Y pair. */
function repeatsX(header: string, xHeader: string): boolean {
  // pandas writes a second "Time (s)" as "Time (s).1".
  const key = (name: string) => name.trim().toLowerCase().replace(/\.\d+$/, "").replace(/\s+/g, " ");
  return key(header) === key(xHeader) || (PAIR_X_NAME.test(header) && PAIR_X_NAME.test(xHeader));
}

/** An unnamed column that only counts the rows (the pandas index, R row names). */
function isRowCounter(lines: readonly string[], layout: Separators, skipRows: number, col: number): boolean {
  const values = lines.slice(skipRows, skipRows + COLUMN_SAMPLE_ROWS).filter((line) => !isCommentLine(line)).map((line) => cellAt(line, layout, col) ?? "");
  const first = Number(values[0]?.replace(/"/g, ""));
  return values.length > 1 && (first === 0 || first === 1) && values.every((cell, idx) => cell !== "" && Number(cell.replace(/"/g, "")) === first + idx);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Guess every wizard setting and compute a 4-factor confidence score from the file text. */
export function detectTabular(text: string, lines: readonly string[] = contentLines(text)): TabularDetection {
  const separators = detectSeparators(lines);
  const skipRows = detectSkipRows(lines, separators);
  const headers = columnHeaders(lines, separators, skipRows);
  const numeric = numericColumns(lines, separators, skipRows, headers.length);
  const names = skipRows > 0 ? headerCells(lines, separators, skipRows) : undefined;
  const hasNames = skipRows > 0 && headers.some((header, idx) => header !== `Column ${idx + 1}`);
  const unnamed = (col: number) => hasNames && !names?.[col];
  /** What stops a guess from being trusted: each cap is an upper limit for the score and a reason to show. */
  const caps: { readonly limit: number; readonly reason: string }[] = [];
  const cap = (limit: number, reason: string) => { caps.push({ limit, reason }); };

  // X: pass 1 prefers frequency/time/angle columns; pass 2 checks electrical sweep axes; else first numeric column.
  const candidates = numeric.filter((col) => !(hasNames && (INDEX_NAME.test(headers[col] ?? "") || (unnamed(col) && isRowCounter(lines, separators, skipRows, col)))));
  const firstColumn = candidates[0];
  let xCol = numeric[0] ?? 0;
  let xMatch: XHeaderMatch | null = null;
  if (hasNames) {
    for (const col of numeric) {
      const found = primaryXFromHeader(headers[col] ?? "", col === firstColumn);
      if (found) { xCol = col; xMatch = found; break; }
    }
    if (!xMatch) {
      for (const [idx, col] of numeric.entries()) {
        const found = electricalXFromHeader(headers[col] ?? "", idx === 0);
        if (found) { xCol = col; xMatch = found; break; }
      }
    }
  }

  // An X column whose cells are not plain numbers: a date, "100 MHz", "1.500.000". Another column must not take its place.
  const unreadableX = headers.findIndex((header, col) => {
    if (numeric.includes(col) || (numeric[0] !== undefined && col > numeric[0] && !hasNames)) return false;
    const cell = lines.slice(skipRows, skipRows + 5).filter((line) => !isCommentLine(line)).map((line) => cellAt(line, separators, col) ?? "").find((value) => value !== "");
    if (cell === undefined || numeric.length === 0) return false;
    return TIMESTAMP_CELL.test(cell) || (hasNames && !unnamed(col) && primaryXFromHeader(header, col === 0) !== null);
  });
  if (unreadableX >= 0) {
    const sample = lines.slice(skipRows).map((line) => cellAt(line, separators, unreadableX) ?? "").find((value) => value !== "") ?? "";
    const what = `Column '${headers[unreadableX] ?? ""}' looks like X, but its values (such as '${sample.slice(0, 30)}') are not plain numbers`;
    if (xMatch && xMatch.category !== "electrical") {
      cap(0.5, what);
    } else {
      cap(0.15, `${what}. Pick the X column yourself`);
      xCol = -1;
      xMatch = null;
    }
  }

  const xHeader = hasNames && xCol >= 0 ? (headers[xCol] ?? "").trim() : "";
  const xNamed = hasNames && !unnamed(xCol) ? headerUnit(xHeader) : null;
  const xIsIndex = hasNames && (INDEX_NAME.test(xHeader) || (unnamed(xCol) && isRowCounter(lines, separators, skipRows, xCol)));
  // Nothing in the file says what X is measured in, or it says something that is not known here.
  const xUnitUnknown = xCol < 0 || (!xMatch && (xIsIndex || (xNamed?.unknown ?? null) !== null));

  const network = hasNames && xCol >= 0 ? detectSParameterNetwork(headers, numeric, xCol) : undefined;
  const freqXMatch = xMatch && xMatch.domain === "frequency" ? xMatch : null;
  const domainConfidence: "high" | "low" = network ? "high" : xMatch ? "high" : "low";
  const domain: TraceDomain = network
    ? "frequency"
    : xMatch
      ? xMatch.domain
      : xUnitUnknown
        ? "frequency"
        : guessDomainFromValues(lines, separators, skipRows, xCol, headers);

  const yCols: number[] = [];
  const counters: number[] = [];
  const repeated: number[] = [];
  let ownX = false;
  for (const col of numeric) {
    if (col === xCol) continue;
    if (hasNames && INDEX_NAME.test(headers[col] ?? "")) continue;
    if (unnamed(col) && (col < xCol || xCol < 0) && isRowCounter(lines, separators, skipRows, col)) { counters.push(col); continue; }
    if (xHeader !== "" && !unnamed(col) && col > xCol && repeatsX(headers[col] ?? "", xHeader)) {
      const own = readColumn(lines, separators, skipRows, col, names?.[col]);
      const main = readColumn(lines, separators, skipRows, xCol, names?.[xCol]);
      ownX = own.length !== main.length || own.some((value, idx) => value !== main[idx]);
      repeated.push(col);
      continue;
    }
    if (ownX) { repeated.push(col); continue; }
    yCols.push(col);
  }
  if (repeated.length > 0 && yCols.length > 0) {
    const dropped = repeated.filter((col) => !repeatsX(headers[col] ?? "", xHeader)).map((col) => `'${headers[col] ?? ""}'`);
    if (dropped.length > 0) cap(0.5, `${dropped.join(", ")} ${dropped.length === 1 ? "has its" : "have their"} own X column with other values, so ${dropped.length === 1 ? "it is" : "they are"} left out. Open the file again to import ${dropped.length === 1 ? "it" : "them"} with that X`);
  }

  // Unix time in milliseconds is easy to tell from seconds by its size.
  const scan = scanTable(lines, separators, skipRows, xCol, yCols.length > 0 ? yCols : [], names);
  const epochMs = !network && xMatch?.category === "time" && !xMatch.hasExplicitUnit && (scan.xs[0] ?? 0) > 1e11;
  const xUnitId = network
    ? (freqXMatch ? freqXMatch.unitId : "Hz")
    : xUnitUnknown ? "" : epochMs ? "ms" : (xMatch ? xMatch.unitId : baseXUnit(domain));
  const xUnit = findXUnit(xUnitId) ?? {
    id: baseXUnit(domain),
    factor: 1,
    base: baseXUnit(domain),
    name: baseXUnit(domain),
    category: domain === "time" ? ("time" as const) : ("frequency" as const),
    domain,
  };
  const detectedXLabel = network
    ? (freqXMatch ? freqXMatch.quantityLabel : "Frequency")
    : xCol < 0 ? "No X column" : xUnitUnknown ? "Unknown X unit"
    : (xMatch ? xMatch.quantityLabel : (domain === "time" ? "Time" : "Frequency"));

  // Y units. One unit for all columns only when every column names it; otherwise each column keeps its own.
  const yUnits = yCols.map((col) => (hasNames && !unnamed(col) ? headerUnit(headers[col] ?? "") : null));
  const knownYUnits = yUnits.flatMap((item) => (item?.unit ? [item.unit] : []));
  const foreignY = yCols.filter((_, idx) => yUnits[idx]?.unknown);
  const unlabelledY = yCols.filter((_, idx) => !yUnits[idx]?.unit && !yUnits[idx]?.unknown);
  const distinctYUnits = [...new Set(knownYUnits)];
  const assumedVolts = knownYUnits.length === 0 && foreignY.length === 0 && domain === "time";
  const pickedYUnitId = knownYUnits.length === 0
    ? (assumedVolts ? "V" : "")
    : distinctYUnits.length === 1 && knownYUnits.length === yCols.length ? distinctYUnits[0] : undefined;
  const yUnitObj = pickedYUnitId !== undefined ? findYUnit(pickedYUnitId) : undefined;

  const hasGaps = hasSeparatedBands(scan.xs);

  // 4-factor confidence scoring
  const reasons: string[] = [];
  const structure = evaluateStructure(lines, separators, skipRows, xCol, yCols, numeric, reasons);

  let xAxis: number;
  if (xMatch?.hasExplicitUnit) {
    xAxis = 1.0;
  } else if (xMatch) {
    xAxis = 0.6;
    reasons.push(`X column '${xHeader}' has no unit (assumed ${xUnit.id || "no unit"})`);
  } else if (xCol < 0) {
    xAxis = 0.25;
  } else if (hasNames) {
    xAxis = 0.35;
    reasons.push(xIsIndex
      ? `X column '${xHeader}' only counts samples; its unit is not known`
      : xNamed?.unknown
        ? `Unit '${xNamed.unknown}' of X column '${xHeader}' is not known here; no unit set`
        : `X column '${xHeader || `Column ${xCol + 1}`}' has no recognized unit or axis name (guessed ${detectedXLabel})`);
  } else {
    xAxis = 0.25;
    reasons.push(`No column headers; X axis and units are guessed from numbers`);
  }

  let yAxis: number;
  if (network) {
    yAxis = 1.0;
  } else if (yCols.length === 0) {
    yAxis = 0;
    reasons.push("No numeric Y columns found");
  } else if (!hasNames) {
    yAxis = 0.35;
  } else if (knownYUnits.length === yCols.length) {
    yAxis = 1.0;
  } else if (knownYUnits.length > 0) {
    yAxis = 0.9;
  } else {
    yAxis = 0.7;
  }

  const data = xCol < 0 ? 0.25 : evaluateDataSanity(scan.xs, hasGaps, reasons);

  // Limits on the score: a guess that would lose rows or mislabel data must not look certain.
  if (!network && hasNames && yCols.length > 0) {
    const quoted = (cols: readonly number[]) => cols.map((col) => `'${headers[col] ?? ""}'`).join(", ");
    if (foreignY.length > 0) cap(0.78, `Unit of ${quoted(foreignY)} is not known here; no unit set`);
    if (assumedVolts) cap(0.78, "Y column headers have no units (assumed V)");
    else if (knownYUnits.length === 0 && foreignY.length === 0) reasons.push("Y column headers have no units");
    else if (unlabelledY.length > 0) reasons.push(`No unit in ${quoted(unlabelledY)}; no unit set`);
  }
  const caseUnit = [...(xNamed ? [xNamed] : []), ...(network ? [] : yUnits)].find((item) => item?.caseMatters && item.unit);
  if (caseUnit?.unit) cap(0.78, `Unit read as ${caseUnit.unit} from its upper and lower case; check that it is not ${caseUnit.unit.startsWith("m") ? "mega" : "milli"}`);
  if (epochMs) cap(0.5, "X looks like Unix time; read as milliseconds");
  if (xNamed?.unknown?.includes("/")) cap(0.5, `X column '${xHeader}' is a rate or density, not an axis`);

  if (xCol >= 0 && yCols.length > 0) {
    if (scan.kept < 2) cap(0.3, "Fewer than two rows can be imported");
    const lost = scan.rows - scan.kept - scan.gaps;
    if (lost > 0) {
      const share = lost / Math.max(1, scan.rows);
      const reason = `${plural(lost, "row", "rows")} of ${scan.rows} cannot be read and will be skipped`;
      if (share > 0.1) cap(0.5, reason);
      else if (share > 0.02) cap(0.78, reason);
      else reasons.push(reason);
    }
    const merged = countRepeatedX(scan.xs);
    // S-parameter import refuses a frequency that does not increase, so nothing is lost there.
    if (merged > 0 && !network) {
      cap(merged / scan.xs.length > 0.1 ? 0.5 : 0.78, `${plural(merged, "row repeats", "rows repeat")} an X value: only the last reading of each X is kept, so ${plural(merged, "row", "rows")} of ${scan.xs.length} would be lost`);
    }
    const restart = scan.restarts[0];
    if (restart !== undefined) cap(0.5, `Another table starts at row ${restart}; its rows would be mixed into the same traces`);
    // Repeats and restarts already explain an X that jumps back.
    if (restart === undefined && merged / Math.max(1, scan.xs.length) <= 0.1 && !isMonotonic(scan.xs, true)) {
      const better = yCols.find((col) => isMonotonic(readColumn(lines, separators, skipRows, col, names?.[col]), false));
      if (better !== undefined) cap(0.5, `Column '${headers[better] ?? ""}' rises or falls steadily and X does not; it may be the real X`);
    }
    if (xMatch && firstColumn !== undefined && firstColumn < xCol) {
      cap(0.78, `X is '${xHeader}', not the first column '${headers[firstColumn] ?? ""}'; check it`);
    }
  }
  const sampleRows = lines.slice(skipRows, skipRows + SAMPLE_LINES).filter((line) => !isCommentLine(line)).map((line) => withoutTrailingNote(splitCells(line, separators)));
  if (names) {
    const filled = (cells: readonly string[]) => { let end = cells.length; while (end > 0 && cells[end - 1] === "") end--; return end; };
    const widest = Math.max(0, ...sampleRows.map((cells) => cells.length));
    const widestFilled = Math.max(0, ...sampleRows.map(filled));
    if (filled(names) > widest || filled(names) < widestFilled) {
      cap(0.5, `The header has ${plural(filled(names), "name", "names")} for ${plural(widestFilled, "column", "columns")}; names may sit on the wrong columns`);
    }
  }
  if (allowsDecimalComma(separators)) {
    const cells = sampleRows.flat().filter((cell) => isTabularNumber(cell, separators));
    if (cells.some((cell) => cell.includes(",")) && cells.some((cell) => cell.includes("."))) {
      cap(0.5, "Numbers use both ',' and '.'; one of them may separate thousands");
    }
  }

  let score = 0.25 * structure + 0.40 * xAxis + 0.15 * yAxis + 0.20 * data;
  if (!network && yCols.length === 0) score = Math.min(score, 0.15);
  else if (structure < 0.5) score = Math.min(score, 0.45);
  else if (xAxis <= 0.35) score = Math.min(score, hasNames ? 0.48 : 0.40);
  else if (xAxis <= 0.65 || structure <= 0.6) score = Math.min(score, 0.78);
  for (const { limit } of caps) score = Math.min(score, limit);
  reasons.push(...caps.map((item) => item.reason));
  const confidence = Math.max(0, Math.min(1, Math.round(score * 100) / 100));
  const confidenceLevel: ConfidenceLevel = confidence >= 0.8 ? "high" : confidence >= 0.55 ? "medium" : "low";

  return {
    confidenceLevel,
    domainConfidence,
    detectedXLabel,
    confidenceReasons: [...new Set(reasons)],
    confidenceFactors: { structure, xAxis, yAxis, data },
    config: {
      ...separators,
      ...(hasGaps && !network ? { breakSweepGaps: true } : {}),
      skipRows,
      xCol,
      yCols,
      xMult: xUnit.factor,
      yMult: yUnitObj?.factor ?? 1,
      xUnit: xUnit.id,
      ...(pickedYUnitId !== undefined ? { yUnit: yUnitObj?.id ?? pickedYUnitId } : {}),
      domain,
      confidence,
      headers,
      ...(network ? { network } : {}),
    },
  };
}

/** Suggest a line break only with two stable sample intervals on each side of a jump. */
function hasSeparatedBands(xs: Float64Array): boolean {
  const similar = (a: number, b: number) => Math.abs(a - b) <= Math.abs(a) * 0.05;
  for (let i = 5; i < xs.length; i++) {
    const gap = (xs[i - 2] ?? 0) - (xs[i - 3] ?? 0);
    const b = (xs[i - 3] ?? 0) - (xs[i - 4] ?? 0);
    const c = (xs[i - 1] ?? 0) - (xs[i - 2] ?? 0);
    // Rejects almost every step before the other two are looked at.
    if (!gap || !b || !c || Math.abs(gap) < 8 * Math.max(Math.abs(b), Math.abs(c))) continue;
    const a = (xs[i - 4] ?? 0) - (xs[i - 5] ?? 0);
    const d = (xs[i] ?? 0) - (xs[i - 1] ?? 0);
    if (a && d && Math.sign(b) === Math.sign(gap) && Math.sign(c) === Math.sign(gap) && similar(a, b) && similar(c, d)) return true;
  }
  return false;
}

/** Without a telling column name: dBm/dB columns or large evenly rising X values read as frequency. */
function guessDomainFromValues(lines: readonly string[], delimiter: RowLayout, skipRows: number, xCol: number, headers: readonly string[]): TraceDomain {
  if (headers.some((header) => /\bdbm?\b/i.test(header))) return "frequency";
  const xs: number[] = [];
  for (const line of lines.slice(skipRows, skipRows + 50)) {
    const cell = splitCells(line, delimiter)[xCol];
    if (cell === undefined) continue;
    const val = parseTabularNumber(cell, delimiter);
    if (Number.isFinite(val)) xs.push(val);
  }
  const first = xs[0];
  const last = xs[xs.length - 1];
  if (first === undefined || last === undefined || xs.length < 2) return "time";
  return first >= 0 && last >= 1e3 && (last - first) / (xs.length - 1) >= 1 ? "frequency" : "time";
}

/** Data rows the settings would read (every content line after the skipped ones). */
export function countDataRows(lines: readonly string[], skipRows: number): number {
  return Math.max(0, lines.length - Math.max(0, skipRows));
}
