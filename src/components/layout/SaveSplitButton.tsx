import React from 'react';
import { useClearWorkspace } from '../../hooks/use-clear-workspace';
import { useWorkspace } from '../../hooks/use-workspace';
import { shortcutText } from '../../domain/shortcuts';
import { Menu } from '../left-panel/Menu';
import { Btn } from '../shared/Btn';
import { PopoverAt } from '../shared/Controls';
import { CaretDownIcon } from '../shared/Icons';
import '../left-panel/left-panel.css';

/** Save stays one click; the arrow holds what else can be done with the whole workspace. */
export function SaveSplitButton({ icon, onOpenWorkspace }: { icon: React.ReactNode; onOpenWorkspace: () => void }) {
  const { downloadWorkspace } = useWorkspace();
  const { clearWorkspace, canClear } = useClearWorkspace();
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const more = React.useRef<HTMLButtonElement>(null);
  const close = () => { setAnchor(null); more.current?.focus({ preventScroll: true }); };
  return <span className="save-split">
    <Btn title={`Save the workspace (${shortcutText('save')})`} aria-label="Save" onClick={() => downloadWorkspace()}>{icon}<span className="topbar-action-label is-wide-only">Save</span></Btn>
    <Btn ref={more} className="save-split__more" title="Open or clear the workspace" aria-label="Workspace actions" aria-haspopup="menu" aria-expanded={anchor !== null}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}><CaretDownIcon /></Btn>
    {anchor && <PopoverAt label="Workspace actions" at={anchor} onClose={() => setAnchor(null)} onEscape={close}>
      <div className="marker-menu"><Menu label="Workspace actions" entries={[
        { label: 'Open workspace…', onSelect: () => { close(); onOpenWorkspace(); } },
        'separator',
        { label: 'Clear workspace…', danger: true, hint: 'Undo brings it back', ...(canClear ? {} : { disabledReason: 'Nothing to clear' }), onSelect: () => { close(); clearWorkspace(); } },
      ]} /></div>
    </PopoverAt>}
  </span>;
}
