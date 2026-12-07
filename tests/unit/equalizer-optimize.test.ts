import { describe, expect, it } from 'vitest';
import {
  CTLE_PRESETS,
  computeEqualizer,
  defaultFfeWeights,
  serializeFfeWeights,
} from '../../src/domain/analysis/equalizer';
import type { EqualizerParams } from '../../src/domain/analysis/equalizer';
import {
  DEFAULT_OPTIMIZE_MAX_SAMPLES,
  OPTIMIZE_SCOPES,
  applyOptimizePatch,
  buildOptimizeCandidates,
  measureEqualizedEyeOpening,
  optimizeEqualizer,
  optimizeEqualizerAsync,
} from '../../src/domain/analysis/equalizer/optimize';
import type { OptimizeProgress } from '../../src/domain/analysis/equalizer/optimize';
import type { DataPoint } from '../../src/types/trace';

const BIT_RATE_HZ = 10e9;
const SAMPLES_PER_UI = 16;

function baseParams(overrides: Partial<EqualizerParams> = {}): EqualizerParams {
  return {
    bitRateMode: 'manual',
    bitRateGbps: 10,
    ctleEnabled: false,
    ctleForm: 'peaking',
    ctlePeakingDb: 6,
    ctlePeakFreqHz: 0,
    ctleSecondPoleHz: 0,
    ctleDcGainDb: -6,
    ctleZeroHz: 650e6,
    ctlePole1Hz: 1.95e9,
    ctlePole2Hz: 5e9,
    ctleZerosText: '650M',
    ctlePolesText: '1.95G, 5G',
    ctleGainDb: -3.5175,
    ctleGainRefMode: 'dc',
    ctleGainRefFreqHz: 2.5e9,
    ffeEnabled: false,
    ffePreTaps: 1,
    ffePostTaps: 1,
    ffeWeightsText: serializeFfeWeights(defaultFfeWeights()),
    ffeSpacing: '1ui',
    ffeNormalize: true,
    ...overrides,
  };
}

function prbs7(bitCount: number): number[] {
  const bits: number[] = [];
  let reg = 0x7f;
  for (let i = 0; i < bitCount; i++) {
    const out = reg & 1;
    const fb = ((reg >> 6) ^ (reg >> 5)) & 1;
    reg = ((reg << 1) | fb) & 0x7f;
    bits.push(out);
  }
  return bits;
}

/** 10 Gb/s NRZ (+/-0.5 V) through a first-order low-pass with time constant `tauS`. */
function lossyNrz(bitCount: number, tauS: number): DataPoint[] {
  const bits = prbs7(bitCount);
  const dt = 1 / BIT_RATE_HZ / SAMPLES_PER_UI;
  const alpha = 1 - Math.exp(-dt / tauS);
  const data: DataPoint[] = [];
  let y = 0;
  for (let i = 0; i < bitCount * SAMPLES_PER_UI; i++) {
    const bit = bits[Math.floor(i / SAMPLES_PER_UI)] ?? 0;
    const x = bit ? 0.5 : -0.5;
    y += alpha * (x - y);
    data.push({ freq: i * dt, amp: y });
  }
  return data;
}

// 127-bit PRBS7 repeated 5 times; a 130 ps time constant narrows the raw eye to a sliver.
const LOSSY_TAU_S = 130e-12;
const LOSSY = lossyNrz(127 * 5, LOSSY_TAU_S);

describe('measureEqualizedEyeOpening', () => {
  it('measures a clean NRZ eye as wide open', () => {
    const clean = lossyNrz(127 * 2, 1e-12);
    const eye = measureEqualizedEyeOpening(clean, BIT_RATE_HZ);
    expect(eye.eyeHeightV).toBeGreaterThan(0.8);
    expect(eye.eyeWidthUi).toBeGreaterThan(0.5);
  });

  it('returns a narrower eye for a lossy trace and 0 for non-finite or flat input', () => {
    const clean = measureEqualizedEyeOpening(lossyNrz(127 * 2, 1e-12), BIT_RATE_HZ);
    const lossy = measureEqualizedEyeOpening(LOSSY, BIT_RATE_HZ);
    expect(lossy.eyeHeightV).toBeLessThan(clean.eyeHeightV);
    expect(lossy.eyeHeightV).toBeGreaterThanOrEqual(0);
    const flat: DataPoint[] = Array.from({ length: 200 }, (_, i) => ({ freq: i * 1e-11, amp: 0.1 }));
    expect(measureEqualizedEyeOpening(flat, BIT_RATE_HZ)).toEqual({ eyeHeightV: 0, eyeWidthUi: 0 });
    expect(measureEqualizedEyeOpening([], BIT_RATE_HZ)).toEqual({ eyeHeightV: 0, eyeWidthUi: 0 });
  });
});

describe('buildOptimizeCandidates', () => {
  it('builds the combined sweep with a CTLE off / FFE off baseline and Nyquist-tracking peaking', () => {
    const candidates = buildOptimizeCandidates(baseParams());
    const baseline = candidates.find(c => !c.patch.ctleEnabled && !c.patch.ffeEnabled);
    expect(baseline).toBeDefined();
    const peaking = candidates.filter(c => c.patch.ctleEnabled);
    const dbs = new Set(peaking.map(c => c.patch.ctlePeakingDb));
    expect([...dbs].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([0, 3, 6, 9, 12]);
    for (const c of peaking) {
      expect(c.patch.ctleForm).toBe('peaking');
      expect(c.patch.ctlePeakFreqHz).toBe(0);
      expect(c.patch.ctleSecondPoleHz).toBe(0);
    }
    const ffeShortcuts = new Set(candidates.map(c => (c.patch.ffeEnabled ? c.patch.ffeShortcut : 'off')));
    expect(ffeShortcuts).toEqual(new Set(['off', 'deemph-3.5', 'deemph-6', 'preshoot-3.5']));
    const labels = candidates.map(c => c.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('builds the peaking scope from the requested steps and keeps the current FFE', () => {
    const base = baseParams({ ffeEnabled: true, ffeWeightsText: '-0.1,0.8,-0.1' });
    const candidates = buildOptimizeCandidates(base, { scope: 'ctle-peaking', ctlePeakingStepsDb: [0, 5, 10] });
    expect(candidates).toHaveLength(4);
    expect(candidates[0]?.patch.ctleEnabled).toBe(false);
    expect(candidates.slice(1).map(c => c.patch.ctlePeakingDb)).toEqual([0, 5, 10]);
    for (const c of candidates) {
      expect(c.patch.ffeEnabled).toBe(true);
      expect(c.patch.ffeWeightsText).toBe('-0.1,0.8,-0.1');
    }
  });

  it('builds the USB 3.2 Gen 2 scope with CTLE off plus the seven presets', () => {
    const candidates = buildOptimizeCandidates(baseParams(), { scope: 'ctle-usb-gen2' });
    expect(candidates).toHaveLength(8);
    const presets = candidates.filter(c => c.patch.ctleEnabled).map(c => c.patch.ctlePreset);
    expect(presets).toEqual([0, 1, 2, 3, 4, 5, 6].map(n => `usb-gen2-${n}`));
    for (const c of candidates.filter(x => x.patch.ctleEnabled)) {
      const preset = CTLE_PRESETS.find(p => p.id === c.patch.ctlePreset);
      expect(preset).toBeDefined();
      expect(c.patch.ctleForm).toBe('zero-poles');
      expect(c.patch.ctleDcGainDb).toBe(preset?.spec.dcGainDb);
      expect(c.patch.ctleZeroHz).toBe(preset?.spec.fzHz);
      expect(c.patch.ctlePole1Hz).toBe(preset?.spec.fp1Hz);
      expect(c.patch.ctlePole2Hz).toBe(preset?.spec.fp2Hz);
    }
  });

  it('builds the FFE-only scope keeping the current CTLE', () => {
    const base = baseParams({ ctleEnabled: true, ctlePeakingDb: 7 });
    const candidates = buildOptimizeCandidates(base, { scope: 'ffe-only' });
    expect(candidates.length).toBeGreaterThanOrEqual(6);
    expect(candidates[0]?.patch.ffeEnabled).toBe(false);
    for (const c of candidates) {
      expect(c.patch.ctleEnabled).toBe(true);
      expect(c.patch.ctlePeakingDb).toBe(7);
    }
    const shortcuts = candidates.map(c => c.patch.ffeShortcut);
    expect(shortcuts).toContain('deemph-3.5');
    expect(shortcuts).toContain('deemph-6');
    expect(shortcuts).toContain('preshoot-3.5');
    const post = candidates.filter(c => c.patch.ffeShortcut === 'custom' && c.patch.ffeEnabled);
    expect(post.map(c => c.patch.ffeWeightsText)).toEqual(['0.85,-0.15', '0.75,-0.25']);
  });

  it('applyOptimizePatch overlays a candidate on the current params', () => {
    const base = baseParams();
    const candidate = buildOptimizeCandidates(base, { scope: 'ctle-usb-gen2' })[3];
    expect(candidate).toBeDefined();
    if (!candidate) return;
    const params = applyOptimizePatch(base, candidate.patch);
    expect(params.ctleEnabled).toBe(true);
    expect(params.ctleForm).toBe('zero-poles');
    expect(params.ctleZeroHz).toBe(candidate.patch.ctleZeroHz);
    expect(params.bitRateGbps).toBe(base.bitRateGbps);
  });
});

describe('optimizeEqualizer', () => {
  it('opens a nearly closed lossy eye with the default combined sweep', () => {
    const outcome = optimizeEqualizer(LOSSY, baseParams());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.baselineEyeHeightV).toBeLessThan(0.35);
    expect(outcome.improved).toBe(true);
    expect(outcome.best.eyeHeightV).toBeGreaterThan(outcome.baselineEyeHeightV);
    expect(outcome.best.eyeHeightV).toBeGreaterThan(outcome.baselineEyeHeightV * 1.5);
    expect(outcome.cappedSamples).toBe(false);
    expect(outcome.sampleCountUsed).toBe(LOSSY.length);
    expect(outcome.bitRateHz).toBeCloseTo(BIT_RATE_HZ, 3);
    expect(outcome.evaluatedCount).toBe(outcome.candidates.length);
    expect(outcome.evaluatedCount).toBeGreaterThanOrEqual(buildOptimizeCandidates(baseParams()).length);
    // The winner has the largest height among all evaluated candidates.
    const maxHeight = Math.max(...outcome.candidates.map(c => c.eyeHeightV));
    expect(outcome.best.eyeHeightV).toBe(maxHeight);
    expect(outcome.best.patch.ctleEnabled || outcome.best.patch.ffeEnabled).toBe(true);
    // The patch can be applied and reproduces the reported eye height.
    const applied = applyOptimizePatch(baseParams(), outcome.best.patch);
    const eq = computeEqualizer(LOSSY, applied);
    expect(eq.ok).toBe(true);
    if (!eq.ok) return;
    const eye = measureEqualizedEyeOpening(eq.data, outcome.bitRateHz);
    expect(eye.eyeHeightV).toBeCloseTo(outcome.best.eyeHeightV, 6);
  });

  it('refines the peaking winner by +/-0.5 and +/-1.5 dB unless disabled', () => {
    const refined = optimizeEqualizer(LOSSY, baseParams(), { scope: 'ctle-peaking', ctlePeakingStepsDb: [0, 6, 12] });
    const plain = optimizeEqualizer(LOSSY, baseParams(), {
      scope: 'ctle-peaking',
      ctlePeakingStepsDb: [0, 6, 12],
      refinePeaking: false,
    });
    expect(refined.ok && plain.ok).toBe(true);
    if (!refined.ok || !plain.ok) return;
    expect(plain.evaluatedCount).toBe(4);
    expect(refined.evaluatedCount).toBeGreaterThan(plain.evaluatedCount);
    expect(refined.evaluatedCount).toBeLessThanOrEqual(plain.evaluatedCount + 4);
    expect(refined.best.eyeHeightV).toBeGreaterThanOrEqual(plain.best.eyeHeightV);
    const tested = refined.candidates
      .map(c => c.patch.ctlePeakingDb)
      .filter((db): db is number => db !== undefined);
    expect(new Set(tested).size).toBe(tested.length);
    for (const db of tested) {
      expect(db).toBeGreaterThanOrEqual(0);
      expect(db).toBeLessThanOrEqual(40);
    }
  });

  it('evaluates every USB 3.2 Gen 2 preset and returns a valid zero-poles preset', () => {
    const outcome = optimizeEqualizer(LOSSY, baseParams(), { scope: 'ctle-usb-gen2' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const presetIds = outcome.candidates.filter(c => c.patch.ctleEnabled).map(c => c.patch.ctlePreset);
    expect(presetIds).toEqual([0, 1, 2, 3, 4, 5, 6].map(n => `usb-gen2-${n}`));
    expect(outcome.evaluatedCount).toBe(8);
    const maxHeight = Math.max(...outcome.candidates.map(c => c.eyeHeightV));
    expect(outcome.best.eyeHeightV).toBe(maxHeight);
    if (outcome.best.patch.ctleEnabled) {
      expect(outcome.best.patch.ctlePreset).toMatch(/^usb-gen2-[0-6]$/);
      expect(outcome.best.patch.ctleForm).toBe('zero-poles');
      expect(outcome.best.patch.ctleZeroHz).toBeGreaterThan(0);
      expect(outcome.best.patch.ctlePole1Hz).toBeGreaterThan(0);
      expect(outcome.best.patch.ctlePole2Hz).toBeGreaterThan(0);
    }
  });

  it('runs the FFE-only scope without touching the CTLE', () => {
    const outcome = optimizeEqualizer(LOSSY, baseParams(), { scope: 'ffe-only' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.evaluatedCount).toBe(6);
    expect(outcome.best.eyeHeightV).toBeGreaterThanOrEqual(outcome.baselineEyeHeightV - 1e-9 - 0.05);
    for (const c of outcome.candidates) expect(c.patch.ctleEnabled).toBe(false);
    expect(outcome.candidates.some(c => c.patch.ffeEnabled)).toBe(true);
  });

  it('runs the peaking-only scope and improves the lossy eye', () => {
    const outcome = optimizeEqualizer(LOSSY, baseParams(), { scope: 'ctle-peaking' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.improved).toBe(true);
    expect(outcome.best.patch.ctleEnabled).toBe(true);
    expect(outcome.best.patch.ctleForm).toBe('peaking');
    expect(outcome.best.patch.ctlePeakingDb).toBeGreaterThan(0);
  });

  it('accepts every declared scope', () => {
    for (const scope of OPTIMIZE_SCOPES) {
      const outcome = optimizeEqualizer(LOSSY, baseParams(), { scope, maxSamples: 4096, refinePeaking: false });
      expect(outcome.ok).toBe(true);
    }
  });

  it('caps long captures to a contiguous slice of maxSamples', () => {
    expect(DEFAULT_OPTIMIZE_MAX_SAMPLES).toBe(32_768);
    const outcome = optimizeEqualizer(LOSSY, baseParams(), { maxSamples: 1500, scope: 'ctle-peaking' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(LOSSY.length).toBeGreaterThan(1500);
    expect(outcome.cappedSamples).toBe(true);
    expect(outcome.sampleCountUsed).toBe(1500);
  });

  it('does not cap when the capture fits', () => {
    const outcome = optimizeEqualizer(LOSSY, baseParams(), {
      maxSamples: LOSSY.length,
      scope: 'ctle-peaking',
      refinePeaking: false,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.cappedSamples).toBe(false);
    expect(outcome.sampleCountUsed).toBe(LOSSY.length);
  });

  it('detects the bit rate once in auto mode', () => {
    const outcome = optimizeEqualizer(lossyNrz(127 * 2, 40e-12), baseParams({ bitRateMode: 'auto', bitRateGbps: 0 }), {
      scope: 'ctle-peaking',
      refinePeaking: false,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.bitRateHz / 1e9).toBeCloseTo(10, 1);
  });

  it('reports progress in order up to the total', () => {
    const events: OptimizeProgress[] = [];
    const outcome = optimizeEqualizer(LOSSY, baseParams(), {
      scope: 'ctle-peaking',
      ctlePeakingStepsDb: [0, 6, 12],
      onProgress: p => events.push(p),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(events.length).toBe(outcome.evaluatedCount);
    events.forEach((e, i) => {
      expect(e.completed).toBe(i + 1);
      expect(e.completed).toBeLessThanOrEqual(e.total);
      expect(e.currentLabel.length).toBeGreaterThan(0);
      if (i > 0) {
        expect(e.bestEyeHeightV).toBeGreaterThanOrEqual(events[i - 1]?.bestEyeHeightV ?? 0);
        expect(e.total).toBeGreaterThanOrEqual(events[i - 1]?.total ?? 0);
      }
    });
    const last = events.at(-1);
    expect(last?.completed).toBe(last?.total);
    expect(last?.bestEyeHeightV).toBe(outcome.best.eyeHeightV);
  });

  it('fails cleanly on empty, tiny, flat, and undetectable traces', () => {
    const empty = optimizeEqualizer([], baseParams());
    expect(empty.ok).toBe(false);
    const tiny = optimizeEqualizer(LOSSY.slice(0, 8), baseParams());
    expect(tiny.ok).toBe(false);
    const flat: DataPoint[] = Array.from({ length: 400 }, (_, i) => ({ freq: i * 1e-11, amp: 0.2 }));
    const flatManual = optimizeEqualizer(flat, baseParams());
    expect(flatManual.ok).toBe(false);
    if (!flatManual.ok) expect(flatManual.reason).toMatch(/flat/i);
    const flatAuto = optimizeEqualizer(flat, baseParams({ bitRateMode: 'auto' }));
    expect(flatAuto.ok).toBe(false);
    const badRate = optimizeEqualizer(LOSSY, baseParams({ bitRateGbps: 0 }));
    expect(badRate.ok).toBe(false);
    if (!badRate.ok) expect(badRate.aborted).toBeUndefined();
  });
});

describe('optimizeEqualizerAsync', () => {
  it('matches the synchronous result', async () => {
    const options = { scope: 'ctle-peaking', ctlePeakingStepsDb: [0, 6, 12] } as const;
    const sync = optimizeEqualizer(LOSSY, baseParams(), options);
    const events: OptimizeProgress[] = [];
    const asyncOut = await optimizeEqualizerAsync(LOSSY, baseParams(), { ...options, onProgress: p => events.push(p) });
    expect(sync.ok && asyncOut.ok).toBe(true);
    if (!sync.ok || !asyncOut.ok) return;
    expect(asyncOut.best.label).toBe(sync.best.label);
    expect(asyncOut.best.eyeHeightV).toBeCloseTo(sync.best.eyeHeightV, 12);
    expect(asyncOut.evaluatedCount).toBe(sync.evaluatedCount);
    expect(events.length).toBe(asyncOut.evaluatedCount);
    expect(events.at(-1)?.completed).toBe(events.at(-1)?.total);
  });

  it('cancels when the signal aborts mid-sweep', async () => {
    const controller = new AbortController();
    let seen = 0;
    const outcome = await optimizeEqualizerAsync(LOSSY, baseParams(), {
      signal: controller.signal,
      onProgress: () => {
        seen++;
        if (seen === 2) controller.abort();
      },
    });
    expect(outcome).toEqual({ ok: false, reason: 'Optimization cancelled.', aborted: true });
    expect(seen).toBe(2);
  });

  it('returns cancelled immediately for an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    let seen = 0;
    const outcome = await optimizeEqualizerAsync(LOSSY, baseParams(), {
      signal: controller.signal,
      onProgress: () => {
        seen++;
      },
    });
    expect(outcome).toEqual({ ok: false, reason: 'Optimization cancelled.', aborted: true });
    expect(seen).toBe(0);
  });

  it('returns validation failures without aborting', async () => {
    const outcome = await optimizeEqualizerAsync([], baseParams());
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.aborted).toBeUndefined();
  });
});
