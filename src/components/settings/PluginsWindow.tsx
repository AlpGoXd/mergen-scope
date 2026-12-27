import { useEffect } from 'react';
import type { KeyboardEvent } from 'react';
import { useSheetFocus } from '../../hooks/use-sheet-focus';
import type { PluginContextValue } from '../../stores/plugin-store';
import { Btn } from '../shared/Btn';
import { Icon, tabbables } from '../shared/Controls';
import { PluginsSection } from './PluginsSection';
import '../wizard/import-wizard.css';
import './settings-sheet.css';

/**
 * The top bar's Plugins window, in the import windows' frame. The install question opens above it, so it uses the app dialog's layers, not a native
 * modal, and stays inside the app (not in a portal), below that question. Files dropped on it reach the app like any other drop.
 */
export function PluginsWindow({ store, onClose }: { store: PluginContextValue; onClose: () => void }) {
  const dialog = useSheetFocus();
  // On the document: a removed plugin's button takes the focus out of the window with it. A question in front uses the key first.
  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [onClose]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const items = tabbables(event.currentTarget);
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement !== edge && document.activeElement !== event.currentTarget) return;
    event.preventDefault();
    (event.shiftKey ? items.at(-1) : items[0])?.focus();
  };
  return (
    <div className="ui-dialog-backdrop plugins-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} className="ui-dialog iw-dialog plugins-window" role="dialog" aria-modal="true" aria-labelledby="plugins-window-title" tabIndex={-1} onKeyDown={onKeyDown}>
        <header className="iw-head">
          <h2 id="plugins-window-title" className="iw-title t-title">Plugins</h2>
          <button className="iw-close" type="button" onClick={onClose} aria-label="Close plugins" title="Close (Esc)"><Icon name="close" /></button>
        </header>
        <PluginsSection store={store} place="window" />
        <footer className="iw-foot">
          <span className="iw-spacer" />
          <Btn variant="solid" onClick={onClose}>Done</Btn>
        </footer>
      </div>
    </div>
  );
}
