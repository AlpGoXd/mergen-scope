import { MASK_SHAPES, summarizeMask } from '../../domain/analysis/eye/mask-templates';
import type { SavedEyeMask } from '../../domain/analysis/eye/mask-templates';
import { addSavedMask, removeSavedMask } from '../../domain/analysis/eye/saved-masks';
import { useToast } from '../../stores/toast-store';
import { Btn } from '../shared/Btn';
import { Dialog } from '../shared/Controls';
import './eye-mask-wizard.css';

export function ManageEyeMasks({ masks, onClose }: { masks: readonly SavedEyeMask[]; onClose: () => void }) {
  const { show } = useToast();
  const remove = (id: string) => {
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
  return <Dialog open title="Manage my masks" confirmLabel="Done" onConfirm={onClose} onClose={onClose} hideCancel>
    {masks.length ? <ul className="eye-mask-manage">
      {masks.map(mask => <li key={mask.id}>
        <div>
          <strong>{mask.name}</strong>
          <div className="an-params__note">{MASK_SHAPES[mask.shape].label} · {summarizeMask(mask)}</div>
        </div>
        <Btn small aria-label={`Delete ${mask.name}`} onClick={() => remove(mask.id)}>Delete</Btn>
      </li>)}
    </ul> : <p>No saved masks.</p>}
  </Dialog>;
}
