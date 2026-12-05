import type { AnalysisTool } from '../../../types/registry-contract';
import { computeEye } from '../eye';
import { EYE_SHADINGS } from '../eye/colour-maps';
import { sourceVisibleRange, timeTraceOnly } from './shared';

const manual = { key: 'timing', values: ['manual'] };
const params = {
  levels: { kind: 'choice', title: 'Levels', defaultValue: 'auto', options: ['auto', 'nrz', 'pam4'] },
  timing: { kind: 'choice', title: 'Bit timing', defaultValue: 'auto', options: ['auto', 'manual'] },
  offsetPs: { kind: 'number', title: 'Offset', defaultValue: 0, shownWhen: manual },
  bitLengthPs: { kind: 'number', title: 'Bit length', defaultValue: 100, min: Number.MIN_VALUE, shownWhen: manual },
  clock: { kind: 'choice', title: 'Clock', defaultValue: 'pll', options: ['constant', 'pll'] },
  pllBandwidthMHz: { kind: 'number', title: 'Loop bandwidth', defaultValue: 0, min: 0, max: Number.MAX_VALUE / 1e6, shownWhen: { key: 'clock', values: ['pll'] } },
  uiShown: { kind: 'number', title: 'UI shown', defaultValue: 2, min: 1, max: 8, integer: true },
  range: { kind: 'choice', title: 'Range', defaultValue: 'all', options: ['all', 'visible'] },
  riseFall: { kind: 'choice', title: 'Rise and fall', defaultValue: '20-80', options: ['20-80', '10-90'] },
  shading: { kind: 'choice', title: 'Shading', defaultValue: 'trace-hue', options: EYE_SHADINGS.map(map => map.value) },
} as const;

export const eyeDiagramTool: AnalysisTool<typeof params, readonly [{ type: 'numbers'; units: Readonly<Record<string, string>> }, { type: 'eye' }]> = {
  kind: 'measure',
  meta: {
    id: 'eye-diagram', title: 'Eye diagram', description: 'Fold a time trace and measure the eye opening.',
    aliases: ['eye analysis', 'jitter', 'mask', 'bathtub'],
  },
  params,
  parameterUnits: { offsetPs: 'ps', bitLengthPs: 'ps', pllBandwidthMHz: 'MHz' },
  outputs: [{ type: 'numbers', units: {
    bitRate: 'Hz', offset: 's', bitLength: 's', eyeHeight: 'V', eyeAmplitude: 'V', snr: 'dB',
    eyeWidth: 'UI', jitterRms: 's', jitterPeakToPeak: 's', riseTime: 's', fallTime: 's', equalization: 'dB',
  } }, { type: 'eye' }],
  appliesTo: timeTraceOnly,
  compute: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace) return [];
    const range = p.range === 'visible' ? sourceVisibleRange(inputs, trace) : null;
    // Match the engine's capture limit before allocating paired sample arrays.
    const bounded = trace.data.length <= 10_000_000;
    const data = bounded && range
      ? trace.data.filter(point => point.freq >= range.left && point.freq <= range.right)
      : trace.data;
    const result = computeEye({
      time: bounded ? Float64Array.from(data, point => point.freq) : [],
      value: bounded ? Float64Array.from(data, point => point.amp) : [],
    }, {
      levels: p.levels, timing: p.timing, offsetS: p.offsetPs * 1e-12, bitLengthS: p.bitLengthPs * 1e-12,
      clock: p.clock, pllBandwidthHz: p.pllBandwidthMHz ? p.pllBandwidthMHz * 1e6 : undefined,
      uiShown: p.uiShown, riseFall: p.riseFall,
    });
    const { timing, measurements } = result;
    const values = {
      bitRate: timing?.bitRate, offset: timing?.offsetS, bitLength: timing?.bitLengthS,
      eyeHeight: measurements?.amplitude.eyeHeightV, eyeAmplitude: measurements?.amplitude.eyeAmplitudeV,
      qFactor: measurements?.amplitude.qFactor, snr: measurements?.amplitude.snrDb,
      eyeWidth: measurements?.timing.eyeWidthUI, jitterRms: measurements?.timing.jitterRmsS,
      jitterPeakToPeak: measurements?.timing.jitterPeakToPeakS, riseTime: measurements?.timing.riseTimeS,
      fallTime: measurements?.timing.fallTimeS, equalization: measurements?.equalization.ratioDb,
    };
    return [
      { type: 'numbers', values: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value ?? NaN])) },
      { type: 'eye', result },
    ];
  },
};
