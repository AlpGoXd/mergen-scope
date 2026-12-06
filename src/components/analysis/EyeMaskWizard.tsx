import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  defaultMaskTemplate, MASK_NOTE_LIMIT, MASK_SHAPES, maskSizeDimension,
  maskSizeFields, maskTemplateRegions, summarizeMask, validateMaskSize,
} from '../../domain/analysis/eye/mask-templates';
import type { MaskShape, MaskSizeField, MaskTemplate, SavedEyeMask } from '../../domain/analysis/eye/mask-templates';
import { SAVED_MASK_LIMIT, validateSavedMaskName } from '../../domain/analysis/eye/saved-masks';
import { Btn } from '../shared/Btn';
import { Dialog } from '../shared/Controls';
import { CardMsg } from './kit/Analysis';
import './eye-mask-wizard.css';

const shapes = ['hexagon', 'rectangle', 'octagon'] as const;
const steps = ['Shape', 'Size', 'Name'] as const;

function draftFrom(template: MaskTemplate) {
  const { shape, amplitude, params, bars } = template;
  return {
    shape, amplitude, hasBars: bars !== null,
    values: { x1: String(params.x1), x2: String(params.x2 ?? ''), y1: String(params.y1), y2: String(params.y2 ?? ''),
      upper: String(bars?.upper ?? 0.7), lower: String(bars?.lower ?? -0.7) },
  };
}

type Draft = ReturnType<typeof draftFrom>;
const number = (value: string) => value.trim() ? Number(value) : NaN;

function validateDraft({ shape, amplitude, hasBars, values }: Draft) {
  return validateMaskSize(shape, amplitude, {
    x1: number(values.x1), x2: number(values.x2), y1: number(values.y1), y2: number(values.y2),
  }, hasBars ? { upper: number(values.upper), lower: number(values.lower) } : null);
}

function sizeField(shape: MaskShape, normalized: boolean, field: MaskSizeField): { label: string; hint: string } {
  switch (field) {
    case 'x1': return { label: 'X1 (UI)', hint: shape === 'rectangle' ? 'Time to the left edge.' : 'Time to the left tip.' };
    case 'x2': return { label: 'X2 (UI)', hint: 'Time to the left shoulder.' };
    case 'y1': return {
      label: normalized ? 'Y1' : 'Y1 (V)',
      hint: shape === 'octagon'
        ? normalized ? 'Level of the bottom edge, measured from the low level (0).'
          : 'Level of the bottom edge, measured from the middle (0 V).'
        : normalized ? 'Half the mask height, measured from the middle as a fraction of the level gap.'
          : 'Half the mask height, measured from the middle.',
    };
    case 'y2': return { label: normalized ? 'Y2' : 'Y2 (V)',
      hint: normalized ? 'Level of the lower shoulder, measured from the low level (0).'
        : 'Level of the lower shoulder, measured from the middle (0 V).' };
    case 'upper': return normalized ? { label: 'Top margin', hint: 'Fraction of the level gap above the high level.' }
      : { label: 'Top limit (V from middle)', hint: 'Measured from the eye middle, like the inner mask.' };
    case 'lower': return normalized ? { label: 'Bottom margin', hint: 'Fraction of the level gap below the low level.' }
      : { label: 'Bottom limit (V from middle)', hint: 'Measured from the eye middle, like the inner mask.' };
  }
}

export function EyeMaskWizard({ masks, onClose, onSave }: {
  masks: readonly SavedEyeMask[];
  onClose: () => void;
  onSave: (mask: SavedEyeMask) => string | undefined;
}) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const previousStep = useRef(0);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(() => draftFrom(defaultMaskTemplate('hexagon', 'normalized')));
  const [lastValid, setLastValid] = useState(() => defaultMaskTemplate('hexagon', 'normalized'));
  const [focused, setFocused] = useState<MaskSizeField>();
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [saveError, setSaveError] = useState<string>();
  const { template, errors } = validateDraft(draft);
  const normalized = draft.amplitude === 'normalized';
  const nameError = validateSavedMaskName(masks, name);
  const noteError = note.length > MASK_NOTE_LIMIT ? `Use ${MASK_NOTE_LIMIT} characters or fewer.` : undefined;
  const full = masks.length >= SAVED_MASK_LIMIT;

  useLayoutEffect(() => {
    if (previousStep.current !== step) body.current?.querySelector<HTMLElement>('[data-mask-step-start]')?.focus();
    previousStep.current = step;
  }, [step]);

  const update = (next: Draft) => {
    setDraft(next);
    const valid = validateDraft(next).template;
    if (valid) setLastValid(valid);
  };
  const move = (next: number) => {
    setFocused(undefined);
    setStep(next);
  };
  const confirm = () => {
    if (step === 0 || (step === 1 && template)) {
      move(step + 1);
    } else if (step === 2 && template && !nameError && !noteError && !full) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      const maskId = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      setSaveError(onSave({ id: maskId, name: name.trim(), ...(note.trim() ? { note: note.trim() } : {}), ...template }));
    }
  };
  const field = (key: MaskSizeField, first = false) => {
    const { label, hint } = sizeField(draft.shape, normalized, key);
    return <div className="eye-mask-wizard__field" key={key}>
      <label htmlFor={`${id}-input-${key}`}>{label}</label>
      <input className="an-input" id={`${id}-input-${key}`} type="number" step="any" value={draft.values[key]}
        data-mask-step-start={first ? '' : undefined} aria-invalid={!!errors[key]}
        aria-describedby={`${id}-${key}`} onFocus={() => setFocused(key)} onBlur={() => setFocused(undefined)}
        onChange={event => update({ ...draft, values: { ...draft.values, [key]: event.currentTarget.value } })} />
      <span className="an-params__note" id={`${id}-${key}`} data-error={errors[key] ? '' : undefined}>{errors[key] ?? hint}</span>
    </div>;
  };

  return <Dialog open title="New mask" confirmLabel={step === 2 ? 'Save' : 'Next'} onClose={onClose} onConfirm={confirm}
    confirmDisabled={(step > 0 && !template) || (step === 2 && (!!nameError || !!noteError || full))}
    secondary={step > 0 ? { label: 'Back', onClick: () => move(step - 1) } : undefined}>
    <div ref={body} className="eye-mask-wizard">
      <div className="eye-mask-wizard__step"><strong>{steps[step]}</strong><span>{step + 1} of 3</span></div>
      <EyeMaskPreview template={template ?? lastValid} focused={focused} />
      {!template && step === 1 && <span className="an-params__note">Preview shows the last valid size.</span>}
      {step === 0 && <>
        <div className="eye-mask-wizard__shapes" role="group" aria-label="Shape">
          {shapes.map((shape, index) => <Btn key={shape} className="eye-mask-wizard__shape"
            variant={draft.shape === shape ? 'slate' : 'neutral'} aria-pressed={draft.shape === shape}
            aria-label={MASK_SHAPES[shape].label} aria-describedby={`${id}-${shape}`}
            data-mask-step-start={index === 0 ? '' : undefined}
            onClick={() => { if (draft.shape !== shape) update(draftFrom(defaultMaskTemplate(shape, draft.amplitude))); }}>
            <ShapeThumbnail shape={shape} />
            <strong>{MASK_SHAPES[shape].label}</strong>
            <span id={`${id}-${shape}`}>{MASK_SHAPES[shape].hint}</span>
          </Btn>)}
        </div>
        <div className="eye-mask-wizard__amplitude">
          <span id={`${id}-amplitude`}>Amplitude</span>
          <span className="an-seg" role="group" aria-labelledby={`${id}-amplitude`}>
            {(['normalized', 'volts'] as const).map(amplitude => <button type="button" key={amplitude}
              className="an-seg__item" aria-pressed={draft.amplitude === amplitude}
              onClick={() => { if (draft.amplitude !== amplitude) update(draftFrom(defaultMaskTemplate(draft.shape, amplitude))); }}>
              {amplitude === 'normalized' ? 'Normalized' : 'Volts'}
            </button>)}
          </span>
        </div>
        <span className="an-params__note">{normalized ? '0 is the low level. 1 is the high level.'
          : 'The inner mask is centred on the eye’s middle level.'}</span>
      </>}
      {step === 1 && <>
        <div className="eye-mask-wizard__fields">{maskSizeFields(draft.shape).map((key, index) => field(key, index === 0))}</div>
        <label className="eye-mask-wizard__check">
          <input type="checkbox" checked={draft.hasBars} onChange={event => update({ ...draft, hasBars: event.currentTarget.checked })} />
          Top and bottom bars
        </label>
        {draft.hasBars && <div className="eye-mask-wizard__fields">{field('upper')}{field('lower')}</div>}
      </>}
      {step === 2 && <>
        <div className="eye-mask-wizard__field">
          <label htmlFor={`${id}-name-input`}>Name</label>
          <input className="an-input" id={`${id}-name-input`} data-mask-step-start required value={name} aria-invalid={!!name && !!nameError}
            aria-describedby={`${id}-name`} onChange={event => { setName(event.currentTarget.value); setSaveError(undefined); }} />
          <span className="an-params__note" id={`${id}-name`} data-error={name && nameError ? '' : undefined}>
            {name && nameError ? nameError : 'Use a unique name, 1 to 40 characters.'}
          </span>
        </div>
        <div className="eye-mask-wizard__field">
          <label htmlFor={`${id}-note-input`}>Note (optional)</label>
          <input className="an-input" id={`${id}-note-input`} value={note} aria-invalid={!!noteError} aria-describedby={`${id}-note`}
            onChange={event => setNote(event.currentTarget.value)} />
          <span className="an-params__note" id={`${id}-note`} data-error={noteError ? '' : undefined}>
            {noteError ?? 'Add a source or a short note, up to 200 characters.'}
          </span>
        </div>
        <p className="an-params__note">{MASK_SHAPES[draft.shape].label} · {summarizeMask(template ?? lastValid)}</p>
        {(full || saveError) && <CardMsg tone="danger" text={saveError ?? 'Delete a saved mask before adding another.'} />}
      </>}
    </div>
  </Dialog>;
}

function ShapeThumbnail({ shape }: { shape: MaskShape }) {
  const [region] = maskTemplateRegions(defaultMaskTemplate(shape, 'normalized'));
  return <svg viewBox="0 0 72 34" width="72" height="34" aria-hidden="true">
    {region?.kind === 'polygon' && <polygon fill="var(--text)" fillOpacity={0.12} stroke="var(--text)"
      points={region.points.map(([x, y]) => `${x * 72},${(1 - y) * 34}`).join(' ')} />}
  </svg>;
}

function EyeMaskPreview({ template, focused }: { template: MaskTemplate; focused?: MaskSizeField }) {
  const regions = maskTemplateRegions(template);
  const normalized = template.amplitude === 'normalized';
  const schematicLow = normalized ? 0 : -0.5;
  const schematicHigh = normalized ? 1 : 0.5;
  const levels = regions.flatMap(region => region.kind === 'polygon' ? region.points.map(point => point[1]) : [region.limit]);
  const min = Math.min(schematicLow, ...levels);
  const max = Math.max(schematicHigh, ...levels);
  const pad = (max - min) / 10;
  const x = (ui: number) => 36 + ui * 248;
  const y = (level: number) => 108 - 96 * (level - min + pad) / (max - min + 2 * pad);
  const low = y(schematicLow), high = y(schematicHigh), middle = (low + high) / 2;
  const dimension = focused ? maskSizeDimension(template, focused) : undefined;
  return <svg viewBox="0 0 320 132" className="eye-mask-wizard__preview" role="img" aria-label="Eye mask preview">
    <g fill="none" stroke="var(--grid)" strokeDasharray="3 3">
      <path d={`M36 ${high}H284 M36 ${middle}H284 M36 ${low}H284 M36 12V108 M160 12V108 M284 12V108`} />
    </g>
    <path d={`M36 ${middle}C66 ${high} 82 ${high} 111 ${high}H209C238 ${high} 254 ${high} 284 ${middle}
      M36 ${middle}C66 ${low} 82 ${low} 111 ${low}H209C238 ${low} 254 ${low} 284 ${middle}`}
      fill="none" stroke="var(--text-muted)" strokeWidth={2} opacity={0.45} />
    <g fill="var(--text)" fillOpacity={0.12} stroke="var(--text)" strokeWidth={1}>
      {regions.map(region => {
        if (region.kind === 'polygon') return <polygon key={region.kind}
          points={region.points.map(([time, level]) => `${x(time)},${y(level)}`).join(' ')} />;
        const limit = y(region.limit);
        const top = region.kind === 'upper' ? 12 : limit;
        return <g key={region.kind}>
          <rect x={36} y={top} width={248} height={(region.kind === 'upper' ? limit : 108) - top} stroke="none" />
          <line x1={36} x2={284} y1={limit} y2={limit} />
        </g>;
      })}
    </g>
    {dimension && <g stroke="var(--analysis-ink)" strokeWidth={2} data-dimension={focused}>
      <line x1={x(dimension[0])} x2={x(dimension[2])} y1={y(dimension[1])} y2={y(dimension[3])} />
      <circle cx={x(dimension[0])} cy={y(dimension[1])} r={2} fill="var(--plot)" />
      <circle cx={x(dimension[2])} cy={y(dimension[3])} r={2} fill="var(--plot)" />
    </g>}
    <g fill="var(--text-muted)" fontSize={10}>
      <text x={32} y={high} textAnchor="end" dominantBaseline="central">{normalized ? '1' : '0.5 V'}</text>
      <text x={32} y={middle} textAnchor="end" dominantBaseline="central">{normalized ? '0.5' : '0 V'}</text>
      <text x={32} y={low} textAnchor="end" dominantBaseline="central">{normalized ? '0' : '−0.5 V'}</text>
      <text x={36} y={124}>0 UI</text><text x={284} y={124} textAnchor="end">1 UI</text>
    </g>
  </svg>;
}
