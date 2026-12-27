import type { AnalysisInputs, AnalysisOutputDeclaration, AnalysisTool, ParameterValues } from '../../../types/registry-contract';
import type { DataPoint, Trace } from '../../../types/trace';
import { findYUnit } from '../../import-units';
import { isAscendingX, traceBound } from '../../trace-math';
import { computeEye, unavailableEye } from '../eye';
import type { EyeResult, EyeSettings } from '../eye';
import { eyeCardMessage } from '../eye/card-view';
import { DEFAULT_PLL_DAMPING, EYE_PLL_ORDERS, EYE_PLL_PRESETS, MAX_PLL_DAMPING, MIN_PLL_DAMPING } from '../eye/clock';
import { EYE_SHADINGS } from '../eye/colour-maps';
import { EYE_MASK_PRESETS } from '../eye/masks';
import { isUserMaskId } from '../eye/mask-templates';
import { TOO_FEW_TIE_EDGES } from '../eye/outputs';
import { DEFAULT_EYE_BER, EYE_BER_OPTIONS } from '../eye/statistics';
import { EYE_LEVEL_MODES, MAX_EYE_SAMPLES } from '../eye/signal';
import { denied, derived, sourceVisibleRange, timeTraceOnly } from './shared';
import { secondsPer } from '../x-rules';

export const EYE_WORKER_MIN_SAMPLES = 200_000;

function eyeSampleBounds(data: readonly DataPoint[], range: ReturnType<typeof sourceVisibleRange>) {
  return range && isAscendingX(data) ? [traceBound(data, range.left), traceBound(data, range.right, true)] as const : null;
}

export function shouldDeferEye(trace: Trace | undefined, inputs: AnalysisInputs, rangeMode: unknown): boolean {
  if (!trace || trace.data.length < EYE_WORKER_MIN_SAMPLES) return false;
  const range = rangeMode === 'visible' ? sourceVisibleRange(inputs, trace) : null;
  const bounds = eyeSampleBounds(trace.data, range);
  const size = bounds ? bounds[1] - bounds[0] : trace.data.length;
  // Oversize whole captures can be rejected synchronously without allocating arrays.
  return size >= EYE_WORKER_MIN_SAMPLES && (size <= MAX_EYE_SAMPLES || (!!range && !bounds));
}

function eyeSamples(data: readonly DataPoint[], range: ReturnType<typeof sourceVisibleRange>, seconds: number) {
  let start = 0;
  let end = data.length;
  const bounds = eyeSampleBounds(data, range);
  if (bounds) {
    [start, end] = bounds;
  } else if (range) {
    // Preserve the original order so the engine can report decreasing time.
    const visible: DataPoint[] = [];
    for (const point of data) {
      if (point && point.freq >= range.left && point.freq <= range.right) {
        if (visible.length === MAX_EYE_SAMPLES) return null;
        visible.push(point);
      }
    }
    data = visible;
    end = visible.length;
  }
  const size = end - start;
  if (size > MAX_EYE_SAMPLES) return null;
  const time = new Float64Array(size);
  const value = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const point = data[start + i];
    time[i] = (point?.freq ?? NaN) * seconds;
    value[i] = point?.amp ?? NaN;
  }
  return { time, value };
}

const manual = { key: 'timing', values: ['manual'] };
const params = {
  levels: { kind: 'choice', title: 'Levels', defaultValue: 'auto', options: EYE_LEVEL_MODES },
  customLevels: { kind: 'text', title: 'Custom levels', defaultValue: '', shownWhen: { key: 'levels', values: ['custom'] } },
  timing: { kind: 'choice', title: 'Bit timing', defaultValue: 'auto', options: ['auto', 'manual'] },
  offsetPs: { kind: 'number', title: 'Offset', defaultValue: 0, shownWhen: manual },
  bitLengthPs: { kind: 'number', title: 'Bit length', defaultValue: 100, min: Number.MIN_VALUE, shownWhen: manual },
  clock: { kind: 'choice', title: 'Clock', defaultValue: 'pll', options: ['constant', 'pll'] },
  pllPreset: { kind: 'choice', title: 'Receiver', defaultValue: 'default', options: EYE_PLL_PRESETS, shownWhen: { key: 'clock', values: ['pll'] } },
  pllOrder: { kind: 'choice', title: 'Tracking', defaultValue: 'second', options: EYE_PLL_ORDERS },
  pllBandwidthMHz: { kind: 'number', title: 'Follows drift up to', defaultValue: 0, min: 0, max: Number.MAX_VALUE / 1e6 },
  pllDamping: { kind: 'number', title: 'Damping', defaultValue: DEFAULT_PLL_DAMPING, min: MIN_PLL_DAMPING, max: MAX_PLL_DAMPING },
  uiShown: { kind: 'number', title: 'UI shown', defaultValue: 2, min: 1, max: 8, integer: true },
  range: { kind: 'choice', title: 'Range', defaultValue: 'all', options: ['all', 'visible'] },
  riseFall: { kind: 'choice', title: 'Rise and fall', defaultValue: '20-80', options: ['20-80', '10-90'] },
  targetBer: { kind: 'choice', title: 'Target BER', defaultValue: DEFAULT_EYE_BER, options: EYE_BER_OPTIONS },
  mask: { kind: 'choice', title: 'Mask', defaultValue: 'none', options: ['none', ...EYE_MASK_PRESETS.map(preset => preset.id), 'imported'], accepts: isUserMaskId },
  maskTestPoint: { kind: 'choice', title: 'Test point', defaultValue: 'tx', options: ['tx', 'rx'] },
  importedMask: { kind: 'text', title: 'Imported mask points', defaultValue: '' },
  userMask: { kind: 'text', title: 'Saved mask definition', defaultValue: '' },
  shading: { kind: 'choice', title: 'Shading', defaultValue: 'trace-hue', options: EYE_SHADINGS.map(map => map.value) },
} as const;

const traceOutputs = [
  { type: 'trace', key: 'bathtub', title: 'Bathtub', placement: 'matching-log-y' },
  { type: 'trace', key: 'level-histogram', title: 'Level histogram', placement: 'new-pane' },
  { type: 'trace', key: 'jitter-histogram', title: 'Jitter histogram', placement: 'new-pane' },
  { type: 'trace', key: 'pulse-response', title: 'Pulse response', placement: 'matching-units' },
  { type: 'trace', key: 'tie', title: 'TIE', placement: 'new-linked-pane' },
  { type: 'trace', key: 'jitter-spectrum', title: 'Jitter spectrum', placement: 'matching-units' },
] as const satisfies readonly AnalysisOutputDeclaration[];

const units: Readonly<Record<string, string>> = {
  bitRate: 'Hz', offset: 's', bitLength: 's', eyeHeight: 'V', eyeAmplitude: 'V', snr: 'dB',
  eyeWidth: 'UI', jitterRms: 's', jitterPeakToPeak: 's', riseTime: 's', fallTime: 's', equalization: 'dB',
};
const outputs = [{ type: 'numbers', units }, { type: 'eye' }, ...traceOutputs] as const satisfies readonly AnalysisOutputDeclaration[];

export function prepareEyeCompute(trace: Trace, inputs: AnalysisInputs, p: ParameterValues<typeof params>) {
  const range = p.range === 'visible' ? sourceVisibleRange(inputs, trace) : null;
  const samples = eyeSamples(trace.data, range, secondsPer(trace));
  if (!samples) return null;
  const yUnit = findYUnit(trace.units.y ?? 'V');
  const settings: EyeSettings = {
    levels: p.levels, customLevels: p.customLevels, timing: p.timing, offsetS: p.offsetPs * 1e-12, bitLengthS: p.bitLengthPs * 1e-12,
    clock: p.clock, pllPreset: p.pllPreset, pllOrder: p.pllOrder, pllDamping: p.pllDamping,
    pllBandwidthHz: p.pllBandwidthMHz ? p.pllBandwidthMHz * 1e6 : undefined,
    uiShown: p.uiShown, riseFall: p.riseFall, targetBer: p.targetBer,
    mask: p.mask === 'none' ? undefined : {
      id: p.mask, point: p.maskTestPoint, csv: p.mask === 'imported' ? p.importedMask : '', userMask: p.userMask,
      voltsToTrace: yUnit?.base === 'V' ? 1 / yUnit.factor : null,
    },
  };
  return { samples, settings, traceOutputKeys: inputs.traceOutputKeys };
}

export function eyeAnalysisOutputs(trace: Trace, result: EyeResult, traceOutputKeys?: readonly string[]): ReturnType<AnalysisTool<typeof params, typeof outputs>['compute']> {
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
    ...traceOutputs.filter(output => traceOutputKeys?.includes(output.key)).map(({ key }) => {
      const isTie = key === 'tie';
      const isSpectrum = key === 'jitter-spectrum';
      const computed = result.traceData?.[key];
      const reason = computed?.reason ?? (!computed
        ? (isTie || isSpectrum) && result.messages.some(message => message.code === 'no-edges')
          ? TOO_FEW_TIE_EDGES
          : result.messages.flatMap(message => eyeCardMessage(message)?.text ?? [])[0] ?? 'Bit timing is unavailable.'
        : undefined);
      const isPulse = key === 'pulse-response';
      const isBathtub = key === 'bathtub';
      const isTime = key === 'jitter-histogram' || isTie;
      const units = {
        x: isTime ? 's' : isSpectrum ? 'Hz' : isPulse || isBathtub ? 'UI' : trace.units.y ?? 'Unitless',
        y: isTie || isSpectrum ? 's' : isPulse ? trace.units.y : isBathtub ? 'BER' : 'count',
      };
      const output = derived(trace, computed?.data ?? [], 'derived', {
        transform: key,
        ...(reason ? { outputReason: reason } : {}),
        ...(isPulse && timing ? { bitLengthS: timing.bitLengthS } : {}),
        ...(computed?.cursors ? { pulseCursors: computed.cursors } : {}),
        ...(computed?.bathtub ? { bathtub: computed.bathtub } : {}),
      });
      return { type: 'trace' as const, key, trace: { ...output, domain: isTime ? 'time' as const : 'frequency' as const, isUniform: !isTie && !isBathtub, units } };
    }),
  ];
}

export const eyeDiagramTool: AnalysisTool<typeof params, typeof outputs> = {
  kind: 'measure',
  meta: {
    id: 'eye-diagram', title: 'Eye diagram', description: 'Fold a time trace and measure the eye opening.',
    aliases: ['eye analysis', 'jitter', 'mask', ...traceOutputs.map(output => output.title.toLowerCase())],
  },
  params,
  parameterUnits: { customLevels: 'V', offsetPs: 'ps', bitLengthPs: 'ps', pllBandwidthMHz: 'MHz' },
  outputs,
  appliesTo: trace => trace.parameters?.['transform'] === 'jitter-histogram' || trace.parameters?.['transform'] === 'tie'
    ? denied('This is eye-diagram output, not a captured signal. Pick the signal it was made from.') : timeTraceOnly('Eye diagram')(trace),
  compute: (inputs, p) => {
    const trace = inputs.traces[0];
    if (!trace) return [];
    const request = prepareEyeCompute(trace, inputs, p);
    const result = request ? computeEye(request.samples, request.settings, request.traceOutputKeys)
      : unavailableEye({ code: 'too-many-samples' });
    return eyeAnalysisOutputs(trace, result, inputs.traceOutputKeys);
  },
};
