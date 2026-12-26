import type { DataPoint, Trace } from '../../../types/trace';
import { findClockEdges, fitClock, hasClockEdges } from '../eye/clock';
import { chooseLevels, levelHistogram, MAX_EYE_SAMPLES, readCapture } from '../eye/signal';
import { resampleEven } from '../resample';
import {
  applyCtleBiquads,
  ctleToBiquads,
  evalCtleMagnitude,
  hasHighRootWarning,
  measureSettlingSamples,
  pzListToTransferFunction,
  rootCount,
  solvePeakingToZeroPoles,
  zeroPolesToTransferFunction,
} from './ctle';
import { applyDfe, buildDfeSummary, parseDfeTapsMv } from './dfe';
import type { DfeMode } from './dfe';
import {
  applyFfe,
  evalFfeMagnitude,
  normalizeFfeWeights,
  parseFfeWeights,
} from './ffe';
import {
  applyTraceCtle,
  evalMeasuredResponseMagnitude,
  extractTraceResponse,
} from './from-trace';
import type { MeasuredTraceResponse, TracePhaseMode, TraceResponseScale } from './from-trace';
import type {
  BitRateMode,
  CtleForm,
  CtleGainRefMode,
  CtleTransferFunction,
  EqualizerFieldErrors,
  EqualizerOutcome,
  EqualizerResponsePoint,
  FfeSpacing,
} from './types';

export interface EqualizerParams {
  readonly bitRateMode: BitRateMode;
  readonly bitRateGbps: number;
  readonly ctleEnabled: boolean;
  readonly ctleForm: CtleForm;
  readonly ctlePeakingDb: number;
  /** Peak frequency in Hz; <= 0 means default to Nyquist (bitRate / 2). */
  readonly ctlePeakFreqHz: number;
  /** Second pole in Hz; <= 0 means default to 2 * peakFreq. */
  readonly ctleSecondPoleHz: number;
  readonly ctleDcGainDb: number;
  readonly ctleZeroHz: number;
  readonly ctlePole1Hz: number;
  readonly ctlePole2Hz: number;
  readonly ctleZerosText: string;
  readonly ctlePolesText: string;
  readonly ctleGainDb: number;
  readonly ctleGainRefMode: CtleGainRefMode;
  readonly ctleGainRefFreqHz: number;
  /** Frequency-response trace used when `ctleForm === 'from-trace'`. */
  readonly ctleTrace?: Trace | null;
  readonly ctleTraceScale?: TraceResponseScale;
  readonly ctleTracePhaseMode?: TracePhaseMode;
  readonly ffeEnabled: boolean;
  readonly ffePreTaps: number;
  readonly ffePostTaps: number;
  readonly ffeWeightsText: string;
  readonly ffeSpacing: FfeSpacing;
  readonly ffeNormalize: boolean;
  readonly dfeEnabled?: boolean;
  readonly dfeMode?: DfeMode;
  readonly dfeTapCount?: number;
  readonly dfeTapsText?: string;
  readonly dfeUsbAutoD1?: boolean;
  /** Volts in one unit of the trace's amplitude (default 1); null when the trace is not a voltage. */
  readonly voltsPerUnit?: number | null;
}

const RESPONSE_POINT_COUNT = 120;

export function formatShortFreq(hz: number): string {
  if (!Number.isFinite(hz)) return '—';
  const abs = Math.abs(hz);
  if (abs >= 1e9) return `${(hz / 1e9).toFixed(abs >= 10e9 ? 1 : 2).replace(/\.?0+$/, '')} GHz`;
  if (abs >= 1e6) return `${(hz / 1e6).toFixed(abs >= 10e6 ? 1 : 2).replace(/\.?0+$/, '')} MHz`;
  if (abs >= 1e3) return `${(hz / 1e3).toFixed(abs >= 10e3 ? 1 : 2).replace(/\.?0+$/, '')} kHz`;
  return `${hz.toFixed(1).replace(/\.0$/, '')} Hz`;
}

export function formatSignedDb(db: number): string {
  if (!Number.isFinite(db)) return '—';
  const rounded = Math.abs(db) < 0.05 ? 0 : db;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return `${sign}${Math.abs(rounded).toFixed(1)} dB`;
}

function formatTapWeight(w: number): string {
  const rounded = Math.abs(w) < 0.005 ? 0 : w;
  const sign = rounded < 0 ? '−' : '';
  return `${sign}${Math.abs(rounded).toFixed(2)}`;
}

/** Detect bit rate (Hz) from a time-domain capture using the Eye card's clock recovery. */
export function detectBitRateHz(time: Float64Array, value: Float64Array): number | null {
  const capture = readCapture({ time, value });
  if (!capture || 'decreasingIndex' in capture) return null;
  const levels = chooseLevels(levelHistogram(capture.value, capture.min, capture.max), 'auto');
  const upperIndex = Math.floor(levels.length / 2);
  const lower = levels[upperIndex - 1] ?? capture.min;
  const upper = levels[upperIndex] ?? capture.max;
  const gap = upper - lower;
  if (!(gap > 0)) return null;
  const edges = findClockEdges(
    capture.time,
    capture.value,
    lower + gap / 2,
    (levels.length > 2 ? 0.25 : 0.12) * gap,
  );
  if (!hasClockEdges(edges)) return null;
  const fit = fitClock(edges, capture.duration);
  if (!fit || !(fit.period > 0) || !Number.isFinite(1 / fit.period)) return null;
  return 1 / fit.period;
}

/** Resolve the CTLE stage (parametric transfer function or measured trace response) from the card's current parameters. */
export function resolveCtleTransferFunction(
  params: EqualizerParams,
  nyquistHz: number,
):
  | {
    readonly ok: true;
    readonly tf: CtleTransferFunction | null;
    readonly measured?: MeasuredTraceResponse | null;
    readonly summary: string;
  }
  | { readonly ok: false; readonly reason: string; readonly fieldErrors: EqualizerFieldErrors } {
  if (!params.ctleEnabled) {
    return { ok: true, tf: null, measured: null, summary: 'Off' };
  }
  if (params.ctleForm === 'from-trace') {
    if (!params.ctleTrace) {
      return {
        ok: false,
        reason: 'Select a frequency-response trace (Touchstone S21 or CSV).',
        fieldErrors: { ctle: 'Select a frequency-response trace (Touchstone S21 or CSV).' },
      };
    }
    const extracted = extractTraceResponse(params.ctleTrace, params.ctleTraceScale ?? 'auto');
    if (!extracted.ok) {
      return {
        ok: false,
        reason: extracted.error,
        fieldErrors: { ctle: extracted.error },
      };
    }
    return {
      ok: true,
      tf: null,
      measured: extracted.response,
      summary: `Trace · ${extracted.response.sourceLabel}`,
    };
  }
  if (params.ctleForm === 'peaking') {
    if (!Number.isFinite(params.ctlePeakingDb) || params.ctlePeakingDb < 0) {
      return {
        ok: false,
        reason: 'Peaking must be 0 dB or greater.',
        fieldErrors: { ctle: 'Peaking must be 0 dB or greater.' },
      };
    }
    const peakFreqHz = params.ctlePeakFreqHz > 0 ? params.ctlePeakFreqHz : nyquistHz;
    const secondPoleHz = params.ctleSecondPoleHz > 0 ? params.ctleSecondPoleHz : peakFreqHz * 2;
    if (!(peakFreqHz > 0) || !Number.isFinite(peakFreqHz)) {
      return {
        ok: false,
        reason: 'Peak frequency must be positive.',
        fieldErrors: { ctle: 'Peak frequency must be positive.' },
      };
    }
    if (!(secondPoleHz > 0) || !Number.isFinite(secondPoleHz)) {
      return {
        ok: false,
        reason: 'Second pole must be positive.',
        fieldErrors: { ctle: 'Second pole must be positive.' },
      };
    }
    const spec = solvePeakingToZeroPoles(params.ctlePeakingDb, peakFreqHz, secondPoleHz);
    const tf = zeroPolesToTransferFunction(spec, peakFreqHz);
    return {
      ok: true,
      tf,
      summary: `Peaking ${params.ctlePeakingDb.toFixed(1)} dB at ${formatShortFreq(peakFreqHz)}`,
    };
  }
  if (params.ctleForm === 'zero-poles') {
    if (
      !Number.isFinite(params.ctleDcGainDb)
      || !(params.ctleZeroHz > 0) || !Number.isFinite(params.ctleZeroHz)
      || !(params.ctlePole1Hz > 0) || !Number.isFinite(params.ctlePole1Hz)
      || !(params.ctlePole2Hz > 0) || !Number.isFinite(params.ctlePole2Hz)
    ) {
      return {
        ok: false,
        reason: 'Zero and poles must be positive frequencies.',
        fieldErrors: { ctle: 'Zero and poles must be positive frequencies.' },
      };
    }
    const spec = {
      dcGainDb: params.ctleDcGainDb,
      fzHz: params.ctleZeroHz,
      fp1Hz: params.ctlePole1Hz,
      fp2Hz: params.ctlePole2Hz,
    };
    const tf = zeroPolesToTransferFunction(spec, nyquistHz);
    return {
      ok: true,
      tf,
      summary: `DC ${formatSignedDb(params.ctleDcGainDb)} · z ${formatShortFreq(params.ctleZeroHz)}`,
    };
  }
  // pz-list
  const parsed = pzListToTransferFunction(
    params.ctleZerosText,
    params.ctlePolesText,
    params.ctleGainDb,
    params.ctleGainRefMode,
    params.ctleGainRefFreqHz,
    nyquistHz,
  );
  if (!parsed.ok) {
    const fieldErrors: EqualizerFieldErrors =
      parsed.field === 'zeros' ? { zeros: parsed.error }
        : parsed.field === 'poles' ? { poles: parsed.error }
          : { gainFreq: parsed.error };
    return { ok: false, reason: parsed.error, fieldErrors };
  }
  const zc = rootCount(parsed.tf.zeros);
  const pc = rootCount(parsed.tf.poles);
  return {
    ok: true,
    tf: parsed.tf,
    summary: `${zc} ${zc === 1 ? 'zero' : 'zeros'} · ${pc} ${pc === 1 ? 'pole' : 'poles'}`,
  };
}

export function buildFfeSummary(
  enabled: boolean,
  weights: readonly number[],
): string {
  if (!enabled) return 'Off';
  const shown = weights.slice(0, 4).map(formatTapWeight).join(' / ');
  const suffix = weights.length > 4 ? ' / …' : '';
  return `${weights.length} ${weights.length === 1 ? 'tap' : 'taps'} · ${shown}${suffix}`;
}

export function computeCombinedResponse(
  ctleTf: CtleTransferFunction | null,
  ffeEnabled: boolean,
  ffeWeights: readonly number[],
  ffePreTaps: number,
  ffeSpacing: FfeSpacing,
  bitRateHz: number,
  measuredCtle?: MeasuredTraceResponse | null,
): {
  readonly response: readonly EqualizerResponsePoint[];
  readonly nyquistHz: number;
  readonly nyquistGainDb: number;
} {
  const nyquistHz = bitRateHz / 2;
  const fMin = Math.max(1, bitRateHz / 1000);
  const fMax = Math.max(fMin * 10, 1.5 * nyquistHz);
  const tapSpacingSec = (ffeSpacing === 'half-ui' ? 0.5 : 1) / bitRateHz;

  const evalDb = (f: number): number => {
    const ctleMag = ctleTf
      ? evalCtleMagnitude(ctleTf, f)
      : measuredCtle
        ? evalMeasuredResponseMagnitude(measuredCtle, f)
        : 1;
    const ffeMag = ffeEnabled ? evalFfeMagnitude(ffeWeights, ffePreTaps, tapSpacingSec, f) : 1;
    const mag = ctleMag * ffeMag;
    return mag > 1e-12 ? 20 * Math.log10(mag) : -240;
  };

  const logMin = Math.log10(fMin);
  const logMax = Math.log10(fMax);
  const response: EqualizerResponsePoint[] = [];
  for (let i = 0; i < RESPONSE_POINT_COUNT; i++) {
    const freqHz = 10 ** (logMin + ((logMax - logMin) * i) / (RESPONSE_POINT_COUNT - 1));
    response.push({ freqHz, magDb: evalDb(freqHz) });
  }
  return {
    response,
    nyquistHz,
    nyquistGainDb: evalDb(nyquistHz),
  };
}

function isUnevenlySampled(points: readonly DataPoint[]): boolean {
  const n = points.length;
  if (n < 3) return false;
  const first = points[0];
  const last = points[n - 1];
  if (!first || !last) return false;
  const avgDt = (last.freq - first.freq) / (n - 1);
  if (!(avgDt > 0)) return true;
  const tol = avgDt * 1e-3;
  // Check across the trace (stride for huge traces so it stays fast).
  const stride = Math.max(1, Math.floor(n / 4096));
  for (let i = 1; i < n; i += stride) {
    const prev = points[i - 1];
    const curr = points[i];
    if (!prev || !curr) continue;
    const dt = curr.freq - prev.freq;
    if (Math.abs(dt - avgDt) > tol) return true;
  }
  return false;
}

/** Run the full Equalizer signal chain: source → (resample if uneven) → CTLE → FFE → output. */
export function computeEqualizer(
  rawData: readonly DataPoint[],
  params: EqualizerParams,
): EqualizerOutcome {
  if (rawData.length === 0) {
    return { ok: false, reason: 'Source trace has no samples.' };
  }
  if (rawData.length > MAX_EYE_SAMPLES) {
    return {
      ok: false,
      reason: `Too many samples for the equalizer (limit is ${MAX_EYE_SAMPLES.toLocaleString('en-US')}).`,
    };
  }

  // Filter non-finite points and validate monotonic increasing time.
  const clean: DataPoint[] = [];
  let lastT = -Infinity;
  for (let i = 0; i < rawData.length; i++) {
    const pt = rawData[i];
    if (!pt || !Number.isFinite(pt.freq) || !Number.isFinite(pt.amp)) continue;
    if (pt.freq < lastT) {
      return { ok: false, reason: 'Time values must increase monotonically.' };
    }
    if (pt.freq === lastT) continue;
    clean.push(pt);
    lastT = pt.freq;
  }
  if (clean.length < 2) {
    return { ok: false, reason: 'Need at least 2 valid samples.' };
  }

  const uneven = isUnevenlySampled(clean);
  const grid = uneven ? resampleEven(clean, 'linear') : clean;
  const n = grid.length;
  const firstPt = grid[0];
  const lastPt = grid[n - 1];
  if (!firstPt || !lastPt || !(lastPt.freq > firstPt.freq)) {
    return { ok: false, reason: 'Trace time span must be positive.' };
  }

  const dt = (lastPt.freq - firstPt.freq) / (n - 1);
  const sampleRateHz = 1 / dt;
  const timeArr = new Float64Array(n);
  const valArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pt = grid[i];
    timeArr[i] = pt?.freq ?? 0;
    valArr[i] = pt?.amp ?? 0;
  }

  // Resolve bit rate (Auto or manual Gb/s).
  let bitRateHz: number;
  let bitRateSource: 'auto' | 'manual';
  if (params.bitRateMode === 'manual') {
    if (!Number.isFinite(params.bitRateGbps) || !(params.bitRateGbps > 0)) {
      return {
        ok: false,
        reason: 'Enter a positive bit rate in Gb/s.',
        fieldErrors: { bitRate: 'Enter a positive bit rate in Gb/s.' },
      };
    }
    bitRateHz = params.bitRateGbps * 1e9;
    bitRateSource = 'manual';
  } else {
    const detected = detectBitRateHz(timeArr, valArr);
    if (detected === null) {
      return {
        ok: false,
        reason: 'Could not detect the bit rate automatically. Enter a bit rate in Gb/s.',
        fieldErrors: { bitRate: 'Auto bit rate failed. Enter a rate in Gb/s.' },
      };
    }
    bitRateHz = detected;
    bitRateSource = 'auto';
  }

  const nyquistHz = bitRateHz / 2;
  const ctleResolved = resolveCtleTransferFunction(params, nyquistHz);
  if (!ctleResolved.ok) {
    return {
      ok: false,
      reason: ctleResolved.reason,
      fieldErrors: ctleResolved.fieldErrors,
      bitRateHz,
      nyquistHz,
    };
  }

  const rawFfeWeights = parseFfeWeights(params.ffeWeightsText, params.ffePreTaps, params.ffePostTaps);
  const effectiveFfeWeights = normalizeFfeWeights(rawFfeWeights, params.ffeNormalize);
  const ffeSummary = buildFfeSummary(params.ffeEnabled, effectiveFfeWeights);

  const { response, nyquistGainDb } = computeCombinedResponse(
    ctleResolved.tf,
    params.ffeEnabled,
    effectiveFfeWeights,
    params.ffePreTaps,
    params.ffeSpacing,
    bitRateHz,
    ctleResolved.measured ?? null,
  );

  // Stage 1: CTLE (parametric biquads or measured frequency-response trace)
  let signal: Float64Array = valArr;
  let settlingSamples = 0;
  let lowSampleRateWarning = false;
  let ctleTracePhaseUsed: 'complex' | 'minimum-phase' | 'zero-phase' | undefined;
  let ctleTraceExtrapolated: boolean | undefined;
  if (ctleResolved.tf) {
    lowSampleRateWarning = hasHighRootWarning(ctleResolved.tf, sampleRateHz);
    const { sections, gain } = ctleToBiquads(ctleResolved.tf, sampleRateHz);
    signal = applyCtleBiquads(signal, sections, gain, true);
    const samplesPerUi = sampleRateHz / bitRateHz;
    const maxSettleCheck = Math.min(n, Math.max(128, Math.ceil(64 * samplesPerUi)));
    settlingSamples = measureSettlingSamples(sections, gain, maxSettleCheck);
  } else if (ctleResolved.measured) {
    const traceRes = applyTraceCtle(signal, sampleRateHz, ctleResolved.measured, {
      phaseMode: params.ctleTracePhaseMode ?? 'auto',
    });
    if (traceRes.error) {
      return { ok: false, reason: traceRes.error, fieldErrors: { ctle: traceRes.error }, bitRateHz, nyquistHz };
    }
    signal = traceRes.output;
    settlingSamples = traceRes.settlingSamples;
    ctleTracePhaseUsed = traceRes.phaseUsed;
    ctleTraceExtrapolated = traceRes.extrapolatedLow || traceRes.extrapolatedHigh;
  }

  // Stage 2: FFE
  let offsetIndex = 0;
  if (params.ffeEnabled) {
    const ffeRes = applyFfe(
      signal,
      effectiveFfeWeights,
      params.ffePreTaps,
      params.ffeSpacing,
      bitRateHz,
      sampleRateHz,
    );
    if (ffeRes.output.length === 0) {
      return {
        ok: false,
        reason: 'Trace is too short for the selected FFE tap span.',
        bitRateHz,
        response,
        nyquistHz,
        nyquistGainDb,
      };
    }
    signal = ffeRes.output;
    offsetIndex = ffeRes.startIndex;
  }

  // Stage 3: DFE (decision-directed post-cursor feedback after CTLE + FFE)
  const dfeEnabled = params.dfeEnabled === true;
  const dfeMode: DfeMode = params.dfeMode ?? 'manual';
  const dfeTapCount = params.dfeTapCount ?? 1;
  let dfeSummary = 'Off';
  let dfeAppliedTapsVolts: readonly number[] | undefined;
  let dfeTapSource: 'manual' | 'auto-pulse' | 'auto-ls' | 'usb-gen2-ref' | 'usb-gen2-ref-auto' | undefined;
  let dfeSettlingUi = 0;
  if (dfeEnabled) {
    const voltsPerUnit = params.voltsPerUnit === undefined ? 1 : params.voltsPerUnit;
    if (voltsPerUnit === null) {
      const reason = 'DFE taps are in mV and this trace is not a voltage.';
      return { ok: false, reason, fieldErrors: { dfe: reason }, bitRateHz, response, nyquistHz, nyquistGainDb };
    }
    const dfeTime = timeArr.subarray(offsetIndex, offsetIndex + signal.length);
    const tapsMv = parseDfeTapsMv(params.dfeTapsText ?? '20', dfeTapCount);
    const dfeRes = applyDfe(dfeTime, signal, bitRateHz, {
      mode: dfeMode,
      tapCount: dfeTapCount,
      tapsMv,
      usbAutoD1: params.dfeUsbAutoD1 === true,
      voltsPerUnit,
    });
    if (!dfeRes.ok) {
      return {
        ok: false,
        reason: dfeRes.reason,
        fieldErrors: { dfe: dfeRes.reason },
        bitRateHz,
        response,
        nyquistHz,
        nyquistGainDb,
      };
    }
    signal = dfeRes.output;
    dfeAppliedTapsVolts = dfeRes.appliedTapsVolts;
    dfeTapSource = dfeRes.tapSource;
    dfeSettlingUi = dfeRes.settlingUi;
    dfeSummary = buildDfeSummary(true, dfeMode, dfeRes.appliedTapsVolts);
  }

  // Drop settling UIs from the start (without dropping the entire trace).
  const samplesPerUi = sampleRateHz / bitRateHz;
  const ctleDropUi = settlingSamples > 0 && samplesPerUi > 0 ? Math.ceil(settlingSamples / samplesPerUi) : 0;
  const rawDropUi = ctleDropUi + dfeSettlingUi;
  const maxDropSamples = Math.max(0, signal.length - Math.max(2, Math.ceil(samplesPerUi * 2)));
  const dropSamples = Math.min(Math.round(rawDropUi * samplesPerUi), maxDropSamples);
  const droppedSettlingUi = dropSamples > 0 && samplesPerUi > 0 ? Math.round(dropSamples / samplesPerUi) : 0;

  const outLen = signal.length - dropSamples;
  const data: { readonly freq: number; readonly amp: number }[] = new Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = offsetIndex + dropSamples + i;
    data[i] = {
      freq: timeArr[srcIdx] ?? (firstPt.freq + srcIdx * dt),
      amp: signal[dropSamples + i] ?? 0,
    };
  }

  return {
    ok: true,
    data,
    bitRateHz,
    bitRateSource,
    sampleRateHz,
    resampled: uneven,
    droppedSettlingUi,
    lowSampleRateWarning,
    response,
    nyquistHz,
    nyquistGainDb,
    ctleSummary: ctleResolved.summary,
    ffeSummary,
    dfeSummary,
    ...(dfeAppliedTapsVolts ? { dfeAppliedTapsVolts } : {}),
    ...(dfeTapSource ? { dfeTapSource } : {}),
    ...(ctleTracePhaseUsed ? { ctleTracePhaseUsed } : {}),
    ...(ctleTraceExtrapolated !== undefined ? { ctleTraceExtrapolated } : {}),
  };
}
