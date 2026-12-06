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

function edgeTail(capture: Capture, start: Centre, end: Centre, crossing: number, midV: number, target: number, band: number, rising: boolean) {
  let outside = true;
  let entry = crossing;
  let extreme = end.value;
  let lastTime = crossing;
  let lastValue = midV;
  for (let i = start.after; i <= end.after; i++) {
    const t = i === end.after ? end.time : capture.time[i];
    const v = i === end.after ? end.value : capture.value[i];
    if (t === undefined || v === undefined || t < crossing) continue;
    extreme = rising ? Math.max(extreme, v) : Math.min(extreme, v);
    const nextOutside = Math.abs(v - target) > band;
    if (outside && !nextOutside) {
      const boundary = lastValue > target ? target + band : target - band;
      entry = lastTime + (t - lastTime) * (boundary - lastValue) / (v - lastValue);
    }
    outside = nextOutside;
    lastTime = t;
    lastValue = v;
  }
  return { extreme, settling: outside ? null : entry - crossing };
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
  return { y1: lower[Math.floor(lower.length / 1000)], y2: upper[Math.floor(upper.length / 1000)] };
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
  const transitions = rails.map(moments);
  const runs = rails.map(moments);
  const crossings: Crossing[][] = rails.slice(1).map(() => []);
  const riseTime = moments();
  const fallTime = moments();
  const slew = moments();
  const settling = moments();
  const overshoot = moments();
  const undershoot = moments();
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
    const pre = levels[from];
    const post = levels[to];
    if (pre == null || post == null) continue;
    const older = centres[i - 3];
    const pattern = older?.ui === current.ui - 3
      ? (((labels[i - 3] ?? 0) * rails.length + (labels[i - 2] ?? 0)) * rails.length + from) * rails.length + to
      : null;
    const phase = (t: number) => phaseAt(t, fit, anchors) - current.ui;
    const startV = pre + (post - pre) * innerFraction;
    const midV = Math.min(pre, post) + Math.abs(post - pre) / 2;
    const endV = post - (post - pre) * innerFraction;
    const targets = [startV, midV, endV];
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
    const first = times.get(startV);
    const mid = times.get(midV);
    const last = times.get(endV);
    const swing = Math.abs(post - pre);
    if (first !== undefined && last !== undefined && last > first) {
      observe(rising ? riseTime : fallTime, last - first);
      observe(slew, swing * (1 - 2 * innerFraction) / (last - first));
    }
    if (mid !== undefined) {
      const band = Math.max(0.05 * swing, 3 * (noise[to] ?? 0));
      const tail = edgeTail(capture, previous, current, mid, midV, post, band, rising);
      if (tail.settling !== null && band < swing / 2) observe(settling, tail.settling);
      const excess = Math.max(0, (tail.extreme - post) * (rising ? 1 : -1));
      observe(rising ? overshoot : undershoot, 100 * (excess / swing));
    }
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
        const { y1, y2 } = innerEdges(fold, centres, labels, i, phase);
        if (y1 !== undefined && y2 !== undefined && y2 > y1) {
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
    eyes.push({ heightV, height3SigmaV, widthUI, widthS: widthUI === null ? null : widthUI * fit.period, qFactor, centreUI });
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
  const measurements: EyeMeasurements = {
    amplitude: {
      eyeHeightV: nrz ? eyes[0]?.heightV ?? null : null,
      eyeHeight3SigmaV: nrz ? eyes[0]?.height3SigmaV ?? null : null,
      eyeAmplitudeV: amplitude, oneLevelV: one, zeroLevelV: zero, railNoiseRmsV: noise,
      qFactor: nrz ? eyes[0]?.qFactor ?? null : null,
      // Signal power is the squared half-swing for equally weighted NRZ rails.
      snrDb: nrz && amplitude !== null && combined > 0 ? 20 * (Math.log10(amplitude / 2) - Math.log10(combined)) : null,
      crossingPercent: nrz && primary?.fraction != null ? 100 * primary.fraction : null,
      overshootPercent: overshoot.count > 0 ? overshoot.max : null,
      undershootPercent: undershoot.count > 0 ? undershoot.max : null,
      settlingTimeS: mean(settling),
    },
    timing: {
      eyeWidthUI: nrz ? eyes[0]?.widthUI ?? null : null,
      eyeWidthS: nrz ? eyes[0]?.widthS ?? null : null,
      jitterRmsS: primary?.jitterRmsS ?? null, jitterPeakToPeakS: primary?.jitterPeakToPeakS ?? null, dcdS: primary?.dcdS ?? null,
      riseTimeS: mean(riseTime), fallTimeS: mean(fallTime), slewRateVPerS: mean(slew),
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
