import { useSyncExternalStore } from 'react';

let active = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (active === next) return;
  active = next;
  for (const listener of listeners) listener();
}
const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
const enter = (event: DragEvent) => { if (carriesFiles(event)) set(true); };
// Without a related target the pointer left the window, not just one element.
const leave = (event: DragEvent) => { if (event.relatedTarget === null) set(false); };
const end = () => set(false);

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener('dragenter', enter, true);
    window.addEventListener('dragover', enter, true);
    window.addEventListener('dragleave', leave, true);
    window.addEventListener('drop', end, true);
    window.addEventListener('dragend', end, true);
    // The browser sends no pointer moves during a drag, so one means that the drag is over.
    window.addEventListener('pointermove', end, true);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('dragenter', enter, true);
    window.removeEventListener('dragover', enter, true);
    window.removeEventListener('dragleave', leave, true);
    window.removeEventListener('drop', end, true);
    window.removeEventListener('dragend', end, true);
    window.removeEventListener('pointermove', end, true);
    active = false;
  };
}

/** True while files from outside the browser are dragged over the window, so every drop place can say what it does. */
export const useFileDrag = () => useSyncExternalStore(subscribe, () => active, () => false);
