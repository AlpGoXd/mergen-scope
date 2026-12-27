import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { dropHint } from '../../domain/pane-drop-hints';
import type { DropHint, DropHintInput } from '../../domain/pane-drop-hints';
import { useFileDrag } from '../../hooks/use-file-drag';
import { copyKeyLabel } from '../../domain/platform-keys';

/** Ctrl copies a dragged trace; so does ⌥ (Alt), because Ctrl+drag is a right-click on a Mac. */
export const copiesTrace = (event: { readonly ctrlKey: boolean; readonly altKey: boolean }) => event.ctrlKey || event.altKey;

let activeDrag: DropHintInput['drag'] | null = null;
export function usePaneDrag(
  paneId: string,
  getInput: () => Omit<DropHintInput, 'drag'>,
  swap: (source: string) => void,
) {
  const [hint, setHint] = useState<DropHint | null>(null);
  const [traceDrag, setTraceDrag] = useState<Extract<DropHintInput['drag'], { kind: 'trace' }> | null>(null);
  const [dragging, setDragging] = useState(false);
  const blocked = useRef(false);
  const transient = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const start = (event: DragEvent) => {
      const transfer = event.dataTransfer;
      if (transfer?.types.includes('application/x-mergen-pane')) activeDrag = { kind: 'pane', paneId: transfer.getData('application/x-mergen-pane') };
      else if (transfer?.types.includes('application/x-mergen-trace')) {
        activeDrag = { kind: 'trace', traceName: transfer.getData('application/x-mergen-trace') };
        if (timer.current) clearTimeout(timer.current);
        transient.current = false;
        setHint(null);
        setTraceDrag(activeDrag);
      }
    };
    const clear = () => { activeDrag = null; if (!transient.current) setHint(null); setTraceDrag(null); setDragging(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { transient.current = false; clear(); } };
    document.addEventListener('dragstart', start); document.addEventListener('dragend', clear); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('dragstart', start); document.removeEventListener('dragend', clear); document.removeEventListener('keydown', key); if (timer.current) clearTimeout(timer.current); };
  }, []);
  const showRefusal = (message: string) => { if (timer.current) clearTimeout(timer.current); transient.current = true; setHint({ kind: 'refused', text: message }); timer.current = setTimeout(() => { transient.current = false; setHint(null); }, 4000); };
  const over = (event: React.DragEvent<HTMLDivElement>, analysisHint?: DropHint) => {
    const types = event.dataTransfer.types;
    const drag = types.includes('Files') ? { kind: 'file' as const } : activeDrag;
    const nextHint = analysisHint ?? (drag && dropHint({ ...getInput(), drag: drag.kind === 'trace' ? { ...drag, add: copiesTrace(event) } : drag }, copyKeyLabel));
    if (!nextHint) return false;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = nextHint.kind === 'refused' || (analysisHint && nextHint.kind === 'none') || (drag?.kind === 'trace' && nextHint.kind !== 'move') ? 'none'
      : drag?.kind === 'file' || (drag?.kind === 'trace' && copiesTrace(event)) ? 'copy' : 'move';
    if (timer.current) clearTimeout(timer.current); transient.current = false; setHint(nextHint); return true;
  };
  const drop = (event: React.DragEvent<HTMLDivElement>) => {
    setHint(null);
    if (!event.dataTransfer.types.includes('application/x-mergen-pane')) return false;
    event.preventDefault(); event.stopPropagation(); const source = event.dataTransfer.getData('application/x-mergen-pane');
    if (source && source !== paneId) swap(source);
    activeDrag = null; return true;
  };
  // Every pane names what a drop would do; only the one under the pointer adds the second line.
  const fileDrag = useFileDrag();
  const restingDrag = traceDrag ?? (fileDrag ? { kind: 'file' as const } : null);
  const resting = restingDrag && dropHint({ ...getInput(), drag: restingDrag });
  return { hint: hint ?? (resting && { ...resting, detail: undefined }), isTarget: hint !== null, dragging, showRefusal, over, drop, leave: () => setHint(null),
    pointerDown: (event: React.PointerEvent<HTMLDivElement>) => { blocked.current = event.target instanceof Element && !!event.target.closest('button,input,select,textarea,a,[role="button"]'); },
    start: (event: React.DragEvent<HTMLDivElement>) => { if (blocked.current) { event.preventDefault(); return; } event.dataTransfer.setData('application/x-mergen-pane', paneId); event.dataTransfer.effectAllowed = 'move'; activeDrag = { kind: 'pane', paneId }; setDragging(true); },
    end: () => { activeDrag = null; setDragging(false); setHint(null); },
  };
}
