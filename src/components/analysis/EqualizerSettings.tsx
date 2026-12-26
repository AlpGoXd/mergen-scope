import { useEffect, useMemo, useRef, useState } from 'react';
import './equalizer.css';
import { CardMsg, Params } from './kit/Analysis';
import type { ParamField } from './kit/types';
import type { CardOption } from './EyeDiagramSettings';
import { EqualizerResponsePlot } from './EqualizerResponsePlot';
import {
  CTLE_PRESETS,
  FFE_SHORTCUTS,
  MAX_DFE_TAPS,
  MAX_FFE_POST_TAPS,
  MAX_FFE_PRE_TAPS,
  MAX_FFE_TOTAL_TAPS,
  USB_GEN2_DFE_MAX_MV,
  USB_GEN2_DFE_MIN_MV,
  USB_GEN2_DFE_SOURCE,
  buildDfeSummary,
  buildFfeSummary,
  computeCombinedResponse,
  estimatePeakingFromTf,
  evalCtleMagnitude,
  ffeShortcutWeights,
  formatFreqSi,
  formatRootList,
  formatShortFreq,
  formatSignedDb,
  getCtlePreset,
  isFrequencyResponseTrace,
  normalizeFfeWeights,
  optimizeEqualizerAsync,
  parseDfeTapsMv,
  parseFfeWeights,
  parseFrequencyToken,
  resizeDfeTapsMv,
  resizeFfeWeights,
  resolveCtleTransferFunction,
  serializeDfeTapsMv,
  serializeFfeWeights,
  solvePeakingToZeroPoles,
} from '../../domain/analysis/equalizer';
import type {
  CtleForm,
  CtlePresetId,
  DfeMode,
  EqualizerOutcome,
  FfeShortcutId,
  FfeSpacing,
  OptimizeProgress,
  OptimizeScope,
  TracePhaseMode,
  TraceResponseScale,
} from '../../domain/analysis/equalizer';
import {
  cachedEqualizerOutcome,
  equalizerParamsFromTool,
  equalizerTool,
} from '../../domain/analysis/tools/equalizer';
import { formatScalarWithUnit } from '../../domain/format';
import type { EqualizerToolParams } from '../../domain/analysis/tools/equalizer';
import { validateParameters } from '../../domain/analysis/tool-contract';
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { ParameterValue } from '../../types/registry-contract';
import type { Trace } from '../../types/trace';

interface EqualizerSettingsProps {
  readonly instance: AnalysisInstance;
  readonly source: Trace | undefined;
  readonly traces?: readonly Trace[];
  readonly traceField: ParamField;
  readonly openSelect: (
    anchor: HTMLElement,
    title: string,
    options: CardOption[],
    value: string,
    onPick: (value: string) => void,
  ) => void;
  readonly onParams: (patch: Record<string, ParameterValue>) => void;
}

const FORM_LABELS: Readonly<Record<CtleForm, string>> = {
  peaking: 'Peaking',
  'zero-poles': 'Zero and poles',
  'pz-list': 'Poles and zeros',
  'from-trace': 'From a trace',
};

const DFE_MODE_LABELS: Readonly<Record<DfeMode, string>> = {
  manual: 'Manual',
  auto: 'Auto (pulse)',
  'usb-gen2-ref': 'USB 3.2 Gen 2 (1-tap)',
};

const OPTIMIZE_SCOPE_LABELS: Readonly<Record<OptimizeScope, string>> = {
  'ctle-and-ffe': 'CTLE + FFE',
  'ctle-peaking': 'CTLE peaking',
  'ctle-usb-gen2': 'USB 3.2 Gen 2',
  'ffe-only': 'FFE only',
};

const STAGE_HINTS = {
  ctle: 'Linear high-frequency boost. Start here for smooth cable or PCB loss; also amplifies high-frequency noise.',
  ffe: 'Linear tap filter (de-emphasis / preshoot). Use for pre-cursor ISI and short post-cursor reflections.',
  dfe: 'Nonlinear slicer feedback. Use after CTLE to cancel post-cursor ISI without amplifying noise or crosstalk.',
  optimize: 'Sweep CTLE and FFE settings on the capture and apply the combination with the largest eye height.',
} as const;

function formatEyeMv(volts: number): string {
  if (!Number.isFinite(volts) || volts <= 0) return '0 mV';
  if (volts >= 1) return `${volts.toFixed(3).replace(/\.?0+$/, '')} V`;
  if (volts < 1e-3) return formatScalarWithUnit(volts, 'V', { digits: 1 });
  return `${(volts * 1e3).toFixed(1).replace(/\.0$/, '')} mV`;
}

function preferS21Trace(candidates: readonly Trace[]): Trace | undefined {
  return candidates.find(t => {
    const label = `${t.dn || t.name} ${t.kind === 'raw' ? t.networkSource?.parameterLabel ?? '' : ''}`.toLowerCase();
    return /\bs(?:dd)?21\b/.test(label);
  }) ?? candidates[0];
}

function readParams(instance: AnalysisInstance): EqualizerToolParams {
  const validated = validateParameters(equalizerTool.params, instance.params);
  if (validated.valid) return validated.values;
  const fallback = validateParameters(equalizerTool.params, {});
  return fallback.valid ? fallback.values : (instance.params as unknown as EqualizerToolParams);
}

function parseNum(text: string): number {
  return Number(text.trim().replace(/−/g, '-'));
}

function FreqInput({
  ariaLabel,
  valueHz,
  placeholder,
  invalid,
  onCommit,
}: {
  readonly ariaLabel: string;
  readonly valueHz: number;
  readonly placeholder?: string;
  readonly invalid?: boolean;
  readonly onCommit: (hz: number) => void;
}) {
  const display = valueHz > 0 ? formatFreqSi(valueHz) : '';
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="an-input"
      aria-label={ariaLabel}
      aria-invalid={invalid ? 'true' : undefined}
      placeholder={placeholder}
      value={draft ?? display}
      onFocus={() => setDraft(display)}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) {
          const trimmed = draft.trim();
          if (trimmed === '' && placeholder) {
            onCommit(0);
          } else {
            const parsed = parseFrequencyToken(trimmed);
            if (Number.isFinite(parsed) && parsed > 0) onCommit(parsed);
          }
          setDraft(null);
        }
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function NumInput({
  ariaLabel,
  value,
  step,
  min,
  max,
  invalid,
  onCommit,
}: {
  readonly ariaLabel: string;
  readonly value: number;
  readonly step?: number;
  readonly min?: number;
  readonly max?: number;
  readonly invalid?: boolean;
  readonly onCommit: (v: number) => void;
}) {
  const display = Number.isFinite(value) ? String(Math.round(value * 1000) / 1000) : '';
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="an-input"
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      aria-invalid={invalid ? 'true' : undefined}
      data-step={step}
      value={draft ?? display}
      onFocus={() => setDraft(display)}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) {
          const parsed = parseNum(draft);
          const ok =
            Number.isFinite(parsed)
            && (min === undefined || parsed >= min)
            && (max === undefined || parsed <= max);
          if (ok) onCommit(parsed);
          setDraft(null);
        }
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function EqualizerSettings({
  instance,
  source,
  traces = [],
  traceField,
  openSelect,
  onParams,
}: EqualizerSettingsProps) {
  const [ctleOpen, setCtleOpen] = useState(false);
  const [ctleMore, setCtleMore] = useState(false);
  const [ffeOpen, setFfeOpen] = useState(false);
  const [ffeMore, setFfeMore] = useState(false);
  const [dfeOpen, setDfeOpen] = useState(false);
  const [responseOpen, setResponseOpen] = useState(true);
  const [optScope, setOptScope] = useState<OptimizeScope>('ctle-and-ffe');
  const [optRunning, setOptRunning] = useState(false);
  const [optProgress, setOptProgress] = useState<OptimizeProgress | null>(null);
  const [optStatus, setOptStatus] = useState<string | null>(null);
  const optAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    optAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    optAbortRef.current?.abort();
    setOptRunning(false);
    setOptProgress(null);
    setOptStatus(null);
  }, [source?.id]);

  const p = readParams(instance);
  const freqTraces = useMemo(() => traces.filter(isFrequencyResponseTrace), [traces]);
  const selectedCtleTrace = useMemo(
    () => (p.ctleTraceId ? traces.find(t => t.id === p.ctleTraceId) : undefined),
    [traces, p.ctleTraceId],
  );
  const eqParams = equalizerParamsFromTool(p, selectedCtleTrace, source);
  const outcome: EqualizerOutcome | null = source ? cachedEqualizerOutcome(source, p, selectedCtleTrace) : null;

  const activeBitRateHz =
    outcome?.ok ? outcome.bitRateHz
      : outcome?.bitRateHz ?? (p.bitRateGbps > 0 ? p.bitRateGbps * 1e9 : 10e9);
  const nyquistHz = activeBitRateHz / 2;

  const ctleResolved = resolveCtleTransferFunction(eqParams, nyquistHz);
  const ctleSummary = ctleResolved.ok ? ctleResolved.summary : 'Check settings';

  const rawWeights = parseFfeWeights(p.ffeWeightsText, p.ffePreTaps, p.ffePostTaps);
  const effectiveWeights = normalizeFfeWeights(rawWeights, p.ffeNormalize);
  const ffeSummary = buildFfeSummary(p.ffeEnabled, effectiveWeights);

  const rawDfeTapsMv = parseDfeTapsMv(p.dfeTapsText, p.dfeMode === 'usb-gen2-ref' ? 1 : p.dfeTapCount);
  const dfeSummary = outcome?.ok
    ? outcome.dfeSummary
    : buildDfeSummary(
        p.dfeEnabled,
        p.dfeMode,
        rawDfeTapsMv.map(mv => mv * 1e-3),
      );

  const previewResponse = outcome?.ok
    ? { response: outcome.response, nyquistHz: outcome.nyquistHz, nyquistGainDb: outcome.nyquistGainDb }
    : ctleResolved.ok
      ? computeCombinedResponse(
          ctleResolved.tf,
          p.ffeEnabled,
          effectiveWeights,
          p.ffePreTaps,
          p.ffeSpacing,
          activeBitRateHz,
          ctleResolved.measured ?? null,
        )
      : { response: [], nyquistHz, nyquistGainDb: NaN };

  const activePreset = p.ctlePreset !== 'none' ? getCtlePreset(p.ctlePreset) : undefined;
  const fieldErrors = outcome && !outcome.ok ? outcome.fieldErrors : !ctleResolved.ok ? ctleResolved.fieldErrors : undefined;

  const updateCtle = (patch: Record<string, ParameterValue>) => {
    onParams({ ctlePreset: 'none', ...patch });
  };

  const applyPreset = (id: string) => {
    if (id === 'none') {
      onParams({ ctlePreset: 'none' });
      return;
    }
    const preset = getCtlePreset(id);
    if (!preset) return;
    onParams({
      ctleEnabled: true,
      ctlePreset: preset.id as CtlePresetId,
      ctleForm: 'zero-poles',
      ctleDcGainDb: Math.round(preset.spec.dcGainDb * 1000) / 1000,
      ctleZeroHz: preset.spec.fzHz,
      ctlePole1Hz: preset.spec.fp1Hz,
      ctlePole2Hz: preset.spec.fp2Hz,
    });
  };

  const switchForm = (nextForm: string) => {
    if (nextForm === p.ctleForm) return;
    const target = nextForm as CtleForm;
    const patch: Record<string, ParameterValue> = { ctleForm: target, ctlePreset: 'none' };

    if (target === 'from-trace') {
      if (!selectedCtleTrace) {
        const autoTrace = preferS21Trace(freqTraces);
        if (autoTrace) patch['ctleTraceId'] = autoTrace.id;
      }
      onParams(patch);
      return;
    }

    if (ctleResolved.ok && ctleResolved.tf) {
      const tf = ctleResolved.tf;
      if (target === 'zero-poles') {
        if (p.ctleForm === 'peaking') {
          const peakHz = p.ctlePeakFreqHz > 0 ? p.ctlePeakFreqHz : nyquistHz;
          const fp2Hz = p.ctleSecondPoleHz > 0 ? p.ctleSecondPoleHz : peakHz * 2;
          const spec = solvePeakingToZeroPoles(p.ctlePeakingDb, peakHz, fp2Hz);
          patch['ctleDcGainDb'] = Math.round(spec.dcGainDb * 1000) / 1000;
          patch['ctleZeroHz'] = spec.fzHz;
          patch['ctlePole1Hz'] = spec.fp1Hz;
          patch['ctlePole2Hz'] = spec.fp2Hz;
        } else {
          const dcMag = evalCtleMagnitude(tf, 0);
          patch['ctleDcGainDb'] = dcMag > 0 ? Math.round(20 * Math.log10(dcMag) * 1000) / 1000 : 0;
          const z0 = tf.zeros[0];
          const p0 = tf.poles[0];
          const p1 = tf.poles[1];
          if (z0) patch['ctleZeroHz'] = Math.hypot(z0.re, z0.im);
          if (p0) patch['ctlePole1Hz'] = Math.hypot(p0.re, p0.im);
          if (p1) patch['ctlePole2Hz'] = Math.hypot(p1.re, p1.im);
        }
      } else if (target === 'pz-list') {
        const dcMag = evalCtleMagnitude(tf, 0);
        patch['ctleZerosText'] = formatRootList(tf.zeros);
        patch['ctlePolesText'] = formatRootList(tf.poles);
        patch['ctleGainDb'] = dcMag > 0 ? Math.round(20 * Math.log10(dcMag) * 1000) / 1000 : 0;
        patch['ctleGainRefMode'] = 'dc';
      } else if (target === 'peaking') {
        const est = estimatePeakingFromTf(tf, nyquistHz);
        patch['ctlePeakingDb'] = est.peakingDb;
        patch['ctlePeakFreqHz'] = est.peakFreqHz;
        patch['ctleSecondPoleHz'] = est.secondPoleHz;
      }
    }

    onParams(patch);
  };

  const presetOptions: CardOption[] = [
    { value: 'none', label: 'None' },
    ...CTLE_PRESETS.map(preset => {
      const isGen1 = preset.id.startsWith('usb-gen1-');
      const shortLabel = isGen1
        ? preset.id === 'usb-gen1-long' ? 'Long channel' : 'Short channel'
        : preset.label.replace(/^USB 3\.2 Gen 2,\s*/, '');
      const aside = isGen1
        ? `5 Gb/s · ${formatSignedDb(preset.spec.dcGainDb)}`
        : '10 Gb/s';
      return {
        value: preset.id,
        label: shortLabel,
        group: isGen1 ? 'USB 3.2 Gen 1' : 'USB 3.2 Gen 2',
        aside,
        hint: preset.source,
      };
    }),
  ];

  const formOptions: CardOption[] = [
    { value: 'peaking', label: FORM_LABELS.peaking },
    { value: 'zero-poles', label: FORM_LABELS['zero-poles'] },
    { value: 'pz-list', label: FORM_LABELS['pz-list'] },
    { value: 'from-trace', label: FORM_LABELS['from-trace'] },
  ];

  const ctleTraceOptions: CardOption[] = freqTraces.map(t => ({
    value: t.id,
    label: t.dn || t.name,
    note: t.kind === 'raw' && t.networkSource?.parameterLabel
      ? `${t.networkSource.parameterLabel} · ${t.data.length} pts`
      : `${t.data.length} pts`,
  }));

  const dfeModeOptions: CardOption[] = [
    { value: 'manual', label: DFE_MODE_LABELS.manual },
    { value: 'auto', label: DFE_MODE_LABELS.auto },
    { value: 'usb-gen2-ref', label: DFE_MODE_LABELS['usb-gen2-ref'], note: USB_GEN2_DFE_SOURCE },
  ];

  const optScopeOptions: CardOption[] = [
    { value: 'ctle-and-ffe', label: OPTIMIZE_SCOPE_LABELS['ctle-and-ffe'] },
    { value: 'ctle-peaking', label: OPTIMIZE_SCOPE_LABELS['ctle-peaking'] },
    { value: 'ctle-usb-gen2', label: OPTIMIZE_SCOPE_LABELS['ctle-usb-gen2'] },
    { value: 'ffe-only', label: OPTIMIZE_SCOPE_LABELS['ffe-only'] },
  ];

  const updateDfeTapCount = (nextCountRaw: number) => {
    const nextCount = Math.max(1, Math.min(MAX_DFE_TAPS, Math.round(nextCountRaw)));
    const resized = resizeDfeTapsMv(rawDfeTapsMv, nextCount);
    onParams({
      dfeTapCount: nextCount,
      dfeTapsText: serializeDfeTapsMv(resized),
    });
  };

  const updateDfeTap = (index: number, valueMv: number) => {
    const next = [...rawDfeTapsMv];
    next[index] = valueMv;
    onParams({ dfeTapsText: serializeDfeTapsMv(next) });
  };

  const runOptimize = async () => {
    if (!source) return;
    if (optRunning) {
      optAbortRef.current?.abort();
      return;
    }
    const controller = new AbortController();
    optAbortRef.current = controller;
    setOptRunning(true);
    setOptProgress(null);
    setOptStatus(null);
    const res = await optimizeEqualizerAsync(source.data, eqParams, {
      scope: optScope,
      signal: controller.signal,
      onProgress: prog => setOptProgress(prog),
    });
    if (optAbortRef.current !== controller) return;
    optAbortRef.current = null;
    setOptRunning(false);
    setOptProgress(null);
    if (!res.ok) {
      setOptStatus(res.aborted ? 'Cancelled.' : res.reason);
      return;
    }
    const patch: Record<string, ParameterValue> = {};
    for (const [k, v] of Object.entries(res.best.patch)) {
      if (v !== undefined) patch[k] = v as ParameterValue;
    }
    onParams(patch);
    const capNote = res.cappedSamples ? ` (first ${res.sampleCountUsed.toLocaleString('en-US')} samples)` : '';
    setOptStatus(
      `${res.best.label}: ${formatEyeMv(res.baselineEyeHeightV)} → ${formatEyeMv(res.best.eyeHeightV)}${capNote}`,
    );
  };

  const shortcutOptions: CardOption[] = [
    { value: 'custom', label: 'Custom' },
    ...FFE_SHORTCUTS.map(sc => ({ value: sc.id, label: sc.label })),
  ];

  const applyShortcut = (id: string) => {
    if (id === 'custom') {
      onParams({ ffeShortcut: 'custom' });
      return;
    }
    const sc = id as Exclude<FfeShortcutId, 'custom'>;
    const res = ffeShortcutWeights(sc, p.ffePreTaps, p.ffePostTaps);
    onParams({
      ffeShortcut: sc,
      ffePreTaps: res.preCount,
      ffePostTaps: res.postCount,
      ffeWeightsText: serializeFfeWeights(res.weights),
    });
  };

  const updateTapCount = (nextPreRaw: number, nextPostRaw: number) => {
    const nextPre = Math.max(0, Math.min(MAX_FFE_PRE_TAPS, Math.round(nextPreRaw)));
    const maxPost = Math.min(MAX_FFE_POST_TAPS, MAX_FFE_TOTAL_TAPS - 1 - nextPre);
    const nextPost = Math.max(0, Math.min(maxPost, Math.round(nextPostRaw)));
    const resized = resizeFfeWeights(rawWeights, p.ffePreTaps, nextPre, nextPost);
    onParams({
      ffeShortcut: 'custom',
      ffePreTaps: nextPre,
      ffePostTaps: nextPost,
      ffeWeightsText: serializeFfeWeights(resized),
    });
  };

  const updateTapWeight = (index: number, value: number) => {
    const next = [...rawWeights];
    next[index] = value;
    onParams({
      ffeShortcut: 'custom',
      ffeWeightsText: serializeFfeWeights(next),
    });
  };

  const ctleBodyId = `${instance.id}-eq-ctle`;
  const ffeBodyId = `${instance.id}-eq-ffe`;
  const dfeBodyId = `${instance.id}-eq-dfe`;
  const respBodyId = `${instance.id}-eq-resp`;

  const displayPeakHz = p.ctlePeakFreqHz > 0 ? p.ctlePeakFreqHz : nyquistHz;
  const displaySecondPoleHz = p.ctleSecondPoleHz > 0 ? p.ctleSecondPoleHz : displayPeakHz * 2;

  return (
    <div className="an-eq" data-testid="equalizer-settings">
      {/* Source picker */}
      <Params cardId={instance.id} fields={[traceField]} />

      {/* Bit rate row */}
      <div className="an-params">
        <span className="an-params__label">Bit rate</span>
        <div className="an-params__control">
          <div className="an-seg" role="group" aria-label="Bit rate mode">
            <button
              type="button"
              className="an-seg__item"
              aria-pressed={p.bitRateMode === 'auto'}
              onClick={() => onParams({ bitRateMode: 'auto' })}
            >
              Auto
            </button>
            <button
              type="button"
              className="an-seg__item"
              aria-pressed={p.bitRateMode === 'manual'}
              onClick={() => onParams({
                bitRateMode: 'manual',
                ...(outcome?.ok ? { bitRateGbps: Math.round((outcome.bitRateHz / 1e9) * 1000) / 1000 } : {}),
              })}
            >
              Gb/s
            </button>
          </div>
          {p.bitRateMode === 'manual' ? (
            <div className="an-eq-inline">
              <NumInput
                ariaLabel="Bit rate in Gb/s"
                value={p.bitRateGbps}
                min={1e-6}
                invalid={!!fieldErrors?.bitRate}
                onCommit={v => onParams({ bitRateGbps: v })}
              />
              <span className="an-params__unit">Gb/s</span>
            </div>
          ) : (
            <span className="an-eq-hint" data-testid="equalizer-bitrate-auto">
              {outcome?.ok ? `${(outcome.bitRateHz / 1e9).toFixed(3).replace(/\.?0+$/, '')} Gb/s` : '—'}
            </span>
          )}
        </div>
      </div>
      {fieldErrors?.bitRate && <div className="an-eq-error">{fieldErrors.bitRate}</div>}

      {/* CTLE section (collapsed by default) */}
      <div className="an-eq-section" data-testid="equalizer-ctle-section">
        <div className="an-eq-section__bar">
          <button
            type="button"
            className="an-eq-section__head"
            title={STAGE_HINTS.ctle}
            aria-expanded={ctleOpen}
            aria-controls={ctleBodyId}
            onClick={() => setCtleOpen(open => !open)}
          >
            <span className="an-eq-section__caret" aria-hidden="true">{ctleOpen ? '▾' : '›'}</span>
            <span>CTLE</span>
            <span className="an-eq-section__summary">{ctleSummary}</span>
          </button>
          <button
            type="button"
            className="an-eq-toggle"
            aria-label="Enable CTLE"
            aria-pressed={p.ctleEnabled}
            onClick={() => onParams({ ctleEnabled: !p.ctleEnabled })}
          >
            {p.ctleEnabled ? 'On' : 'Off'}
          </button>
        </div>

        <div id={ctleBodyId} className="an-eq-section__body" hidden={!ctleOpen}>
          {ctleOpen && (
            <>
              <div className="an-eq-stage-hint" data-testid="equalizer-ctle-hint">{STAGE_HINTS.ctle}</div>
              <div className="an-params">
                <span className="an-params__label">Preset</span>
                <div className="an-params__control">
                  <button
                    type="button"
                    className="an-select"
                    aria-label="CTLE preset"
                    onClick={e => openSelect(e.currentTarget, 'CTLE preset', presetOptions, p.ctlePreset, applyPreset)}
                  >
                    <span className="an-select__value">{activePreset ? activePreset.label : 'None'}</span>
                    <span className="an-select__caret" aria-hidden="true">▾</span>
                  </button>
                </div>

                <span className="an-params__label">Form</span>
                <div className="an-params__control">
                  <button
                    type="button"
                    className="an-select"
                    aria-label="CTLE form"
                    onClick={e => openSelect(e.currentTarget, 'CTLE form', formOptions, p.ctleForm, switchForm)}
                  >
                    <span className="an-select__value">{FORM_LABELS[p.ctleForm]}</span>
                    <span className="an-select__caret" aria-hidden="true">▾</span>
                  </button>
                </div>
              </div>

              {activePreset && (
                <div className="an-eq-hint" data-testid="equalizer-preset-source">
                  {activePreset.source}
                </div>
              )}

              {p.ctleForm === 'peaking' && (
                <>
                  <div className="an-params">
                    <span className="an-params__label">Peaking</span>
                    <div className="an-params__control">
                      <NumInput
                        ariaLabel="CTLE peaking"
                        value={p.ctlePeakingDb}
                        min={0}
                        max={40}
                        onCommit={v => updateCtle({ ctlePeakingDb: v })}
                      />
                      <span className="an-params__unit">dB</span>
                    </div>

                    <span className="an-params__label">Peak freq</span>
                    <div className="an-params__control">
                      <FreqInput
                        ariaLabel="CTLE peak frequency"
                        valueHz={displayPeakHz}
                        placeholder={formatFreqSi(nyquistHz)}
                        onCommit={hz => updateCtle({ ctlePeakFreqHz: hz })}
                      />
                      <span className="an-params__unit">Hz</span>
                    </div>

                    {ctleMore && (
                      <>
                        <span className="an-params__label">Second pole</span>
                        <div className="an-params__control">
                          <FreqInput
                            ariaLabel="CTLE second pole"
                            valueHz={displaySecondPoleHz}
                            placeholder={formatFreqSi(displayPeakHz * 2)}
                            onCommit={hz => updateCtle({ ctleSecondPoleHz: hz })}
                          />
                          <span className="an-params__unit">Hz</span>
                        </div>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className="an-eq-more"
                    aria-expanded={ctleMore}
                    onClick={() => setCtleMore(v => !v)}
                  >
                    {ctleMore ? 'Less' : 'More'}
                  </button>
                </>
              )}

              {p.ctleForm === 'zero-poles' && (
                <div className="an-params">
                  <span className="an-params__label">DC gain</span>
                  <div className="an-params__control">
                    <NumInput
                      ariaLabel="CTLE DC gain"
                      value={p.ctleDcGainDb}
                      min={-60}
                      max={40}
                      onCommit={v => updateCtle({ ctleDcGainDb: v })}
                    />
                    <span className="an-params__unit">dB</span>
                  </div>

                  <span className="an-params__label">Zero</span>
                  <div className="an-params__control">
                    <FreqInput
                      ariaLabel="CTLE zero"
                      valueHz={p.ctleZeroHz}
                      onCommit={hz => updateCtle({ ctleZeroHz: hz })}
                    />
                    <span className="an-params__unit">Hz</span>
                  </div>

                  <span className="an-params__label">Pole 1</span>
                  <div className="an-params__control">
                    <FreqInput
                      ariaLabel="CTLE pole 1"
                      valueHz={p.ctlePole1Hz}
                      onCommit={hz => updateCtle({ ctlePole1Hz: hz })}
                    />
                    <span className="an-params__unit">Hz</span>
                  </div>

                  <span className="an-params__label">Pole 2</span>
                  <div className="an-params__control">
                    <FreqInput
                      ariaLabel="CTLE pole 2"
                      valueHz={p.ctlePole2Hz}
                      onCommit={hz => updateCtle({ ctlePole2Hz: hz })}
                    />
                    <span className="an-params__unit">Hz</span>
                  </div>
                </div>
              )}

              {p.ctleForm === 'pz-list' && (
                <div className="an-params">
                  <span className="an-params__label">Zeros (Hz)</span>
                  <div className="an-params__control">
                    <input
                      className="an-input"
                      aria-label="Zeros (Hz)"
                      aria-invalid={fieldErrors?.zeros ? 'true' : undefined}
                      value={p.ctleZerosText}
                      placeholder="e.g. 650M"
                      onChange={e => updateCtle({ ctleZerosText: e.target.value })}
                    />
                  </div>
                  {fieldErrors?.zeros && (
                    <>
                      <span />
                      <div className="an-eq-error" role="alert">{fieldErrors.zeros}</div>
                    </>
                  )}

                  <span className="an-params__label">Poles (Hz)</span>
                  <div className="an-params__control">
                    <input
                      className="an-input"
                      aria-label="Poles (Hz)"
                      aria-invalid={fieldErrors?.poles ? 'true' : undefined}
                      value={p.ctlePolesText}
                      placeholder="e.g. 1.95G, 5G or 5G ± 3G j"
                      onChange={e => updateCtle({ ctlePolesText: e.target.value })}
                    />
                  </div>
                  {fieldErrors?.poles && (
                    <>
                      <span />
                      <div className="an-eq-error" role="alert">{fieldErrors.poles}</div>
                    </>
                  )}

                  <span className="an-params__label">Gain</span>
                  <div className="an-params__control">
                    <NumInput
                      ariaLabel="CTLE gain"
                      value={p.ctleGainDb}
                      min={-60}
                      max={40}
                      onCommit={v => updateCtle({ ctleGainDb: v })}
                    />
                    <span className="an-params__unit">dB</span>
                  </div>

                  <span className="an-params__label">At</span>
                  <div className="an-params__control">
                    <div className="an-seg" role="group" aria-label="Gain reference">
                      <button
                        type="button"
                        className="an-seg__item"
                        aria-pressed={p.ctleGainRefMode === 'dc'}
                        onClick={() => updateCtle({ ctleGainRefMode: 'dc' })}
                      >
                        DC
                      </button>
                      <button
                        type="button"
                        className="an-seg__item"
                        aria-pressed={p.ctleGainRefMode === 'freq'}
                        onClick={() => updateCtle({ ctleGainRefMode: 'freq' })}
                      >
                        Freq
                      </button>
                    </div>
                    {p.ctleGainRefMode === 'freq' && (
                      <FreqInput
                        ariaLabel="Gain reference frequency"
                        valueHz={p.ctleGainRefFreqHz}
                        invalid={!!fieldErrors?.gainFreq}
                        onCommit={hz => updateCtle({ ctleGainRefFreqHz: hz })}
                      />
                    )}
                  </div>
                  {fieldErrors?.gainFreq && (
                    <>
                      <span />
                      <div className="an-eq-error" role="alert">{fieldErrors.gainFreq}</div>
                    </>
                  )}
                </div>
              )}

              {p.ctleForm === 'from-trace' && (
                <>
                  <div className="an-params">
                    <span className="an-params__label">Trace</span>
                    <div className="an-params__control">
                      <button
                        type="button"
                        className="an-select"
                        aria-label="CTLE response trace"
                        disabled={ctleTraceOptions.length === 0}
                        onClick={e => openSelect(
                          e.currentTarget,
                          'CTLE response trace',
                          ctleTraceOptions,
                          p.ctleTraceId,
                          id => updateCtle({ ctleTraceId: id }),
                        )}
                      >
                        <span className="an-select__value">
                          {selectedCtleTrace
                            ? (selectedCtleTrace.dn || selectedCtleTrace.name)
                            : ctleTraceOptions.length > 0
                              ? 'Choose trace…'
                              : 'No frequency traces'}
                        </span>
                        <span className="an-select__caret" aria-hidden="true">▾</span>
                      </button>
                    </div>

                    {ctleMore && (
                      <>
                        <span className="an-params__label">Scale</span>
                        <div className="an-params__control">
                          <div className="an-seg" role="group" aria-label="Trace scale">
                            {([['auto', 'Auto'], ['db', 'dB'], ['linear', 'Linear']] as readonly [TraceResponseScale, string][]).map(([val, lbl]) => (
                              <button
                                key={val}
                                type="button"
                                className="an-seg__item"
                                aria-pressed={p.ctleTraceScale === val}
                                onClick={() => updateCtle({ ctleTraceScale: val })}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>

                        <span className="an-params__label">Phase</span>
                        <div className="an-params__control">
                          <div className="an-seg" role="group" aria-label="Trace phase mode">
                            {([['auto', 'Auto'], ['complex', 'Complex'], ['minimum-phase', 'Min'], ['zero-phase', 'Zero']] as readonly [TracePhaseMode, string][]).map(([val, lbl]) => (
                              <button
                                key={val}
                                type="button"
                                className="an-seg__item"
                                aria-pressed={p.ctleTracePhaseMode === val}
                                onClick={() => updateCtle({ ctleTracePhaseMode: val })}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  {ctleTraceOptions.length === 0 && (
                    <div className="an-eq-hint">Import a Touchstone S21 or CSV frequency-response trace first.</div>
                  )}
                  {outcome?.ok && outcome.ctleTracePhaseUsed && (
                    <div className="an-eq-hint" data-testid="equalizer-trace-phase-note">
                      Phase: {outcome.ctleTracePhaseUsed}
                      {outcome.ctleTraceExtrapolated ? ' · clamped outside trace span' : ''}
                    </div>
                  )}
                  <button
                    type="button"
                    className="an-eq-more"
                    aria-expanded={ctleMore}
                    onClick={() => setCtleMore(v => !v)}
                  >
                    {ctleMore ? 'Less' : 'More'}
                  </button>
                </>
              )}

              {fieldErrors?.ctle && <div className="an-eq-error" role="alert">{fieldErrors.ctle}</div>}
            </>
          )}
        </div>
      </div>

      {/* FFE section (collapsed by default) */}
      <div className="an-eq-section" data-testid="equalizer-ffe-section">
        <div className="an-eq-section__bar">
          <button
            type="button"
            className="an-eq-section__head"
            title={STAGE_HINTS.ffe}
            aria-expanded={ffeOpen}
            aria-controls={ffeBodyId}
            onClick={() => setFfeOpen(open => !open)}
          >
            <span className="an-eq-section__caret" aria-hidden="true">{ffeOpen ? '▾' : '›'}</span>
            <span>FFE</span>
            <span className="an-eq-section__summary">{ffeSummary}</span>
          </button>
          <button
            type="button"
            className="an-eq-toggle"
            aria-label="Enable FFE"
            aria-pressed={p.ffeEnabled}
            onClick={() => onParams({ ffeEnabled: !p.ffeEnabled })}
          >
            {p.ffeEnabled ? 'On' : 'Off'}
          </button>
        </div>

        <div id={ffeBodyId} className="an-eq-section__body" hidden={!ffeOpen}>
          {ffeOpen && (
            <>
              <div className="an-eq-stage-hint" data-testid="equalizer-ffe-hint">{STAGE_HINTS.ffe}</div>
              <div className="an-params">
                <span className="an-params__label">Shortcut</span>
                <div className="an-params__control">
                  <button
                    type="button"
                    className="an-select"
                    aria-label="FFE shortcut"
                    onClick={e => openSelect(e.currentTarget, 'FFE shortcut', shortcutOptions, p.ffeShortcut, applyShortcut)}
                  >
                    <span className="an-select__value">
                      {FFE_SHORTCUTS.find(s => s.id === p.ffeShortcut)?.label ?? 'Custom'}
                    </span>
                    <span className="an-select__caret" aria-hidden="true">▾</span>
                  </button>
                </div>

                <span className="an-params__label">Taps</span>
                <div className="an-params__control">
                  <span className="an-params__unit">Pre</span>
                  <NumInput
                    ariaLabel="Pre-cursor taps"
                    value={p.ffePreTaps}
                    min={0}
                    max={MAX_FFE_PRE_TAPS}
                    onCommit={v => updateTapCount(v, p.ffePostTaps)}
                  />
                  <span className="an-params__unit">Post</span>
                  <NumInput
                    ariaLabel="Post-cursor taps"
                    value={p.ffePostTaps}
                    min={0}
                    max={MAX_FFE_POST_TAPS}
                    onCommit={v => updateTapCount(p.ffePreTaps, v)}
                  />
                </div>
              </div>

              <div className="an-eq-taps" role="group" aria-label="FFE tap weights">
                {rawWeights.map((weight, index) => {
                  const cursor = index - p.ffePreTaps;
                  const label = cursor === 0 ? 'c0 ★' : cursor < 0 ? `c−${Math.abs(cursor)}` : `c+${cursor}`;
                  return (
                    <div key={cursor} className={`an-eq-tap${cursor === 0 ? ' an-eq-tap--main' : ''}`}>
                      <span className="an-eq-tap__label" title={cursor === 0 ? 'Main cursor' : undefined}>{label}</span>
                      <NumInput
                        ariaLabel={`Tap ${cursor === 0 ? 'c0 main cursor' : cursor < 0 ? `c-${Math.abs(cursor)}` : `c+${cursor}`}`}
                        value={weight}
                        onCommit={v => updateTapWeight(index, v)}
                      />
                    </div>
                  );
                })}
              </div>

              {ffeMore && (
                <div className="an-params">
                  <span className="an-params__label">Spacing</span>
                  <div className="an-params__control">
                    <div className="an-seg" role="group" aria-label="Tap spacing">
                      {([['1ui', '1 UI'], ['half-ui', '½ UI']] as readonly [FfeSpacing, string][]).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className="an-seg__item"
                          aria-pressed={p.ffeSpacing === val}
                          onClick={() => onParams({ ffeSpacing: val })}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <span className="an-params__label">Normalize</span>
                  <div className="an-params__control">
                    <label className="an-eq-check">
                      <input
                        type="checkbox"
                        checked={p.ffeNormalize}
                        onChange={e => onParams({ ffeNormalize: e.target.checked })}
                      />
                      <span>Σ|c| = 1</span>
                    </label>
                  </div>
                </div>
              )}

              <button
                type="button"
                className="an-eq-more"
                aria-expanded={ffeMore}
                onClick={() => setFfeMore(v => !v)}
              >
                {ffeMore ? 'Less' : 'More'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* DFE section (collapsed by default) */}
      <div className="an-eq-section" data-testid="equalizer-dfe-section">
        <div className="an-eq-section__bar">
          <button
            type="button"
            className="an-eq-section__head"
            title={STAGE_HINTS.dfe}
            aria-expanded={dfeOpen}
            aria-controls={dfeBodyId}
            onClick={() => setDfeOpen(open => !open)}
          >
            <span className="an-eq-section__caret" aria-hidden="true">{dfeOpen ? '▾' : '›'}</span>
            <span>DFE</span>
            <span className="an-eq-section__summary">{dfeSummary}</span>
          </button>
          <button
            type="button"
            className="an-eq-toggle"
            aria-label="Enable DFE"
            aria-pressed={p.dfeEnabled}
            onClick={() => onParams({ dfeEnabled: !p.dfeEnabled })}
          >
            {p.dfeEnabled ? 'On' : 'Off'}
          </button>
        </div>

        <div id={dfeBodyId} className="an-eq-section__body" hidden={!dfeOpen}>
          {dfeOpen && (
            <>
              <div className="an-eq-stage-hint" data-testid="equalizer-dfe-hint">{STAGE_HINTS.dfe}</div>
              <div className="an-params">
                <span className="an-params__label">Mode</span>
                <div className="an-params__control">
                  <button
                    type="button"
                    className="an-select"
                    aria-label="DFE mode"
                    onClick={e => openSelect(
                      e.currentTarget,
                      'DFE mode',
                      dfeModeOptions,
                      p.dfeMode,
                      mode => onParams({ dfeMode: mode }),
                    )}
                  >
                    <span className="an-select__value">{DFE_MODE_LABELS[p.dfeMode]}</span>
                    <span className="an-select__caret" aria-hidden="true">▾</span>
                  </button>
                </div>

                {p.dfeMode !== 'usb-gen2-ref' && (
                  <>
                    <span className="an-params__label">Taps</span>
                    <div className="an-params__control">
                      <NumInput
                        ariaLabel="DFE taps"
                        value={p.dfeTapCount}
                        min={1}
                        max={MAX_DFE_TAPS}
                        onCommit={updateDfeTapCount}
                      />
                      <span className="an-params__unit">post</span>
                    </div>
                  </>
                )}

                {p.dfeMode === 'usb-gen2-ref' && (
                  <>
                    <span className="an-params__label">d1</span>
                    <div className="an-params__control">
                      {!p.dfeUsbAutoD1 ? (
                        <>
                          <NumInput
                            ariaLabel="DFE d1 (mV)"
                            value={Math.max(USB_GEN2_DFE_MIN_MV, Math.min(USB_GEN2_DFE_MAX_MV, rawDfeTapsMv[0] ?? 20))}
                            min={USB_GEN2_DFE_MIN_MV}
                            max={USB_GEN2_DFE_MAX_MV}
                            onCommit={v => updateDfeTap(0, v)}
                          />
                          <span className="an-params__unit">mV</span>
                        </>
                      ) : (
                        <span className="an-eq-dfe-readonly" data-testid="equalizer-dfe-auto-taps">
                          {outcome?.ok && outcome.dfeAppliedTapsVolts
                            ? `${((outcome.dfeAppliedTapsVolts[0] ?? 0) * 1e3).toFixed(1)} mV`
                            : 'Auto'}
                        </span>
                      )}
                    </div>

                    <span className="an-params__label">Fit</span>
                    <div className="an-params__control">
                      <label className="an-eq-check">
                        <input
                          type="checkbox"
                          checked={p.dfeUsbAutoD1}
                          onChange={e => onParams({ dfeUsbAutoD1: e.target.checked })}
                        />
                        <span>Auto d1 (0–50 mV)</span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              {p.dfeMode === 'usb-gen2-ref' && (
                <div className="an-eq-hint" data-testid="equalizer-dfe-source">
                  {USB_GEN2_DFE_SOURCE}
                </div>
              )}

              {p.dfeMode === 'manual' && (
                <div className="an-eq-taps" role="group" aria-label="DFE tap weights (mV)">
                  {rawDfeTapsMv.map((mv, index) => (
                    <div key={index} className="an-eq-tap">
                      <span className="an-eq-tap__label">{`d${index + 1} (mV)`}</span>
                      <NumInput
                        ariaLabel={`DFE tap d${index + 1} (mV)`}
                        value={mv}
                        onCommit={v => updateDfeTap(index, v)}
                      />
                    </div>
                  ))}
                </div>
              )}

              {p.dfeMode === 'auto' && outcome?.ok && outcome.dfeAppliedTapsVolts && (
                <div className="an-eq-dfe-readonly" data-testid="equalizer-dfe-auto-taps">
                  Fitted:{' '}
                  {outcome.dfeAppliedTapsVolts
                    .map((v, i) => `d${i + 1} ${(v * 1e3).toFixed(1)} mV`)
                    .join(' · ')}
                </div>
              )}

              {fieldErrors?.dfe && <div className="an-eq-error" role="alert">{fieldErrors.dfe}</div>}
            </>
          )}
        </div>
      </div>

      {/* Auto-optimise bar */}
      <div className="an-eq-optimize" data-testid="equalizer-optimize-section">
        <div className="an-eq-optimize__row">
          <button
            type="button"
            className="an-select"
            aria-label="Auto-optimise scope"
            disabled={optRunning}
            onClick={e => openSelect(
              e.currentTarget,
              'Auto-optimise scope',
              optScopeOptions,
              optScope,
              v => setOptScope(v as OptimizeScope),
            )}
          >
            <span className="an-select__value">{OPTIMIZE_SCOPE_LABELS[optScope]}</span>
            <span className="an-select__caret" aria-hidden="true">▾</span>
          </button>
          <button
            type="button"
            className="an-eq-optimize__btn"
            title={STAGE_HINTS.optimize}
            disabled={!source}
            onClick={() => { void runOptimize(); }}
          >
            {optRunning ? 'Cancel' : 'Auto-optimise'}
          </button>
        </div>
        {optRunning && optProgress && (
          <div className="an-eq-optimize__status" data-testid="equalizer-optimize-progress">
            Sweeping {optProgress.completed}/{optProgress.total} · best {formatEyeMv(optProgress.bestEyeHeightV)}
          </div>
        )}
        {!optRunning && optStatus && (
          <div className="an-eq-optimize__status" data-testid="equalizer-optimize-status">
            {optStatus}
          </div>
        )}
      </div>

      {/* Response section (open by default) */}
      <div className="an-eq-section" data-testid="equalizer-response-section">
        <div className="an-eq-section__bar">
          <button
            type="button"
            className="an-eq-section__head"
            aria-expanded={responseOpen}
            aria-controls={respBodyId}
            onClick={() => setResponseOpen(open => !open)}
          >
            <span className="an-eq-section__caret" aria-hidden="true">{responseOpen ? '▾' : '›'}</span>
            <span>Response</span>
            <span className="an-eq-section__summary">
              {Number.isFinite(previewResponse.nyquistGainDb)
                ? `${formatShortFreq(previewResponse.nyquistHz)}: ${formatSignedDb(previewResponse.nyquistGainDb)}`
                : '—'}
            </span>
          </button>
        </div>
        <div id={respBodyId} className="an-eq-section__body" hidden={!responseOpen}>
          {responseOpen && (
            <EqualizerResponsePlot
              response={previewResponse.response}
              nyquistHz={previewResponse.nyquistHz}
              nyquistGainDb={previewResponse.nyquistGainDb}
            />
          )}
        </div>
      </div>

      {/* Status messages */}
      {outcome?.ok && outcome.warnings?.map(text => <CardMsg key={text} tone="warning" text={text} />)}
      {outcome?.ok && outcome.lowSampleRateWarning && (
        <CardMsg tone="warning" text="The sample rate is too low for this CTLE; results are approximate." />
      )}
      {outcome?.ok && outcome.resampled && (
        <CardMsg tone="info" text="Unevenly spaced input was resampled onto an even grid." />
      )}
      {outcome?.ok && outcome.droppedSettlingUi > 0 && (
        <div className="an-eq-hint" data-testid="equalizer-settling-note">
          First {outcome.droppedSettlingUi} UI dropped while the filter settles.
        </div>
      )}
    </div>
  );
}
