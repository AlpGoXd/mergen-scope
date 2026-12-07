import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { AnalysisInstance } from '../../types/analysis-instance';
import {
  EYE_MASK_PRESETS, MASK_MAX_BYTES, MASK_MAX_POLYGONS, eyeMaskCsv, eyeMaskName, eyeMaskReference, parseEyeMaskCsv, parseEyeMaskEditor,
} from '../../domain/analysis/eye/masks';
import type { MaskAmplitude } from '../../domain/analysis/eye/masks';
import { MASK_SHAPES, readEyeMaskCopy, savedMaskReference } from '../../domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../../domain/analysis/eye/mask-templates';
import { addSavedMask, getSavedMasks, subscribeSavedMasks } from './saved-masks-storage';
import { Menu } from '../left-panel/Menu';
import type { MenuEntry } from '../left-panel/Menu';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { CardMsg, Params } from './kit/Analysis';
import type { ParamField } from './kit/types';
import { EyeMaskWizard } from './EyeMaskWizard';
import { ManageEyeMasks } from './ManageEyeMasks';

const importLabel = 'Import mask…';
const newLabel = 'New mask…';
const customLabel = 'Custom points…';
const manageLabel = 'Manage my masks…';
const menuGroups = [...new Set(EYE_MASK_PRESETS.map(preset => preset.group))];

export function EyeMaskSettings({ instance, onParams }: {
  instance: AnalysisInstance;
  onParams: (patch: AnalysisInstance['params']) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<'new' | 'manage'>();
  const [importError, setImportError] = useState<string>();
  const masks = useSyncExternalStore(subscribeSavedMasks, getSavedMasks);
  const fileInput = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const selection = String(instance.params['mask'] ?? 'none');
  const csv = String(instance.params['customMask'] ?? '');
  const saved = readEyeMaskCopy(selection, instance.params['userMask']);
  const preset = EYE_MASK_PRESETS.find(preset => preset.id === selection);
  const closeMenu = () => setAnchor(null);
  const selectSaved = (mask: SavedEyeMask) => onParams({ mask: `user:${mask.id}`, userMask: JSON.stringify(mask) });
  const openImport = () => {
    setDialog(undefined);
    fileInput.current?.click();
  };
  const pick = (id: string, mask?: SavedEyeMask) => {
    requestId.current++;
    setImportError(undefined);
    closeMenu();
    anchor?.focus({ preventScroll: true });
    if (id === 'import') openImport();
    else if (id === 'new' || id === 'manage') setDialog(id);
    else if (mask) selectSaved(mask);
    else if (id !== selection) onParams({ mask: id, userMask: '' });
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
      if (parsed.mask) onParams({ mask: 'imported', importedMask: eyeMaskCsv(parsed.mask), userMask: '' });
      else setImportError(parsed.error);
    } catch {
      if (request === requestId.current) setImportError('The mask CSV could not be read.');
    }
  };

  const editor = selection === 'custom' && <CustomMaskEditor key={csv} csv={csv} apply={customMask => onParams({ customMask })} />;
  const fields: ParamField[] = [{
    id: 'mask', label: 'Mask',
    control: {
      type: 'select', value: saved?.name ?? eyeMaskName(selection) ?? 'None',
      title: saved ? savedMaskReference(saved) : eyeMaskReference(selection), expanded: !!anchor,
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
    <Params cardId={instance.id} fields={fields} />
    <input type="file" ref={fileInput} hidden aria-label="Import mask CSV" accept=".csv,text/csv" onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void importMask(file);
    }} />
    {anchor && <PopoverAt label="Mask" at={anchor} keepAnchorVisible onClose={closeMenu} onEscape={() => {
      closeMenu();
      anchor.focus({ preventScroll: true });
    }}>
      <MaskMenu selection={selection} saved={saved} masks={masks} pick={pick} />
    </PopoverAt>}
    {dialog === 'new' && createPortal(<EyeMaskWizard masks={masks} onImport={openImport} onClose={() => setDialog(undefined)} onSave={mask => {
      const error = addSavedMask(mask);
      if (error) return error;
      selectSaved(mask);
      setDialog(undefined);
      return undefined;
    }} />, document.body)}
    {dialog === 'manage' && createPortal(<ManageEyeMasks masks={masks} onClose={() => setDialog(undefined)} />, document.body)}
  </>;
}

function MaskMenu({ selection, saved, masks, pick }: {
  selection: string;
  saved?: SavedEyeMask;
  masks: readonly SavedEyeMask[];
  pick: (id: string, mask?: SavedEyeMask) => void;
}) {
  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/);
  const phrase = terms.join(' ');
  const matches = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const entries: MenuEntry[] = [];
  if (matches(newLabel)) entries.push({ label: newLabel, command: true, onSelect: () => pick('new') });
  if (matches(importLabel)) entries.push({ label: importLabel, command: true, onSelect: () => pick('import') });
  if (matches(customLabel)) entries.push({ label: customLabel, checked: selection === 'custom', onSelect: () => pick('custom') });
  if (matches('None')) entries.push({ label: 'None', checked: selection === 'none', onSelect: () => pick('none') });
  if (selection === 'imported' && matches('Imported mask')) entries.push({ label: 'Imported mask', checked: true, onSelect: () => pick('imported') });
  const libraryCopy = saved && masks.find(mask => mask.id === saved.id);
  const matchesLibrary = !!libraryCopy && JSON.stringify(libraryCopy) === JSON.stringify(saved);
  const matchesSaved = (mask: SavedEyeMask) => matches([mask.name, MASK_SHAPES[mask.shape].label, mask.note].join(' '));
  const myMasks: MenuEntry[] = masks.filter(matchesSaved).map(mask => ({
    id: `user:${mask.id}`, label: mask.name, note: MASK_SHAPES[mask.shape].label, noteBelow: true, hint: mask.note,
    checked: matchesLibrary && mask.id === saved?.id, onSelect: () => pick(`user:${mask.id}`, mask),
  }));
  if (saved && !matchesLibrary && matchesSaved(saved)) myMasks.unshift({
    id: 'saved-copy', label: `${saved.name} (not in My masks)`, note: MASK_SHAPES[saved.shape].label,
    noteBelow: true, hint: saved.note, checked: true, onSelect: () => pick(selection),
  });
  if (masks.length && matches(manageLabel)) myMasks.push({ label: manageLabel, command: true, onSelect: () => pick('manage') });
  if (myMasks.length) entries.push({ heading: 'My masks' }, ...myMasks);
  for (const group of menuGroups) {
    const candidates = EYE_MASK_PRESETS.filter(preset => preset.group === group);
    const searchFields = (preset: (typeof EYE_MASK_PRESETS)[number]) =>
      [preset.name, preset.group, preset.rate, ...preset.aliases ?? []];
    const phraseMatches = candidates.filter(preset => searchFields(preset).some(field => field.toLowerCase().includes(phrase)));
    const presets = phraseMatches.length ? phraseMatches : candidates.filter(preset => matches(searchFields(preset).join(' ')));
    if (!presets.length) continue;
    entries.push({ heading: group }, ...presets.map(preset => ({
      label: preset.name,
      aside: preset.rate,
      ...(preset.menuNote ? { note: preset.menuNote, noteBelow: true } : {}),
      hint: [preset.reference, preset.hint].filter(Boolean).join(' '),
      checked: selection === preset.id, onSelect: () => pick(preset.id),
    })));
  }
  return <div className="an-eye-mask-menu">
    <Menu
      label="Mask"
      checklist
      style={{ width: 268 }}
      header={
        <label className="an-menu__search">
          <input type="search" data-autofocus aria-label="Search masks" placeholder="Search masks" value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>
      }
      entries={entries.length ? entries : [
        { label: 'No matching masks', disabledReason: 'Try another search.' },
      ]}
    />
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
