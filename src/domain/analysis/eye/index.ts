import { findClockEdges, fitClock, hasClockEdges, MAX_PLL_DAMPING, MAX_UI, MIN_PLL_DAMPING, phaseAt, resolveEyePll, trackClock } from './clock';
import { measureEye } from './measure';
import { measureEyeMask, resolveEyeMask } from './masks';
import { jitterHistogramTrace, jitterSpectrumTrace, levelHistogramTrace, pulseResponseTrace, tieTrace } from './outputs';
import { bathtubTrace, DEFAULT_EYE_BER, eyeBerContour, fitDualDirac, jitterAtBer } from './statistics';
import { chooseLevels, detectEyeLevels, eyeFoldWindow, eyeModulation, levelHistogram, MAX_EYE_SAMPLES, parseCustomEyeLevels, prepareEyeFold, readCapture } from './signal';
import type { Capture } from './signal';
import type { EyeMessage, EyeResult, EyeSamples, EyeSettings } from './types';

export type * from './types';

export function unavailableEye(message: EyeMessage): EyeResult {
  return { timing: null, levels: null, fold: null, measurements: null, overlay: null, messages: [message] };
}

function relativeClockOffset(offsetS: number, start: number, period: number, uiShown: number): number {
  // Reduce by whole windows to preserve the order of the UIs in the eye.
  const windowS = period * uiShown;
  const modulus = Number.isFinite(windowS) ? windowS : period;
  const delta = offsetS - start;
  if (Math.abs(delta) / period <= MAX_UI) return delta % modulus;
  // For distant offsets, reduce before subtracting to retain the capture phase.
  const offsetPhase = offsetS % modulus;
  const startPhase = start % modulus;
  return (offsetPhase < 0 ? offsetPhase + modulus : offsetPhase)
    - (startPhase < 0 ? startPhase + modulus : startPhase);
}

function pamCrossings(capture: Capture, levels: readonly number[]): number[] {
  const crossings: number[] = [];
  // A transition across several eyes contributes one crossing per threshold.
  for (let i = 1; i < levels.length; i++) {
    const lower = levels[i - 1];
    const upper = levels[i];
    if (lower === undefined || upper === undefined || upper <= lower) continue;
    const gap = upper - lower;
    for (const edge of findClockEdges(capture.time, capture.value, lower + gap / 2, 0.25 * gap)) {
      crossings.push(edge);
    }
  }
  return crossings.sort((a, b) => a - b);
}

/** Compute an eye from paired arrays in seconds and volts, already cut to the chosen range. */
export function computeEye(samples: EyeSamples, settings: EyeSettings = {}, traceOutputKeys: readonly string[] = []): EyeResult {
  if (samples.time.length > MAX_EYE_SAMPLES) return unavailableEye({ code: 'too-many-samples' });
  const capture = readCapture(samples);
  if (!capture) return unavailableEye({ code: 'no-edges', edgeCount: 0 });
  if ('decreasingIndex' in capture) {
    return unavailableEye({ code: 'time-not-increasing', sampleIndex: capture.decreasingIndex });
  }
  const captureRangeV = [capture.min, capture.max] as const;
  const unavailable = (message: EyeMessage) => ({ ...unavailableEye(message), captureRangeV });
  const mode = settings.levels ?? 'auto';
  const custom = mode === 'custom' ? parseCustomEyeLevels(settings.customLevels ?? '', captureRangeV) : undefined;
  if (custom?.reason !== undefined) return unavailable({ code: 'invalid-custom-levels', reason: custom.reason });
  const initialLevels = mode === 'custom' ? custom?.levels ?? []
    : chooseLevels(levelHistogram(capture.value, ...captureRangeV), mode);
  const upperIndex = Math.floor(initialLevels.length / 2);
  const lower = initialLevels[upperIndex - 1] ?? capture.min;
  const upper = initialLevels[upperIndex] ?? capture.max;
  const gap = upper - lower;
  if (!(gap > 0)) return unavailable({ code: 'no-edges', edgeCount: 0 });
  const edges = findClockEdges(capture.time, capture.value, lower + gap / 2, (initialLevels.length > 2 ? 0.25 : 0.12) * gap);
  const source = settings.timing ?? 'auto';
  const usePll = settings.clock !== 'constant';
  const enoughEdges = hasClockEdges(edges);
  if (!enoughEdges && (source === 'auto' || usePll)) {
    return unavailable({ code: 'no-edges', edgeCount: edges.length });
  }

  const found = source === 'auto' ? fitClock(edges, capture.duration) : null;
  const period = found?.period ?? (source === 'manual' ? settings.bitLengthS : undefined);
  const offsetS = found ? capture.start + found.offset : source === 'manual' ? settings.offsetS : undefined;
  if (period === undefined || !(period > 0) || !Number.isFinite(period) || !Number.isFinite(1 / period)
    || offsetS === undefined || !Number.isFinite(offsetS) || capture.duration / period > MAX_UI) {
    return unavailable({ code: 'timing-not-found', edgeCount: edges.length });
  }
  const bitRate = 1 / period;
  const { bandwidthHz, order, damping } = resolveEyePll(settings, bitRate);
  if (usePll && (!(bandwidthHz > 0 && bandwidthHz < bitRate / 2)
    || (order === 'second' && !(damping >= MIN_PLL_DAMPING && damping <= MAX_PLL_DAMPING)))) {
    return unavailable({ code: 'timing-not-found', edgeCount: edges.length });
  }
  const xSpanUI = eyeFoldWindow(settings.uiShown);
  const uiShown = xSpanUI[1] - xSpanUI[0];
  const offset = found?.offset ?? relativeClockOffset(offsetS, capture.start, period, uiShown);
  const fit = { period, offset };
  const anchors = usePll ? trackClock(edges, fit, bandwidthHz, order, damping) : [];
  const { fold, centres } = prepareEyeFold(capture, fit, anchors, xSpanUI);
  const uiCount = centres.length;
  const messages: EyeMessage[] = [];
  if (uiCount < 100) messages.push({ code: 'too-little-data', uiCount, edgeCount: edges.length });
  if (!enoughEdges) messages.push({ code: 'few-edges', edgeCount: edges.length });
  if (uiCount < 10_000) messages.push({ code: 'rough-statistics', uiCount, edgeCount: edges.length });
  let estimates = initialLevels;
  let isiSubLevelsIgnored = false;
  if (mode === 'auto') {
    // Manual offset controls the fold. For detection, seed the clock from
    // the capture (or a detected edge for PLL) and keep the same symbol period.
    const detectionFit = { period, offset: usePll ? edges[0] ?? 0 : 0 };
    const detectionAnchors = source === 'manual' && usePll
      ? trackClock(edges, detectionFit, bandwidthHz, order, damping) : [];
    const detected = detectEyeLevels(capture, i => source === 'auto' ? fold.phaseUI[i] ?? NaN
      : phaseAt(capture.time[i] ?? NaN, detectionFit, detectionAnchors), initialLevels);
    estimates = detected.levels;
    isiSubLevelsIgnored = detected.isiSubLevelsIgnored;
  } else if (uiCount > 0 && mode !== 'custom') {
    estimates = chooseLevels(levelHistogram(centres.map(centre => centre.value), ...captureRangeV), mode);
  }
  const { measurements, levels, openings, crossingUI, crossingErrorsS, primaryIndex } =
    measureEye(capture, centres, estimates, fit, anchors, fold, settings.riseFall ?? '20-80', enoughEdges);
  const ber = Number(settings.targetBer ?? DEFAULT_EYE_BER);
  const models = crossingErrorsS.map(fitDualDirac);
  const statistics = {
    ber,
    // Crossing tails say nothing about rails that overlap: such an eye is closed at every BER.
    eyes: models.map((model, index) => !model ? null : {
      ...jitterAtBer(model, period, ber),
      ...(measurements.eyes[index]?.overlapping ? { closed: true, tjS: period, widthS: 0, widthUI: 0 } : {}),
    }),
    contours: models.map((model, index) => {
      const noise = measurements.amplitude.railNoiseRmsV;
      return model && !measurements.eyes[index]?.overlapping ? eyeBerContour(model, period, ber, levels[index] ?? NaN, levels[index + 1] ?? NaN,
        noise[index] ?? NaN, noise[index + 1] ?? NaN) : null;
    }),
  };
  const low = levels[0] ?? NaN;
  const high = levels.at(-1) ?? NaN;
  const voltsToTrace = settings.mask?.voltsToTrace;
  const resolvedMask = settings.mask
    && resolveEyeMask(settings.mask.id, settings.mask.point, settings.mask.csv, bitRate, settings.mask.userMask);
  const mask = resolvedMask && 'test' in resolvedMask ? resolvedMask : undefined;
  const maskInfo = resolvedMask && 'reason' in resolvedMask
    ? resolvedMask : mask?.limits ? { limits: mask.limits } : undefined;
  const maskResult = mask && measureEyeMask(fold, mask, crossingUI, low, high, voltsToTrace);
  const count = estimates.length;
  const closedEyeCount = openings.filter((opening) => opening === null).length;
  if (enoughEdges && closedEyeCount > 0 && uiCount >= 2) messages.push({ code: 'closed-eye', closedEyeCount });
  const wantsSpectrum = traceOutputKeys.includes('jitter-spectrum');
  const wantsTie = traceOutputKeys.includes('tie');
  const tie = wantsTie || wantsSpectrum
    ? tieTrace(count > 2 ? pamCrossings(capture, estimates) : edges, capture.start, fit, anchors)
    : undefined;
  return {
    timing: { source, offsetS, bitLengthS: period, bitRate, edgeCount: edges.length, uiCount, skippedSamples: capture.skippedSamples },
    levels: {
      source: mode === 'auto' ? 'auto' : 'forced', count, modulation: eyeModulation(count), voltages: levels,
      ...(isiSubLevelsIgnored ? { isiSubLevelsIgnored } : {}),
    },
    captureRangeV,
    fold,
    measurements,
    statistics,
    overlay: closedEyeCount === count - 1 ? null : { openings },
    ...(maskResult ? { mask: maskResult } : {}),
    ...(settings.mask && maskInfo ? { maskInfo: { id: settings.mask.id, ...maskInfo } } : {}),
    messages,
    ...(traceOutputKeys.length ? { traceData: {
      ...(traceOutputKeys.includes('level-histogram') ? { 'level-histogram': levelHistogramTrace(centres) } : {}),
      ...(traceOutputKeys.includes('jitter-histogram') ? { 'jitter-histogram': jitterHistogramTrace(crossingErrorsS[primaryIndex] ?? []) } : {}),
      ...(traceOutputKeys.includes('bathtub') ? { bathtub: bathtubTrace(models, period, ber) } : {}),
      ...(traceOutputKeys.includes('pulse-response') ? { 'pulse-response': pulseResponseTrace(fold, centres, estimates) } : {}),
      ...(tie && wantsTie ? { tie } : {}),
      ...(tie && wantsSpectrum ? { 'jitter-spectrum': jitterSpectrumTrace(tie, period) } : {}),
    } } : {}),
  };
}
