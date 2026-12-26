import type { AnalysisTool, OverlayShape } from '../../../types/registry-contract';
import { measureWaveform } from '../waveform';
import { sliceTraceToRange } from '../range-stats';
import { warn } from '../assumed-units';
import { secondsPer, waveformCapability, xAssumption } from '../x-rules';
import { sourceVisibleRange } from './shared';

const params = { range: { kind: 'choice', title: 'Range', defaultValue: 'visible', options: ['visible', 'all'] } } as const;
const value = (v: number | null): number => v ?? NaN;

export const waveformTool: AnalysisTool<typeof params> = {
  kind: 'measure', meta: { id: 'waveform', title: 'Waveform', description: 'Frequency, levels, edges and duty cycle.' }, params,
  outputs: [{ type: 'numbers' }, { type: 'shapes' }], appliesTo: waveformCapability,
  compute: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace) return [];
    const inRange = sliceTraceToRange(trace.data, p.range === 'visible' ? sourceVisibleRange(inputs, trace) : null);
    const seconds = secondsPer(trace);
    const r = measureWaveform(seconds === 1 ? inRange : inRange.map(point => ({ freq: point.freq * seconds, amp: point.amp })));
    if (!r) return [];
    const assumption = xAssumption(trace, 'time');
    const shapes: OverlayShape[] = [];
    // Outlines only: the 10 % and 90 % levels around one rising edge, and one measured period.
    const edge = r.risingEdge;
    if (edge) {
      const pad = Math.max(edge.t90 - edge.t10, (r.period ?? 0) / 4);
      const x1 = (edge.t10 - pad) / seconds, x2 = (edge.t90 + pad) / seconds;
      shapes.push({ kind: 'level', x1, x2, y: r.low }, { kind: 'level', x1, x2, y: r.high });
    }
    if (r.periodSpan) shapes.push({ kind: 'band', x1: r.periodSpan.start / seconds, x2: r.periodSpan.end / seconds });
    return [
      { type: 'numbers', values: {
        frequency: value(r.frequency), period: value(r.period), vpp: r.vpp, max: r.max, min: r.min, mean: r.mean, rms: r.rms,
        riseTime: value(r.riseTime), fallTime: value(r.fallTime), overshoot: value(r.overshoot), dutyCycle: value(r.dutyCycle), count: r.count,
      } },
      ...(shapes.length ? [{ type: 'shapes' as const, shapes }] : []),
      ...(r.noisy ? [warn(r.noisy === 'timing' ? 'Noisy signal: frequency, duty cycle and edge times are read from a smoothed copy, and overshoot includes noise. Check them on a smoothed trace.'
        : r.noisy === 'levels' ? 'Noisy signal: rise and fall time may read short, and overshoot includes noise peaks.'
          : 'Noisy signal: overshoot includes noise peaks.')] : []),
      ...(assumption ? [warn(assumption)] : []),
    ];
  },
};
