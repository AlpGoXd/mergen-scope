import type { AnalysisOutput, AnalysisTool, ParameterValues } from '../../../types/registry-contract';
import type { DataPoint, Trace } from '../../../types/trace';
import {
  BIT_RATE_MODES,
  CTLE_FORMS,
  CTLE_GAIN_REF_MODES,
  CTLE_PRESET_IDS,
  FFE_SHORTCUT_IDS,
  FFE_SPACINGS,
  computeEqualizer,
  defaultFfeWeights,
  serializeFfeWeights,
} from '../equalizer';
import type { EqualizerOutcome, EqualizerParams } from '../equalizer';
import { allowed, denied, derived, timeTraceOnly } from './shared';

const DEFAULT_FFE_WEIGHTS_TEXT = serializeFfeWeights(defaultFfeWeights());

const params = {
  bitRateMode: { kind: 'choice', title: 'Bit rate mode', defaultValue: 'auto', options: BIT_RATE_MODES },
  bitRateGbps: { kind: 'number', title: 'Bit rate', defaultValue: 10, min: 1e-6 },
  ctleEnabled: { kind: 'boolean', title: 'CTLE', defaultValue: true },
  ctlePreset: { kind: 'choice', title: 'Preset', defaultValue: 'none', options: CTLE_PRESET_IDS },
  ctleForm: { kind: 'choice', title: 'Form', defaultValue: 'peaking', options: CTLE_FORMS },
  ctlePeakingDb: { kind: 'number', title: 'Peaking', defaultValue: 6, min: 0, max: 40 },
  ctlePeakFreqHz: { kind: 'number', title: 'Peak frequency', defaultValue: 0, min: 0 },
  ctleSecondPoleHz: { kind: 'number', title: 'Second pole', defaultValue: 0, min: 0 },
  ctleDcGainDb: { kind: 'number', title: 'DC gain', defaultValue: -6, min: -60, max: 40 },
  ctleZeroHz: { kind: 'number', title: 'Zero', defaultValue: 650e6, min: 1 },
  ctlePole1Hz: { kind: 'number', title: 'Pole 1', defaultValue: 1.95e9, min: 1 },
  ctlePole2Hz: { kind: 'number', title: 'Pole 2', defaultValue: 5e9, min: 1 },
  ctleZerosText: { kind: 'text', title: 'Zeros (Hz)', defaultValue: '650M' },
  ctlePolesText: { kind: 'text', title: 'Poles (Hz)', defaultValue: '1.95G, 5G' },
  ctleGainDb: { kind: 'number', title: 'Gain', defaultValue: -3.5, min: -60, max: 40 },
  ctleGainRefMode: { kind: 'choice', title: 'Gain at', defaultValue: 'dc', options: CTLE_GAIN_REF_MODES },
  ctleGainRefFreqHz: { kind: 'number', title: 'Reference frequency', defaultValue: 2.5e9, min: 1 },
  ffeEnabled: { kind: 'boolean', title: 'FFE', defaultValue: false },
  ffeShortcut: { kind: 'choice', title: 'Shortcut', defaultValue: 'deemph-3.5', options: FFE_SHORTCUT_IDS },
  ffePreTaps: { kind: 'number', title: 'Pre-cursor taps', defaultValue: 1, min: 0, max: 4, integer: true },
  ffePostTaps: { kind: 'number', title: 'Post-cursor taps', defaultValue: 1, min: 0, max: 8, integer: true },
  ffeWeightsText: { kind: 'text', title: 'Tap weights', defaultValue: DEFAULT_FFE_WEIGHTS_TEXT },
  ffeSpacing: { kind: 'choice', title: 'Tap spacing', defaultValue: '1ui', options: FFE_SPACINGS },
  ffeNormalize: { kind: 'boolean', title: 'Normalize', defaultValue: true },
} as const;

export type EqualizerToolParams = ParameterValues<typeof params>;

interface CachedEntry {
  readonly key: string;
  readonly outcome: EqualizerOutcome;
}

const outcomeCache = new WeakMap<readonly DataPoint[], CachedEntry>();

function cacheKey(p: EqualizerToolParams): string {
  return [
    p.bitRateMode, p.bitRateGbps,
    p.ctleEnabled, p.ctleForm, p.ctlePeakingDb, p.ctlePeakFreqHz, p.ctleSecondPoleHz,
    p.ctleDcGainDb, p.ctleZeroHz, p.ctlePole1Hz, p.ctlePole2Hz,
    p.ctleZerosText, p.ctlePolesText, p.ctleGainDb, p.ctleGainRefMode, p.ctleGainRefFreqHz,
    p.ffeEnabled, p.ffePreTaps, p.ffePostTaps, p.ffeWeightsText, p.ffeSpacing, p.ffeNormalize,
  ].join('|');
}

export function equalizerParamsFromTool(p: EqualizerToolParams): EqualizerParams {
  return {
    bitRateMode: p.bitRateMode,
    bitRateGbps: p.bitRateGbps,
    ctleEnabled: p.ctleEnabled,
    ctleForm: p.ctleForm,
    ctlePeakingDb: p.ctlePeakingDb,
    ctlePeakFreqHz: p.ctlePeakFreqHz,
    ctleSecondPoleHz: p.ctleSecondPoleHz,
    ctleDcGainDb: p.ctleDcGainDb,
    ctleZeroHz: p.ctleZeroHz,
    ctlePole1Hz: p.ctlePole1Hz,
    ctlePole2Hz: p.ctlePole2Hz,
    ctleZerosText: p.ctleZerosText,
    ctlePolesText: p.ctlePolesText,
    ctleGainDb: p.ctleGainDb,
    ctleGainRefMode: p.ctleGainRefMode,
    ctleGainRefFreqHz: p.ctleGainRefFreqHz,
    ffeEnabled: p.ffeEnabled,
    ffePreTaps: p.ffePreTaps,
    ffePostTaps: p.ffePostTaps,
    ffeWeightsText: p.ffeWeightsText,
    ffeSpacing: p.ffeSpacing,
    ffeNormalize: p.ffeNormalize,
  };
}

export function cachedEqualizerOutcome(trace: Trace, p: EqualizerToolParams): EqualizerOutcome {
  const key = cacheKey(p);
  const cached = outcomeCache.get(trace.data);
  if (cached && cached.key === key) return cached.outcome;
  const outcome = computeEqualizer(trace.data, equalizerParamsFromTool(p));
  outcomeCache.set(trace.data, { key, outcome });
  return outcome;
}

export const equalizerTool: AnalysisTool<typeof params> = {
  kind: 'math',
  meta: {
    id: 'equalizer',
    title: 'Equalizer',
    description: 'Apply CTLE and FFE equalization to a time trace.',
    aliases: ['eq', 'ctle', 'ffe', 'de-emphasis', 'peaking'],
  },
  params,
  outputs: [{ type: 'numbers' }, { type: 'trace' }],
  appliesTo: timeTraceOnly,
  appliesToInputs: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace || !p) return allowed;
    const outcome = cachedEqualizerOutcome(trace, p);
    return outcome.ok ? allowed : denied(outcome.reason);
  },
  compute: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace) return [];
    const outcome = cachedEqualizerOutcome(trace, p);
    if (!outcome.ok) return [];
    const outTrace = derived(trace, outcome.data, 'derived', { ...p, transform: 'equalizer' });
    const outputs: readonly AnalysisOutput[] = [
      {
        type: 'numbers',
        values: {
          bitRateHz: outcome.bitRateHz,
          nyquistHz: outcome.nyquistHz,
          nyquistGainDb: outcome.nyquistGainDb,
          droppedSettlingUi: outcome.droppedSettlingUi,
          resampled: outcome.resampled ? 1 : 0,
          lowSampleRateWarning: outcome.lowSampleRateWarning ? 1 : 0,
        },
      },
      {
        type: 'trace',
        trace: {
          ...outTrace,
          domain: 'time',
          family: trace.family,
          isUniform: true,
          units: { ...trace.units },
        },
      },
    ];
    return outputs;
  },
};
