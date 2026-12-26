import type { AnalysisTool } from '../../../types/registry-contract';
import type { Trace } from '../../../types/trace';
import { calcIP3FromPoints, getIP3PointsFromMarkers, isIP3Label, isIp3LevelUnit } from '../ip3';
import { readDbm, readKind, VALUE_KIND_OPTIONS, warn } from '../assumed-units';
import type { DbmReading } from '../assumed-units';
import { allowed, anyTrace, denied } from './shared';

const params = {
  gain: { kind: 'number', title: 'Gain', defaultValue: 0 },
  levels: { kind: 'choice', title: 'Levels are', defaultValue: 'auto', options: VALUE_KIND_OPTIONS },
} as const;

/** Tone levels in a dB unit are used as they are; anything else is converted to dBm. */
function reading(trace: Trace, choice: (typeof VALUE_KIND_OPTIONS)[number], shared: boolean): DbmReading {
  const unit = trace.units.y?.trim() ?? '';
  const { kind } = readKind(trace, choice);
  if (kind === 'db' && shared && isIp3LevelUnit(unit)) return { convert: value => value, unit, warning: null };
  return readDbm(trace, choice);
}

export const ip3Tool: AnalysisTool<typeof params> = {
  kind: 'measure', acceptsEnvelope: 'max', cardGuidesInputs: true, meta: { id: 'ip3', title: 'IP3', description: 'Calculate third-order intercept from role markers.' }, params, parameterUnits: { gain: 'dB' },
  outputs: [{ type: 'numbers' }], appliesTo: anyTrace,
  appliesToInputs: inputs => calcIP3FromPoints(getIP3PointsFromMarkers([...(inputs.markers ?? [])])) ? allowed : denied('Place F1, F2, IM3L and IM3U markers'),
  compute: (inputs, p) => {
    const markers = (inputs.markers ?? []).filter(marker => isIP3Label(marker.label));
    const traceOf = (name: string) => inputs.traces.find(trace => trace.name === name) ?? inputs.traces[0];
    const shared = new Set(markers.map(marker => traceOf(marker.trace)?.units.y ?? '')).size <= 1;
    const warnings = new Set<string>();
    let unit = 'dBm';
    const converted = markers.map(marker => {
      const trace = traceOf(marker.trace);
      if (!trace) return marker;
      const read = reading(trace, p.levels, shared);
      unit = shared ? read.unit : 'dBm';
      if (read.warning) warnings.add(read.warning);
      return { ...marker, amp: read.convert(marker.amp) };
    });
    const r = calcIP3FromPoints(getIP3PointsFromMarkers(converted));
    return r ? [{ type: 'numbers', values: { ...r, iip3: r.oip3_avg - p.gain }, unit }, ...[...warnings].map(warn)] : [];
  },
};
