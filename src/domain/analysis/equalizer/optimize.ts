import type { DataPoint } from '../../../types/trace';
import { computeEye } from '../eye';
import type { EyeResult } from '../eye';
import { computeEqualizer, detectBitRateHz } from './compute';
import type { EqualizerParams } from './compute';
import { ffeShortcutWeights, serializeFfeWeights } from './ffe';
import { CTLE_PRESETS } from './presets';
import type { CtlePresetId, FfeShortcutId } from './types';

export const OPTIMIZE_SCOPES = ['ctle-and-ffe', 'ctle-peaking', 'ctle-usb-gen2', 'ffe-only'] as const;
export type OptimizeScope = typeof OPTIMIZE_SCOPES[number];

export const DEFAULT_OPTIMIZE_MAX_SAMPLES = 32_768;

const MIN_OPTIMIZE_SAMPLES = 16;
const DEFAULT_PEAKING_STEPS_DB: readonly number[] = [0, 2, 4, 6, 8, 10, 12];
const COARSE_COMBINED_PEAKING_STEPS_DB: readonly number[] = [0, 3, 6, 9, 12];
const REFINE_OFFSETS_DB: readonly number[] = [-1.5, -0.5, 0.5, 1.5];
const MAX_PEAKING_DB = 40;
const IMPROVEMENT_EPS = 1e-9;

export interface OptimizeProgress {
  readonly completed: number;
  readonly total: number;
  readonly bestEyeHeightV: number;
  readonly currentLabel: string;
}

/** The equalizer card fields that one Auto-optimise candidate changes. */
export interface OptimizeCandidatePatch {
  readonly ctleEnabled: boolean;
  readonly ctlePreset: CtlePresetId;
  readonly ctleForm: 'peaking' | 'zero-poles';
  readonly ctlePeakingDb?: number;
  readonly ctlePeakFreqHz?: number;
  readonly ctleSecondPoleHz?: number;
  readonly ctleDcGainDb?: number;
  readonly ctleZeroHz?: number;
  readonly ctlePole1Hz?: number;
  readonly ctlePole2Hz?: number;
  readonly ffeEnabled: boolean;
  readonly ffeShortcut: FfeShortcutId;
  readonly ffePreTaps?: number;
  readonly ffePostTaps?: number;
  readonly ffeWeightsText?: string;
  readonly ffeNormalize?: boolean;
}

export interface OptimizeCandidateResult {
  readonly label: string;
  readonly eyeHeightV: number;
  readonly eyeWidthUi: number;
  readonly patch: OptimizeCandidatePatch;
}

export interface OptimizeOptions {
  readonly scope?: OptimizeScope;
  readonly maxSamples?: number;
  readonly ctlePeakingStepsDb?: readonly number[];
  readonly refinePeaking?: boolean;
  readonly onProgress?: (progress: OptimizeProgress) => void;
  readonly signal?: AbortSignal;
}

export interface OptimizeSuccess {
  readonly ok: true;
  readonly best: OptimizeCandidateResult;
  readonly baselineEyeHeightV: number;
  readonly baselineEyeWidthUi: number;
  readonly improved: boolean;
  readonly evaluatedCount: number;
  readonly cappedSamples: boolean;
  readonly sampleCountUsed: number;
  readonly bitRateHz: number;
  readonly candidates: readonly OptimizeCandidateResult[];
}

export interface OptimizeFailure {
  readonly ok: false;
  readonly reason: string;
  readonly aborted?: boolean;
}

export type OptimizeOutcome = OptimizeSuccess | OptimizeFailure;

export interface OptimizeCandidate {
  readonly label: string;
  readonly patch: OptimizeCandidatePatch;
}

// ---------------------------------------------------------------------------
// Eye measurement
// ---------------------------------------------------------------------------

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function eyeHeightOf(eye: EyeResult): number {
  const m = eye.measurements;
  if (!m) return 0;
  if (m.eyes.length > 0) {
    // Worst eye across all openings; a closed (null) eye counts as 0.
    let min = Infinity;
    for (const opening of m.eyes) {
      const h = finiteOrNull(opening.heightV) ?? 0;
      if (h < min) min = h;
    }
    return Number.isFinite(min) ? Math.max(0, min) : 0;
  }
  return Math.max(0, finiteOrNull(m.amplitude.eyeHeightV) ?? 0);
}

function eyeWidthOf(eye: EyeResult): number {
  return Math.max(0, finiteOrNull(eye.measurements?.timing.eyeWidthUI) ?? 0);
}

/**
 * Measure the eye height (V) and width (UI) of an already-equalized or raw trace.
 * Uses auto timing on a constant clock and falls back to the known bit period when
 * auto timing cannot lock onto a heavily closed eye. A closed or unmeasurable eye
 * returns 0.
 */
export function measureEqualizedEyeOpening(
  data: readonly DataPoint[],
  bitRateHz: number,
): { readonly eyeHeightV: number; readonly eyeWidthUi: number } {
  const n = data.length;
  const time = new Float64Array(n);
  const value = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pt = data[i];
    time[i] = pt?.freq ?? NaN;
    value[i] = pt?.amp ?? NaN;
  }
  const samples = { time, value };
  let eye = computeEye(samples, { clock: 'constant', timing: 'auto' }, []);
  if (!eye.measurements && Number.isFinite(bitRateHz) && bitRateHz > 0) {
    eye = computeEye(
      samples,
      { clock: 'constant', timing: 'manual', bitLengthS: 1 / bitRateHz, offsetS: 0 },
      [],
    );
  }
  if (!eye.measurements) return { eyeHeightV: 0, eyeWidthUi: 0 };
  return { eyeHeightV: eyeHeightOf(eye), eyeWidthUi: eyeWidthOf(eye) };
}

// ---------------------------------------------------------------------------
// Candidate construction
// ---------------------------------------------------------------------------

type CtlePatchPart = Pick<
  OptimizeCandidatePatch,
  | 'ctleEnabled'
  | 'ctlePreset'
  | 'ctleForm'
  | 'ctlePeakingDb'
  | 'ctlePeakFreqHz'
  | 'ctleSecondPoleHz'
  | 'ctleDcGainDb'
  | 'ctleZeroHz'
  | 'ctlePole1Hz'
  | 'ctlePole2Hz'
>;

type FfePatchPart = Pick<
  OptimizeCandidatePatch,
  'ffeEnabled' | 'ffeShortcut' | 'ffePreTaps' | 'ffePostTaps' | 'ffeWeightsText' | 'ffeNormalize'
>;

interface Labelled<T> {
  readonly label: string;
  readonly part: T;
}

function formatDb(db: number): string {
  return `${Number(db.toFixed(2))} dB`;
}

function ctleOffPart(base: EqualizerParams): CtlePatchPart {
  return {
    ctleEnabled: false,
    ctlePreset: 'none',
    ctleForm: base.ctleForm === 'zero-poles' ? 'zero-poles' : 'peaking',
  };
}

/** Keep the user's current CTLE exactly as set (forms the card cannot patch fall back to peaking). */
function ctleKeepPart(base: EqualizerParams): Labelled<CtlePatchPart> {
  if (!base.ctleEnabled) return { label: 'CTLE off', part: ctleOffPart(base) };
  if (base.ctleForm === 'zero-poles') {
    return {
      label: 'CTLE as set',
      part: {
        ctleEnabled: true,
        ctlePreset: 'none',
        ctleForm: 'zero-poles',
        ctleDcGainDb: base.ctleDcGainDb,
        ctleZeroHz: base.ctleZeroHz,
        ctlePole1Hz: base.ctlePole1Hz,
        ctlePole2Hz: base.ctlePole2Hz,
      },
    };
  }
  return {
    label: 'CTLE as set',
    part: {
      ctleEnabled: true,
      ctlePreset: 'none',
      ctleForm: 'peaking',
      ctlePeakingDb: base.ctlePeakingDb,
      ctlePeakFreqHz: base.ctlePeakFreqHz,
      ctleSecondPoleHz: base.ctleSecondPoleHz,
    },
  };
}

function ctlePeakingPart(
  db: number,
  peakFreqHz: number,
  secondPoleHz: number,
): Labelled<CtlePatchPart> {
  return {
    label: `CTLE peaking ${formatDb(db)}`,
    part: {
      ctleEnabled: true,
      ctlePreset: 'none',
      ctleForm: 'peaking',
      ctlePeakingDb: db,
      ctlePeakFreqHz: peakFreqHz,
      ctleSecondPoleHz: secondPoleHz,
    },
  };
}

function ffeOffPart(): Labelled<FfePatchPart> {
  return { label: 'FFE off', part: { ffeEnabled: false, ffeShortcut: 'custom' } };
}

/** Keep the user's current FFE exactly as set. */
function ffeKeepPart(base: EqualizerParams): Labelled<FfePatchPart> {
  if (!base.ffeEnabled) return ffeOffPart();
  return {
    label: 'FFE as set',
    part: {
      ffeEnabled: true,
      ffeShortcut: 'custom',
      ffePreTaps: base.ffePreTaps,
      ffePostTaps: base.ffePostTaps,
      ffeWeightsText: base.ffeWeightsText,
      ffeNormalize: base.ffeNormalize,
    },
  };
}

function ffeShortcutPart(
  id: Exclude<FfeShortcutId, 'custom'>,
  base: EqualizerParams,
): Labelled<FfePatchPart> {
  const w = ffeShortcutWeights(id, base.ffePreTaps, base.ffePostTaps);
  const names: Record<Exclude<FfeShortcutId, 'custom'>, string> = {
    'deemph-3.5': 'De-emphasis 3.5 dB',
    'deemph-6': 'De-emphasis 6 dB',
    'preshoot-3.5': 'Preshoot 3.5 dB',
  };
  return {
    label: `FFE ${names[id]}`,
    part: {
      ffeEnabled: true,
      ffeShortcut: id,
      ffePreTaps: w.preCount,
      ffePostTaps: w.postCount,
      ffeWeightsText: serializeFfeWeights(w.weights),
      ffeNormalize: true,
    },
  };
}

/** Two-tap post-cursor FFE `[1 - |c1|, -|c1|]` (already sums to 1 in absolute value). */
function ffePostCursorPart(cPost1: number): Labelled<FfePatchPart> {
  const side = -Math.abs(cPost1);
  return {
    label: `FFE post-cursor ${side.toFixed(2)}`,
    part: {
      ffeEnabled: true,
      ffeShortcut: 'custom',
      ffePreTaps: 0,
      ffePostTaps: 1,
      ffeWeightsText: serializeFfeWeights([1 + side, side]),
      ffeNormalize: true,
    },
  };
}

function ffeStandardChoices(base: EqualizerParams): readonly Labelled<FfePatchPart>[] {
  return [
    ffeOffPart(),
    ffeShortcutPart('deemph-3.5', base),
    ffeShortcutPart('deemph-6', base),
    ffeShortcutPart('preshoot-3.5', base),
  ];
}

function combine(
  ctle: Labelled<CtlePatchPart>,
  ffe: Labelled<FfePatchPart>,
): OptimizeCandidate {
  return { label: `${ctle.label}, ${ffe.label}`, patch: { ...ctle.part, ...ffe.part } };
}

function usableSteps(steps: readonly number[]): number[] {
  const out: number[] = [];
  for (const s of steps) {
    if (Number.isFinite(s) && s >= 0 && s <= MAX_PEAKING_DB && !out.includes(s)) out.push(s);
  }
  return out;
}

/** Build the candidate list for a scope. Does not evaluate anything. */
export function buildOptimizeCandidates(
  baseParams: EqualizerParams,
  options: OptimizeOptions = {},
): readonly OptimizeCandidate[] {
  const scope = options.scope ?? 'ctle-and-ffe';
  const ctleOff: Labelled<CtlePatchPart> = { label: 'CTLE off', part: ctleOffPart(baseParams) };
  const out: OptimizeCandidate[] = [];

  if (scope === 'ctle-peaking') {
    const ffe = ffeKeepPart(baseParams);
    const steps = usableSteps(options.ctlePeakingStepsDb ?? DEFAULT_PEAKING_STEPS_DB);
    out.push(combine(ctleOff, ffe));
    for (const db of steps) {
      out.push(combine(
        ctlePeakingPart(db, baseParams.ctlePeakFreqHz, baseParams.ctleSecondPoleHz),
        ffe,
      ));
    }
    return out;
  }

  if (scope === 'ctle-usb-gen2') {
    const ffe = ffeKeepPart(baseParams);
    out.push(combine(ctleOff, ffe));
    for (const preset of CTLE_PRESETS) {
      if (!preset.id.startsWith('usb-gen2-')) continue;
      out.push(combine({
        label: preset.label,
        part: {
          ctleEnabled: true,
          ctlePreset: preset.id,
          ctleForm: 'zero-poles',
          ctleDcGainDb: preset.spec.dcGainDb,
          ctleZeroHz: preset.spec.fzHz,
          ctlePole1Hz: preset.spec.fp1Hz,
          ctlePole2Hz: preset.spec.fp2Hz,
        },
      }, ffe));
    }
    return out;
  }

  if (scope === 'ffe-only') {
    const ctle = ctleKeepPart(baseParams);
    out.push(combine(ctle, ffeOffPart()));
    out.push(combine(ctle, ffeShortcutPart('deemph-3.5', baseParams)));
    out.push(combine(ctle, ffeShortcutPart('deemph-6', baseParams)));
    out.push(combine(ctle, ffeShortcutPart('preshoot-3.5', baseParams)));
    out.push(combine(ctle, ffePostCursorPart(0.15)));
    out.push(combine(ctle, ffePostCursorPart(0.25)));
    return out;
  }

  // 'ctle-and-ffe'
  const ffeChoices = ffeStandardChoices(baseParams);
  const steps = usableSteps(options.ctlePeakingStepsDb ?? COARSE_COMBINED_PEAKING_STEPS_DB);
  // CTLE off x FFE choices; the first entry is the CTLE off / FFE off baseline.
  for (const ffe of ffeChoices) out.push(combine(ctleOff, ffe));
  for (const db of steps) {
    // Peak and second pole at 0 -> peak tracks Nyquist.
    const ctle = ctlePeakingPart(db, 0, 0);
    for (const ffe of ffeChoices) out.push(combine(ctle, ffe));
  }
  return out;
}

/** Apply a candidate patch on top of the current equalizer parameters. */
export function applyOptimizePatch(
  base: EqualizerParams,
  patch: OptimizeCandidatePatch,
): EqualizerParams {
  return {
    ...base,
    ctleEnabled: patch.ctleEnabled,
    ctleForm: patch.ctleForm,
    ctlePeakingDb: patch.ctlePeakingDb ?? base.ctlePeakingDb,
    ctlePeakFreqHz: patch.ctlePeakFreqHz ?? base.ctlePeakFreqHz,
    ctleSecondPoleHz: patch.ctleSecondPoleHz ?? base.ctleSecondPoleHz,
    ctleDcGainDb: patch.ctleDcGainDb ?? base.ctleDcGainDb,
    ctleZeroHz: patch.ctleZeroHz ?? base.ctleZeroHz,
    ctlePole1Hz: patch.ctlePole1Hz ?? base.ctlePole1Hz,
    ctlePole2Hz: patch.ctlePole2Hz ?? base.ctlePole2Hz,
    ffeEnabled: patch.ffeEnabled,
    ffePreTaps: patch.ffePreTaps ?? base.ffePreTaps,
    ffePostTaps: patch.ffePostTaps ?? base.ffePostTaps,
    ffeWeightsText: patch.ffeWeightsText ?? base.ffeWeightsText,
    ffeNormalize: patch.ffeNormalize ?? base.ffeNormalize,
  };
}

// ---------------------------------------------------------------------------
// Sweep engine (shared by sync and async entry points)
// ---------------------------------------------------------------------------

interface Prepared {
  readonly slice: readonly DataPoint[];
  readonly cappedSamples: boolean;
  readonly bitRateHz: number;
  readonly baseline: { readonly eyeHeightV: number; readonly eyeWidthUi: number };
  readonly candidates: readonly OptimizeCandidate[];
}

function prepare(
  rawData: readonly DataPoint[],
  baseParams: EqualizerParams,
  options: OptimizeOptions,
): Prepared | OptimizeFailure {
  if (rawData.length === 0) return { ok: false, reason: 'No trace data to optimise.' };
  if (rawData.length < MIN_OPTIMIZE_SAMPLES) {
    return {
      ok: false,
      reason: `Need at least ${MIN_OPTIMIZE_SAMPLES} samples to optimise (got ${rawData.length}).`,
    };
  }
  const requestedMax = options.maxSamples ?? DEFAULT_OPTIMIZE_MAX_SAMPLES;
  const maxSamples = Number.isFinite(requestedMax)
    ? Math.max(MIN_OPTIMIZE_SAMPLES, Math.floor(requestedMax))
    : DEFAULT_OPTIMIZE_MAX_SAMPLES;
  const cappedSamples = rawData.length > maxSamples;
  const slice = cappedSamples ? rawData.slice(0, maxSamples) : rawData;

  const time = new Float64Array(slice.length);
  const value = new Float64Array(slice.length);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < slice.length; i++) {
    const pt = slice[i];
    const t = pt?.freq ?? NaN;
    const v = pt?.amp ?? NaN;
    time[i] = t;
    value[i] = v;
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!(max > min)) {
    return { ok: false, reason: 'The trace is flat; there is no eye to optimise.' };
  }

  let bitRateHz: number;
  if (baseParams.bitRateMode === 'manual') {
    if (!Number.isFinite(baseParams.bitRateGbps) || !(baseParams.bitRateGbps > 0)) {
      return { ok: false, reason: 'Enter a positive bit rate in Gb/s.' };
    }
    bitRateHz = baseParams.bitRateGbps * 1e9;
  } else {
    const detected = detectBitRateHz(time, value);
    if (detected === null || !(detected > 0) || !Number.isFinite(detected)) {
      return {
        ok: false,
        reason: 'Could not detect the bit rate automatically. Enter a bit rate in Gb/s.',
      };
    }
    bitRateHz = detected;
  }

  const baseline = measureEqualizedEyeOpening(slice, bitRateHz);
  const candidates = buildOptimizeCandidates(baseParams, options);
  if (candidates.length === 0) {
    return { ok: false, reason: 'No optimisation candidates to evaluate.' };
  }
  return { slice, cappedSamples, bitRateHz, baseline, candidates };
}

function isPrepared(value: Prepared | OptimizeFailure): value is Prepared {
  return !('ok' in value);
}

function evaluateCandidate(
  prepared: Prepared,
  baseParams: EqualizerParams,
  candidate: OptimizeCandidate,
): OptimizeCandidateResult | null {
  const params: EqualizerParams = {
    ...applyOptimizePatch(baseParams, candidate.patch),
    bitRateMode: 'manual',
    bitRateGbps: prepared.bitRateHz / 1e9,
  };
  const eq = computeEqualizer(prepared.slice, params);
  if (!eq.ok) return null;
  const eye = measureEqualizedEyeOpening(eq.data, prepared.bitRateHz);
  return {
    label: candidate.label,
    eyeHeightV: eye.eyeHeightV,
    eyeWidthUi: eye.eyeWidthUi,
    patch: candidate.patch,
  };
}

function isBetter(a: OptimizeCandidateResult, b: OptimizeCandidateResult | null): boolean {
  if (!b) return true;
  if (a.eyeHeightV > b.eyeHeightV) return true;
  if (a.eyeHeightV < b.eyeHeightV) return false;
  return a.eyeWidthUi > b.eyeWidthUi;
}

function scopeRefinesPeaking(scope: OptimizeScope): boolean {
  return scope === 'ctle-and-ffe' || scope === 'ctle-peaking';
}

/** Local +/-0.5 / +/-1.5 dB candidates around the winning peaking value, skipping those already tested. */
function refinementCandidates(
  best: OptimizeCandidateResult,
  tested: readonly OptimizeCandidateResult[],
): OptimizeCandidate[] {
  const patch = best.patch;
  if (!patch.ctleEnabled || patch.ctleForm !== 'peaking' || patch.ctlePeakingDb === undefined) return [];
  const center = patch.ctlePeakingDb;
  const seen = new Set<number>();
  for (const t of tested) {
    // Only candidates that share every non-peaking-dB field count as duplicates.
    if (
      t.patch.ctleEnabled
      && t.patch.ctleForm === 'peaking'
      && t.patch.ctlePeakingDb !== undefined
      && t.patch.ctlePeakFreqHz === patch.ctlePeakFreqHz
      && t.patch.ctleSecondPoleHz === patch.ctleSecondPoleHz
      && t.patch.ffeEnabled === patch.ffeEnabled
      && t.patch.ffeShortcut === patch.ffeShortcut
      && t.patch.ffeWeightsText === patch.ffeWeightsText
    ) {
      seen.add(Math.round(t.patch.ctlePeakingDb * 1000));
    }
  }
  const out: OptimizeCandidate[] = [];
  const ffeLabel = best.label.includes(', ') ? best.label.slice(best.label.indexOf(', ') + 2) : 'FFE off';
  for (const offset of REFINE_OFFSETS_DB) {
    const db = Math.min(MAX_PEAKING_DB, Math.max(0, center + offset));
    const key = Math.round(db * 1000);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label: `CTLE peaking ${formatDb(db)}, ${ffeLabel}`,
      patch: { ...patch, ctlePeakingDb: db },
    });
  }
  return out;
}

function failedAll(): OptimizeFailure {
  return { ok: false, reason: 'No candidate could be evaluated on this trace.' };
}

function finish(
  prepared: Prepared,
  results: readonly OptimizeCandidateResult[],
  best: OptimizeCandidateResult,
): OptimizeSuccess {
  return {
    ok: true,
    best,
    baselineEyeHeightV: prepared.baseline.eyeHeightV,
    baselineEyeWidthUi: prepared.baseline.eyeWidthUi,
    improved: best.eyeHeightV > prepared.baseline.eyeHeightV + IMPROVEMENT_EPS,
    evaluatedCount: results.length,
    cappedSamples: prepared.cappedSamples,
    sampleCountUsed: prepared.slice.length,
    bitRateHz: prepared.bitRateHz,
    candidates: results,
  };
}

/** Synchronous Auto-optimise. Prefer {@link optimizeEqualizerAsync} in the UI thread. */
export function optimizeEqualizer(
  rawData: readonly DataPoint[],
  baseParams: EqualizerParams,
  options: OptimizeOptions = {},
): OptimizeOutcome {
  const prepared = prepare(rawData, baseParams, options);
  if (!isPrepared(prepared)) return prepared;

  const scope = options.scope ?? 'ctle-and-ffe';
  const results: OptimizeCandidateResult[] = [];
  const state: { best: OptimizeCandidateResult | null } = { best: null };
  let completed = 0;
  let total = prepared.candidates.length;

  const run = (candidate: OptimizeCandidate): void => {
    const res = evaluateCandidate(prepared, baseParams, candidate);
    completed++;
    if (res) {
      results.push(res);
      if (isBetter(res, state.best)) state.best = res;
    }
    options.onProgress?.({
      completed,
      total,
      bestEyeHeightV: state.best ? state.best.eyeHeightV : 0,
      currentLabel: candidate.label,
    });
  };

  for (const candidate of prepared.candidates) run(candidate);

  if (options.refinePeaking !== false && scopeRefinesPeaking(scope) && state.best) {
    const extra = refinementCandidates(state.best, results);
    total += extra.length;
    for (const candidate of extra) run(candidate);
  }

  if (!state.best) return failedAll();
  return finish(prepared, results, state.best);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

const CANCELLED: OptimizeFailure = { ok: false, reason: 'Optimization cancelled.', aborted: true };

/** Cooperative async Auto-optimise: yields between candidates and honours `options.signal`. */
export async function optimizeEqualizerAsync(
  rawData: readonly DataPoint[],
  baseParams: EqualizerParams,
  options: OptimizeOptions = {},
): Promise<OptimizeOutcome> {
  if (options.signal?.aborted) return CANCELLED;
  const prepared = prepare(rawData, baseParams, options);
  if (!isPrepared(prepared)) return prepared;

  const scope = options.scope ?? 'ctle-and-ffe';
  const results: OptimizeCandidateResult[] = [];
  const state: { best: OptimizeCandidateResult | null } = { best: null };
  let completed = 0;
  let total = prepared.candidates.length;

  const run = async (candidate: OptimizeCandidate): Promise<boolean> => {
    await yieldToEventLoop();
    if (options.signal?.aborted) return false;
    const res = evaluateCandidate(prepared, baseParams, candidate);
    completed++;
    if (res) {
      results.push(res);
      if (isBetter(res, state.best)) state.best = res;
    }
    options.onProgress?.({
      completed,
      total,
      bestEyeHeightV: state.best ? state.best.eyeHeightV : 0,
      currentLabel: candidate.label,
    });
    return true;
  };

  for (const candidate of prepared.candidates) {
    if (!(await run(candidate))) return CANCELLED;
  }

  if (options.refinePeaking !== false && scopeRefinesPeaking(scope) && state.best) {
    const extra = refinementCandidates(state.best, results);
    total += extra.length;
    for (const candidate of extra) {
      if (!(await run(candidate))) return CANCELLED;
    }
  }

  if (options.signal?.aborted) return CANCELLED;
  if (!state.best) return failedAll();
  return finish(prepared, results, state.best);
}
