export const MIN_EDGES = 16;
export const MAX_UI = 2_000_000;
export const EYE_PLL_PRESETS = ['default', 'usb-gen1', 'usb-gen2', 'custom'] as const;
export const EYE_PLL_ORDERS = ['first', 'second'] as const;
export const DEFAULT_PLL_DAMPING = 0.707;
// Preserve the exact coefficient used by the original loop.
export const LEGACY_PLL_DAMPING = Math.SQRT1_2;
export const MIN_PLL_DAMPING = 0.3;
export const MAX_PLL_DAMPING = 2;
export const DEFAULT_PLL_DIVISOR = 1667;
export const USB_PLL_SOURCE = 'USB 3.2 Specification Rev. 1.1 (June 2022), §6.5.2, Equations 1–3 and Figures 6-14/6-15.';

export interface EyePllSettings {
  readonly pllPreset?: typeof EYE_PLL_PRESETS[number];
  readonly pllOrder?: typeof EYE_PLL_ORDERS[number];
  readonly pllDamping?: number;
  readonly pllBandwidthHz?: number;
}

export function resolveEyePll(settings: EyePllSettings, bitRate: number) {
  const automatic = bitRate / DEFAULT_PLL_DIVISOR;
  switch (settings.pllPreset) {
    case 'usb-gen1': return { bandwidthHz: 10e6, order: 'second', damping: DEFAULT_PLL_DAMPING } as const;
    case 'usb-gen2': return { bandwidthHz: 15e6, order: 'second', damping: DEFAULT_PLL_DAMPING } as const;
    case 'custom': return {
      bandwidthHz: settings.pllBandwidthHz ?? automatic,
      order: settings.pllOrder ?? 'second',
      damping: settings.pllDamping ?? DEFAULT_PLL_DAMPING,
    };
    default: return {
      bandwidthHz: settings.pllPreset === 'default' ? automatic : settings.pllBandwidthHz ?? automatic,
      order: 'second', damping: LEGACY_PLL_DAMPING,
    } as const;
  }
}

export function pllNaturalFrequency(cornerRad: number, damping: number): number {
  // USB 3.2 Eq. 3 converts the clock-recovery response H_CDR's −3 dB corner.
  const cornerTerm = 1 + 2 * damping ** 2;
  const cornerRatio = Math.sqrt(cornerTerm + Math.sqrt(cornerTerm ** 2 + 1));
  return cornerRad / cornerRatio;
}

export function pllPeakingDb(order: typeof EYE_PLL_ORDERS[number], damping: number): number {
  if (order === 'first') return 0;
  const a = 4 * damping ** 2;
  // At the maximum of |H_CDR|², x = (ω/ωn)² solves a·x² + 2·x − 2 = 0.
  const x = 2 / (1 + Math.sqrt(1 + 2 * a));
  return 10 * Math.log10((1 + a * x) / (x ** 2 + (a - 2) * x + 1));
}

export interface ClockFit {
  readonly period: number;
  readonly offset: number;
}

export function findClockEdges(time: Float64Array, value: Float64Array, mid: number, hysteresis: number): number[] {
  const edges: number[] = [];
  let state = 0;
  let candidate = NaN;
  let previous = value[0] ?? mid;
  for (let i = 1; i < value.length; i++) {
    const next = value[i] ?? mid;
    if ((state < 0 && previous <= mid && next > mid) || (state > 0 && previous >= mid && next < mid)) {
      const before = time[i - 1] ?? 0;
      const after = time[i] ?? before;
      candidate = before + (after - before) * ((mid - previous) / (next - previous));
    }
    const rail = next <= mid - hysteresis ? -1 : next >= mid + hysteresis ? 1 : 0;
    if (rail !== 0 && rail !== state) {
      if (Number.isFinite(candidate)) edges.push(candidate);
      candidate = NaN;
      state = rail;
    }
    previous = next;
  }
  return edges;
}

export function hasClockEdges(edges: readonly number[]): boolean {
  return edges.length >= MIN_EDGES;
}

export function fitClock(edges: readonly number[], duration: number): ClockFit | null {
  const first = edges[0];
  if (first === undefined || !hasClockEdges(edges)) return null;

  // Vote for each interval's possible UI lengths on a log scale. Test the peaks
  // against whole intervals, so integer multiples of the correct UI lose votes.
  const intervals: number[] = [];
  const stride = Math.max(1, Math.floor(edges.length / 2048));
  const bins = new Map<number, number>();
  const resolution = 64;
  for (let i = 1; i < edges.length; i += stride) {
    const edge = edges[i];
    const before = edges[i - 1];
    if (edge === undefined || before === undefined || edge <= before) continue;
    const interval = edge - before;
    intervals.push(interval);
    const bin = Math.log2(interval) * resolution;
    for (let run = 1; run <= 7; run++) {
      const vote = Math.round(bin - Math.log2(run) * resolution);
      bins.set(vote, (bins.get(vote) ?? 0) + 1);
    }
  }
  const peaks = [...bins.entries()].map(([bin, count]) => ({
    bin,
    count: count + (bins.get(bin - 1) ?? 0) + (bins.get(bin + 1) ?? 0),
  })).sort((a, b) => b.count - a.count);

  let period = 0;
  let bestScore = 0;
  const tested: number[] = [];
  for (const { bin } of peaks) {
    if (tested.some((other) => Math.abs(other - bin) <= 3)) continue;
    if (tested.length === 24) break;
    tested.push(bin);
    const trial = 2 ** (bin / resolution);
    if (duration / trial > MAX_UI) continue;
    let score = 0;
    for (const interval of intervals) {
      const units = interval / trial;
      const error = Math.abs(units - Math.max(1, Math.round(units)));
      score += Math.max(0, 1 - error / 0.35);
    }
    if (score > bestScore) {
      bestScore = score;
      period = trial;
    }
  }
  if (!(period > 0) || bestScore < 0.55 * intervals.length) return null;

  // Integer edge indices and a centred least-squares fit avoid accumulating
  // the period error of an individual noisy edge across the capture.
  let last = first;
  let index = 0;
  let count = 0;
  let meanIndex = 0;
  let meanTime = 0;
  let variance = 0;
  let covariance = 0;
  for (const edge of edges) {
    index += Math.round((edge - last) / period);
    last = edge;
    const x = index - meanIndex;
    const y = edge - meanTime;
    count++;
    meanIndex += x / count;
    meanTime += y / count;
    variance += x * (index - meanIndex);
    covariance += x * (edge - meanTime);
  }
  const refined = covariance / variance;
  if (!(Math.abs(refined / period - 1) < 0.035)) return null;
  const intercept = meanTime - meanIndex * refined;
  let aligned = 0;
  for (const edge of edges) {
    const cycles = (edge - intercept) / refined;
    if (Math.abs(cycles - Math.round(cycles)) <= 0.25) aligned++;
  }
  if (aligned < 0.75 * edges.length) return null;
  // Use the first equivalent boundary at or after the start of the capture.
  const offset = ((intercept % refined) + refined) % refined;
  return { period: refined, offset };
}

export interface ClockAnchor {
  readonly time: number;
  readonly ui: number;
}

export function trackClock(
  edges: readonly number[], fit: ClockFit, bandwidthHz: number,
  order: typeof EYE_PLL_ORDERS[number] = 'second', damping = LEGACY_PLL_DAMPING,
): ClockAnchor[] {
  const anchors: ClockAnchor[] = [];
  const corner = order === 'first' ? 2 * Math.PI : pllNaturalFrequency(2 * Math.PI, damping);
  const omega = (bandwidthHz * fit.period) * corner;
  const poleSeparation = damping === LEGACY_PLL_DAMPING ? damping : Math.sqrt(Math.abs(1 - damping ** 2));
  let period = fit.period;
  let ui = 0;
  let time = fit.offset;
  for (const edge of edges) {
    const elapsed = Math.round((edge - time) / period);
    if (anchors.length > 0 && elapsed <= 0) continue;
    const prediction = time + elapsed * period;
    const error = edge - prediction;
    if (Math.abs(error) > 0.45 * period) continue;
    // Map each continuous pole to exp(pole * dt) across the actual edge interval.
    const dt = Math.max(1, elapsed);
    if (order === 'first') {
      time = prediction - Math.expm1(-omega * dt) * error;
    } else {
      const decay = Math.exp(-damping * omega * dt);
      // Phase gain is one minus the product of the poles. Frequency gain is
      // the product of their distances from 1, for either real or complex poles.
      const phaseGain = 1 - decay ** 2;
      const frequencyGain = damping >= 1
        ? Math.expm1(-(damping - poleSeparation) * omega * dt) * Math.expm1(-(damping + poleSeparation) * omega * dt)
        : (1 - decay) ** 2 + 4 * decay * Math.sin(poleSeparation * omega * dt / 2) ** 2;
      time = prediction + phaseGain * error;
      period = Math.max(0.75 * fit.period, Math.min(1.25 * fit.period, period + frequencyGain * error / dt));
    }
    ui += elapsed;
    anchors.push({ time, ui });
  }
  return anchors;
}

export function phaseBetween(time: number, fit: ClockFit, left: ClockAnchor | undefined, right: ClockAnchor | undefined): number {
  if (left && right) return left.ui + (time - left.time) / (right.time - left.time) * (right.ui - left.ui);
  const anchor = left ?? right;
  return anchor ? anchor.ui + (time - anchor.time) / fit.period : (time - fit.offset) / fit.period;
}

export function phaseAt(time: number, fit: ClockFit, anchors: readonly ClockAnchor[]): number {
  let left = 0;
  let right = anchors.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if ((anchors[mid]?.time ?? Infinity) < time) left = mid + 1;
    else right = mid;
  }
  return phaseBetween(time, fit, anchors[left - 1], anchors[left]);
}
