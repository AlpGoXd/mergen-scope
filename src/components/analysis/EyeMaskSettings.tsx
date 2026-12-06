import { useId, useRef, useState } from 'react';
import type { AnalysisInstance } from '../../types/analysis-instance';
import {
  EYE_MASK_PRESETS, MASK_MAX_BYTES, MASK_MAX_POLYGONS, eyeMaskCsv, eyeMaskName, eyeMaskReference, parseEyeMaskCsv, parseEyeMaskEditor,
} from '../../domain/analysis/eye/masks';
import type { MaskAmplitude } from '../../domain/analysis/eye/masks';
import { Menu } from '../left-panel/Menu';
import type { MenuEntry } from '../left-panel/Menu';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { CardMsg, Params } from './kit/Analysis';
import type { ParamField } from './kit/types';

const importLabel = 'Import mask…';
const menuGroups = [...new Set(EYE_MASK_PRESETS.map(preset => preset.group))];

export function EyeMaskSettings({ instance, before, after, onParams }: {
  instance: AnalysisInstance;
  before: ParamField[];
  after: ParamField;
  onParams: (patch: AnalysisInstance['params']) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [importError, setImportError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const selection = String(instance.params['mask'] ?? 'none');
  const csv = String(instance.params['customMask'] ?? '');
  const preset = EYE_MASK_PRESETS.find(preset => preset.id === selection);
  const closeMenu = () => setAnchor(null);
  const pick = (id: string) => {
    requestId.current++;
    setImportError(undefined);
    closeMenu();
    anchor?.focus({ preventScroll: true });
    if (id === 'import') fileInput.current?.click();
    else onParams({ mask: id });
  };
  const importMask = async (file: File) => {
    const request = ++requestId.current;
    if (file.size > MASK_MAX_BYTES) {
      setImportError('Mask CSV must be 1 MB or smaller.');
      return;
    }
    try {
      const text = await file.text();
      if (request !== requestId.current) return;
      const parsed = parseEyeMaskCsv(text);
      if (parsed.mask) onParams({ mask: 'imported', importedMask: eyeMaskCsv(parsed.mask) });
      else setImportError(parsed.error);
    } catch {
      if (request === requestId.current) setImportError('The mask CSV could not be read.');
    }
  };

  const editor = selection === 'custom' && <CustomMaskEditor key={csv} csv={csv} apply={customMask => onParams({ customMask })} />;
  const fields: ParamField[] = [{
    id: 'mask', label: 'Mask',
    control: {
      type: 'select', value: eyeMaskName(selection) ?? 'None', title: eyeMaskReference(selection), expanded: !!anchor,
      onOpen: button => setAnchor(anchor === button ? null : button),
    },
    detail: (importError || editor) ? <>
      {importError && <CardMsg tone="danger" text={importError} />}
      {editor}
    </> : undefined,
  }];
  if (preset?.testPoints.tx && preset.testPoints.rx) fields.push({
    id: 'maskTestPoint', label: 'Test point',
    control: {
      type: 'segmented', value: String(instance.params['maskTestPoint'] ?? 'tx'),
      options: [{ value: 'tx', label: 'TX' }, { value: 'rx', label: 'RX' }],
      onChange: value => onParams({ maskTestPoint: value }),
    },
  });
  return <>
    <Params cardId={instance.id} fields={[...before, ...fields, after]} />
    <input type="file" ref={fileInput} hidden aria-label="Import mask CSV" accept=".csv,text/csv" onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void importMask(file);
    }} />
    {anchor && <PopoverAt label="Mask" at={anchor} keepAnchorVisible onClose={closeMenu} onEscape={() => {
      closeMenu();
      anchor.focus({ preventScroll: true });
    }}>
      <MaskMenu selection={selection} pick={pick} />
    </PopoverAt>}
  </>;
}

function MaskMenu({ selection, pick }: { selection: string; pick: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const entries: MenuEntry[] = [];
  if (matches('None')) entries.push({ label: 'None', checked: selection === 'none', onSelect: () => pick('none') });
  for (const group of menuGroups) {
    const presets = EYE_MASK_PRESETS.filter(preset => preset.group === group
      && matches([preset.name, preset.group, preset.rate, ...preset.aliases ?? []].join(' ')));
    if (!presets.length) continue;
    entries.push({ heading: group }, ...presets.map(preset => ({
      label: preset.name, note: preset.menuNote ? `${preset.rate} · ${preset.menuNote}` : preset.rate, noteBelow: true,
      hint: [preset.reference, preset.hint].filter(Boolean).join(' '),
      checked: selection === preset.id, onSelect: () => pick(preset.id),
    })));
  }
  if (matches('Custom')) entries.push({ label: 'Custom…', checked: selection === 'custom', onSelect: () => pick('custom') });
  if (selection === 'imported' && matches('Imported mask')) entries.push({ label: 'Imported mask', checked: true, onSelect: () => pick('imported') });
  if (matches(importLabel)) entries.push({ label: importLabel, command: true, onSelect: () => pick('import') });
  return <div className="an-eye-mask-menu">
    <label className="an-menu__search">
      <input type="search" data-autofocus aria-label="Search masks" placeholder="Search masks" value={query}
        onChange={event => setQuery(event.target.value)} />
    </label>
    <Menu label="Mask" checklist style={{ width: 220 }} entries={entries.length ? entries : [
      { label: 'No matching masks', disabledReason: 'Try another search.' },
    ]} />
  </div>;
}

function CustomMaskEditor({ csv, apply }: { csv: string; apply: (csv: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(() => {
    const { mask } = csv ? parseEyeMaskCsv(csv) : {};
    return {
      amplitude: mask?.amplitude ?? ('normalized' satisfies MaskAmplitude),
      polygons: mask?.polygons.map((points, i) => ({ id: i, text: points.map(point => point.join(', ')).join('\n') }))
        ?? [{ id: 0, text: '' }],
    };
  });
  const nextId = useRef(draft.polygons.length);
  const [error, setError] = useState<string>();
  const commit = () => {
    const parsed = parseEyeMaskEditor(draft.amplitude, draft.polygons.map(polygon => polygon.text));
    if (parsed.mask) {
      setError(undefined);
      apply(eyeMaskCsv(parsed.mask));
    } else setError(parsed.error);
  };
  return <div className="an-eye-mask-editor" role="group" aria-label="Custom mask points">
    <div className="an-eye-mask-editor__row">
      <span className="an-params__label" id={id}>Amplitude</span>
      <span className="an-seg" role="group" aria-labelledby={id}>
        {(['normalized', 'volts'] as const).map(amplitude => <button type="button" key={amplitude}
          className="an-seg__item" aria-pressed={draft.amplitude === amplitude}
          onClick={() => setDraft({ ...draft, amplitude })}>{amplitude === 'volts' ? 'Volts' : 'Normalized'}</button>)}
      </span>
    </div>
    <span id={`${id}-help`} className="an-params__note">Enter one time (UI), amplitude pair per line.</span>
    <div className="an-eye-mask-editor__polygons">
      {draft.polygons.map((polygon, i) => <div key={polygon.id}>
        <div className="an-eye-mask-editor__row">
          <label className="an-params__label" htmlFor={`${id}-${polygon.id}`}>Polygon {i + 1}</label>
          <Btn small disabled={draft.polygons.length === 1} aria-label={`Remove polygon ${i + 1}`}
            onClick={() => setDraft({ ...draft, polygons: draft.polygons.filter(item => item.id !== polygon.id) })}>Remove</Btn>
        </div>
        <textarea className="an-input" id={`${id}-${polygon.id}`} rows={3} spellCheck={false}
          aria-describedby={`${id}-help`} value={polygon.text} maxLength={MASK_MAX_BYTES}
          onChange={event => {
            const text = event.currentTarget.value;
            setDraft({ ...draft, polygons: draft.polygons.map(item => item.id === polygon.id ? { ...item, text } : item) });
          }} />
      </div>)}
    </div>
    {error && <CardMsg tone="danger" text={error} />}
    <div className="an-eye-mask-editor__row">
      <Btn small disabled={draft.polygons.length >= MASK_MAX_POLYGONS} onClick={() => {
        setDraft({ ...draft, polygons: [...draft.polygons, { id: nextId.current++, text: '' }] });
      }}>Add polygon</Btn>
      <Btn small onClick={commit}>Apply mask</Btn>
    </div>
  </div>;
}
