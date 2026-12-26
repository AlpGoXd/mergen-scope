import type { EyeTraceData } from './outputs';
import type { Trace } from '../../../types/trace';

export const EYE_BER_OPTIONS = ['1e-9', '1e-12', '1e-15'] as const;
export const DEFAULT_EYE_BER = '1e-12';
export const BATHTUB_FLOOR = 1e-18;
export const TOO_FEW_TAIL_CROSSINGS = 'Too few distinct crossings in the tails to estimate jitter.';

export interface BathtubReference {
  readonly ber: number;
  readonly opening: readonly [number, number] | null;
}

export function bathtubReference(trace: Trace): BathtubReference | null {
  const reference = trace.parameters?.['bathtub'];
  if (trace.parameters?.['transform'] !== 'bathtub' || !reference || typeof reference !== 'object'
    || !('ber' in reference) || !('opening' in reference)) return null;
  const { ber, opening } = reference;
  if (typeof ber !== 'number' || !EYE_BER_OPTIONS.some(option => Number(option) === ber)) return null;
  if (opening === null) return { ber, opening };
  if (!Array.isArray(opening) || opening.length !== 2) return null;
  const [left, right]: readonly unknown[] = opening;
  return typeof left === 'number' && typeof right === 'number' && left >= 0 && right <= 1 && left < right
    ? { ber, opening: [left, right] } : null;
}

export function eyeBerLabel(ber: number): string {
  return ber.toExponential(0);
}

// Acklam's rational approximation of the inverse standard normal CDF.
// Evaluate the small probability directly to avoid rounding 1 - p to 1.
export function inverseQ(p: number): number {
  if (p === 0) return Infinity;
  if (p === 1) return -Infinity;
  if (!(p > 0 && p < 1)) return NaN;
  if (p > 0.5) return -inverseQ(1 - p);
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    return -(((((-0.007784894002430293 * q - 0.3223964580411365) * q - 2.400758277161838) * q
      - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783)
      / ((((0.007784695709041462 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1);
  }
  const q = 0.5 - p;
  const r = q * q;
  return (((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r
    + 138.3577518672690) * r - 30.66479806614716) * r + 2.506628277459239) * q
    / (((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r
      + 66.80131188771972) * r - 13.28068155288572) * r + 1);
}

// Complementary error function approximation from Numerical Recipes, evaluated
// in the tail so probabilities near the BER floor retain relative precision.
function gaussianTail(z: number): number {
  const x = Math.abs(z) * Math.SQRT1_2;
  const t = 1 / (1 + x / 2);
  const tail = 0.5 * t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196
    + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398
    + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z === 0 ? 0.5 : z < 0 ? 1 - tail : tail;
}

export interface DualDirac {
  readonly earlyS: number;
  readonly lateS: number;
  readonly rjS: number;
}

export function fitDualDirac(crossingsS: readonly number[]): DualDirac | null {
  const sorted = crossingsS.filter(Number.isFinite);
  const count = sorted.length;
  // Use plotting positions (rank + 0.5) / N in each outer 1e-2 to 1e-5
  // tail of all observed edges. For short captures the smallest rank limits
  // the probability. Skip the single most extreme observation on each side.
  const first = Math.max(1, Math.ceil(1e-5 * count - 0.5));
  const end = Math.floor(1e-2 * count + 0.5);
  if (end - first < 8) return null;
  sorted.sort((a, b) => a - b);
  const early = sorted[first] ?? NaN;
  const late = sorted[count - 1 - first] ?? NaN;
  if (!(early < (sorted[end - 1] ?? NaN) && late > (sorted[count - end] ?? NaN))) return null;

  const fit = (weight: number) => {
    let meanQ = 0, meanEarly = 0, meanLate = 0;
    let varQ = 0, covEarly = 0, covLate = 0;
    for (let i = first; i < end; i++) {
      const q = inverseQ((i + 0.5) / count / weight);
      const lo = (sorted[i] ?? NaN) - early;
      const hi = (sorted[count - 1 - i] ?? NaN) - late;
      const n = i - first + 1;
      const dq = q - meanQ;
      meanQ += dq / n;
      meanEarly += (lo - meanEarly) / n;
      meanLate += (hi - meanLate) / n;
      varQ += dq * (q - meanQ);
      covEarly += dq * (lo - meanEarly);
      covLate += dq * (hi - meanLate);
    }
    // Pool the two Q-scale slopes for a common Gaussian RMS jitter.
    const rjS = (covLate - covEarly) / (2 * varQ);
    return { earlyS: early + meanEarly + rjS * meanQ, lateS: late + meanLate - rjS * meanQ, rjS };
  };
  const pair = fit(0.5);
  // If the intercepts cross, constrain DJ to zero. A single Gaussian has
  // unit weight in both tails, so fit again with the corresponding Q scale.
  let model = pair;
  if (pair.earlyS > pair.lateS) {
    const single = fit(1);
    const mean = single.earlyS / 2 + single.lateS / 2;
    model = { earlyS: mean, lateS: mean, rjS: single.rjS };
  }
  return model.rjS > 0 && [model.earlyS, model.lateS, model.rjS].every(Number.isFinite) ? model : null;
}

export function jitterAtBer(model: DualDirac, bitLengthS: number, ber: number) {
  const djS = model.lateS - model.earlyS;
  // The Bathtub crossings include transition density, so TJ is typically
  // slightly smaller than the textbook DJ + 2 * Q(BER) * RJ.
  const origin = bathtubPhase([model], bitLengthS);
  const opening = bathtubOpening([model], bitLengthS, ber, origin);
  const widthUI = opening ? opening[1] - opening[0] : 0;
  // With no opening, TJ is one UI or more; the model cannot say how much more.
  return { closed: !opening, rjS: model.rjS, djS, tjS: (1 - widthUI) * bitLengthS, widthS: widthUI * bitLengthS, widthUI };
}

function timingBer(model: DualDirac, period: number, x: number): number {
  const { earlyS, lateS, rjS } = model;
  // Left crossing's right tail plus right crossing's left tail. Each wall
  // assumes transition density 0.5 and equal weights for the two Diracs.
  const left = x * period;
  const right = (x - 1) * period;
  return 0.25 * (gaussianTail((left - lateS) / rjS) + gaussianTail((left - earlyS) / rjS)
    + gaussianTail((earlyS - right) / rjS) + gaussianTail((lateS - right) / rjS));
}

/** Find the boundary of a sublevel interval along a monotone wall. */
function berBoundary(error: (position: number) => number, target: number, outside: number, inside: number): number {
  for (let i = 0; i < 48; i++) {
    const mid = (inside + outside) / 2;
    if (error(mid) <= target) inside = mid;
    else outside = mid;
  }
  return inside;
}

function timingWindow(model: DualDirac, period: number) {
  const left = model.lateS / period;
  const right = 1 + model.earlyS / period;
  return { left, right, centre: (left + right) / 2 };
}

function timingOpening(model: DualDirac, period: number, ber: number): readonly [number, number] | null {
  const { left, right, centre } = timingWindow(model, period);
  const at = (x: number) => timingBer(model, period, x);
  return left < right && at(centre) < ber
    ? [berBoundary(at, ber, left, centre), berBoundary(at, ber, right, centre)] : null;
}

function bathtubPhase(models: readonly DualDirac[], period: number) {
  const windows = models.map(model => timingWindow(model, period));
  const left = Math.max(...windows.map(window => window.left));
  const right = Math.min(...windows.map(window => window.right));
  return (left + right - 1) / 2;
}

function bathtubOpening(models: readonly DualDirac[], period: number, ber: number, origin: number): readonly [number, number] | null {
  const bounds = models.map(model => timingOpening(model, period, ber)).filter(bound => bound !== null);
  if (bounds.length !== models.length) return null;
  const start = Math.max(...bounds.map(([x]) => x)) - origin;
  const end = Math.min(...bounds.map(([, x]) => x)) - origin;
  return start >= 0 && end <= 1 && start < end ? [start, end] : null;
}

export function bathtubTrace(fits: readonly (DualDirac | null)[], period: number, ber: number): EyeTraceData {
  const models = fits.filter(model => model !== null);
  if (!models.length || models.length !== fits.length) return { data: [], reason: TOO_FEW_TAIL_CROSSINGS };
  // Use a common phase for PAM eyes and plot their worst timing BER at each
  // position. Use the fitted model across the whole UI, without empirical CDF blending.
  const origin = bathtubPhase(models, period);
  const error = (x: number) => Math.max(...models.map(model => timingBer(model, period, origin + x)));
  const opening = bathtubOpening(models, period, ber, origin);
  const positions = new Set(Array.from({ length: 513 }, (_, i) => i / 512));
  for (const x of opening ?? []) positions.add(x);
  const data = [...positions].sort((a, b) => a - b).map(freq => ({
    freq, amp: opening?.includes(freq) ? ber : Math.max(BATHTUB_FLOOR, error(freq)),
  }));
  return { data, bathtub: { ber, opening } };
}

export interface BerContour {
  readonly points: readonly { readonly x: number; readonly y: number }[];
}

export function eyeBerContour(model: DualDirac, period: number, ber: number,
  lower: number, upper: number, lowerNoise: number, upperNoise: number): BerContour | null {
  const { left, right, centre } = timingWindow(model, period);
  const gap = upper - lower;
  if (!(gap > 0 && left < right && lowerNoise >= 0 && upperNoise >= 0)
    || ![gap, lowerNoise, upperNoise].every(Number.isFinite)) return null;
  // Work in normalized rail coordinates. A noiseless rail is the zero-noise
  // limit of the Gaussian, approximated here below plot/sample resolution.
  const loSigma = Math.max(1e-12, lowerNoise / gap);
  const hiSigma = Math.max(1e-12, upperNoise / gap);
  const voltageBer = (y: number) => 0.5 * (gaussianTail(y / loSigma) + gaussianTail((1 - y) / hiSigma));
  let lo = 0, hi = 1;
  for (let i = 0; i < 64; i++) {
    const a = (2 * lo + hi) / 3;
    const b = (lo + 2 * hi) / 3;
    if (voltageBer(a) <= voltageBer(b)) hi = b;
    else lo = a;
  }
  const middle = (lo + hi) / 2;
  const bestVoltage = voltageBer(middle);
  // At low BER use the sum of timing and amplitude error probabilities.
  const combined = (x: number) => timingBer(model, period, x) + bestVoltage;
  if (!(combined(centre) < ber)) return null;
  const start = berBoundary(combined, ber, left, centre);
  const end = berBoundary(combined, ber, right, centre);
  const bottom = [], top = [];
  for (let i = 0; i <= 64; i++) {
    // Place samples more closely near the vertical walls.
    const x = start + (end - start) * (1 - Math.cos(Math.PI * i / 64)) / 2;
    const budget = ber - timingBer(model, period, x);
    const low = berBoundary(voltageBer, budget, 0, middle);
    const high = berBoundary(voltageBer, budget, 1, middle);
    bottom.push({ x, y: lower + gap * low });
    top.push({ x, y: lower + gap * high });
  }
  return { points: [...bottom, ...top.reverse()] };
}
