import { useEffect, useState } from 'react';
import { copyKeyLabel, keyLabel } from '../../domain/platform-keys';
import { MOUSE_HINTS, SHORTCUTS, SHORTCUT_SCOPES } from '../../domain/shortcuts';
import { APP_VERSION } from './shortcuts';
import { markHelpOpened } from './HelpPointer';
import './help-sheet.css';
import { useSheetFocus } from '../../hooks/use-sheet-focus';
import { useCenteredDialog } from '../../hooks/use-centered-dialog';
import { Segmented } from '../shared/Controls';
import { CloseIcon } from '../shared/Icons';

/** Feedback destinations for the footer Feedback menu. */
export function FeedbackLinks({ menu = false }: { menu?: boolean }) {
  const role = menu ? 'menuitem' : undefined;
  return <><a role={role} href="https://github.com/AlpGoXd/mergen-scope/issues/new/choose" target="_blank" rel="noopener noreferrer">Report a problem ↗</a><a role={role} href="https://github.com/AlpGoXd/mergen-scope/discussions" target="_blank" rel="noopener noreferrer">Suggest an idea ↗</a><a role={role} href="https://tally.so/r/jeoN9x" target="_blank" rel="noopener noreferrer">Feedback without a GitHub account ↗</a></>;
}

/** Keys and gestures; alternatives separated by "/". Only a key you can press looks like one; a gesture is plain text. */
function Keys({ keys, copies = false, gesture = false }: { keys: readonly (readonly string[])[]; copies?: boolean; gesture?: boolean }) {
  return <span className="help-keys">{keys.map((combo, index) => <span key={combo.join('+')} className="help-keys">
    {index > 0 ? <span className="help-keys__or t-caption">/</span> : null}
    {combo.map(key => gesture && key !== 'Ctrl' && key !== 'Shift' ? <span key={key} className="t-label">{combo.length > 1 ? `+ ${key}` : key}</span>
      : <kbd key={key} className="kbd t-readout">{copies && key === 'Ctrl' ? copyKeyLabel : keyLabel(key)}</kbd>)}
  </span>)}</span>;
}

/** Moving the view differs by device, so it has a column for each. */
function ViewTable() {
  return <table className="help-table">
    <thead><tr><th scope="col" className="t-section">On a chart</th><th scope="col" className="t-caption">Mouse</th><th scope="col" className="t-caption">Trackpad</th></tr></thead>
    <tbody>{MOUSE_HINTS.filter(hint => hint.group === 'view').map(hint => <tr key={hint.label}>
      <th scope="row" className="t-label">{hint.label}</th><td><Keys gesture keys={hint.keys} /></td><td><Keys gesture keys={hint.trackpadKeys ?? hint.keys} /></td>
    </tr>)}</tbody>
  </table>;
}

interface KeyRow { readonly keys: readonly (readonly string[])[]; readonly label: string; readonly copies?: boolean; readonly id?: string; readonly gesture?: boolean }

function KeyTable({ title, rows }: { title: string; rows: readonly KeyRow[] }) {
  return <table className="help-table is-keys">
    <thead><tr><th scope="col" className="t-section">{title}</th><td /></tr></thead>
    <tbody>{rows.map(row => <tr key={row.label} data-shortcut={row.id}>
      <th scope="row" className="t-label">{row.label}</th><td><Keys keys={row.keys} copies={row.copies} gesture={row.gesture} /></td>
    </tr>)}</tbody>
  </table>;
}

type HelpTab = 'gestures' | 'keyboard';

/** Help: gestures and keys, each row an action first. Both come from src/domain/shortcuts.ts. */
export function HelpSheet({ onClose, onAbout, start = 'gestures' }: { onClose: () => void; onAbout: () => void; start?: HelpTab }) {
  const dialog = useSheetFocus();
  useEffect(markHelpOpened, []);
  const [tab, setTab] = useState<HelpTab>(start);
  return <div ref={dialog} className="help-sheet" role="dialog" aria-label="Help" data-testid="help-sheet" tabIndex={-1}>
    <header className="help-sheet__head"><span className="t-title">Help</span><button type="button" className="help-close" onClick={onClose} aria-label="Close help"><CloseIcon /></button></header>
    <div className="help-sheet__strip"><Segmented label="Help section" value={tab} onChange={setTab} options={[{ value: 'gestures', label: 'Mouse and trackpad' }, { value: 'keyboard', label: 'Keyboard' }]} /></div>
    <div className="help-sheet__body">
      {tab === 'gestures' ? <>
        <ViewTable />
        <p className="help-sheet__note t-caption">Smith and Polar: scroll or pinch zooms the whole plot. Smith: {keyLabel('Ctrl')}+drag moves it any way.</p>
        <KeyTable title="Traces, markers and files" rows={MOUSE_HINTS.filter(hint => hint.group === 'things').map(hint => ({ ...hint, gesture: true, keys: [...hint.keys, ...hint.trackpadKeys ?? []] }))} />
      </> : <div data-testid="help-keyboard">{SHORTCUT_SCOPES.map(scope => <KeyTable key={scope} title={scope} rows={SHORTCUTS.filter(item => item.scope === scope)} />)}</div>}
    </div>
    <footer className="help-sheet__foot t-caption">
      <span>Mergen Scope {APP_VERSION}</span><span aria-hidden="true">·</span>
      <button type="button" className="help-link" onClick={onAbout}>About</button>
    </footer>
  </div>;
}

/** About: name, version, author, licence and the GitHub link. Feedback and privacy live in the footer. */
export function AboutPanel({ onClose }: { onClose: () => void }) {
  const dialog = useCenteredDialog();
  return <dialog ref={dialog} className="ui-dialog about-panel" role="dialog" aria-modal="true" aria-label="About Mergen Scope" data-testid="about-panel" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="about-panel__head"><span className="t-title">About Mergen Scope</span><button type="button" className="help-close" onClick={onClose} aria-label="Close about"><CloseIcon /></button></header>
    <div className="about-panel__body">
      <p className="t-label">Mergen Scope <span className="t-readout">{APP_VERSION}</span></p>
      <p className="t-label">Made by Alp Gökalp</p>
      <p className="t-label">Made with love &lt;3</p>
      <p className="t-caption">Licence: Apache-2.0 · <a href="https://github.com/AlpGoXd/mergen-scope" target="_blank" rel="noopener noreferrer">GitHub ↗</a></p>
    </div>
  </dialog>;
}
