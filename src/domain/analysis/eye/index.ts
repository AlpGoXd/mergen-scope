import { findClockEdges, fitClock, hasClockEdges, MAX_UI, trackClock } from './clock';
import { measureEye } from './measure';
import { chooseLevels, foldEye, levelHistogram, readCapture } from './signal';
import type { EyeMessage, EyeResult, EyeSamples, EyeSettings } from './types';

export type * from './types';

function unavailable(message: EyeMessage): EyeResult {
  return { timing: null, levels: null, histogram: null, measurements: null, overlay: null, messages: [message] };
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

/** Compute an eye from paired arrays in seconds and volts, already cut to the chosen range. */
export function computeEye(samples: EyeSamples, settings: EyeSettings = {}): EyeResult {
  const capture = readCapture(samples);
  if (!capture) return unavailable({ code: 'no-edges', edgeCount: 0 });
  if ('decreasingIndex' in capture) {
    return unavailable({ code: 'time-not-increasing', sampleIndex: capture.decreasingIndex });
  }
  const mode = settings.levels ?? 'auto';
  const initialLevels = chooseLevels(levelHistogram(capture.value, capture.min, capture.max), mode);
  const lower = initialLevels[initialLevels.length / 2 - 1] ?? capture.min;
  const upper = initialLevels[initialLevels.length / 2] ?? capture.max;
  const gap = upper - lower;
  if (!(gap > 0)) return unavailable({ code: 'no-edges', edgeCount: 0 });
  const edges = findClockEdges(capture.time, capture.value, lower + gap / 2, 0.12 * gap);
  if (!hasClockEdges(edges)) return unavailable({ code: 'no-edges', edgeCount: edges.length });

  const source = settings.timing ?? 'auto';
  const found = source === 'auto' ? fitClock(edges, capture.duration) : null;
  const period = found?.period ?? (source === 'manual' ? settings.bitLengthS : undefined);
  const offsetS = found ? capture.start + found.offset : source === 'manual' ? settings.offsetS : undefined;
  if (period === undefined || !(period > 0) || !Number.isFinite(period) || !Number.isFinite(1 / period)
    || offsetS === undefined || !Number.isFinite(offsetS) || capture.duration / period > MAX_UI) {
    return unavailable({ code: 'timing-not-found', edgeCount: edges.length });
  }
  const bitRate = 1 / period;
  const bandwidth = settings.pllBandwidthHz ?? bitRate / 1667;
  if (settings.clock !== 'constant' && (!(bandwidth > 0) || !Number.isFinite(bandwidth) || bandwidth >= bitRate / 2)) {
    return unavailable({ code: 'timing-not-found', edgeCount: edges.length });
  }
  const requestedUI = settings.uiShown ?? 2;
  const uiShown = Number.isFinite(requestedUI) ? Math.max(1, Math.min(8, Math.round(requestedUI))) : 2;
  const offset = found?.offset ?? relativeClockOffset(offsetS, capture.start, period, uiShown);
  const fit = { period, offset };
  const anchors = settings.clock === 'constant' ? [] : trackClock(edges, fit, bandwidth);
  const { histogram, centres } = foldEye(capture, fit, anchors, uiShown);
  const uiCount = centres.length;
  const messages: EyeMessage[] = [];
  if (uiCount < 100) messages.push({ code: 'too-little-data', uiCount, edgeCount: edges.length });
  if (uiCount < 10_000) messages.push({ code: 'rough-statistics', uiCount, edgeCount: edges.length });
  const estimates = uiCount > 0
    ? chooseLevels(levelHistogram(centres.map((centre) => centre.value), capture.min, capture.max), mode)
    : initialLevels;
  const { measurements, levels, openings } = measureEye(capture, centres, estimates, fit, anchors, uiShown, settings.riseFall ?? '20-80');
  const count = estimates.length === 4 ? 4 : 2;
  const closedEyeCount = openings.filter((opening) => opening === null).length;
  if (closedEyeCount > 0 && uiCount >= 2) messages.push({ code: 'closed-eye', closedEyeCount });
  return {
    timing: { source, offsetS, bitLengthS: period, bitRate, edgeCount: edges.length, uiCount, skippedSamples: capture.skippedSamples },
    levels: { source: mode === 'auto' ? 'auto' : 'forced', count, modulation: count === 2 ? 'nrz' : 'pam4', voltages: levels },
    histogram,
    measurements,
    overlay: closedEyeCount === count - 1 ? null : { openings },
    messages,
  };
}
