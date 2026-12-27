// What tools that accept a min-max display envelope read from it, and the sentence that says which.
import type { AnalysisInputs } from '../../types/registry-contract';
import type { DataPoint, Trace } from '../../types/trace';
import { isEnvelopeTrace } from '../trace-model';

/** max = upper envelope; mid = halfway between min and max; extremes = every stored min and max sample; pointwise = each point mapped on its own, so the result is exact and still an envelope. */
export type EnvelopeUse = 'max' | 'mid' | 'extremes' | 'pointwise';

/** The stored points come in min/max pairs: one point per pair. */
function reduceEnvelope(data: readonly DataPoint[], use: 'max' | 'mid'): DataPoint[] {
  const out: DataPoint[] = [];
  for (let i = 0; i < data.length; i += 2) {
    const a = data[i], b = data[i + 1] ?? a;
    if (!a || !b) continue;
    out.push(use === 'max' ? (b.amp > a.amp ? b : a) : { freq: (a.freq + b.freq) / 2, amp: (a.amp + b.amp) / 2 });
  }
  return out;
}

const SENTENCE: Readonly<Record<EnvelopeUse, string>> = {
  max: 'the max (upper) envelope was used',
  mid: 'the middle between min and max was used',
  pointwise: '',
  extremes: 'maximum and minimum are read from the stored max and min samples, any average is their middle',
};

const cache = new WeakMap<readonly DataPoint[], Partial<Record<'max' | 'mid', DataPoint[]>>>();
function reduced(data: readonly DataPoint[], use: 'max' | 'mid'): DataPoint[] {
  const entry = cache.get(data) ?? {};
  cache.set(data, entry);
  return entry[use] ??= reduceEnvelope(data, use);
}

/** The inputs a tool computes from, and the warning to attach (null when no input is an envelope). */
export function readEnvelopes(inputs: AnalysisInputs, use: EnvelopeUse): { inputs: AnalysisInputs; warning: string | null } {
  const envelopes = inputs.traces.filter(isEnvelopeTrace);
  const first = envelopes[0];
  if (!first || use === 'pointwise') return { inputs, warning: null };
  const warning = `Display envelope of ${first.envelopeOf} samples: ${SENTENCE[use]}. Re-import with Keep all for exact values.`;
  if (use === 'extremes') return { inputs, warning };
  const byName = new Map<string, DataPoint[]>(envelopes.map(trace => [trace.name, reduced(trace.data, use)]));
  const traces: Trace[] = inputs.traces.map(trace => {
    const data = byName.get(trace.name);
    return data ? { ...trace, data } : trace;
  });
  // Markers on an envelope may sit on a min sample: read the envelope at the same X.
  const markers = inputs.markers?.map(marker => {
    const data = byName.get(marker.trace);
    const near = data?.reduce((best, point) => Math.abs(point.freq - marker.freq) < Math.abs(best.freq - marker.freq) ? point : best);
    return near ? { ...marker, amp: near.amp } : marker;
  });
  return { inputs: { ...inputs, traces, ...(markers ? { markers } : {}) }, warning };
}
