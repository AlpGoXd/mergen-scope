import { useMemo, useState } from 'react';
import { Params } from './kit/Analysis';
import type { ParamField } from './kit/types';
import { eyeDiagramTool } from '../../domain/analysis/tools/eye-diagram';
import {
  eyeAutoBandwidthText, eyeBitRateText, eyeClockSummary, eyeFoundLevelsText, eyeFoundTimingText, eyeOffsetFromStart, eyeOffsetInTrace,
  eyePllPresetLabels, eyePllPresetNote, eyeSignalSummary, eyeTimingInput, eyeTimingParams, eyeViewSummary,
} from '../../domain/analysis/eye/card-view';
import { eyeShading, eyeShadingOptions } from '../../domain/analysis/eye/colour-maps';
import { EYE_PLL_PRESETS, pllPeakingDb, resolveEyePll, USB_PLL_SOURCE } from '../../domain/analysis/eye/clock';
import type { EyeResult } from '../../domain/analysis/eye/types';
import { parseCustomEyeLevels } from '../../domain/analysis/eye/signal';
import { parseEngInput } from '../../domain/format';
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { Trace } from '../../types/trace';
import type { Theme } from '../../domain/trace-palette';
import type { RampSwatchStyle } from '../shared/Controls';

export interface CardOption {
  value: string;
  label: string;
  disabledReason?: string;
  note?: string;
  aside?: string;
  group?: string;
  hint?: string;
  swatch?: RampSwatchStyle;
}

const levelOptions: CardOption[] = [
  { value: 'auto', label: 'Auto', note: 'Detects the number of levels from the trace.' },
  { value: 'nrz', label: 'NRZ (2)', note: 'Two-level links such as PCIe 1–5.' },
  { value: 'pam3', label: 'PAM3', note: 'USB4 v2, GDDR7 and 100BASE-T1. MLT-3 looks similar.' },
  { value: 'pam4', label: 'PAM4', note: 'PCIe 6, 200G–800G Ethernet, GDDR6X.' },
  { value: 'pam6', label: 'PAM6', note: 'Rare six-level links.' },
  { value: 'pam8', label: 'PAM8', note: 'Rare eight-level links.' },
  { value: 'custom', label: 'Custom…', note: 'Set your own voltages for a 2–8 level signal.' },
];
const { params } = eyeDiagramTool;
const pllOptions: CardOption[] = [
  { value: 'default', label: eyePllPresetLabels.default, note: 'Bit rate ÷ 1667, the usual choice' },
  { value: 'usb-gen1', label: eyePllPresetLabels['usb-gen1'], note: '10 MHz, from the USB spec', hint: USB_PLL_SOURCE },
  { value: 'usb-gen2', label: eyePllPresetLabels['usb-gen2'], note: '15 MHz, from the USB spec', hint: USB_PLL_SOURCE },
  { value: 'custom', label: `${eyePllPresetLabels.custom}…`, note: 'Set the tracking yourself' },
];
const orderOptions: CardOption[] = [{ value: 'first', label: 'Simple' }, { value: 'second', label: 'Standard' }];
type NumericKey = 'offsetPs' | 'bitLengthPs' | 'pllBandwidthMHz' | 'pllDamping' | 'uiShown';
type ChoiceKey = 'levels' | 'timing' | 'clock' | 'pllPreset' | 'pllOrder' | 'range' | 'shading';
export type EyeSetupSection = 'signal' | 'clock' | 'view';

interface EyeDiagramSettingsProps {
  instance: AnalysisInstance;
  result: EyeResult | undefined;
  source: Trace | undefined;
  sourcePane: string | undefined;
  traceField: ParamField;
  hue: number;
  theme: Theme;
  openSelect: (anchor: HTMLElement, title: string, options: CardOption[], value: string, onPick: (value: string) => void) => void;
  onParams: (patch: AnalysisInstance['params']) => void;
  openSections: readonly EyeSetupSection[];
  onSections: (open: readonly EyeSetupSection[]) => void;
}

export function EyeDiagramSettings({ instance, result, source, sourcePane, traceField, hue, theme, openSelect, onParams, openSections, onSections }: EyeDiagramSettingsProps) {
  const [invalid, setInvalid] = useState<NumericKey | null>(null);
  const [customError, setCustomError] = useState<string>();
  const data = source?.data;
  const start = useMemo(() => data?.find(point => Number.isFinite(point.freq) && Number.isFinite(point.amp))?.freq ?? 0, [data]);
  const ramps = useMemo(() => eyeShadingOptions(theme, hue), [hue, theme]);
  const number = (key: NumericKey) => Number(instance.params[key] ?? params[key].defaultValue);
  const choice = (key: ChoiceKey) => key === 'shading' ? eyeShading(instance.params[key]) : String(instance.params[key] ?? params[key].defaultValue);
  const auto = choice('timing') === 'auto';
  const pll = choice('clock') === 'pll';
  const found = result?.timing?.source === 'auto' ? result.timing : null;
  const foundParams = found ? eyeTimingParams(found) : undefined;
  const offset = auto ? foundParams?.offsetPs : number('offsetPs');
  const period = auto ? foundParams?.bitLengthPs : number('bitLengthPs');
  const preset = EYE_PLL_PRESETS.find(value => value === choice('pllPreset')) ?? 'default';
  const customPll = preset === 'custom';
  const bandwidth = number('pllBandwidthMHz');
  const model = resolveEyePll({
    pllPreset: preset, pllOrder: choice('pllOrder') === 'first' ? 'first' : 'second',
    pllDamping: number('pllDamping'), pllBandwidthHz: bandwidth ? bandwidth * 1e6 : undefined,
  }, result?.timing?.bitRate ?? NaN);
  const bandwidthValue = eyeTimingInput(bandwidth || undefined);
  const customLevels = String(instance.params['customLevels'] ?? params.customLevels.defaultValue);

  const picker = (key: ChoiceKey, options: CardOption[], note?: string): ParamField => {
    const selected = options.find(option => option.value === choice(key));
    return {
      id: key, label: params[key].title, note,
      control: {
        type: 'select', value: selected?.label ?? params[key].defaultValue, swatch: selected?.swatch,
        onOpen: anchor => openSelect(anchor, params[key].title, options, choice(key), value => {
          if (key === 'pllPreset') setInvalid(null);
          if (key === 'levels') {
            setCustomError(undefined);
            if (value === 'custom' && !customLevels) {
              const measured = result?.levels?.voltages ?? [];
              const initial = measured.every(volts => volts !== null)
                ? parseCustomEyeLevels(measured.join(','), result?.captureRangeV).levels : undefined;
              onParams({ levels: value, ...(initial ? { customLevels: initial.join(', ') } : {}) });
              return;
            }
          }
          onParams({ [key]: value });
        }),
      },
    };
  };
  const segmented = (key: 'timing' | 'clock' | 'pllOrder', options: CardOption[], onChange = (value: string) => onParams({ [key]: value })): ParamField => ({
    id: key, label: params[key].title, control: { type: 'segmented', value: choice(key), options, onChange },
  });
  const numeric = (key: NumericKey, value: string, options: {
    unit?: string; disabled?: boolean; readOnly?: boolean; title?: string; placeholder?: string; suffix?: string; note?: string;
  } = {}): ParamField => {
    const { note, ...control } = options;
    const field = params[key];
    return {
      id: key, label: field.title, note,
      control: {
        type: 'number', value, ...control, syncValue: true, invalid: invalid === key,
        onCommit: text => {
          if (text === value && invalid !== key) return;
          const input = text.trim().replace('−', '-');
          const plain = input ? Number(input) : key === 'pllBandwidthMHz' ? 0 : NaN;
          const baseUnit = key === 'pllBandwidthMHz' ? 'Hz' : key === 'offsetPs' || key === 'bitLengthPs' ? 's' : undefined;
          const parsed = !Number.isFinite(plain) && input && baseUnit ? parseEngInput(input, { baseUnit }) : null;
          let next = parsed?.ok ? parsed.value * (baseUnit === 's' ? 1e12 : 1e-6) : plain;
          if (key === 'offsetPs') next = eyeOffsetInTrace(next, start);
          if (!Number.isFinite(next) || ('min' in field && next < field.min) || ('max' in field && next > field.max)
            || ('integer' in field && !Number.isInteger(next))) {
            setInvalid(key);
            return;
          }
          setInvalid(null);
          if (next === number(key)) return value;
          onParams({ [key]: next });
          if (key === 'uiShown') return String(next);
          if (key === 'pllBandwidthMHz' && next === 0) return '';
          return eyeTimingInput(key === 'offsetPs' ? eyeOffsetFromStart(next, start) : next);
        },
      },
    };
  };
  const customField: ParamField = {
    id: 'customLevels', label: params.customLevels.title,
    note: customError ?? 'Enter 2–8 voltages separated by commas.',
    control: {
      type: 'number', value: customLevels, unit: source?.units.y ?? 'V', syncValue: true, invalid: !!customError,
      onCommit: text => {
        const parsed = parseCustomEyeLevels(text, result?.captureRangeV);
        setCustomError(parsed.reason);
        if (!parsed.levels) return;
        const sorted = parsed.levels.join(', ');
        if (sorted !== customLevels) onParams({ customLevels: sorted });
        return sorted;
      },
    },
  };
  const signalFields = [
    traceField,
    picker('levels', levelOptions, choice('levels') === 'auto' ? eyeFoundLevelsText(result?.levels) : undefined),
    ...(choice('levels') === 'custom' ? [customField] : []),
    segmented('timing', [{ value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }], timing => {
      if (timing === choice('timing')) return;
      setInvalid(null);
      onParams({ timing, ...(timing === 'manual' ? foundParams : undefined) });
    }),
    numeric('offsetPs', eyeTimingInput(offset === undefined ? undefined : eyeOffsetFromStart(offset, start)),
      { unit: 'ps', disabled: auto, placeholder: '—' }),
    numeric('bitLengthPs', eyeTimingInput(period), {
      unit: 'ps', disabled: auto, placeholder: '—', suffix: eyeBitRateText(period),
      note: auto && found ? eyeFoundTimingText(found, sourcePane) : undefined,
    }),
  ];
  const clockFields = [
    {
      ...segmented('clock', [{ value: 'constant', label: 'Steady' }, { value: 'pll', label: 'Like a receiver' }]),
      note: pll ? 'Follows slow drift the way a receiver does. Only faster jitter counts.'
        : 'One fixed clock for the whole capture. Slow drift counts as jitter.',
    },
    ...(pll ? [
      picker('pllPreset', pllOptions, eyePllPresetNote(preset, result?.timing)),
      ...(customPll ? [
        {
          ...segmented('pllOrder', orderOptions, pllOrder => {
            setInvalid(null);
            onParams({ pllOrder });
          }),
          note: 'Standard is what specs use.',
        },
        numeric('pllBandwidthMHz', bandwidthValue, {
          unit: 'MHz', placeholder: eyeAutoBandwidthText(result?.timing),
          note: 'Drift slower than this is followed, not counted as jitter.',
        }),
        ...(model.order === 'second' ? [numeric('pllDamping', eyeTimingInput(model.damping), {
          suffix: `Peaking ${pllPeakingDb(model.order, model.damping).toFixed(1)} dB`,
          note: '0.707 is standard. Lower = more peaking.',
        })] : []),
      ] : []),
    ] : []),
  ];
  const viewFields = [
    numeric('uiShown', String(number('uiShown'))),
    picker('range', [
      { value: 'all', label: 'Whole trace' },
      { value: 'visible', label: sourcePane ? `${sourcePane} view` : 'Pane view', disabledReason: sourcePane ? undefined : 'Show the trace in a pane first.' },
    ]),
  ];
  const sections: { id: EyeSetupSection; label: string; summary: string; fields: ParamField[] }[] = [
    { id: 'signal', label: 'Signal', summary: eyeSignalSummary(result, choice('levels'), customLevels), fields: signalFields },
    { id: 'clock', label: 'Clock', fields: clockFields, summary: eyeClockSummary({
      clock: choice('clock'), pllPreset: preset, pllOrder: choice('pllOrder'), pllDamping: number('pllDamping'), pllBandwidthMHz: bandwidth,
    }, result?.timing?.bitRate) },
    { id: 'view', label: 'View', fields: viewFields, summary: eyeViewSummary({
      uiShown: number('uiShown'), range: choice('range'),
    }, sourcePane) },
  ];
  return <>
    <Params cardId={instance.id} fields={[picker('shading', ramps)]} />
    {sections.map(section => {
      const open = openSections.includes(section.id);
      const id = `${instance.id}-eye-setup-${section.id}`;
      return <div className="an-eye-group" key={section.id}>
        <button className="an-eye-group__head" type="button" aria-expanded={open} aria-controls={id}
          onClick={() => onSections(open ? openSections.filter(item => item !== section.id) : [...openSections, section.id])}>
          <span className="an-eye-group__caret" aria-hidden="true">{open ? '▾' : '›'}</span>
          <span>{section.label}</span>{' '}
          <span className="an-eye-group__summary">{section.summary}</span>
        </button>
        <div id={id} className="an-eye-setup__body" hidden={!open}>
          {open && <Params cardId={instance.id} fields={section.fields} />}
        </div>
      </div>;
    })}
  </>;
}
