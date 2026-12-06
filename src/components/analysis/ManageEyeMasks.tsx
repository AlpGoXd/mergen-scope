import { useId, useLayoutEffect, useRef, useState } from 'react';
import { MASK_SHAPES, readEyeMaskCopy, summarizeMask } from '../../domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../../domain/analysis/eye/mask-templates';
import { isSameSavedMask } from '../../domain/analysis/eye/saved-masks';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useToast } from '../../stores/toast-store';
import { Btn } from '../shared/Btn';
import { Icon } from '../shared/Controls';
import { useCenteredDialog } from '../../hooks/use-centered-dialog';
import { addSavedMask, getSavedMasks, removeSavedMask, renameSavedMask } from './saved-masks-storage';
import '../wizard/import-wizard.css';

export function ManageEyeMasks({ masks, onClose }: { masks: readonly SavedEyeMask[]; onClose: () => void }) {
  const { show } = useToast();
  const { analyses } = useAnalysisState();
  const dispatch = useAnalysisDispatch();
  const [draft, setDraft] = useState<{ id: string; name: string; error?: string }>();
  const edit = draft && masks.some(mask => mask.id === draft.id) ? draft : undefined;
  const editingId = edit?.id;
  const field = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const dialog = useCenteredDialog(true);
  useLayoutEffect(() => {
    if (editingId) {
      field.current?.focus();
      field.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      renameButton.current?.focus();
    }
  }, [editingId]);

  const stopEditing = (focusButton: boolean) => {
    restoreFocus.current = focusButton;
    setDraft(undefined);
  };

  const save = (focusButton: boolean) => {
    if (!edit) return;
    const { error, previous, renamed } = renameSavedMask(edit.id, edit.name);
    if (!previous || !renamed) {
      setDraft({ ...edit, error });
      return;
    }
    if (previous === renamed) {
      stopEditing(focusButton);
      return;
    }

    const names = new Map<string, { previous: string; next: string }>();
    for (const instance of analyses) {
      if (instance.toolId !== 'eye-diagram') continue;
      const copy = readEyeMaskCopy(instance.params['mask'], instance.params['userMask']);
      if (copy && copy.name !== renamed.name && isSameSavedMask(copy, previous)) {
        names.set(instance.id, { previous: copy.name, next: renamed.name });
      }
    }
    dispatch({ type: 'RENAME_EYE_MASK_COPIES', payload: { mask: previous, names } });
    // Close the dialog so the toast's Undo button is available.
    onClose();
    show({ message: `Renamed to ${renamed.name}`, undo: () => {
      const current = getSavedMasks().find(mask => mask.id === renamed.id);
      if (!current || current.name !== renamed.name || !isSameSavedMask(current, renamed)) {
        show({ kind: 'error', message: 'This mask has changed since it was renamed.' });
        return;
      }
      const result = renameSavedMask(renamed.id, previous.name);
      if (result.error) {
        show({ kind: 'error', message: result.error });
        return;
      }
      const originalNames = new Map(Array.from(names, ([id, name]) => [
        id, { previous: name.next, next: name.previous },
      ]));
      dispatch({ type: 'RENAME_EYE_MASK_COPIES', payload: { mask: renamed, names: originalNames } });
    } });
  };

  const remove = (id: string) => {
    if (edit) return;
    const deleted = removeSavedMask(id);
    if (!deleted) return;
    const { mask, position } = deleted;
    onClose();
    show({ message: `Deleted ${mask.name}`, undo: () => {
      const error = addSavedMask(mask, position);
      if (error) show({ kind: 'error', message: error });
    } });
  };
  const escape = () => { if (edit) stopEditing(true); else onClose(); };
  return <dialog ref={dialog} className="ui-dialog iw-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
    style={{ width: 'min(560px, calc(100vw - 16px))', height: 'min(440px, calc(100vh - 16px))' }}
    onCancel={event => { event.preventDefault(); escape(); }} onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        escape();
      } else if (event.key === 'Enter' && !edit && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        onClose();
      }
    }}>
    <header className="iw-head">
      <h2 className="iw-title t-title" id={`${id}-title`}>Manage my masks</h2>
      <button type="button" className="iw-close" aria-label="Close" title="Cancel (Esc)" onMouseDown={event => event.preventDefault()}
        onClick={onClose}><Icon name="close" /></button>
    </header>
    <div className="iw-main" style={{ gridRow: '2 / 4' }}>
      {masks.length ? <ul className="iw-group" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {masks.map(mask => <li className="iw-group" key={mask.id}>
          <div className="iw-result-row">
            {edit?.id === mask.id ? <div className="iw-field">
              <input ref={field} className="iw-input" aria-label={`Rename ${mask.name}`}
                aria-invalid={!!edit.error} aria-describedby={edit.error ? `${id}-error` : undefined}
                value={edit.name} required autoComplete="off" spellCheck={false}
                onChange={event => setDraft({ id: edit.id, name: event.currentTarget.value })}
                onBlur={() => save(false)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  save(true);
                }} />
              {edit.error && <span id={`${id}-error`} className="t-caption iw-blocker" role="alert">{edit.error}</span>}
            </div> : <strong className="t-section" style={{ overflowWrap: 'anywhere' }}>{mask.name}</strong>}
            <div className="iw-inline-row">
              <Btn small aria-label={`Rename ${mask.name}`} aria-expanded={edit?.id === mask.id}
                onClick={event => {
                  if (edit) return;
                  renameButton.current = event.currentTarget;
                  setDraft({ id: mask.id, name: mask.name });
                }}>Rename</Btn>
              <Btn small aria-label={`Delete ${mask.name}`} onClick={() => remove(mask.id)}>Delete</Btn>
            </div>
          </div>
          <div className="t-caption">{MASK_SHAPES[mask.shape].label} · {summarizeMask(mask)}</div>
        </li>)}
      </ul> : <p>No saved masks.</p>}
    </div>
    <footer className="iw-foot">
      <span className="iw-spacer" />
      <Btn variant="solid" onClick={() => { if (!edit) onClose(); }}>Done</Btn>
    </footer>
  </dialog>;
}
