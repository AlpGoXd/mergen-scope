export const MIN_EDGES = 16;
export const MAX_UI = 2_000_000;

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

export function trackClock(edges: readonly number[], fit: ClockFit, bandwidthHz: number): ClockAnchor[] {
  const anchors: ClockAnchor[] = [];
  const damping = Math.SQRT1_2;
  // Convert the type-II jitter-transfer −3 dB corner to radians per UI.
  const cornerTerm = 1 + 2 * damping ** 2;
  const cornerRatio = Math.sqrt(cornerTerm + Math.sqrt(cornerTerm ** 2 + 1));
  const omega = (bandwidthHz * fit.period) * (2 * Math.PI / cornerRatio);
  let period = fit.period;
  let ui = 0;
  let time = fit.offset;
  for (const edge of edges) {
    const elapsed = Math.round((edge - time) / period);
    if (anchors.length > 0 && elapsed <= 0) continue;
    const prediction = time + elapsed * period;
    const error = edge - prediction;
    if (Math.abs(error) > 0.45 * period) continue;
    // Place the discrete loop poles at the damped continuous poles for this
    // interval. The frequency integrator runs even across missing transitions.
    const dt = Math.max(1, elapsed);
    const decay = Math.exp(-damping * omega * dt);
    const phaseGain = 1 - decay ** 2;
    const frequencyGain = (1 - decay) ** 2 + 4 * decay * Math.sin(damping * omega * dt / 2) ** 2;
    time = prediction + phaseGain * error;
    period = Math.max(0.75 * fit.period, Math.min(1.25 * fit.period, period + frequencyGain * error / dt));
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
