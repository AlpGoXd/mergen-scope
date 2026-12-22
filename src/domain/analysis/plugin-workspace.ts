import type { AnalysisInstance } from '../../types/analysis-instance';
import type { FormValue } from '../../types/plugin';
import type { SavedPluginAnalysis } from '../../types/workspace-v5';
import { dataField, dataList, dataRecord } from '../plugin-data-fields';
import { validateAnalysisResult } from '../plugin-results';
import type { NormalizedAnalysisResult } from '../plugin-results';
import { makeUtf8Fits } from '../plugin-api';

export const MAX_PLUGIN_CARDS = 64;
const MAX_RESULT_BYTES = 256 * 1024;
const MAX_SAVED_POINTS = 16_384;
const fits = makeUtf8Fits();
const SLUG = '[a-z0-9][a-z0-9-]{0,63}';
const ANALYSIS_ID = new RegExp(`^${SLUG}/${SLUG}$`);
const FIELD_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;

function encodeResult(result: NormalizedAnalysisResult): SavedPluginAnalysis['result'] {
  const { traces, ...summary } = result;
  if (traces && traces.reduce((sum, trace) => sum + trace.x.length, 0) <= MAX_SAVED_POINTS) {
    const full = { ...summary, traces: traces.map(trace => ({ ...trace, x: Array.from(trace.x), y: Array.from(trace.y) })) };
    if (fits(JSON.stringify(full), MAX_RESULT_BYTES)) return full;
  }
  return fits(JSON.stringify(summary), MAX_RESULT_BYTES) ? summary : undefined;
}

export function savePluginAnalyses(analyses: readonly AnalysisInstance[]): SavedPluginAnalysis[] {
  return analyses.flatMap((card, position) => {
    if (!card.plugin) return [];
    const result = card.plugin.result && encodeResult(card.plugin.result);
    return [{
      id: card.id, analysisId: card.toolId, pluginName: card.plugin.name, title: card.plugin.title,
      source: card.source, params: card.params, collapsed: card.collapsed, position,
      ...(card.name !== undefined ? { name: card.name } : {}),
      ...(card.overlay === false ? { overlay: false } : {}),
      ...(result ? { result } : {}),
    }];
  });
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0;
}

function traceId(value: unknown): value is string | null {
  return value === null || text(value, 1024);
}

function readParams(raw: unknown): Record<string, FormValue> | undefined {
  const record = dataRecord(raw);
  if (!record) return undefined;
  const entries = Object.entries(record);
  if (entries.length > 40 || entries.some(([key, value]) => !FIELD_ID.test(key) || key === '__proto__'
    || !(typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
      || (typeof value === 'string' && value.length <= 500)))) return undefined;
  return Object.fromEntries(entries) as Record<string, FormValue>;
}

function readResult(raw: unknown): NormalizedAnalysisResult | undefined {
  const record = dataRecord(raw);
  if (!record) return undefined;
  if (record.traces !== undefined) {
    const traces = dataList(record.traces, 8);
    if (!traces) return undefined;
    let points = 0;
    for (const rawTrace of traces) {
      const trace = dataRecord(rawTrace);
      if (!trace || !Array.isArray(trace.x) || !Array.isArray(trace.y) || trace.x.length !== trace.y.length) return undefined;
      points += trace.x.length;
      if (points > MAX_SAVED_POINTS) return undefined;
    }
  }
  const checked = validateAnalysisResult(record);
  if (!checked.ok) return undefined;
  const encoded = encodeResult(checked.value);
  return encoded && (checked.value.traces === undefined || encoded.traces !== undefined) ? checked.value : undefined;
}

function readCard(record: Record<string, unknown>): AnalysisInstance | undefined {
  const { id, analysisId, pluginName, title, collapsed, name, overlay, result } = record;
  const source = dataRecord(record.source);
  const params = readParams(record.params);
  if (!text(id, 25) || !/^analysis-[1-9]\d*$/.test(id) || Number(id.slice(9)) >= Number.MAX_SAFE_INTEGER
    || !text(analysisId, 129) || !ANALYSIS_ID.test(analysisId)
    || !text(pluginName, 60) || !text(title, 60) || (name !== undefined && !text(name, 120))
    || typeof collapsed !== 'boolean' || (overlay !== undefined && typeof overlay !== 'boolean')
    || !params || !source || !traceId(source.traceId)
    || (source.secondTraceId !== undefined && !traceId(source.secondTraceId))) return undefined;
  const checked = result === undefined ? undefined : readResult(result);
  if (result !== undefined && !checked) return undefined;
  return {
    id, toolId: analysisId, collapsed, params, outputTraceId: null,
    source: { traceId: source.traceId, ...(source.secondTraceId !== undefined ? { secondTraceId: source.secondTraceId } : {}) },
    ...(name !== undefined ? { name } : {}), ...(overlay !== undefined ? { overlay } : {}),
    plugin: { name: pluginName, title, ...(checked ? { result: checked } : {}) },
  };
}

/** Skip a malformed card in isolation. Read at most the supported card count. */
export function mergePluginAnalyses(builtins: readonly AnalysisInstance[], raw: unknown): AnalysisInstance[] {
  if (!Array.isArray(raw)) return [...builtins];
  const ids = new Set(builtins.map(card => card.id));
  const positions = new Set<number>();
  const cards = new Map<number, AnalysisInstance>();
  const count = Math.min(raw.length, MAX_PLUGIN_CARDS);
  const slotCount = builtins.length + count;
  for (let i = 0; i < count; i += 1) {
    try {
      const item = dataRecord(dataField(raw, i));
      const position = item?.position;
      if (!item || typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0 || position >= slotCount) continue;
      positions.add(position);
      const card = readCard(item);
      if (!card || ids.has(card.id) || cards.has(position)) continue;
      ids.add(card.id);
      cards.set(position, card);
    } catch {
      // Non-data properties cannot be trusted.
    }
  }
  const merged: AnalysisInstance[] = [];
  let builtinIndex = 0;
  for (let i = 0; i < slotCount; i += 1) {
    const card = positions.has(i) ? cards.get(i) : builtins[builtinIndex++];
    if (card) merged.push(card);
  }
  return merged;
}
