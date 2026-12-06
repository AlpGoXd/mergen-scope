import type { ComplexRootHz, CtleTransferFunction, ZeroPolesSpec } from './types';

const TWO_PI = 2 * Math.PI;
const MAX_ROOTS_PER_SIDE = 8;

export interface BiquadSection {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

export interface RootParseOk {
  readonly ok: true;
  readonly roots: readonly ComplexRootHz[];
  readonly count: number;
}

export interface RootParseErr {
  readonly ok: false;
  readonly error: string;
}

export type RootParseResult = RootParseOk | RootParseErr;

/**
 * Solve the one-zero, two-pole CTLE transfer function:
 *   H(s) = A_dc · (ωp1 · ωp2 / ωz) · (s + ωz) / ((s + ωp1)(s + ωp2))
 * with A_dc = 10^(-peakingDb / 20), so that:
 *   1. |H(jω)| attains its maximum at ω_peak = 2π · peakFreqHz, and
 *   2. |H(jω_peak)| / |H(0)| = G = 10^(peakingDb / 20) (peak is `peakingDb` dB above DC,
 *      placing the peak gain at 0 dB).
 *
 * Derivation in normalized squared frequencies u = (ω/ω_peak)², z = (ωz/ω_peak)²,
 * p1 = (ωp1/ω_peak)², p2 = (ωp2/ω_peak)²:
 *   R(u) = |H(jω)/H(0)|² = (p1 · p2 / z) · (u + z) / ((u + p1)(u + p2)).
 * Setting d/du ln R(u) = 0 at u = 1 gives:
 *   1/(1 + z) = 1/(1 + p1) + 1/(1 + p2)  =>  z = (p1·p2 - 1) / (2 + p1 + p2).
 * Substituting z into R(1) simplifies the (2 + p1 + p2) factor out identically:
 *   R(1) = p1·p2 / (p1·p2 - 1).
 * Equating R(1) = G² gives the unique closed-form solution:
 *   p1·p2 = G² / (G² - 1)  =>  p1 = G² / ((G² - 1) · p2),
 *   z = (p1·p2 - 1) / (2 + p1 + p2) = 1 / ((G² - 1) · (2 + p1 + p2)).
 * Because 1/(1+z)² = (1/(1+p1) + 1/(1+p2))² > 1/(1+p1)² + 1/(1+p2)², d²/du² ln R(1) < 0,
 * so u = 1 is always a strict global maximum for any peakingDb > 0 and secondPoleHz > 0.
 */
export function solvePeakingToZeroPoles(
  peakingDb: number,
  peakFreqHz: number,
  secondPoleHz: number,
): ZeroPolesSpec {
  const safePeak = Math.max(1, peakFreqHz);
  const safeFp2 = Math.max(1, secondPoleHz);
  if (!(peakingDb > 1e-6)) {
    return {
      dcGainDb: 0,
      fzHz: safePeak,
      fp1Hz: safePeak,
      fp2Hz: safeFp2,
    };
  }
  const gSq = 10 ** (peakingDb / 10);
  const p2 = (safeFp2 / safePeak) ** 2;
  const p1p2 = gSq / (gSq - 1);
  const p1 = p1p2 / p2;
  const z = (p1p2 - 1) / (2 + p1 + p2);
  return {
    dcGainDb: -peakingDb,
    fzHz: safePeak * Math.sqrt(z),
    fp1Hz: safePeak * Math.sqrt(p1),
    fp2Hz: safeFp2,
  };
}

export function zeroPolesToTransferFunction(spec: ZeroPolesSpec, prewarpHz: number): CtleTransferFunction {
  const adc = 10 ** (spec.dcGainDb / 20);
  // H(s) = A_dc · (ωp1 · ωp2 / ωz) · (s + ωz) / ((s + ωp1)(s + ωp2))
  // With ω = 2π·f, gainK = A_dc · 2π · fp1 · fp2 / fz.
  const gainK = adc * TWO_PI * spec.fp1Hz * spec.fp2Hz / spec.fzHz;
  return {
    zeros: [{ re: spec.fzHz, im: 0 }],
    poles: [
      { re: spec.fp1Hz, im: 0 },
      { re: spec.fp2Hz, im: 0 },
    ],
    gainK,
    prewarpHz,
  };
}

export function rootCount(roots: readonly ComplexRootHz[]): number {
  let total = 0;
  for (const root of roots) total += root.im > 0 ? 2 : 1;
  return total;
}

const SI_SCALE: Readonly<Record<string, number>> = {
  m: 1e-3,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
};

/** Parse a single scalar frequency token with optional SI suffix (k/M/G/T) and optional Hz. */
export function parseFrequencyToken(raw: string): number {
  const cleaned = raw.trim().replace(/−/g, '-').replace(/\s+/g, '');
  if (!cleaned) return NaN;
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([mkKMGT])?(?:hz)?$/i.exec(cleaned);
  if (!match) return NaN;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return NaN;
  const prefix = match[2];
  if (!prefix) return num;
  // Distinguish 'm' (milli) vs 'M' (mega); other prefixes case-insensitive.
  const scale = SI_SCALE[prefix] ?? SI_SCALE[prefix.toUpperCase()];
  return scale !== undefined ? num * scale : NaN;
}

/**
 * Parse a comma-separated list of poles or zeros in Hz.
 * Supports real roots ("650M", "1.95G", "5e9") and complex conjugate pairs
 * ("5G ± 3G j", "5G +- 3G j", "5G +/- 3Gj", "5G ± j3G").
 */
export function parseRootList(text: string, kind: 'zeros' | 'poles'): RootParseResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: true, roots: [], count: 0 };
  }
  const label = kind === 'zeros' ? 'zero' : 'pole';
  const tokens = trimmed.split(',');
  const roots: ComplexRootHz[] = [];
  let count = 0;

  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (!token) {
      return { ok: false, error: `Remove empty entries in ${kind}.` };
    }
    const pairSplit = token.split(/\s*(?:±|\+\/-|\+-)\s*/);
    if (pairSplit.length === 2) {
      const rePart = pairSplit[0] ?? '';
      let imPart = (pairSplit[1] ?? '').trim();
      const hasJ = /(?:^j\s*|\s*j$|^i\s*|\s*i$)/i.test(imPart);
      if (!hasJ) {
        return { ok: false, error: `Complex ${label}s must include j, e.g. 5G ± 3G j.` };
      }
      imPart = imPart.replace(/^[ji]\s*/i, '').replace(/\s*[ji]$/i, '').trim();
      const re = parseFrequencyToken(rePart);
      const im = parseFrequencyToken(imPart);
      if (!Number.isFinite(re) || !Number.isFinite(im)) {
        return { ok: false, error: `Invalid complex ${label}: "${token}".` };
      }
      if (!(re > 0)) {
        return { ok: false, error: 'Real parts must be positive for a stable filter.' };
      }
      if (!(im > 0)) {
        return { ok: false, error: `Imaginary part must be positive in "${token}".` };
      }
      roots.push({ re, im });
      count += 2;
    } else if (pairSplit.length === 1) {
      const re = parseFrequencyToken(token);
      if (!Number.isFinite(re)) {
        return { ok: false, error: `Invalid ${label}: "${token}".` };
      }
      if (!(re > 0)) {
        return { ok: false, error: 'Real parts must be positive for a stable filter.' };
      }
      roots.push({ re, im: 0 });
      count += 1;
    } else {
      return { ok: false, error: `Invalid ${label}: "${token}".` };
    }
    if (count > MAX_ROOTS_PER_SIDE) {
      return { ok: false, error: `At most ${MAX_ROOTS_PER_SIDE} ${kind} are allowed.` };
    }
  }

  return { ok: true, roots, count };
}

export function formatFreqSi(hz: number): string {
  if (!Number.isFinite(hz)) return '';
  const abs = Math.abs(hz);
  const trim = (v: number) => Number(v.toPrecision(4)).toString();
  if (abs >= 1e9) return `${trim(hz / 1e9)}G`;
  if (abs >= 1e6) return `${trim(hz / 1e6)}M`;
  if (abs >= 1e3) return `${trim(hz / 1e3)}k`;
  return trim(hz);
}

export function formatRootList(roots: readonly ComplexRootHz[]): string {
  return roots
    .map(root => (root.im > 0 ? `${formatFreqSi(root.re)} ± ${formatFreqSi(root.im)} j` : formatFreqSi(root.re)))
    .join(', ');
}

/** Evaluate raw unscaled rational factor prod(s + 2π z) / prod(s + 2π p) at s = j·2π·f. */
function evalUnscaledComplex(
  zeros: readonly ComplexRootHz[],
  poles: readonly ComplexRootHz[],
  freqHz: number,
): { readonly re: number; readonly im: number } {
  const w = TWO_PI * freqHz;
  let numRe = 1;
  let numIm = 0;
  for (const z of zeros) {
    let fRe: number;
    let fIm: number;
    if (z.im > 0) {
      const wr = TWO_PI * z.re;
      const wi = TWO_PI * z.im;
      // (jw)^2 + 2·wr·(jw) + (wr^2 + wi^2) = (wr^2 + wi^2 - w^2) + j·(2·wr·w)
      fRe = wr * wr + wi * wi - w * w;
      fIm = 2 * wr * w;
    } else {
      fRe = TWO_PI * z.re;
      fIm = w;
    }
    const nextRe = numRe * fRe - numIm * fIm;
    const nextIm = numRe * fIm + numIm * fRe;
    numRe = nextRe;
    numIm = nextIm;
  }

  let denRe = 1;
  let denIm = 0;
  for (const p of poles) {
    let fRe: number;
    let fIm: number;
    if (p.im > 0) {
      const wr = TWO_PI * p.re;
      const wi = TWO_PI * p.im;
      fRe = wr * wr + wi * wi - w * w;
      fIm = 2 * wr * w;
    } else {
      fRe = TWO_PI * p.re;
      fIm = w;
    }
    const nextRe = denRe * fRe - denIm * fIm;
    const nextIm = denRe * fIm + denIm * fRe;
    denRe = nextRe;
    denIm = nextIm;
  }

  const denMagSq = denRe * denRe + denIm * denIm;
  if (!(denMagSq > 0)) return { re: 0, im: 0 };
  return {
    re: (numRe * denRe + numIm * denIm) / denMagSq,
    im: (numIm * denRe - numRe * denIm) / denMagSq,
  };
}

export function evalCtleComplex(tf: CtleTransferFunction, freqHz: number): { readonly re: number; readonly im: number } {
  const raw = evalUnscaledComplex(tf.zeros, tf.poles, freqHz);
  return { re: raw.re * tf.gainK, im: raw.im * tf.gainK };
}

export function evalCtleMagnitude(tf: CtleTransferFunction, freqHz: number): number {
  const c = evalCtleComplex(tf, freqHz);
  return Math.hypot(c.re, c.im);
}

export function pzListToTransferFunction(
  zerosText: string,
  polesText: string,
  gainDb: number,
  gainRefMode: 'dc' | 'freq',
  gainRefFreqHz: number,
  prewarpHz: number,
):
  | { readonly ok: true; readonly tf: CtleTransferFunction }
  | { readonly ok: false; readonly field: 'zeros' | 'poles' | 'gainFreq'; readonly error: string } {
  const zRes = parseRootList(zerosText, 'zeros');
  if (!zRes.ok) return { ok: false, field: 'zeros', error: zRes.error };
  const pRes = parseRootList(polesText, 'poles');
  if (!pRes.ok) return { ok: false, field: 'poles', error: pRes.error };
  if (pRes.count < zRes.count) {
    return { ok: false, field: 'poles', error: 'Must have at least as many poles as zeros.' };
  }
  if (!Number.isFinite(gainDb)) {
    return { ok: false, field: 'gainFreq', error: 'Gain must be a finite number.' };
  }
  const refFreq = gainRefMode === 'freq' ? gainRefFreqHz : 0;
  if (gainRefMode === 'freq' && (!Number.isFinite(refFreq) || !(refFreq > 0))) {
    return { ok: false, field: 'gainFreq', error: 'Reference frequency must be positive.' };
  }
  const rawAtRef = evalUnscaledComplex(zRes.roots, pRes.roots, refFreq);
  const rawMag = Math.hypot(rawAtRef.re, rawAtRef.im);
  if (!(rawMag > 0) || !Number.isFinite(rawMag)) {
    return { ok: false, field: 'poles', error: 'Transfer function cannot be normalized at this frequency.' };
  }
  const targetMag = 10 ** (gainDb / 20);
  return {
    ok: true,
    tf: {
      zeros: zRes.roots,
      poles: pRes.roots,
      gainK: targetMag / rawMag,
      prewarpHz,
    },
  };
}

/** Estimate peaking (dB above DC), peak frequency, and second pole from any CTLE transfer function. */
export function estimatePeakingFromTf(
  tf: CtleTransferFunction,
  fallbackPeakHz: number,
): { readonly peakingDb: number; readonly peakFreqHz: number; readonly secondPoleHz: number } {
  const dcMag = evalCtleMagnitude(tf, 0);
  const dcDb = dcMag > 0 ? 20 * Math.log10(dcMag) : 0;
  const maxPole = tf.poles.reduce((acc, p) => Math.max(acc, Math.hypot(p.re, p.im)), 0);
  const minRoot = [...tf.zeros, ...tf.poles].reduce((acc, r) => Math.min(acc, Math.hypot(r.re, r.im)), Infinity);
  const fLow = Number.isFinite(minRoot) && minRoot > 0 ? minRoot * 0.05 : fallbackPeakHz * 0.01;
  const fHigh = maxPole > 0 ? maxPole * 4 : fallbackPeakHz * 4;
  let bestFreq = fallbackPeakHz;
  let bestMag = dcMag;
  const steps = 200;
  const logLow = Math.log10(Math.max(1, fLow));
  const logHigh = Math.log10(Math.max(fLow * 10, fHigh));
  for (let i = 0; i <= steps; i++) {
    const f = 10 ** (logLow + ((logHigh - logLow) * i) / steps);
    const mag = evalCtleMagnitude(tf, f);
    if (mag > bestMag) {
      bestMag = mag;
      bestFreq = f;
    }
  }
  const peakingDb = bestMag > 0 && dcMag > 0 ? Math.max(0, 20 * Math.log10(bestMag) - dcDb) : 0;
  const secondPoleHz = maxPole > 0 ? maxPole : bestFreq * 2;
  return {
    peakingDb: Math.round(peakingDb * 100) / 100,
    peakFreqHz: bestFreq,
    secondPoleHz,
  };
}

export function hasHighRootWarning(tf: CtleTransferFunction, sampleRateHz: number): boolean {
  const limit = 0.4 * sampleRateHz;
  for (const z of tf.zeros) {
    if (Math.hypot(z.re, z.im) > limit) return true;
  }
  for (const p of tf.poles) {
    if (Math.hypot(p.re, p.im) > limit) return true;
  }
  return false;
}

interface PolyBlock {
  readonly deg: 0 | 1 | 2;
  readonly c2: number;
  readonly c1: number;
  readonly c0: number;
}

function buildNormalizedBlocks(roots: readonly ComplexRootHz[], c: number): PolyBlock[] {
  const blocks: PolyBlock[] = [];
  const reals: number[] = [];
  for (const root of roots) {
    if (root.im > 0) {
      const wr = (TWO_PI * root.re) / c;
      const wi = (TWO_PI * root.im) / c;
      blocks.push({ deg: 2, c2: 1, c1: 2 * wr, c0: wr * wr + wi * wi });
    } else {
      reals.push((TWO_PI * root.re) / c);
    }
  }
  reals.sort((a, b) => a - b);
  for (let i = 0; i < reals.length; i += 2) {
    const r0 = reals[i];
    if (r0 === undefined) continue;
    const r1 = reals[i + 1];
    if (r1 !== undefined) {
      blocks.push({ deg: 2, c2: 1, c1: r0 + r1, c0: r0 * r1 });
    } else {
      blocks.push({ deg: 1, c2: 0, c1: 1, c0: r0 });
    }
  }
  return blocks;
}

/**
 * Convert a continuous-time pole-zero CTLE into cascaded second-order IIR sections
 * via the bilinear transform with frequency pre-warping at `tf.prewarpHz`.
 */
export function ctleToBiquads(
  tf: CtleTransferFunction,
  sampleRateHz: number,
): { readonly sections: readonly BiquadSection[]; readonly gain: number } {
  const zCount = rootCount(tf.zeros);
  const pCount = rootCount(tf.poles);
  // Pre-warp constant c = (2π f_w) / tan(π f_w / fs), clamped safely below Nyquist.
  const fWarp = Math.min(Math.max(1, tf.prewarpHz), 0.45 * sampleRateHz);
  const angle = (Math.PI * fWarp) / sampleRateHz;
  const c = angle > 1e-9 ? (TWO_PI * fWarp) / Math.tan(angle) : 2 * sampleRateHz;

  // Scale s = c * s_hat so all polynomial coefficients are dimensionless O(1).
  const normalizedGain = tf.gainK * c ** (zCount - pCount);
  if (pCount === 0 && zCount === 0) {
    return { sections: [], gain: normalizedGain };
  }

  const zBlocks = buildNormalizedBlocks(tf.zeros, c);
  const pBlocks = buildNormalizedBlocks(tf.poles, c);

  // Separate degree-2 and degree-1 blocks so every numerator block pairs with a denominator
  // block of equal or higher degree.
  const p2 = pBlocks.filter(b => b.deg === 2);
  const p1 = pBlocks.filter(b => b.deg === 1);
  const z2 = zBlocks.filter(b => b.deg === 2);
  const z1 = zBlocks.filter(b => b.deg === 1);

  const pairs: { readonly num: PolyBlock; readonly den: PolyBlock }[] = [];
  const unitBlock: PolyBlock = { deg: 0, c2: 0, c1: 0, c0: 1 };

  while (z2.length > 0 && p2.length > 0) {
    const num = z2.shift();
    const den = p2.shift();
    if (num && den) pairs.push({ num, den });
  }
  while (z1.length > 0 && p1.length > 0) {
    const num = z1.shift();
    const den = p1.shift();
    if (num && den) pairs.push({ num, den });
  }
  while (z1.length > 0 && p2.length > 0) {
    const num = z1.shift();
    const den = p2.shift();
    if (num && den) pairs.push({ num, den });
  }
  for (const den of p2) {
    pairs.push({ num: unitBlock, den });
  }
  for (const den of p1) {
    pairs.push({ num: unitBlock, den });
  }

  const sections: BiquadSection[] = pairs.map(({ num, den }) => {
    if (den.deg === 1) {
      // First-order bilinear transform: s_hat = (1 - z^-1)/(1 + z^-1)
      const B0 = num.c0 + num.c1;
      const B1 = num.c0 - num.c1;
      const A0 = den.c0 + den.c1;
      const A1 = den.c0 - den.c1;
      return { b0: B0 / A0, b1: B1 / A0, b2: 0, a1: A1 / A0, a2: 0 };
    }
    // Second-order bilinear transform: multiply top and bottom by (1 + z^-1)^2
    const B0 = num.c0 + num.c1 + num.c2;
    const B1 = 2 * num.c0 - 2 * num.c2;
    const B2 = num.c0 - num.c1 + num.c2;
    const A0 = den.c0 + den.c1 + den.c2;
    const A1 = 2 * den.c0 - 2 * den.c2;
    const A2 = den.c0 - den.c1 + den.c2;
    return {
      b0: B0 / A0,
      b1: B1 / A0,
      b2: B2 / A0,
      a1: A1 / A0,
      a2: A2 / A0,
    };
  });

  return { sections, gain: normalizedGain };
}

/**
 * Apply cascaded second-order sections in Direct Form II Transposed, O(N).
 * Initializes each section's state at DC steady-state for `input[0]` when `steadyInit` is true.
 */
export function applyCtleBiquads(
  input: Float64Array,
  sections: readonly BiquadSection[],
  gain: number,
  steadyInit = true,
): Float64Array {
  const n = input.length;
  const out = new Float64Array(n);
  if (n === 0) return out;

  for (let i = 0; i < n; i++) {
    out[i] = (input[i] ?? 0) * gain;
  }

  for (const sec of sections) {
    const { b0, b1, b2, a1, a2 } = sec;
    let z1 = 0;
    let z2 = 0;
    if (steadyInit) {
      const x0 = out[0] ?? 0;
      const denDc = 1 + a1 + a2;
      if (Math.abs(denDc) > 1e-12) {
        const y0 = (x0 * (b0 + b1 + b2)) / denDc;
        // Steady-state DF-II-T registers: y = b0*x + z1 => z1 = y - b0*x; z2 = b2*x - a2*y.
        z1 = y0 - b0 * x0;
        z2 = b2 * x0 - a2 * y0;
      }
    }
    for (let i = 0; i < n; i++) {
      const x = out[i] ?? 0;
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      out[i] = y;
    }
  }

  return out;
}

/**
 * Find the number of samples until the CTLE impulse response decays below 1% of its peak.
 */
export function measureSettlingSamples(
  sections: readonly BiquadSection[],
  gain: number,
  maxSamples: number,
): number {
  if (sections.length === 0 || maxSamples <= 0) return 0;
  const len = Math.max(1, Math.min(maxSamples, 16_384));
  const impulse = new Float64Array(len);
  impulse[0] = 1;
  const h = applyCtleBiquads(impulse, sections, gain, false);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(h[i] ?? 0);
    if (a > peak) peak = a;
  }
  if (!(peak > 0)) return 0;
  const threshold = 0.01 * peak;
  let lastAbove = 0;
  for (let i = 0; i < len; i++) {
    if (Math.abs(h[i] ?? 0) >= threshold) lastAbove = i;
  }
  return lastAbove + 1;
}
