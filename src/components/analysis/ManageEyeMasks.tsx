import { useId, useLayoutEffect, useRef, useState } from 'react';
import { MASK_SHAPES, readEyeMaskCopy, summarizeMask } from '../../domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../../domain/analysis/eye/mask-templates';
import { isSameSavedMask } from '../../domain/analysis/eye/saved-masks';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useToast } from '../../stores/toast-store';
import { Btn } from '../shared/Btn';
import { Dialog } from '../shared/Controls';
import { addSavedMask, getSavedMasks, removeSavedMask, renameSavedMask } from './saved-masks-storage';
import './eye-mask-wizard.css';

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
  const errorId = useId();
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
    // Close the dialog so its focus trap releases the toast's Undo button.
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
    // Let the shared dialog restore focus before exposing the toast's Undo button.
    onClose();
    show({ message: `Deleted ${mask.name}`, undo: () => {
      const error = addSavedMask(mask, position);
      if (error) show({ kind: 'error', message: error });
    } });
  };
  return <Dialog open title="Manage my masks" confirmLabel="Done"
    onConfirm={() => { if (!edit) onClose(); }}
    onClose={() => { if (edit) stopEditing(true); else onClose(); }} hideCancel>
    {masks.length ? <ul className="eye-mask-manage">
      {masks.map(mask => <li key={mask.id}>
        <div className="eye-mask-manage__details">
          {edit?.id === mask.id ? <div className="eye-mask-wizard__field">
            <input ref={field} className="an-input" aria-label={`Rename ${mask.name}`}
              aria-invalid={!!edit.error} aria-describedby={edit.error ? errorId : undefined}
              value={edit.name} required autoComplete="off" spellCheck={false}
              onChange={event => setDraft({ id: edit.id, name: event.currentTarget.value })}
              onBlur={() => save(false)}
              onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (!event.nativeEvent.isComposing) save(true);
              }} />
            {edit.error && <span id={errorId} className="an-params__note eye-mask-manage__error" role="alert">{edit.error}</span>}
          </div> : <strong>{mask.name}</strong>}
          <div className="an-params__note">{MASK_SHAPES[mask.shape].label} · {summarizeMask(mask)}</div>
        </div>
        <div className="eye-mask-manage__actions">
          <Btn small aria-label={`Rename ${mask.name}`} aria-expanded={edit?.id === mask.id}
            onClick={event => {
              if (edit) return;
              renameButton.current = event.currentTarget;
              setDraft({ id: mask.id, name: mask.name });
            }}>Rename</Btn>
          <Btn small aria-label={`Delete ${mask.name}`} onClick={() => remove(mask.id)}>Delete</Btn>
        </div>
      </li>)}
    </ul> : <p>No saved masks.</p>}
  </Dialog>;
}
