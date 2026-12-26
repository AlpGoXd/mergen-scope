import type { AnalysisInstance } from '../../types/analysis-instance';
import type { AnalysisInputs, AnalysisOutput, AnalysisOutputDeclaration, AnalysisTool, ParameterSchema, ParameterValue } from '../../types/registry-contract';
import type { DerivedTrace, Trace } from '../../types/trace';
import { validateParameters } from './tool-contract';
import { getAnalysisTool, toolAppliesTo } from './tool-registry';
import { isIP3Label } from './ip3';
import { computeBinaryTraceMathData } from '../trace-ops';
import type { BinaryOp } from '../trace-ops';
import { alignAndCompute, describeStimulus } from './trace-math-align';
import type { MathFill, MathPoints } from './trace-math-align';
import { derived, sourceVisibleRange } from './tools/shared';
import { eyeAnalysisOutputs, shouldDeferEye } from './tools/eye-diagram';
import type { EyeResult } from './eye';
import { traceMathUnit } from '../trace-math-units';
import { isLogUnit } from '../units';

export type InstanceResult = { readonly outputs: readonly AnalysisOutput[]; readonly reason?: never } | { readonly outputs?: never; readonly reason: string };

export const BUILDING_EYE_REASON = 'Building eye…';

function unavailableSourceReason(trace: Trace | undefined): string | undefined {
  const reason = trace?.parameters?.['outputReason'];
  return trace?.data.length === 0 && typeof reason === 'string' ? reason : undefined;
}

export function namedTraceOutputs(toolId: string) {
  const outputs: readonly AnalysisOutputDeclaration[] = getAnalysisTool(toolId)?.outputs ?? [];
  return outputs.filter(output => output.type === 'trace' && output.key !== undefined);
}

export function analysisOutputIds(instance: AnalysisInstance): string[] {
  return [...(instance.outputTraceId ? [instance.outputTraceId] : []), ...Object.values(instance.outputTraceIds ?? {})];
}

/** IDs are allocated by the owning store; this helper has no global state. */
export function createInstance(id: string, toolId: string, source: AnalysisInstance['source'], params: Record<string, ParameterValue> = {}): AnalysisInstance | null {
  const tool = getAnalysisTool(toolId);
  if (!tool) return null;
  const validated = validateParameters(tool.params as ParameterSchema, params);
  if (!validated.valid) return null;
  return {
    id, toolId, params: { ...validated.values }, source: { ...source }, collapsed: false, outputTraceId: null,
    ...(namedTraceOutputs(toolId).length ? { outputTraceIds: {} } : {}),
    // closedEyeGroups stays unset until the user toggles a group; the card then opens only its first group.
    ...(toolId === 'eye-diagram' ? { ownedPaneId: null } : {}),
  };
}

export function updateParams(instance: AnalysisInstance, params: Record<string, ParameterValue>): AnalysisInstance {
  const tool = getAnalysisTool(instance.toolId);
  if (!tool) return instance;
  const validated = validateParameters(tool.params as ParameterSchema, { ...instance.params, ...params });
  return validated.valid ? { ...instance, params: { ...validated.values } } : instance;
}

export function setCollapsed(instance: AnalysisInstance, collapsed: boolean): AnalysisInstance {
  return instance.collapsed === collapsed ? instance : { ...instance, collapsed };
}

export function moveInstance(instances: readonly AnalysisInstance[], id: string, index: number): AnalysisInstance[] {
  const from = instances.findIndex(item => item.id === id);
  if (from < 0 || !Number.isFinite(index)) return [...instances];
  const next = [...instances];
  const [item] = next.splice(from, 1);
  if (item) next.splice(Math.max(0, Math.min(next.length, Math.trunc(index))), 0, item);
  return next;
}

/** Why a measurement came out empty, and what to change. */
const NOTHING_TO_MEASURE: Readonly<Record<string, string>> = {
  waveform: 'Too few samples in range to measure a waveform. Zoom out or choose Range: All.',
  harmonics: 'No tone to measure: the spectrum is too short or flat. Pick a spectrum with a tone, or change Fundamental.',
  bandwidth: 'The trace does not fall by Drop on both sides of its peak. Lower Drop, pick a wider trace, or set what Y is.',
  'antenna-far-field': 'An antenna cut needs at least 3 samples covering no more than 360°, with gain above zero. Pick an angle cut, or change the X unit if it is wrong.',
  'occupied-bandwidth': 'Too few samples with power to find the occupied bandwidth. Pick a spectrum with more points.',
  'channel-power': 'Too few samples to integrate. Pick a longer trace, or widen Bandwidth.',
  'noise-psd': 'Too few samples to estimate noise. Pick a longer trace, or enter the RBW.',
  ip3: 'IP3 needs F1, F2, IM3L and IM3U markers with finite levels. Place them again or use Auto-place markers.',
};

export function computeInstance(instance: AnalysisInstance, inputs: AnalysisInputs, eye?: EyeResult): InstanceResult {
  const registered = getAnalysisTool(instance.toolId);
  if (!registered) return { reason: 'Unknown analysis tool.' };
  // The schema is validated before calling the tool; its runtime value types are then guaranteed.
  const tool = registered as unknown as AnalysisTool<ParameterSchema>;
  const validated = validateParameters(tool.params, instance.params);
  if (!validated.valid) return { reason: 'Invalid analysis parameters.' };
  const primary = inputs.traces.find(trace => trace.id === instance.source.traceId);
  const second = inputs.traces.find(trace => trace.id === instance.source.secondTraceId);
  if (!primary && instance.toolId !== 'line-crossings' && instance.toolId !== 'ip3') return { reason: 'Select a source trace.' };
  if (instance.source.secondTraceId && !second) return { reason: 'Select a second source trace.' };
  const unavailable = tool.kind === 'math' ? unavailableSourceReason(primary) ?? unavailableSourceReason(second) : undefined;
  if (unavailable) return { reason: unavailable };
  if (primary) { const capability = toolAppliesTo(tool, primary); if (!capability.allowed) return { reason: capability.reason }; }
  if (second) { const capability = toolAppliesTo(tool, second); if (!capability.allowed) return { reason: capability.reason }; }
  if (instance.toolId === 'ip3' && !primary && inputs.markers) {
    const roleTraceNames = new Set(inputs.markers.filter(marker => isIP3Label(marker.label)).map(marker => marker.trace));
    for (const trace of inputs.traces) {
      if (!roleTraceNames.has(trace.name)) continue;
      const capability = toolAppliesTo(tool, trace);
      if (!capability.allowed) return { reason: capability.reason };
    }
  }
  let selected: readonly Trace[];
  if (instance.toolId === 'line-crossings') {
    const line = inputs.lines?.find(item => item.id === instance.source.lineId);
    const tracePaneMap = inputs.tracePaneMap;
    const scopedTraces = line && tracePaneMap
      ? inputs.traces.filter(trace => (!inputs.vis || inputs.vis[trace.name]) && line.paneIds.some(pid => tracePaneMap[trace.name]?.includes(pid)))
      : inputs.traces;
    const allowedTraces: Trace[] = [];
    let firstDenialReason: string | null = null;
    for (const trace of scopedTraces) {
      const traceCap = toolAppliesTo(tool, trace);
      if (traceCap.allowed) allowedTraces.push(trace);
      else if (firstDenialReason === null) firstDenialReason = traceCap.reason;
    }
    if (scopedTraces.length > 0 && allowedTraces.length === 0 && firstDenialReason !== null) {
      return { reason: firstDenialReason };
    }
    selected = allowedTraces;
  } else if (instance.toolId === 'equalizer') {
    const ctleTraceId = typeof validated.values['ctleTraceId'] === 'string' ? validated.values['ctleTraceId'] : '';
    const ctleTrace = ctleTraceId ? inputs.traces.find(trace => trace.id === ctleTraceId) : undefined;
    selected = [primary, ctleTrace].filter((trace): trace is Trace => trace !== undefined);
  } else if (instance.toolId === 'ip3' && !primary) {
    selected = inputs.traces.filter(trace => inputs.markers?.some(marker => isIP3Label(marker.label) && marker.trace === trace.name));
  } else {
    selected = [primary, second].filter((trace): trace is Trace => trace !== undefined);
  }
  // IP3 role markers (F1, F2, IM3L, IM3U) belong to one trace each, so a card only reads the markers on its own source.
  const markers = instance.toolId === 'ip3' && primary && inputs.markers ? inputs.markers.filter(marker => marker.trace === primary.name) : inputs.markers;
  const resolved: AnalysisInputs = { ...inputs, traces: selected, lineId: instance.source.lineId, ...(markers ? { markers } : {}) };
  const capability = tool.appliesToInputs?.(resolved, validated.values);
  if (capability && !capability.allowed) return { reason: capability.reason };
  if (instance.toolId === 'trace-math' && primary && second) {
    const operation = validated.values['operation'] as BinaryOp;
    const points = (validated.values['points'] || undefined) as MathPoints | undefined;
    const fill = (validated.values['fill'] || undefined) as MathFill | undefined;
    if (instance.outputTraceId && !points && !fill && !describeStimulus(primary, second).identical) {
      const computation = computeBinaryTraceMathData(primary.data, second.data, 'auto', operation);
      if (computation.error || !computation.data) return { reason: computation.error ?? 'No valid points to combine.' };
      return { outputs: [{ type: 'trace', trace: { ...derived(primary, computation.data, operation, { ...validated.values }, [primary.id, second.id]), units: { ...primary.units, y: traceMathUnit(primary.units.y, second.units.y, operation).unit } } }] };
    }
    const computation = alignAndCompute(primary, second, operation, points, fill);
    if ('reason' in computation) return { reason: computation.reason };
  }
  const outputs = eye && primary && instance.toolId === 'eye-diagram'
    ? eyeAnalysisOutputs(primary, eye, inputs.traceOutputKeys)
    : tool.compute(resolved, validated.values);
  if (instance.toolId === 'peak-table' && outputs.some(output => output.type === 'table' && output.rows.length === 0)) return { reason: 'No peaks found: the trace has no local maximum. Lower Minimum spacing or pick another trace.' };
  if (tool.kind === 'measure' && outputs.length === 0) {
    const view = inputs.visibleRange;
    return { reason: instance.toolId === 'range-stats' && validated.values['range'] === 'visible' && view && Number.isFinite(view.left) && Number.isFinite(view.right) && view.left < view.right && (primary?.data.length ?? 0) > 0
      ? 'No samples in the visible range: zoom out or choose Range: All.'
      : NOTHING_TO_MEASURE[instance.toolId] ?? 'Nothing to measure on this trace: it has too few finite samples. Pick another trace.' };
  }
  return { outputs };
}

/**
 * Trace fields no computation reads; they only label a trace. Everything else (samples, units, domain, parameters,
 * network data, fields added later) counts as an input, so an unknown field can only cause an extra recompute.
 */
const LABEL_FIELDS: ReadonlySet<string> = new Set(['name', 'dn', 'automaticDisplayName', 'file', 'fileName', 'paneId']);

/** Equal by value; shared objects (the usual case for sample arrays) are not walked. */
function sameData(a: unknown, b: unknown, ignore?: ReadonlySet<string>): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || ArrayBuffer.isView(a)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => ignore?.has(key) || (key in right && sameData(left[key], right[key])));
}

function sameTraceInput(a: Trace | undefined, b: Trace | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  // A renamed file also renames the file noted on a network trace's source.
  const unlabelled = (trace: Trace) => trace.kind === 'raw' && trace.networkSource
    ? { ...trace, networkSource: { ...trace.networkSource, fileName: undefined } } : trace;
  return sameData(unlabelled(a), unlabelled(b), LABEL_FIELDS);
}

/** Everything a created trace is computed from. */
interface ComputedFrom {
  readonly toolId: string;
  readonly params: AnalysisInstance['params'];
  readonly lineId: number | null | undefined;
  /** Source, second source, then any trace a parameter names (the Equalizer's CTLE trace). */
  readonly sources: readonly (Trace | undefined)[];
  /** The pane view the source is read through, for Range: Visible. */
  readonly range: ReturnType<typeof sourceVisibleRange>;
}

type OutputRecord = ComputedFrom & Pick<DerivedTrace, 'operationType' | 'parameters' | 'sourceTraceIds' | 'units'> & { readonly key: string | undefined };

/**
 * What each output's sample array was last computed from. Held by the array itself, so undo and redo find the record
 * of exactly the samples they bring back, and loaded workspaces (new arrays) are never trusted.
 */
const computedOutputs = new WeakMap<Trace['data'], OutputRecord>();

function computedFrom(instance: AnalysisInstance, inputs: AnalysisInputs): ComputedFrom | null {
  const tool = getAnalysisTool(instance.toolId);
  const validated = tool && validateParameters(tool.params as ParameterSchema, instance.params);
  if (!validated?.valid) return null;
  const find = (id: unknown) => inputs.traces.find(trace => trace.id === id);
  const source = find(instance.source.traceId);
  // Eye shading affects the rendered pane only.
  const params = Object.fromEntries(Object.entries(validated.values as AnalysisInstance['params'])
    .filter(([key]) => !(instance.toolId === 'eye-diagram' && key === 'shading')));
  return {
    toolId: instance.toolId, params, lineId: instance.source.lineId,
    sources: [source, find(instance.source.secondTraceId), ...Object.values(params).filter(value => typeof value === 'string' && value !== '').map(find)],
    range: params['range'] === 'visible' && source ? sourceVisibleRange(inputs, source) : null,
  };
}

function recordOutput(output: Trace, from: ComputedFrom, key: string | undefined): void {
  if (output.kind !== 'derived') return;
  const { data, operationType, parameters, sourceTraceIds, units } = output;
  computedOutputs.set(data, { ...from, key, operationType, parameters, sourceTraceIds, units });
}

/** The output already holds what computing from `from` would give. */
function isCurrentOutput(output: Trace, from: ComputedFrom, key: string | undefined): boolean {
  const record = computedOutputs.get(output.data);
  return output.kind === 'derived' && record !== undefined && record.key === key
    && record.operationType === output.operationType && record.parameters === output.parameters
    && record.sourceTraceIds === output.sourceTraceIds && record.units === output.units
    && record.toolId === from.toolId && record.lineId === from.lineId
    && record.range?.left === from.range?.left && record.range?.right === from.range?.right
    && sameData(record.params, from.params)
    && record.sources.length === from.sources.length
    && record.sources.every((trace, index) => sameTraceInput(trace, from.sources[index]));
}

/** Assign identity only at creation; later recomputation changes samples alone. */
export function makeAnalysisOutput(instance: AnalysisInstance, inputs: AnalysisInputs, id: string, name: string, key?: string, eye?: EyeResult): DerivedTrace | null {
  const result = computeInstance(instance, key === undefined ? inputs : { ...inputs, traceOutputKeys: [key] }, eye);
  const output = result.outputs?.find(item => item.type === 'trace' && item.key === key);
  if (!output || output.type !== 'trace' || output.trace.kind !== 'derived') return null;
  // A supplied eye result stands in for one still being built, so it is not this input's result.
  const from = eye ? null : computedFrom(instance, inputs);
  if (from) recordOutput(output.trace, from, key);
  return { ...output.trace, id, name, dn: name, analysisId: instance.id };
}

/**
 * A channel's short name for a derived name: "scope.csv ch1 (v)" → "CH1". Drops the file name (the card shows it)
 * and a trailing unit (an FFT is not in V), and takes the header's case back from the trace name when the
 * tabular importer lowercased it in the display name.
 */
export function shortTraceLabel(trace: Trace): string {
  const label = trace.dn || trace.name;
  const file = trace.file ?? '';
  let short = file && label.toLowerCase().startsWith(`${file.toLowerCase()} `) ? label.slice(file.length + 1) : label;
  if (short && short === short.toLowerCase()) {
    const at = trace.name.toLowerCase().indexOf(short);
    if (at >= 0) short = trace.name.slice(at, at + short.length);
  }
  return short.replace(/\s*\([^()]*\)\s*$/, '').trim() || label;
}

export function eyeCardNames(analyses: readonly AnalysisInstance[]): Map<string, string> {
  const names = new Map<string, string>();
  const counts = new Map<string | null, number>();
  for (const card of analyses) {
    if (card.toolId !== 'eye-diagram') continue;
    const sourceId = card.source.traceId;
    const count = (counts.get(sourceId) ?? 0) + 1;
    counts.set(sourceId, count);
    names.set(card.id, card.name ?? (count === 1 ? 'Eye diagram' : `Eye diagram ${count}`));
  }
  return names;
}

export function autoOutputName(instance: AnalysisInstance, traces: readonly Trace[], key?: string): string {
  const source = traces.find(trace => trace.id === instance.source.traceId);
  const a = source?.dn || source?.name || 'Trace';
  const named = key === undefined ? undefined : namedTraceOutputs(instance.toolId).find(item => item.key === key);
  if (named) return `${named.title} · ${source ? shortTraceLabel(source) : 'Trace'}`;
  if (instance.toolId === 'trace-math') {
    const second = traces.find(trace => trace.id === instance.source.secondTraceId);
    return `${a} ${traceMathSymbol(instance.params['operation'])} ${second?.dn || second?.name || 'Trace'}`;
  }
  if (instance.toolId === 'fft') return `FFT · ${source ? shortTraceLabel(source) : 'Trace'}`;
  if (instance.toolId === 'equalizer') return `EQ · ${source ? shortTraceLabel(source) : 'Trace'}`;
  if (instance.toolId === 'resample') return `${source ? shortTraceLabel(source) : 'Trace'} · resampled`;
  if (instance.toolId === 'smooth') {
    const method = instance.params['method'];
    const label = method === 'median-filter' ? 'Median' : method === 'savitzky-golay' ? 'SG' : method === 'none' ? 'None' : 'MA';
    const power = method === 'moving-average' && instance.params['average'] === 'power' && isLogUnit(source?.units.y) ? ' power' : '';
    return `${a} · smoothed · ${label} ${String(instance.params['window'] ?? 11)}${method === 'savitzky-golay' ? ` order ${String(instance.params['sgOrder'] ?? 2)}` : ''}${power}`;
  }
  const offset = Number(instance.params['offset'] ?? 0), scale = Number(instance.params['scale'] ?? 1);
  const unit = source?.units.y ? ` ${source.units.y}` : '';
  const parts = [offset !== 0 ? `offset ${offset > 0 ? '+' : ''}${offset}${unit}` : '', scale !== 1 ? `scale ×${scale}` : ''].filter(Boolean);
  return `${a} · ${parts.length ? parts.join(' · ') : 'offset 0'}`;
}

function traceMathSymbol(operation: unknown): string {
  return operation === 'subtract' ? '−' : operation === 'multiply' ? '×' : operation === 'divide' ? '÷' : '+';
}

/** The operation part of a generated name, including names stored with frozen traces. */
export function createdTraceOperationLabel(trace: DerivedTrace): string {
  const { dn, operationType, parameters } = trace;
  const name = parameters?.['analysisFrozen'] === true ? dn.replace(/ \(copy\)$/u, '') : dn;
  if (operationType === 'add' || operationType === 'subtract' || operationType === 'multiply' || operationType === 'divide') {
    const symbol = traceMathSymbol(operationType);
    return name.includes(` ${symbol} `) ? `A ${symbol} B` : dn;
  }
  if (parameters?.['transform'] === 'fft' && name.startsWith('FFT · ')) return 'FFT';
  if (parameters?.['transform'] === 'resample' && name.endsWith(' · resampled')) return 'Resampled';
  const named = namedTraceOutputs('eye-diagram').find(item => item.key === parameters?.['transform']);
  if (named && name.startsWith(`${named.title} · `)) return named.title;
  const operation = operationType === 'smooth'
    ? / · (smoothed · [^·]+)$/u.exec(name)?.[1]
    : operationType === 'offset' || operationType === 'scale'
      ? / · ((?:offset [^·]+ · )?scale ×[^·]+|offset [^·]+)$/u.exec(name)?.[1]
      : undefined;
  return operation ? operation.charAt(0).toUpperCase() + operation.slice(1) : dn;
}

export interface EyeOutputInputs {
  readonly params: AnalysisInstance['params'];
  readonly source: Trace;
  readonly range: ReturnType<typeof sourceVisibleRange>;
}

export interface EyeOutputDelivery {
  readonly instance: AnalysisInstance;
  readonly source: Trace;
  readonly range: EyeOutputInputs['range'];
  readonly result: InstanceResult;
}

function sameEyeOutputInputs(a: EyeOutputInputs, b: EyeOutputInputs): boolean {
  if (a.source !== b.source || a.range?.left !== b.range?.left || a.range?.right !== b.range?.right) return false;
  if (a.params === b.params) return true;
  // Shading affects the rendered pane only.
  const keys = new Set([...Object.keys(a.params), ...Object.keys(b.params)]);
  return [...keys].every(key => key === 'shading' || Object.is(a.params[key], b.params[key]));
}

export interface AnalysisOutputState {
  readonly analyses: readonly AnalysisInstance[];
  readonly traces: readonly Trace[];
  readonly derivedTraces: readonly Trace[];
  /** What the panes show, for outputs whose Range is Visible (FFT). */
  readonly view?: Pick<AnalysisInputs, 'paneRanges' | 'tracePaneMap'>;
  readonly deferLargeEyes?: boolean;
  readonly eyeOutputInputs?: ReadonlyMap<string, EyeOutputInputs>;
  readonly eyeResult?: EyeOutputDelivery;
}

/** Pane x ranges from the charts' reported views, for `AnalysisInputs.paneRanges`. */
export function paneRangesOf(
  views: Readonly<Record<string, { readonly x: readonly [number, number] | null }>>,
  prev?: Record<string, { left: number; right: number }>,
): Record<string, { left: number; right: number }> {
  const ranges: Record<string, { left: number; right: number }> = {};
  let same = prev !== undefined;
  let count = 0;
  for (const [paneId, view] of Object.entries(views)) {
    if (!view.x) continue;
    const [left, right] = view.x;
    count++;
    const prevRange = prev?.[paneId];
    if (prevRange && prevRange.left === left && prevRange.right === right) {
      ranges[paneId] = prevRange;
    } else {
      ranges[paneId] = { left, right };
      same = false;
    }
  }
  return same && prev && Object.keys(prev).length === count ? prev : ranges;
}

/** Some created output depends on what a pane shows, so a pan or zoom must recompute it. */
export function outputsFollowView(analyses: readonly AnalysisInstance[]): boolean {
  return analyses.some(instance => analysisOutputIds(instance).length > 0 && instance.params['range'] === 'visible');
}

/** True when any `range: 'visible'` output's source trace moved panes or had its pane X view change. */
export function visibleOutputSourceChanged(
  analyses: readonly AnalysisInstance[],
  traces: readonly Trace[],
  prevMap: Readonly<Record<string, readonly string[]>>,
  nextMap: Readonly<Record<string, readonly string[]>>,
  prevViews: Readonly<Record<string, { readonly x: readonly [number, number] | null }>>,
  nextViews: Readonly<Record<string, { readonly x: readonly [number, number] | null }>>,
): boolean {
  const traceById = new Map(traces.map(trace => [trace.id, trace]));
  for (const instance of analyses) {
    if (instance.params['range'] !== 'visible' || !analysisOutputIds(instance).length) continue;
    for (const id of [instance.source.traceId, instance.source.secondTraceId]) {
      if (!id) continue;
      const trace = traceById.get(id);
      if (!trace) continue;
      const prevPanes = prevMap[trace.name] ?? [];
      const nextPanes = nextMap[trace.name] ?? [];
      if (prevPanes.length !== nextPanes.length || prevPanes.some((p, i) => p !== nextPanes[i])) return true;
      for (const paneId of nextPanes) {
        const px = prevViews[paneId]?.x ?? null;
        const nx = nextViews[paneId]?.x ?? null;
        if (px === nx) continue;
        if (!px || !nx || px[0] !== nx[0] || px[1] !== nx[1]) return true;
      }
    }
  }
  return false;
}

export function recomputeOutputs(state: AnalysisOutputState) {
  const analyses = [...state.analyses];
  const derivedTraces = [...state.derivedTraces];
  const eyeOutputInputs = new Map<string, EyeOutputInputs>();
  const sources = new Map(state.traces.map(trace => [trace.id, trace]));
  for (const trace of derivedTraces) sources.set(trace.id, trace);
  const owners = new Map(analyses.flatMap((instance, index) => analysisOutputIds(instance).map(id => [id, index] as const)));
  const traceIndices = new Map(derivedTraces.map((trace, index) => [trace.id, index]));
  const visiting = new Set<number>();
  const done = new Set<number>();
  const visit = (index: number): void => {
    if (done.has(index) || visiting.has(index)) return;
    let instance = analyses[index];
    if (!instance) return;
    if (instance.outputTraceId && !traceIndices.has(instance.outputTraceId)) {
      const { autoName: _autoName, ...rest } = instance;
      instance = analyses[index] = { ...rest, outputTraceId: null };
    }
    const named = Object.entries(instance.outputTraceIds ?? {}).filter(([, id]) => traceIndices.has(id));
    if (named.length !== Object.keys(instance.outputTraceIds ?? {}).length) {
      instance = analyses[index] = { ...instance, outputTraceIds: Object.fromEntries(named) };
    }
    const single = instance.outputTraceId;
    const live = [...named, ...(single ? [[undefined, single] as const] : [])];
    if (!live.length) { done.add(index); return; }
    visiting.add(index);
    // The Equalizer's CTLE trace is an input too, but only while its form reads one.
    const ctle = instance.toolId === 'equalizer' && instance.params['ctleEnabled'] !== false && instance.params['ctleForm'] === 'from-trace'
      ? String(instance.params['ctleTraceId'] ?? '') : '';
    for (const id of [instance.source.traceId, instance.source.secondTraceId, ctle]) {
      const dependency = id ? owners.get(id) : undefined;
      if (dependency !== undefined) visit(dependency);
    }
    const missing = !instance.source.traceId || !sources.has(instance.source.traceId) || (instance.toolId === 'trace-math' && (!instance.source.secondTraceId || !sources.has(instance.source.secondTraceId))) || (ctle !== '' && !sources.has(ctle));
    // A single output whose input was removed stays frozen. With its inputs present, a failed recompute empties it.
    if (!missing || named.length) {
      const traces = [...sources.values()];
      const inputs = { traces, ...state.view, traceOutputKeys: named.map(([key]) => key) };
      const source = instance.source.traceId ? sources.get(instance.source.traceId) : undefined;
      let result: InstanceResult;
      let from: ComputedFrom | null = null;
      // Nothing the outputs are computed from changed: keep their samples and only refresh names below.
      let kept = false;
      if (state.deferLargeEyes && instance.toolId === 'eye-diagram' && source
        && shouldDeferEye(source, inputs, instance.params['range'])) {
        const range = instance.params['range'] === 'visible' ? sourceVisibleRange(inputs, source) : null;
        const current = { params: instance.params, source, range };
        const delivery = state.eyeResult;
        const previous = state.eyeOutputInputs?.get(instance.id);
        if (delivery?.instance.id === instance.id && sameEyeOutputInputs(current, {
          params: delivery.instance.params, source: delivery.source, range: delivery.range,
        })) {
          eyeOutputInputs.set(instance.id, previous && sameEyeOutputInputs(current, previous) ? previous : current);
          result = delivery.result;
        } else if (previous && sameEyeOutputInputs(current, previous)) {
          eyeOutputInputs.set(instance.id, previous);
          visiting.delete(index);
          done.add(index);
          return;
        } else {
          result = { reason: BUILDING_EYE_REASON };
        }
      } else {
        from = computedFrom(instance, inputs);
        const current = from;
        kept = current !== null && live.every(([key, id]) => {
          const output = derivedTraces[traceIndices.get(id) ?? -1];
          return output !== undefined && isCurrentOutput(output, current, key);
        });
        result = kept ? { outputs: [] } : computeInstance(instance, inputs);
      }
      for (const [key, id] of live) {
        const outputIndex = traceIndices.get(id);
        if (outputIndex === undefined) continue;
        const old = derivedTraces[outputIndex];
        if (old?.kind !== 'derived') continue;
        const output = result.outputs?.find(item => item.type === 'trace' && item.key === key);
        const metadata = kept ? old : output?.type === 'trace' && output.trace.kind === 'derived' ? output.trace : {
          ...old, data: [], parameters: { transform: old.parameters?.['transform'], outputReason: result.reason ?? 'No data is available.' },
        };
        const data = metadata.data;
        const unchanged = data === old.data || (data.length === old.data.length
          && data.every((point, i) => point.freq === old.data[i]?.freq && point.amp === old.data[i]?.amp));
        const sameMetadata = metadata === old || JSON.stringify([old.operationType, old.parameters, old.sourceTraceIds, old.units]) === JSON.stringify([metadata.operationType, metadata.parameters, metadata.sourceTraceIds, metadata.units]);
        const previousName = key === undefined ? instance.autoName : old.automaticDisplayName;
        const sourcePresent = instance.source.traceId && sources.has(instance.source.traceId);
        const autoName = key !== undefined && !sourcePresent && previousName ? previousName : autoOutputName(instance, traces, key);
        const dn = old.dn === previousName ? autoName : old.dn;
        if (key === undefined && instance.autoName !== autoName) analyses[index] = { ...instance, autoName };
        const updated = unchanged && sameMetadata && dn === old.dn && (key === undefined || previousName === autoName) ? old : {
          ...old, dn, data, operationType: metadata.operationType, parameters: metadata.parameters,
          sourceTraceIds: metadata.sourceTraceIds, units: metadata.units,
          ...(key === undefined ? {} : { automaticDisplayName: autoName }),
        };
        if (from && !kept) recordOutput(updated, from, key);
        derivedTraces[outputIndex] = updated;
        sources.set(updated.id, updated);
      }
    }
    visiting.delete(index);
    done.add(index);
  };
  analyses.forEach((_, index) => visit(index));
  const previous = state.eyeOutputInputs;
  const sameInputs = (previous?.size ?? 0) === eyeOutputInputs.size
    && [...eyeOutputInputs].every(([id, inputs]) => previous?.get(id) === inputs);
  return { analyses, derivedTraces, eyeOutputInputs: sameInputs ? previous : eyeOutputInputs.size ? eyeOutputInputs : undefined };
}
