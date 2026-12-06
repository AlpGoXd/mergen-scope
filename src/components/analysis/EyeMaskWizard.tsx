import { useId, useState } from 'react';
import {
  defaultMaskTemplate, MASK_NOTE_LIMIT, MASK_SHAPES, maskSizeDimension,
  maskSizeFields, maskTemplateRegions, summarizeMask, validateMaskSize,
} from '../../domain/analysis/eye/mask-templates';
import type { MaskShape, MaskSizeField, MaskTemplate, SavedEyeMask } from '../../domain/analysis/eye/mask-templates';
import { SAVED_MASK_LIMIT, validateSavedMaskName } from '../../domain/analysis/eye/saved-masks';
import { Btn } from '../shared/Btn';
import { Icon, Segmented } from '../shared/Controls';
import { useCenteredDialog } from '../../hooks/use-centered-dialog';
import '../wizard/import-wizard.css';
import { CardMsg } from './kit/Analysis';
import './eye-mask-wizard.css';

const shapes = (['hexagon', 'rectangle', 'octagon'] as const).map(value => ({ value, label: MASK_SHAPES[value].label }));
const amplitudes = [{ value: 'normalized', label: 'Normalized' }, { value: 'volts', label: 'Volts' }] as const;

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

export function EyeMaskWizard({ masks, onClose, onSave, onImport }: {
  masks: readonly SavedEyeMask[];
  onClose: () => void;
  onImport: () => void;
  onSave: (mask: SavedEyeMask) => string | undefined;
}) {
  const id = useId();
  const dialog = useCenteredDialog(true);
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

  const update = (next: Draft) => {
    setDraft(next);
    const valid = validateDraft(next).template;
    if (valid) setLastValid(valid);
  };
  const canSave = !!template && !nameError && !noteError && !full;
  const confirm = () => {
    if (!canSave) return;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const maskId = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    setSaveError(onSave({ id: maskId, name: name.trim(), ...(note.trim() ? { note: note.trim() } : {}), ...template }));
  };
  const field = (key: MaskSizeField) => {
    const { label, hint } = sizeField(draft.shape, normalized, key);
    return <div className="iw-field" key={key}>
      <label className="t-label" htmlFor={`${id}-input-${key}`}>{label}</label>
      <input className="iw-input" id={`${id}-input-${key}`} type="number" step="any" value={draft.values[key]}
        aria-invalid={!!errors[key]} aria-describedby={`${id}-${key}`}
        onFocus={() => setFocused(key)} onBlur={() => setFocused(undefined)}
        onChange={event => update({ ...draft, values: { ...draft.values, [key]: event.currentTarget.value } })} />
      <span className={errors[key] ? 't-caption iw-blocker' : 't-caption'} id={`${id}-${key}`}>{errors[key] ?? hint}</span>
    </div>;
  };
  const preview = template ?? lastValid;

  return <dialog ref={dialog} className="ui-dialog iw-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        confirm();
      }
    }}>
    <header className="iw-head">
      <h2 className="iw-title t-title" id={`${id}-title`}>New mask</h2>
      <button type="button" className="iw-close" aria-label="Close" title="Cancel (Esc)" onClick={onClose}><Icon name="close" /></button>
    </header>
    <div className="iw-body" style={{ gridRow: '2 / 4' }}>
      <div className="iw-settings">
        <section className="iw-group">
          <h3 className="t-section">Shape</h3>
          <div className="iw-seg">
            <Segmented label="Shape" options={shapes} value={draft.shape}
              onChange={shape => { if (draft.shape !== shape) update(draftFrom(defaultMaskTemplate(shape, draft.amplitude))); }} />
          </div>
          <span className="t-caption">{MASK_SHAPES[draft.shape].hint}</span>
        </section>
        <section className="iw-group">
          <h3 className="t-section">Amplitude</h3>
          <div className="iw-seg">
            <Segmented label="Amplitude" options={amplitudes} value={draft.amplitude}
              onChange={amplitude => { if (draft.amplitude !== amplitude) update(draftFrom(defaultMaskTemplate(draft.shape, amplitude))); }} />
          </div>
          <span className="t-caption">{normalized ? '0 is the low level. 1 is the high level.'
            : 'The inner mask is centred on the eye’s middle level.'}</span>
        </section>
        <section className="iw-group">
          <h3 className="t-section">Size</h3>
          <div className="iw-pair-grid">{maskSizeFields(draft.shape).map(field)}</div>
        </section>
        <section className="iw-group">
          <h3 className="t-section">Bars</h3>
          <label className="iw-check t-label">
            <input type="checkbox" checked={draft.hasBars} onChange={event => update({ ...draft, hasBars: event.currentTarget.checked })} />
            Top and bottom bars
          </label>
          {draft.hasBars && <div className="iw-pair-grid">{field('upper')}{field('lower')}</div>}
        </section>
        <section className="iw-group">
          <h3 className="t-section">Name and note</h3>
          <div className="iw-field">
            <label className="t-label" htmlFor={`${id}-name-input`}>Name</label>
            <input className="iw-input" id={`${id}-name-input`} required value={name} aria-invalid={!!name && !!nameError}
              aria-describedby={`${id}-name`} onChange={event => { setName(event.currentTarget.value); setSaveError(undefined); }} />
            <span className={name && nameError ? 't-caption iw-blocker' : 't-caption'} id={`${id}-name`}>
              {name && nameError ? nameError : 'Use a unique name, 1 to 40 characters.'}
            </span>
          </div>
          <div className="iw-field">
            <label className="t-label" htmlFor={`${id}-note-input`}>Note (optional)</label>
            <input className="iw-input" id={`${id}-note-input`} value={note} aria-invalid={!!noteError} aria-describedby={`${id}-note`}
              onChange={event => setNote(event.currentTarget.value)} />
            <span className={noteError ? 't-caption iw-blocker' : 't-caption'} id={`${id}-note`}>
              {noteError ?? 'Add a source or a short note, up to 200 characters.'}
            </span>
          </div>
        </section>
        {(full || saveError) && <CardMsg tone="danger" text={saveError ?? 'Delete a saved mask before adding another.'} />}
      </div>
      <div className="iw-main eye-mask-wizard__main">
        <div className="iw-preview-head"><h3 className="t-section">Eye mask preview</h3></div>
        <EyeMaskPreview template={preview} focused={focused} />
        <div className="t-caption">
          {MASK_SHAPES[preview.shape].label} · {summarizeMask(preview)}
          {!template && <div>Preview shows the last valid size.</div>}
        </div>
      </div>
    </div>
    <footer className="iw-foot">
      <Btn variant="secondary" onClick={() => { dialog.current?.close(); onImport(); }}>Import CSV…</Btn>
      <span className="iw-spacer" />
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn variant="solid" disabled={!canSave} onClick={confirm}>Save mask</Btn>
    </footer>
  </dialog>;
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
  const bottom = 184;
  const top = 12;
  const y = (level: number) => bottom - (bottom - top) * (level - min + pad) / (max - min + 2 * pad);
  const low = y(schematicLow), high = y(schematicHigh), middle = (low + high) / 2;
  const dimension = focused ? maskSizeDimension(template, focused) : undefined;
  return <svg viewBox="0 0 320 208" className="eye-mask-wizard__preview" role="img" aria-label="Eye mask preview">
    <g fill="none" stroke="var(--grid)" strokeDasharray="3 3">
      <path d={`M36 ${high}H284 M36 ${middle}H284 M36 ${low}H284 M36 ${top}V${bottom} M160 ${top}V${bottom} M284 ${top}V${bottom}`} />
    </g>
    <path d={`M36 ${middle}C66 ${high} 82 ${high} 111 ${high}H209C238 ${high} 254 ${high} 284 ${middle}
      M36 ${middle}C66 ${low} 82 ${low} 111 ${low}H209C238 ${low} 254 ${low} 284 ${middle}`}
      fill="none" stroke="var(--text-muted)" strokeWidth={2} opacity={0.45} />
    <g fill="var(--text)" fillOpacity={0.12} stroke="var(--text)" strokeWidth={1}>
      {regions.map(region => {
        if (region.kind === 'polygon') return <polygon key={region.kind}
          points={region.points.map(([time, level]) => `${x(time)},${y(level)}`).join(' ')} />;
        const limit = y(region.limit);
        const barTop = region.kind === 'upper' ? top : limit;
        return <g key={region.kind}>
          <rect x={36} y={barTop} width={248} height={(region.kind === 'upper' ? limit : bottom) - barTop} stroke="none" />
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
      <text x={36} y={200}>0 UI</text><text x={284} y={200} textAnchor="end">1 UI</text>
    </g>
  </svg>;
}
