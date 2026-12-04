import { findClockEdges, fitClock, hasClockEdges, MAX_UI, trackClock } from './clock';
import { measureEye } from './measure';
import { chooseLevels, foldEye, levelHistogram, readCapture } from './signal';
import type { EyeMessage, EyeResult, EyeSamples, EyeSettings } from './types';

export type * from './types';

function unavailable(code: 'no-edges' | 'timing-not-found', edgeCount: number): EyeResult {
  return { timing: null, levels: null, histogram: null, measurements: null, overlay: null, messages: [{ code, edgeCount }] };
}

/** Compute an eye from paired arrays in seconds and volts, already cut to the chosen range. */
export function computeEye(samples: EyeSamples, settings: EyeSettings = {}): EyeResult {
  const capture = readCapture(samples);
  if (!capture) return unavailable('no-edges', 0);
  const mode = settings.levels ?? 'auto';
  const initialLevels = chooseLevels(levelHistogram(capture.value, capture.min, capture.max), mode);
  const lower = initialLevels[initialLevels.length / 2 - 1] ?? capture.min;
  const upper = initialLevels[initialLevels.length / 2] ?? capture.max;
  const gap = upper - lower;
  if (!(gap > 0)) return unavailable('no-edges', 0);
  const edges = findClockEdges(capture.time, capture.value, lower + gap / 2, 0.12 * gap);
  if (!hasClockEdges(edges)) return unavailable('no-edges', edges.length);

  const source = settings.timing ?? 'auto';
  const found = source === 'auto' ? fitClock(edges, capture.duration) : null;
  const period = found?.period ?? (source === 'manual' ? settings.bitLengthS : undefined);
  const offset = found?.offset ?? (source === 'manual' ? settings.offsetS : undefined);
  if (period === undefined || !(period > 0) || !Number.isFinite(period) || !Number.isFinite(1 / period)
    || offset === undefined || !Number.isFinite(offset) || capture.duration / period > MAX_UI) {
    return unavailable('timing-not-found', edges.length);
  }
  const fit = { period, offset: offset % period };
  const bitRate = 1 / period;
  const bandwidth = settings.pllBandwidthHz ?? bitRate / 1667;
  if (settings.clock !== 'constant' && (!(bandwidth > 0) || !Number.isFinite(bandwidth) || bandwidth >= bitRate / 2)) {
    return unavailable('timing-not-found', edges.length);
  }
  const anchors = settings.clock === 'constant' ? [] : trackClock(edges, fit, bandwidth);
  const requestedUI = settings.uiShown ?? 2;
  const uiShown = Number.isFinite(requestedUI) ? Math.max(1, Math.min(8, Math.round(requestedUI))) : 2;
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
    timing: { source, offsetS: offset, bitLengthS: period, bitRate, edgeCount: edges.length, uiCount },
    levels: { source: mode === 'auto' ? 'auto' : 'forced', count, modulation: count === 2 ? 'nrz' : 'pam4', voltages: levels },
    histogram,
    measurements,
    overlay: closedEyeCount === count - 1 ? null : { openings },
    messages,
  };
}
