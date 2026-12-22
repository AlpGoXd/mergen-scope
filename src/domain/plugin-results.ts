import type { AnalysisResult, ExportResult, PluginTraceInput } from '../types/plugin';
import { MAX_EXPORT_BYTES, MAX_PROGRESS_TEXT, makeUtf8Fits } from './plugin-api';
import { dataList, dataRecord, inspectPluginTypedArray, pluginValidationError } from './plugin-data-fields';
import { normalizePluginTraces } from './plugin-reading';

export type PluginResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
export type NormalizedAnalysisResult = Omit<AnalysisResult, 'traces'> & { readonly traces?: readonly PluginTraceInput[] };

function invalid(reason: string): never {
  throw new Error(reason);
}

function record(value: unknown): Record<string, unknown> {
  return dataRecord(value) ?? invalid('Expected an object.');
}

function list(value: unknown, max: number): unknown[] {
  return dataList(value, max) ?? invalid(`Expected a list with at most ${max} entries.`);
}

function finite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return invalid('Expected a finite number.');
  return value;
}

function text(value: unknown, label: string, max = 120): string {
  if (typeof value !== 'string') return invalid(`${label} must be text.`);
  return value.length <= max ? value : invalid(`${label} may contain at most ${max} characters.`);
}

function cell(value: unknown, label: string): string | number {
  return typeof value === 'string' ? text(value, label, 500) : finite(value);
}

function analysisTable(value: unknown): NonNullable<AnalysisResult['table']> {
  const { columns: headings, rows: entries } = record(value);
  const columns = list(headings, 20).map(heading => text(heading, 'Table heading'));
  const rows = list(entries, 1000).map((row) => {
    const cells = list(row, columns.length);
    if (cells.length !== columns.length) invalid('Table rows must match the column count.');
    return cells.map(value => cell(value, 'Table cell'));
  });
  return { columns, rows };
}

export function validateAnalysisResult(input: unknown): PluginResult<NormalizedAnalysisResult> {
  try {
    const { values, table, marks, bands, checks, traces, note } = record(input);
    const result: NormalizedAnalysisResult = {
      ...(values !== undefined ? { values: list(values, 40).map((entry) => {
        const { label, value, unit } = record(entry);
        return { label: text(label, 'Value label'), value: cell(value, 'Analysis value'), ...(unit !== undefined ? { unit: text(unit, 'Value unit') } : {}) };
      }) } : {}),
      ...(table !== undefined ? { table: analysisTable(table) } : {}),
      ...(marks !== undefined ? { marks: list(marks, 50).map((entry) => {
        const { x, label } = record(entry);
        return { x: finite(x), ...(label !== undefined ? { label: text(label, 'Mark label') } : {}) };
      }) } : {}),
      ...(bands !== undefined ? { bands: list(bands, 20).map((entry) => {
        const { from, to, label } = record(entry);
        const start = finite(from);
        const end = finite(to);
        if (start > end) invalid('Band start must not exceed its end.');
        return { from: start, to: end, ...(label !== undefined ? { label: text(label, 'Band label') } : {}) };
      }) } : {}),
      ...(checks !== undefined ? { checks: list(checks, 20).map((entry) => {
        const { label, status, detail } = record(entry);
        if (status !== 'pass' && status !== 'fail' && status !== 'unknown') return invalid('Invalid check status.');
        return { label: text(label, 'Check label'), status, ...(detail !== undefined ? { detail: text(detail, 'Check detail') } : {}) };
      }) } : {}),
      ...(traces !== undefined ? { traces: normalizePluginTraces(traces, 8, 0, false) } : {}),
      ...(note !== undefined ? { note: typeof note === 'string' && note.length <= 500
        ? note : invalid('Analysis note may contain at most 500 characters.') } : {}),
    };
    return { ok: true, value: result };
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, 'Invalid analysis result.') };
  }
}

const utf8Fits = makeUtf8Fits();
/** Checked before the name is cleaned, so a huge one cannot freeze the page. */
const MAX_EXPORT_FILE_NAME = 1000;

export function validateExportResult(input: unknown): PluginResult<ExportResult> {
  try {
    const { data, fileName } = record(input);
    if (fileName !== undefined && typeof fileName !== 'string') return invalid('Export file name must be text.');
    if (fileName !== undefined && fileName.length > MAX_EXPORT_FILE_NAME) {
      return invalid(`Export file name may contain at most ${MAX_EXPORT_FILE_NAME} characters.`);
    }
    if (typeof data === 'string') {
      if (!utf8Fits(data, MAX_EXPORT_BYTES)) return invalid('Export data exceeds 64 MiB.');
      return { ok: true, value: { data, ...(fileName !== undefined ? { fileName } : {}) } };
    }
    const view = inspectPluginTypedArray(data);
    if (view?.tag !== 'Uint8Array') return invalid('Export data must be text or a Uint8Array.');
    if (view.bytes > MAX_EXPORT_BYTES) return invalid('Export data exceeds 64 MiB.');
    const bytes = new Uint8Array(view.length);
    bytes.set(data as Uint8Array);
    return { ok: true, value: { data: bytes, ...(fileName !== undefined ? { fileName } : {}) } };
  } catch (error) {
    return { ok: false, reason: pluginValidationError(error, 'Invalid export result.') };
  }
}

export function validateDetectResult(input: unknown): PluginResult<boolean> {
  return typeof input === 'boolean' ? { ok: true, value: input }
    : { ok: false, reason: 'Parser detection must return true or false.' };
}

export interface PluginProgress {
  readonly fraction: number | null;
  readonly text?: string;
}

export function validatePluginProgress(fraction: unknown, text: unknown): PluginProgress | undefined {
  if (fraction !== null && (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1)) return undefined;
  if (text !== undefined && (typeof text !== 'string' || text.length > MAX_PROGRESS_TEXT)) return undefined;
  return { fraction, ...(text !== undefined ? { text } : {}) };
}
