import { findYUnit } from '../../import-units';
import type { AnalysisOutput, AnalysisTool, ParameterValues } from '../../../types/registry-contract';
import type { DataPoint, Trace } from '../../../types/trace';
import {
  BIT_RATE_MODES,
  CTLE_FORMS,
  CTLE_GAIN_REF_MODES,
  CTLE_PRESET_IDS,
  DFE_MODES,
  FFE_SHORTCUT_IDS,
  FFE_SPACINGS,
  MAX_DFE_TAPS,
  TRACE_PHASE_MODES,
  TRACE_RESPONSE_SCALES,
  computeEqualizer,
  defaultDfeTapsMv,
  defaultFfeWeights,
  serializeDfeTapsMv,
  serializeFfeWeights,
} from '../equalizer';
import type { EqualizerOutcome, EqualizerParams } from '../equalizer';
import { allowed, denied, derived, timeTraceOnly } from './shared';
import { secondsPer } from '../x-rules';

const DEFAULT_FFE_WEIGHTS_TEXT = serializeFfeWeights(defaultFfeWeights());
const DEFAULT_DFE_TAPS_TEXT = serializeDfeTapsMv(defaultDfeTapsMv(1));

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
  ctleTraceId: { kind: 'text', title: 'CTLE trace', defaultValue: '' },
  ctleTraceScale: { kind: 'choice', title: 'Trace scale', defaultValue: 'auto', options: TRACE_RESPONSE_SCALES },
  ctleTracePhaseMode: { kind: 'choice', title: 'Phase mode', defaultValue: 'auto', options: TRACE_PHASE_MODES },
  ffeEnabled: { kind: 'boolean', title: 'FFE', defaultValue: false },
  ffeShortcut: { kind: 'choice', title: 'Shortcut', defaultValue: 'deemph-3.5', options: FFE_SHORTCUT_IDS },
  ffePreTaps: { kind: 'number', title: 'Pre-cursor taps', defaultValue: 1, min: 0, max: 4, integer: true },
  ffePostTaps: { kind: 'number', title: 'Post-cursor taps', defaultValue: 1, min: 0, max: 8, integer: true },
  ffeWeightsText: { kind: 'text', title: 'Tap weights', defaultValue: DEFAULT_FFE_WEIGHTS_TEXT },
  ffeSpacing: { kind: 'choice', title: 'Tap spacing', defaultValue: '1ui', options: FFE_SPACINGS },
  ffeNormalize: { kind: 'boolean', title: 'Normalize', defaultValue: true },
  dfeEnabled: { kind: 'boolean', title: 'DFE', defaultValue: false },
  dfeMode: { kind: 'choice', title: 'DFE mode', defaultValue: 'manual', options: DFE_MODES },
  dfeTapCount: { kind: 'number', title: 'DFE taps', defaultValue: 1, min: 1, max: MAX_DFE_TAPS, integer: true },
  dfeTapsText: { kind: 'text', title: 'DFE tap weights (mV)', defaultValue: DEFAULT_DFE_TAPS_TEXT },
  dfeUsbAutoD1: { kind: 'boolean', title: 'Auto d1', defaultValue: false },
} as const;

export type EqualizerToolParams = ParameterValues<typeof params>;

interface CachedEntry {
  readonly key: string;
  readonly ctleTraceData: readonly DataPoint[] | null;
  readonly outcome: EqualizerOutcome;
}

const outcomeCache = new WeakMap<readonly DataPoint[], CachedEntry>();

/** Volts in one unit of the trace, or null when it is not a voltage. A trace with no unit reads as volts. */
function voltsPerUnit(trace: Trace): number | null {
  const unit = findYUnit(trace.units.y ?? 'V');
  return unit?.base === 'V' ? unit.factor : null;
}

function cacheKey(p: EqualizerToolParams, ctleTrace?: Trace | null): string {
  return [
    p.bitRateMode, p.bitRateGbps,
    p.ctleEnabled, p.ctleForm, p.ctlePeakingDb, p.ctlePeakFreqHz, p.ctleSecondPoleHz,
    p.ctleDcGainDb, p.ctleZeroHz, p.ctlePole1Hz, p.ctlePole2Hz,
    p.ctleZerosText, p.ctlePolesText, p.ctleGainDb, p.ctleGainRefMode, p.ctleGainRefFreqHz,
    p.ctleTraceId, p.ctleTraceScale, p.ctleTracePhaseMode, ctleTrace?.id ?? '',
    p.ffeEnabled, p.ffePreTaps, p.ffePostTaps, p.ffeWeightsText, p.ffeSpacing, p.ffeNormalize,
    p.dfeEnabled, p.dfeMode, p.dfeTapCount, p.dfeTapsText, p.dfeUsbAutoD1,
  ].join('|');
}

export function equalizerParamsFromTool(
  p: EqualizerToolParams,
  ctleTrace?: Trace | null,
  source?: Trace | null,
): EqualizerParams {
  return {
    ...(source ? { voltsPerUnit: voltsPerUnit(source) } : {}),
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
    ctleTrace: ctleTrace ?? null,
    ctleTraceScale: p.ctleTraceScale,
    ctleTracePhaseMode: p.ctleTracePhaseMode,
    ffeEnabled: p.ffeEnabled,
    ffePreTaps: p.ffePreTaps,
    ffePostTaps: p.ffePostTaps,
    ffeWeightsText: p.ffeWeightsText,
    ffeSpacing: p.ffeSpacing,
    ffeNormalize: p.ffeNormalize,
    dfeEnabled: p.dfeEnabled,
    dfeMode: p.dfeMode,
    dfeTapCount: p.dfeTapCount,
    dfeTapsText: p.dfeTapsText,
    dfeUsbAutoD1: p.dfeUsbAutoD1,
  };
}

export function cachedEqualizerOutcome(
  trace: Trace,
  p: EqualizerToolParams,
  ctleTrace?: Trace | null,
): EqualizerOutcome {
  const seconds = secondsPer(trace);
  const key = `${cacheKey(p, ctleTrace)}|${voltsPerUnit(trace)}|${seconds}`;
  const ctleTraceData = ctleTrace?.data ?? null;
  const cached = outcomeCache.get(trace.data);
  if (cached && cached.key === key && cached.ctleTraceData === ctleTraceData) return cached.outcome;
  // The equalizer works in seconds; the result goes back to the trace's own X unit (ms, ns...).
  const data = seconds === 1 ? trace.data : trace.data.map(point => ({ freq: point.freq * seconds, amp: point.amp }));
  const result = computeEqualizer(data, equalizerParamsFromTool(p, ctleTrace, trace));
  const outcome = result.ok && seconds !== 1
    ? { ...result, data: result.data.map(point => ({ freq: point.freq / seconds, amp: point.amp })) }
    : result;
  outcomeCache.set(trace.data, { key, ctleTraceData, outcome });
  return outcome;
}

function resolveCtleTraceInput(traces: readonly Trace[], p: EqualizerToolParams): Trace | undefined {
  if (!p.ctleTraceId) return undefined;
  return traces.find(t => t.id === p.ctleTraceId);
}

export const equalizerTool: AnalysisTool<typeof params> = {
  kind: 'math',
  meta: {
    id: 'equalizer',
    title: 'Equalizer',
    description: 'Apply CTLE, FFE, and DFE equalization to a time trace.',
    aliases: ['eq', 'ctle', 'ffe', 'dfe', 'de-emphasis', 'peaking'],
  },
  params,
  outputs: [{ type: 'numbers' }, { type: 'trace' }],
  appliesTo: timeTraceOnly('Equalizer'),
  appliesToInputs: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace || !p) return allowed;
    const ctleTrace = resolveCtleTraceInput(inputs.traces, p);
    const outcome = cachedEqualizerOutcome(trace, p, ctleTrace);
    return outcome.ok ? allowed : denied(outcome.reason);
  },
  compute: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace) return [];
    const ctleTrace = resolveCtleTraceInput(inputs.traces, p);
    const outcome = cachedEqualizerOutcome(trace, p, ctleTrace);
    if (!outcome.ok) return [];
    const sourceIds = ctleTrace ? [trace.id, ctleTrace.id] : [trace.id];
    const outTrace = derived(trace, outcome.data, 'derived', { ...p, transform: 'equalizer' }, sourceIds);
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
