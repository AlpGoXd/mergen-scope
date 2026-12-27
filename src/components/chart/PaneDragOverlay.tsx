import type { DropHint } from '../../domain/pane-drop-hints';
import './pane-drag.css';

/** What a drop would do in this pane. `isTarget`: the pointer is over it, so it is the pane that would take the drop. */
export function PaneDragOverlay({ hint, isTarget }: { hint: DropHint | null; isTarget: boolean }) {
  if (!hint || hint.kind === 'none') return null;
  return <div className={`pane-drag-overlay pane-drag-overlay--${hint.kind}${isTarget ? ' is-target' : ''}`} role={hint.kind === 'refused' ? 'status' : undefined}><span className="t-card-title">{hint.text}</span>{hint.detail && <span className="pane-drag-overlay__detail t-caption">{hint.detail}</span>}</div>;
}
