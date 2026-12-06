import type { FfeShortcutId, FfeSpacing } from './types';

export const MAX_FFE_PRE_TAPS = 4;
export const MAX_FFE_POST_TAPS = 8;
export const MAX_FFE_TOTAL_TAPS = 16;

export interface FfeShortcut {
  readonly id: Exclude<FfeShortcutId, 'custom'>;
  readonly label: string;
}

export const FFE_SHORTCUTS: readonly FfeShortcut[] = [
  { id: 'deemph-3.5', label: 'De-emphasis 3.5 dB' },
  { id: 'deemph-6', label: 'De-emphasis 6 dB' },
  { id: 'preshoot-3.5', label: 'Preshoot 3.5 dB' },
];

/**
 * Compute single-cursor weights satisfying Σ|c| = 1:
 *   ratio dB = 20 · log10((c0 + |c_side|) / (c0 − |c_side|))
 * with c_side < 0 and c0 + |c_side| = 1:
 *   r = 10^(dB / 20)  =>  c0 = (1 + 1/r) / 2,  c_side = -(1 - 1/r) / 2.
 */
export function ffeShortcutWeights(
  shortcut: Exclude<FfeShortcutId, 'custom'>,
  preCount: number,
  postCount: number,
): { readonly preCount: number; readonly postCount: number; readonly weights: number[] } {
  const isPreshoot = shortcut === 'preshoot-3.5';
  const db = shortcut === 'deemph-6' ? 6 : 3.5;
  const r = 10 ** (db / 20);
  const c0 = (1 + 1 / r) / 2;
  const cSide = -(1 - 1 / r) / 2;

  const nextPre = isPreshoot ? Math.max(1, Math.min(MAX_FFE_PRE_TAPS, preCount)) : Math.max(0, Math.min(MAX_FFE_PRE_TAPS, preCount));
  const nextPost = isPreshoot ? Math.max(0, Math.min(MAX_FFE_POST_TAPS, postCount)) : Math.max(1, Math.min(MAX_FFE_POST_TAPS, postCount));
  const weights = new Array<number>(nextPre + 1 + nextPost).fill(0);
  weights[nextPre] = Math.round(c0 * 1e6) / 1e6;
  if (isPreshoot) {
    weights[nextPre - 1] = Math.round(cSide * 1e6) / 1e6;
  } else {
    weights[nextPre + 1] = Math.round(cSide * 1e6) / 1e6;
  }
  return { preCount: nextPre, postCount: nextPost, weights };
}

export function defaultFfeWeights(): number[] {
  return ffeShortcutWeights('deemph-3.5', 1, 1).weights;
}

export function serializeFfeWeights(weights: readonly number[]): string {
  return weights.map(w => (Number.isFinite(w) ? String(Math.round(w * 1e6) / 1e6) : '0')).join(',');
}

export function parseFfeWeights(text: string, preCount: number, postCount: number): number[] {
  const total = preCount + 1 + postCount;
  const raw = text
    .split(',')
    .map(part => Number(part.trim().replace(/−/g, '-')))
    .filter(v => Number.isFinite(v));
  if (raw.length === total) return raw;
  const out = new Array<number>(total).fill(0);
  out[preCount] = 1;
  for (let i = 0; i < Math.min(raw.length, total); i++) {
    const val = raw[i];
    if (val !== undefined) out[i] = val;
  }
  return out;
}

/** Resize FFE weights while keeping c0 aligned at index `nextPre`. */
export function resizeFfeWeights(
  weights: readonly number[],
  oldPre: number,
  nextPre: number,
  nextPost: number,
): number[] {
  const out = new Array<number>(nextPre + 1 + nextPost).fill(0);
  for (let i = 0; i < weights.length; i++) {
    const cursor = i - oldPre;
    const dst = nextPre + cursor;
    const val = weights[i];
    if (dst >= 0 && dst < out.length && val !== undefined) {
      out[dst] = val;
    }
  }
  return out;
}

export function normalizeFfeWeights(weights: readonly number[], normalize: boolean): number[] {
  if (!normalize) return [...weights];
  let sumAbs = 0;
  for (const w of weights) sumAbs += Math.abs(w);
  if (!(sumAbs > 0)) return [...weights];
  return weights.map(w => w / sumAbs);
}

/**
 * Evaluate exact FFE frequency response H_ffe(f) = Σ c_k · exp(-j · 2π · f · k · T_tap),
 * where k = index - preCount.
 */
export function evalFfeComplex(
  weights: readonly number[],
  preCount: number,
  tapSpacingSec: number,
  freqHz: number,
): { readonly re: number; readonly im: number } {
  let re = 0;
  let im = 0;
  const baseAngle = -2 * Math.PI * freqHz * tapSpacingSec;
  for (let i = 0; i < weights.length; i++) {
    const c = weights[i] ?? 0;
    if (c === 0) continue;
    const k = i - preCount;
    const angle = baseAngle * k;
    re += c * Math.cos(angle);
    im += c * Math.sin(angle);
  }
  return { re, im };
}

export function evalFfeMagnitude(
  weights: readonly number[],
  preCount: number,
  tapSpacingSec: number,
  freqHz: number,
): number {
  const c = evalFfeComplex(weights, preCount, tapSpacingSec, freqHz);
  return Math.hypot(c.re, c.im);
}

export interface FfeApplyResult {
  readonly output: Float64Array;
  /** Inclusive start index in the input array corresponding to output[0]. */
  readonly startIndex: number;
  /** Exclusive end index in the input array. */
  readonly endIndex: number;
}

/**
 * Apply FFE as a direct tapped sum with linear interpolation for fractional sample delays.
 * Never wraps around the ends: only computes output indices where every active tap
 * lies inside [0, input.length - 1].
 */
export function applyFfe(
  input: Float64Array,
  weights: readonly number[],
  preCount: number,
  spacing: FfeSpacing,
  bitRateHz: number,
  sampleRateHz: number,
): FfeApplyResult {
  const n = input.length;
  if (n === 0 || weights.length === 0) {
    return { output: new Float64Array(0), startIndex: 0, endIndex: 0 };
  }
  const tapSpacingSec = (spacing === 'half-ui' ? 0.5 : 1) / bitRateHz;
  const tapSamples = tapSpacingSec * sampleRateHz;

  // Determine the valid output range [startIdx, endIdx) so n - k*tapSamples stays in [0, n - 1]
  // for every non-zero tap k = i - preCount.
  let maxDelay = 0;
  let maxAdvance = 0;
  const activeTaps: { readonly offset: number; readonly weight: number }[] = [];
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i] ?? 0;
    if (w === 0) continue;
    const k = i - preCount;
    const offset = k * tapSamples;
    activeTaps.push({ offset, weight: w });
    if (offset > maxDelay) maxDelay = offset;
    if (-offset > maxAdvance) maxAdvance = -offset;
  }

  const startIndex = Math.ceil(maxDelay);
  const endIndex = Math.floor(n - 1 - maxAdvance) + 1;
  if (endIndex <= startIndex) {
    return { output: new Float64Array(0), startIndex: 0, endIndex: 0 };
  }

  const outLen = endIndex - startIndex;
  const output = new Float64Array(outLen);
  for (let outIdx = 0; outIdx < outLen; outIdx++) {
    const srcCenter = startIndex + outIdx;
    let sum = 0;
    for (let t = 0; t < activeTaps.length; t++) {
      const tap = activeTaps[t];
      if (!tap) continue;
      const pos = srcCenter - tap.offset;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      if (frac === 0) {
        sum += tap.weight * (input[idx] ?? 0);
      } else {
        const v0 = input[idx] ?? 0;
        const v1 = input[idx + 1] ?? v0;
        sum += tap.weight * (v0 + frac * (v1 - v0));
      }
    }
    output[outIdx] = sum;
  }

  return { output, startIndex, endIndex };
}
