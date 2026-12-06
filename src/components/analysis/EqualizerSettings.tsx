import { useState } from 'react';
import './equalizer.css';
import { CardMsg, Params } from './kit/Analysis';
import type { ParamField } from './kit/types';
import type { CardOption } from './EyeDiagramSettings';
import { EqualizerResponsePlot } from './EqualizerResponsePlot';
import {
  CTLE_PRESETS,
  FFE_SHORTCUTS,
  MAX_FFE_POST_TAPS,
  MAX_FFE_PRE_TAPS,
  MAX_FFE_TOTAL_TAPS,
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
  normalizeFfeWeights,
  parseFfeWeights,
  parseFrequencyToken,
  resizeFfeWeights,
  resolveCtleTransferFunction,
  serializeFfeWeights,
  solvePeakingToZeroPoles,
} from '../../domain/analysis/equalizer';
import type {
  CtleForm,
  CtlePresetId,
  EqualizerOutcome,
  FfeShortcutId,
  FfeSpacing,
} from '../../domain/analysis/equalizer';
import {
  cachedEqualizerOutcome,
  equalizerParamsFromTool,
  equalizerTool,
} from '../../domain/analysis/tools/equalizer';
import type { EqualizerToolParams } from '../../domain/analysis/tools/equalizer';
import { validateParameters } from '../../domain/analysis/tool-contract';
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { ParameterValue } from '../../types/registry-contract';
import type { Trace } from '../../types/trace';

interface EqualizerSettingsProps {
  readonly instance: AnalysisInstance;
  readonly source: Trace | undefined;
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
  traceField,
  openSelect,
  onParams,
}: EqualizerSettingsProps) {
  const [ctleOpen, setCtleOpen] = useState(false);
  const [ctleMore, setCtleMore] = useState(false);
  const [ffeOpen, setFfeOpen] = useState(false);
  const [ffeMore, setFfeMore] = useState(false);
  const [responseOpen, setResponseOpen] = useState(true);

  const p = readParams(instance);
  const eqParams = equalizerParamsFromTool(p);
  const outcome: EqualizerOutcome | null = source ? cachedEqualizerOutcome(source, p) : null;

  const activeBitRateHz =
    outcome?.ok ? outcome.bitRateHz
      : outcome?.bitRateHz ?? (p.bitRateGbps > 0 ? p.bitRateGbps * 1e9 : 10e9);
  const nyquistHz = activeBitRateHz / 2;

  const ctleResolved = resolveCtleTransferFunction(eqParams, nyquistHz);
  const ctleSummary = ctleResolved.ok ? ctleResolved.summary : 'Check settings';

  const rawWeights = parseFfeWeights(p.ffeWeightsText, p.ffePreTaps, p.ffePostTaps);
  const effectiveWeights = normalizeFfeWeights(rawWeights, p.ffeNormalize);
  const ffeSummary = buildFfeSummary(p.ffeEnabled, effectiveWeights);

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
    if (nextForm === 'from-trace' || nextForm === p.ctleForm) return;
    const target = nextForm as CtleForm;
    const patch: Record<string, ParameterValue> = { ctleForm: target };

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
    ...CTLE_PRESETS.map(preset => ({
      value: preset.id,
      label: preset.label,
      note: preset.source,
    })),
  ];

  const formOptions: CardOption[] = [
    { value: 'peaking', label: FORM_LABELS.peaking },
    { value: 'zero-poles', label: FORM_LABELS['zero-poles'] },
    { value: 'pz-list', label: FORM_LABELS['pz-list'] },
    {
      value: 'from-trace',
      label: FORM_LABELS['from-trace'],
      disabledReason: 'Coming next: use a Touchstone S21 or a CSV response.',
    },
  ];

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
