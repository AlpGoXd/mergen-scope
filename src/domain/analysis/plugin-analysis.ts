import type { AnalysisDefinition, AnalysisInput, FormSchema, FormValues } from '../../types/plugin';
import type { Marker } from '../../types/marker';
import type { FileMetadata } from '../../types/file';
import type { Trace } from '../../types/trace';
import type { OverlayShape } from '../../types/registry-contract';
import type { TouchstoneNetwork } from '../../types/touchstone';
import { defaultFormValues, validateFormValues } from '../plugin-form';
import { touchstoneToPluginNetwork, traceToPluginInput } from '../plugin-conversion';
import { networkParameterKey } from '../plugin-reading';
import type { NormalizedAnalysisResult } from '../plugin-results';
import { resolveValue } from '../interpolation';
import { formatCrossingValue, significantStep } from './crossing-rows';

export function pluginTraceKind(trace: Trace): AnalysisDefinition['accepts'][number] {
  if (trace.family === 'network' || (trace.kind === 'raw' && trace.networkSource)) return 'network';
  return trace.domain === 'time' ? 'waveform' : 'spectrum';
}

export function pluginAnalysisReason(analysis: Pick<AnalysisDefinition, 'accepts'>, trace?: Trace | null): string | undefined {
  if (!trace) return 'Pick a source trace.';
  return analysis.accepts.includes(pluginTraceKind(trace)) ? undefined : `Needs a ${analysis.accepts.join(' or ')} trace.`;
}

export function pluginAnalysisParams(schema: FormSchema = {}, stored: FormValues) {
  const checked = validateFormValues(schema, stored);
  if (checked.ok) return { values: checked.values, reset: Object.keys(stored).some(key => !Object.hasOwn(checked.values, key)) };
  const accepted = Object.fromEntries(Object.entries(stored).filter(([key]) => !Object.hasOwn(checked.errors, key)));
  const repaired = validateFormValues(schema, accepted);
  return { values: repaired.ok ? repaired.values : defaultFormValues(schema), reset: true };
}

export function pluginSourceMarkers(source: Trace, markers: readonly Marker[]): AnalysisInput['markers'] {
  return markers.filter(marker => marker.trace === source.name).map(marker => ({
    x: marker.freq, y: marker.amp, ...(marker.label !== null ? { label: marker.label } : {}),
  }));
}

export function isPluginTraceLive(trace: Trace | undefined, traces: ReadonlyMap<string, Trace>, liveIds: readonly string[] = []): boolean {
  const seen = new Set<string>();
  const pending = trace ? [trace] : [];
  for (let item = pending.pop(); item; item = pending.pop()) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.kind === 'raw') {
      if (liveIds.includes(String(item.networkSource?.parentFileId ?? item.fileId))) return true;
    } else {
      for (const id of item.sourceTraceIds) {
        const source = traces.get(id);
        if (source) pending.push(source);
      }
    }
  }
  return false;
}

export function pluginAnalysisParameter(trace: Trace): string | undefined {
  if (trace.kind !== 'raw' || !trace.networkSource) return undefined;
  const { parameterLabel, family, parameterType, basis, row, col } = trace.networkSource;
  if (parameterLabel || basis === 'mixed-mode') return parameterLabel;
  const shownType = family ?? parameterType;
  return shownType && row !== undefined && col !== undefined ? networkParameterKey(shownType, row + 1, col + 1) : undefined;
}

export function buildPluginAnalysisInput(
  source: Trace,
  second: Trace | undefined,
  network: TouchstoneNetwork | undefined,
  markers: AnalysisInput['markers'],
  visibleRange: AnalysisInput['visibleRange'],
  fileMeta?: FileMetadata,
): AnalysisInput {
  const converted = network && touchstoneToPluginNetwork(network, source.file ?? source.dn ?? source.name, fileMeta);
  const parameter = pluginAnalysisParameter(source);
  return {
    trace: traceToPluginInput(source), markers,
    ...(second ? { secondTrace: traceToPluginInput(second) } : {}),
    ...(converted ? { network: converted } : {}),
    ...(parameter ? { parameter } : {}),
    ...(visibleRange ? { visibleRange } : {}),
  };
}

const shapeCache = new WeakMap<NormalizedAnalysisResult, WeakMap<Trace['data'], readonly OverlayShape[]>>();

export function pluginAnalysisShapes(result: NormalizedAnalysisResult, source: Trace): readonly OverlayShape[] {
  const { data } = source;
  let byData = shapeCache.get(result);
  if (!byData) {
    byData = new WeakMap();
    shapeCache.set(result, byData);
  }
  const cached = byData.get(data);
  if (cached) return cached;
  const first = data[0]?.freq;
  const last = data.at(-1)?.freq;
  if (first === undefined || last === undefined) return [];
  const shapes: OverlayShape[] = [];
  for (const band of result.bands ?? []) {
    const x1 = Math.max(first, band.from);
    const x2 = Math.min(last, band.to);
    if (x1 < x2) shapes.push({ kind: 'band', x1, x2, label: band.label });
  }
  for (const { x, label } of result.marks ?? []) {
    if (x < first || x > last) continue;
    const { y } = resolveValue(data, x, 'linear', false);
    shapes.push({ kind: 'dot', x, y, label });
  }
  byData.set(data, shapes);
  return shapes;
}

export function formatPluginAnalysisValue(value: number | string, unit?: string): string {
  return typeof value === 'number' ? formatCrossingValue(value, unit, significantStep(value, 6))
    : unit ? `${value} ${unit}` : value;
}
