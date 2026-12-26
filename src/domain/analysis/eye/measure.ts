import { phaseAt } from './clock';
import type { ClockAnchor, ClockFit } from './clock';
import { nearestLevel } from './signal';
import type { Capture, Centre } from './signal';
import type { EyeFold, EyeMeasurements, EyeOpening, EyeOverlay } from './types';

interface Moments {
  count: number;
  mean: number;
  m2: number;
  min: number;
  max: number;
}

function moments(): Moments {
  return { count: 0, mean: 0, m2: 0, min: Infinity, max: -Infinity };
}

function observe(stats: Moments, value: number) {
  if (!Number.isFinite(value)) return;
  const delta = value - stats.mean;
  stats.count++;
  stats.mean += delta / stats.count;
  stats.m2 += delta * (value - stats.mean);
  stats.min = Math.min(stats.min, value);
  stats.max = Math.max(stats.max, value);
}

function mean(stats: Moments): number | null {
  return stats.count > 0 ? stats.mean : null;
}

function rms(stats: Moments): number | null {
  return stats.count > 1 && Number.isFinite(stats.m2) ? Math.sqrt(Math.max(0, stats.m2 / stats.count)) : null;
}

interface Crossing {
  readonly before: number | null;
  readonly mid: number;
  readonly after: number | null;
  readonly rising: boolean;
  readonly pattern: number | null;
}

/** Interpolate the thresholds in voltage order during one scan of this transition. */
function thresholdTimes(capture: Capture, start: Centre, end: Centre, targets: readonly number[], rising: boolean) {
  const direction = rising ? 1 : -1;
  const ordered = [...new Set(targets)].sort((a, b) => direction * (a - b));
  const times = new Map<number, number>();
  let index = 0;
  let time = start.time;
  let value = start.value;
  for (let i = start.after; i <= end.after && index < ordered.length; i++) {
    const nextTime = i === end.after ? end.time : capture.time[i];
    const next = i === end.after ? end.value : capture.value[i];
    if (nextTime === undefined || next === undefined || nextTime <= time) continue;
    while (index < ordered.length) {
      const volts = ordered[index];
      if (volts === undefined || direction * (next - volts) <= 0) break;
      if (direction * (volts - value) >= 0) {
        times.set(volts, time + (nextTime - time) * ((volts - value) / (next - value)));
      }
      index++;
    }
    time = nextTime;
    value = next;
  }
  return times;
}

/** A direction's mean is flagged when more than this share of its edges cannot be timed:
 * the slow edges are the ones that drop out, so the mean of the rest reads low. */
const MAX_UNFINISHED_SHARE = 0.02;
/** How far an edge is followed either side of its 50% crossing, in UI. */
const EDGE_REACH_UI = 4;
/** Points per UI of the averaged edge used for overshoot and undershoot, over one UI. */
const EDGE_BINS = 32;
const MIN_AVERAGED_EDGES = 20;
/** A symbol this far into a run of equal symbols reads its level without the ISI of the last edge. */
const SETTLED_RUN = 3;
const DEEPEST_RUN = 4;
const MIN_SETTLED_SYMBOLS = 4;

/** Each level and its noise from the deepest runs the capture has enough of. `run` says how deep. */
function settledLevels(centres: readonly Centre[], labels: readonly number[], count: number) {
  const depths = Array.from({ length: count }, () => Array.from({ length: DEEPEST_RUN }, moments));
  let run = 0;
  for (const [i, centre] of centres.entries()) {
    const label = labels[i] ?? 0;
    run = label === labels[i - 1] && centre.ui === (centres[i - 1]?.ui ?? NaN) + 1 ? run + 1 : 1;
    // The last symbol of a run may already be on its way to the next level.
    const next = centres[i + 1];
    const last = next?.ui === centre.ui + 1 && labels[i + 1] !== label;
    const stats = depths[label]?.[last ? 0 : Math.min(run, DEEPEST_RUN) - 1];
    if (stats) observe(stats, centre.value);
  }
  return depths.map((byDepth) => {
    for (let depth = DEEPEST_RUN; depth > 0; depth--) {
      const pool = byDepth.slice(depth - 1).filter(stats => stats.count > 0);
      const total = pool.reduce((sum, stats) => sum + stats.count, 0);
      if (total < (depth > 1 ? MIN_SETTLED_SYMBOLS : 1)) continue;
      const level = pool.reduce((sum, stats) => sum + stats.mean * stats.count, 0) / total;
      const m2 = pool.reduce((sum, stats) => sum + stats.m2 + stats.count * (stats.mean - level) ** 2, 0);
      return { level, noise: total > 1 ? Math.sqrt(m2 / total) : null, run: depth };
    }
    return { level: null, noise: null, run: 0 };
  });
}

/** Rails cut at the slicing threshold cannot overlap. A closed eye shows instead as samples packed
 * right up to both sides of the cut: the gap is no wider than their own spacing explains.
 * `lower` is sorted downwards and `upper` upwards. */
function packedToTheCut(lower: readonly number[], upper: readonly number[], levelGap: number): boolean {
  const edge = (rail: readonly number[]) => {
    const drop = Math.floor(rail.length / 1000);
    const far = Math.min(rail.length - 1, drop + Math.max(20, 4 * drop));
    const at = rail[drop] ?? NaN;
    return { at, drop, spacing: far > drop ? Math.abs((rail[far] ?? NaN) - at) / (far - drop) : 0 };
  };
  const low = edge(lower);
  const high = edge(upper);
  const height = high.at - low.at;
  return height < 0.1 * levelGap
    && height <= 4 * (Math.max(low.drop, high.drop) + 2) * (low.spacing + high.spacing) / 2;
}

/** Time from the 50% crossing to `goal`, walking forward (step 1) or back (step -1).
 * Null when the signal turns back past `turn` first, or never gets there. */
function reachThreshold(capture: Capture, from: number, step: 1 | -1, crossing: number, midV: number,
  goal: number, turn: number, rising: boolean, reach: number): number | null {
  const sign = (rising ? 1 : -1) * step;
  let lastTime = crossing;
  let lastValue = midV;
  for (let i = from; i >= 0 && i < capture.time.length; i += step) {
    const t = capture.time[i] ?? NaN;
    const v = capture.value[i] ?? NaN;
    if (!(Math.abs(t - crossing) <= reach)) return null;
    if (sign * (v - goal) >= 0) return lastTime + (t - lastTime) * ((goal - lastValue) / (v - lastValue));
    if (sign * (v - turn) <= 0) return null;
    lastTime = t;
    lastValue = v;
  }
  return null;
}

/** Time from the crossing until the signal stays in the band at the symbol centre. An edge still
 * outside there is followed while the symbol is held; null when it never enters the band. */
function settlingAfter(capture: Capture, start: Centre, end: Centre, held: Centre, crossing: number,
  midV: number, target: number, band: number): number | null {
  let outside = true;
  let entry = crossing;
  let lastTime = crossing;
  let lastValue = midV;
  const visit = (t: number, v: number) => {
    const nextOutside = Math.abs(v - target) > band;
    if (outside && !nextOutside) {
      const boundary = lastValue > target ? target + band : target - band;
      entry = lastTime + (t - lastTime) * ((boundary - lastValue) / (v - lastValue));
    }
    outside = nextOutside;
    lastTime = t;
    lastValue = v;
  };
  for (let i = start.after; i < end.after; i++) {
    const t = capture.time[i] ?? NaN;
    if (t >= crossing) visit(t, capture.value[i] ?? NaN);
  }
  visit(end.time, end.value);
  for (let i = end.after; outside && i < held.after; i++) visit(capture.time[i] ?? NaN, capture.value[i] ?? NaN);
  if (outside) visit(held.time, held.value);
  return outside ? null : entry - crossing;
}

interface AveragedEdge {
  readonly sums: Float64Array;
  readonly counts: Uint32Array;
  edges: number;
}

function averagedEdge(): AveragedEdge {
  return { sums: new Float64Array(EDGE_BINS), counts: new Uint32Array(EDGE_BINS), edges: 0 };
}

/** Add one edge, as excursion past its new level over its swing, aligned on the 50% crossing. */
function addEdge(average: AveragedEdge, capture: Capture, from: number, crossing: number, until: number,
  period: number, target: number, swing: number) {
  average.edges++;
  let i = from;
  for (let bin = 0; bin < EDGE_BINS; bin++) {
    const t = crossing + (bin + 1) * period / EDGE_BINS;
    if (t > until) return;
    while (i < capture.time.length - 1 && (capture.time[i] ?? Infinity) < t) i++;
    const t0 = capture.time[i - 1] ?? NaN;
    const t1 = capture.time[i] ?? NaN;
    const v0 = capture.value[i - 1] ?? NaN;
    const v = v0 + ((capture.value[i] ?? NaN) - v0) * ((t - t0) / (t1 - t0));
    if (!Number.isFinite(v)) continue;
    average.sums[bin] = (average.sums[bin] ?? 0) + (v - target) / swing;
    average.counts[bin] = (average.counts[bin] ?? 0) + 1;
  }
}

/** Peak excursion of the averaged edge in percent, so that noise does not read as overshoot. */
function peakExcursion(average: AveragedEdge, direction: 1 | -1): number | null {
  // With few edges the average still holds noise; the caller flags that.
  const enough = average.edges < MIN_AVERAGED_EDGES ? Math.max(1, average.edges / 2)
    : Math.max(MIN_AVERAGED_EDGES, average.edges / 10);
  let peak: number | null = null;
  for (let bin = 0; bin < EDGE_BINS; bin++) {
    const count = average.counts[bin] ?? 0;
    if (count < enough) continue;
    peak = Math.max(peak ?? 0, direction * 100 * ((average.sums[bin] ?? 0) / count));
  }
  return peak;
}

// Find the voltage where the averaged rising and falling trajectories intersect.
// Each trajectory is represented by the times at 25%, 50% and 75% of the gap.
function crossingFraction(edges: readonly Crossing[]): number | null {
  const rise = [moments(), moments(), moments()];
  const fall = [moments(), moments(), moments()];
  for (const edge of edges) {
    if (edge.before === null || edge.after === null) continue;
    const group = edge.rising ? rise : fall;
    const low = group[0];
    const mid = group[1];
    const high = group[2];
    if (!low || !mid || !high) continue;
    observe(low, edge.before);
    observe(mid, edge.mid);
    observe(high, edge.after);
  }
  for (let i = 0; i < 2; i++) {
    const r0 = rise[i];
    const r1 = rise[i + 1];
    const f0 = fall[i];
    const f1 = fall[i + 1];
    if (!r0 || !r1 || !f0 || !f1 || r0.count < 2 || f0.count < 2) continue;
    const left = r0.mean - f0.mean;
    const right = r1.mean - f1.mean;
    if (left <= 0 && right >= 0 && right > left) return 0.25 * (i + 1 - left / (right - left));
  }
  return null;
}

function summarizeCrossings(edges: readonly Crossing[], fraction: number | null, period: number, errorsS?: number[]) {
  const all = moments();
  const rise = moments();
  const fall = moments();
  const riseMid = moments();
  const fallMid = moments();
  const patterns = new Map<number, Moments>();
  for (const edge of edges) {
    // Measure DCD at the fixed 50% reference. The fitted intersection would
    // cancel the difference between the mean rising and falling times.
    observe(edge.rising ? riseMid : fallMid, edge.mid);
    let position = edge.mid;
    if (fraction !== null && fraction !== 0.5) {
      const side = fraction < 0.5 ? edge.before : edge.after;
      if (side === null) continue;
      position += 4 * Math.abs(fraction - 0.5) * (side - edge.mid);
    }
    observe(all, position);
    errorsS?.push(position * period);
    observe(edge.rising ? rise : fall, position);
    if (edge.pattern !== null) {
      let stats = patterns.get(edge.pattern);
      if (!stats) {
        stats = moments();
        patterns.set(edge.pattern, stats);
      }
      observe(stats, position);
    }
  }
  const groupMeans = [...patterns.values()].filter((group) => group.count >= 3).map((group) => group.mean);
  const deviation = rms(all);
  return {
    all,
    bothDirections: rise.count >= 2 && fall.count >= 2,
    jitterRmsS: deviation === null ? null : deviation * period,
    jitterPeakToPeakS: all.count >= 2 ? (all.max - all.min) * period : null,
    dcdS: riseMid.count >= 2 && fallMid.count >= 2 ? Math.abs(riseMid.mean - fallMid.mean) * period : null,
    ddjS: groupMeans.length >= 2 ? (Math.max(...groupMeans) - Math.min(...groupMeans)) * period : null,
  };
}

function equalizationMeans(transition: readonly Moments[], run: readonly Moments[]) {
  // Compare the two outer rails with equal weight in each population. Half the
  // high-to-low separation is the level magnitude even for a DC-offset capture.
  const lowT = transition[0];
  const highT = transition.at(-1);
  const lowR = run[0];
  const highR = run.at(-1);
  if (!lowT?.count || !highT?.count || !lowR?.count || !highR?.count) return null;
  const t = (highT.mean - lowT.mean) / 2;
  const r = (highR.mean - lowR.mean) / 2;
  return t > 0 && r > 0 ? { t, r, ratioDb: 20 * (Math.log10(t) - Math.log10(r)) } : null;
}

function innerEdges(fold: EyeFold, centres: readonly Centre[], labels: readonly number[], eye: number, centreUI: number) {
  const lower: number[] = [];
  const upper: number[] = [];
  const { phaseUI, value } = fold;
  for (const [i, centre] of centres.entries()) {
    const label = labels[i];
    const rail = label === eye ? lower : label === eye + 1 ? upper : null;
    if (!rail) continue;
    // Keep the same symbol decisions when resampling at the measured phase.
    // Assigning rails from the new voltages could hide overlap between them.
    const target = centre.ui + centreUI;
    let after = centre.after;
    while (after > 0 && (phaseUI[after - 1] ?? -Infinity) >= target) after--;
    while (after < phaseUI.length && (phaseUI[after] ?? Infinity) < target) after++;
    const right = phaseUI[after];
    const yRight = value[after];
    if (right === undefined || yRight === undefined) continue;
    if (right === target) {
      rail.push(yRight);
      continue;
    }
    const left = phaseUI[after - 1];
    const yLeft = value[after - 1];
    if (left === undefined || yLeft === undefined || right - left > 1 || !(left < target && target < right)) continue;
    rail.push(yLeft + (yRight - yLeft) * (target - left) / (right - left));
  }
  lower.sort((a, b) => b - a);
  upper.sort((a, b) => a - b);
  // Drop the innermost 0.1% of each rail. Short captures use the extrema.
  return {
    y1: lower[Math.floor(lower.length / 1000)], y2: upper[Math.floor(upper.length / 1000)],
    packed: (gap: number) => packedToTheCut(lower, upper, gap),
  };
}

export function measureEye(capture: Capture, centres: readonly Centre[], estimates: readonly number[], fit: ClockFit,
  anchors: readonly ClockAnchor[], fold: EyeFold, riseFall: '20-80' | '10-90', measureEdges: boolean) {
  const [foldMin, foldMax] = fold.xSpanUI;
  const rails = estimates.map(moments);
  const labels = centres.map((centre) => {
    const label = nearestLevel(centre.value, estimates);
    const rail = rails[label];
    if (rail) observe(rail, centre.value);
    return label;
  });
  const levels = rails.map(mean);
  const noise = rails.map(rms);
  const settled = settledLevels(centres, labels, rails.length);
  let levelsUnsettled = false;
  const transitions = rails.map(moments);
  const runs = rails.map(moments);
  const crossings: Crossing[][] = rails.slice(1).map(() => []);
  const riseTime = moments();
  const fallTime = moments();
  const slew = moments();
  const settling = moments();
  const overshoot = averagedEdge();
  const undershoot = averagedEdge();
  const unfinished = { rise: 0, fall: 0, settling: 0 };
  const seen = { rise: 0, fall: 0, settling: 0 };
  let longestUnsettledS = 0;
  const innerFraction = riseFall === '10-90' ? 0.1 : 0.2;

  for (let i = 1; measureEdges && i < centres.length; i++) {
    const previous = centres[i - 1];
    const current = centres[i];
    const from = labels[i - 1];
    const to = labels[i];
    if (!previous || !current || from === undefined || to === undefined || current.ui !== previous.ui + 1) continue;
    const population = (from === to ? runs : transitions)[to];
    if (population) observe(population, current.value);
    if (from === to) continue;
    const rising = to > from;
    // Edge thresholds sit between settled levels: symbol centres of a slow channel read inside them.
    const pre = settled[from]?.level;
    const post = settled[to]?.level;
    if (pre == null || post == null) continue;
    const older = centres[i - 3];
    const pattern = older?.ui === current.ui - 3
      ? (((labels[i - 3] ?? 0) * rails.length + (labels[i - 2] ?? 0)) * rails.length + from) * rails.length + to
      : null;
    const phase = (t: number) => phaseAt(t, fit, anchors) - current.ui;
    const startV = pre + (post - pre) * innerFraction;
    const midV = Math.min(pre, post) + Math.abs(post - pre) / 2;
    const endV = post - (post - pre) * innerFraction;
    const targets = [midV];
    const eyeThresholds = [];
    for (let eye = Math.min(from, to); eye < Math.max(from, to); eye++) {
      const lower = levels[eye];
      const upper = levels[eye + 1];
      const group = crossings[eye];
      if (lower == null || upper == null || !group || upper <= lower) continue;
      const gap = upper - lower;
      const lowV = lower + gap * 0.25;
      const middleV = lower + gap * 0.5;
      const highV = lower + gap * 0.75;
      targets.push(lowV, middleV, highV);
      eyeThresholds.push({ lowV, middleV, highV, group });
    }
    const times = thresholdTimes(capture, previous, current, targets, rising);
    for (const { lowV, middleV, highV, group } of eyeThresholds) {
      const low = times.get(lowV);
      const mid = times.get(middleV);
      const high = times.get(highV);
      if (mid === undefined) continue;
      group.push({ before: low === undefined ? null : phase(low), mid: phase(mid), after: high === undefined ? null : phase(high), rising, pattern });
    }
    const mid = times.get(midV);
    if (mid === undefined) continue;
    if (Math.min(settled[from]?.run ?? 0, settled[to]?.run ?? 0) < SETTLED_RUN) levelsUnsettled = true;
    const swing = Math.abs(post - pre);
    let from_ = previous.after;
    while (from_ < current.after && (capture.time[from_] ?? Infinity) <= mid) from_++;
    const reach = EDGE_REACH_UI * fit.period;
    const first = reachThreshold(capture, from_ - 1, -1, mid, midV, startV, (midV + endV) / 2, rising, reach);
    const last = reachThreshold(capture, from_, 1, mid, midV, endV, (midV + startV) / 2, rising, reach);
    const direction = rising ? 'rise' : 'fall';
    seen[direction]++;
    if (first !== null && last !== null && last > first) {
      observe(rising ? riseTime : fallTime, last - first);
      observe(slew, swing * (1 - 2 * innerFraction) / (last - first));
    } else unfinished[direction]++;
    let held = current;
    for (let k = i + 1; k < centres.length; k++) {
      const next = centres[k];
      if (!next || labels[k] !== to || next.ui !== held.ui + 1) break;
      held = next;
    }
    const band = Math.max(0.05 * swing, 3 * (settled[to]?.noise ?? noise[to] ?? 0));
    if (band < swing / 2) {
      seen.settling++;
      const took = settlingAfter(capture, previous, current, held, mid, midV, post, band);
      if (took === null) {
        unfinished.settling++;
        longestUnsettledS = Math.max(longestUnsettledS, held.time - mid);
      } else observe(settling, took);
    }
    addEdge(rising ? overshoot : undershoot, capture, from_, mid, held.time, fit.period, post, swing);
  }

  const primaryIndex = Math.floor(rails.length / 2) - 1;
  const crossingErrorsS: number[][] = [];
  const summaries = crossings.map((edges, index) => {
    const fraction = crossingFraction(edges);
    const errors: number[] = [];
    crossingErrorsS[index] = errors;
    return { fraction, ...summarizeCrossings(edges, fraction, fit.period, errors) };
  });
  const openings: EyeOverlay['openings'][number][] = [];
  const eyes: EyeOpening[] = [];
  const centre = (foldMin + foldMax) / 2;
  const shift = centre - 0.5;
  for (let i = 0; i < summaries.length; i++) {
    const lower = levels[i];
    const upper = levels[i + 1];
    const lowerNoise = noise[i];
    const upperNoise = noise[i + 1];
    const summary = summaries[i];
    let opening: EyeOverlay['openings'][number] = null;
    let heightV: number | null = null;
    let overlapping = false;
    let height3SigmaV: number | null = null;
    let widthUI: number | null = null;
    let centreUI: number | null = null;
    let qFactor: number | null = null;
    if (lower != null && upper != null && lowerNoise != null && upperNoise != null && summary) {
      const noiseSum = lowerNoise + upperNoise;
      const gap = upper - lower;
      const q = gap / noiseSum;
      qFactor = Number.isFinite(q) && q > 0 ? q : null;
      const statisticalHeight = (upper - 3 * upperNoise) - (lower + 3 * lowerNoise);
      const x1 = summary.all.max;
      const x2 = summary.all.min + 1;
      const hasWidth = x2 > x1 && summary.bothDirections;
      if (!measureEdges || hasWidth) {
        if (statisticalHeight > 0) height3SigmaV = statisticalHeight;
        // A manual fold with too few edges can still report rail measurements.
        const phase = hasWidth ? (x1 + x2) / 2 : 0.5;
        const { y1, y2, packed } = innerEdges(fold, centres, labels, i, phase);
        overlapping = y1 !== undefined && y2 !== undefined && packed(gap);
        if (overlapping) height3SigmaV = null;
        else if (y1 !== undefined && y2 !== undefined && y2 > y1) {
          heightV = y2 - y1;
          if (hasWidth) {
            widthUI = x2 - x1;
            centreUI = phase;
            const y = lower + (summary.fraction ?? 0.5) * gap;
            const x = summary.all.mean;
            const first = Math.ceil(foldMin - x);
            const last = Math.floor(foldMax - x);
            opening = {
              height: { x: centreUI + shift, y1, y2 },
              width: { x1: x1 + shift, x2: x2 + shift, y },
              crossings: Array.from({ length: last - first + 1 }, (_, ui) => ({ x: x + first + ui, y })),
            };
          }
        }
      }
    }
    openings.push(opening);
    eyes.push({ heightV, height3SigmaV, widthUI, widthS: widthUI === null ? null : widthUI * fit.period, qFactor, centreUI,
      ...(overlapping ? { overlapping } : {}) });
  }

  const nrz = levels.length === 2;
  const primary = summaries[primaryIndex];
  const zero = levels[0] ?? null;
  const one = levels.at(-1) ?? null;
  const amplitude = zero !== null && one !== null && one > zero ? one - zero : null;
  const bottomNoise = noise[0];
  const topNoise = noise.at(-1);
  const combined = bottomNoise != null && topNoise != null ? Math.hypot(bottomNoise, topNoise) * Math.SQRT1_2 : 0;
  const equalization = equalizationMeans(transitions, runs);
  const ratioDb = equalization?.ratioDb ?? null;
  const gaps = levels.slice(1).flatMap((upper, i) => {
    const lower = levels[i];
    return lower != null && upper != null && upper > lower ? [upper - lower] : [];
  });
  const levelSpacing = !nrz && amplitude !== null && gaps.length === levels.length - 1
    ? Math.min(...gaps) / (amplitude / gaps.length) : null;
  const eyeCentres = eyes.flatMap(eye => eye.centreUI === null ? [] : [eye.centreUI]);
  const eyeSkewS = !nrz && eyeCentres.length === eyes.length
    ? (Math.max(...eyeCentres) - Math.min(...eyeCentres)) * fit.period : null;
  const riseIncomplete = unfinished.rise > MAX_UNFINISHED_SHARE * seen.rise;
  const fallIncomplete = unfinished.fall > MAX_UNFINISHED_SHARE * seen.fall;
  const settlingIncomplete = unfinished.settling > MAX_UNFINISHED_SHARE * seen.settling;
  const measurements: EyeMeasurements = {
    amplitude: {
      eyeHeightV: nrz ? eyes[0]?.heightV ?? null : null,
      eyeHeight3SigmaV: nrz ? eyes[0]?.height3SigmaV ?? null : null,
      eyeAmplitudeV: amplitude, oneLevelV: one, zeroLevelV: zero, railNoiseRmsV: noise,
      qFactor: nrz ? eyes[0]?.qFactor ?? null : null,
      // Signal power is the squared half-swing for equally weighted NRZ rails.
      snrDb: nrz && amplitude !== null && combined > 0 ? 20 * (Math.log10(amplitude / 2) - Math.log10(combined)) : null,
      crossingPercent: nrz && primary?.fraction != null ? 100 * primary.fraction : null,
      overshootPercent: peakExcursion(overshoot, 1),
      undershootPercent: peakExcursion(undershoot, -1),
      ...(overshoot.edges < MIN_AVERAGED_EDGES ? { overshootFewEdges: true } : {}),
      ...(undershoot.edges < MIN_AVERAGED_EDGES ? { undershootFewEdges: true } : {}),
      // With no settled edge at all, the longest one followed is a floor.
      settlingTimeS: mean(settling) ?? (unfinished.settling ? longestUnsettledS : null),
      ...(settlingIncomplete ? { settlingIncomplete } : {}),
      ...(!settling.count && unfinished.settling ? { settlingAtLeast: true } : {}),
    },
    timing: {
      eyeWidthUI: nrz ? eyes[0]?.widthUI ?? null : null,
      eyeWidthS: nrz ? eyes[0]?.widthS ?? null : null,
      jitterRmsS: primary?.jitterRmsS ?? null, jitterPeakToPeakS: primary?.jitterPeakToPeakS ?? null, dcdS: primary?.dcdS ?? null,
      riseTimeS: mean(riseTime), fallTimeS: mean(fallTime), slewRateVPerS: mean(slew),
      ...(levelsUnsettled ? { levelsUnsettled } : {}),
      ...(riseIncomplete ? { riseIncomplete } : {}), ...(fallIncomplete ? { fallIncomplete } : {}),
    },
    equalization: {
      transitionMeanV: equalization?.t ?? null, runMeanV: equalization?.r ?? null, ratioDb,
      verdict: ratioDb === null ? null : ratioDb < -0.4 ? 'under' : ratioDb > 0.4 ? 'over' : 'balanced',
      ddjS: primary?.ddjS ?? null,
    },
    eyes, levelSpacing, eyeSkewS,
  };
  return { measurements, levels, openings, crossingUI: primary?.all.count ? primary.all.mean : 0, crossingErrorsS, primaryIndex };
}
