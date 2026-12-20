import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import './settings-sheet.css';
import { displayTraceColor, isColourBlindPalette } from '../../domain/trace-colors';
import { SOURCE_HUES } from '../../domain/trace-palette';
import { useAppHighContrast } from '../../hooks/use-app-high-contrast';
import { useTheme } from '../../hooks/use-theme';
import { useSheetFocus } from '../../hooks/use-sheet-focus';
import { usePaneLimit } from '../../stores/pane-store';
import { useOptionalPlugins } from '../../stores/plugin-store';
import { useThemePreference, useUiDispatch } from '../../stores/ui-store';
import { pluginCaption } from '../../plugins/registry';
import { FooterIcon } from '../layout/footer-icons';
import { ChevronRightIcon, CloseIcon } from '../shared/Icons';
import { applyAppSize } from './app-size';
import { appNeutralLabels, appNeutrals, appPreferencesKey, applyAppAppearance, defaultAppPreferences, readAppPreferences } from './app-preferences';
import type { AppPreferences } from './app-preferences';

export { defaultAppPreferences, readAppPreferences } from './app-preferences';
export type { AppPreferences } from './app-preferences';

const palettes = [
  { id: 'standard', name: 'Standard', caption: 'The 8-colour wheel.' },
  { id: 'colour-blind', name: 'Universal', caption: 'For every type of colour blindness. Eight distinct colours with matching tones and hollow symbols for created traces.' },
  { id: 'cb-protan', name: 'Protan', caption: 'Tuned for protanopia and protanomaly. Hollow symbols for created traces.' },
  { id: 'cb-deutan', name: 'Deutan', caption: 'Tuned for deuteranopia and deuteranomaly, the most common type. Hollow symbols for created traces.' },
  { id: 'cb-tritan', name: 'Tritan', caption: 'Tuned for tritanopia and tritanomaly. Hollow symbols for created traces.' },
] as const;

function SettingsRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ss-row">
      <span className="ss-label t-label">{label}</span>
      <div className="ss-control">{children}</div>
    </div>
  );
}

function SegmentRow<T extends string>({ label, value, options, onChange, caption, wrap }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  caption?: string;
  wrap?: boolean;
}) {
  return (
    <SettingsRow label={label}>
      <div className={wrap ? 'ss-seg ss-seg-wrap' : 'ss-seg'} role="group" aria-label={label}>
        {options.map(([id, name]) => (
          <button className="t-label" key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
            {name}
          </button>
        ))}
      </div>
      {caption && <p className="ss-caption t-caption">{caption}</p>}
    </SettingsRow>
  );
}

function PaletteCards({ value, onChange }: {
  value: AppPreferences['palette'];
  onChange: (palette: AppPreferences['palette']) => void;
}) {
  const { theme } = useTheme();
  const high = useAppHighContrast();
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = (index + direction + palettes.length) % palettes.length;
    const other = palettes[next];
    if (!other) return;
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
    onChange(other.id);
  };

  return (
    <div className="ss-palette" role="radiogroup" aria-label="Palette">
      {palettes.map(({ id, name, caption }, index) => (
        <button className="ss-card" key={id} type="button" role="radio"
          aria-checked={value === id} tabIndex={value === id ? 0 : -1}
          aria-labelledby={`ss-palette-${id}`} aria-describedby={`ss-palette-caption-${id}`}
          onClick={() => onChange(id)} onKeyDown={event => move(event, index)}>
          <span className="ss-radio-dot" aria-hidden="true" />
          <span className="t-card-title" id={`ss-palette-${id}`}>{name}</span>
          <span className="ss-caption t-caption" id={`ss-palette-caption-${id}`}>{caption}</span>
          <span className="ss-swatches" aria-hidden="true">
            {SOURCE_HUES.map((hue, index) => (
              <span className="ss-swatch" key={hue} style={{ background: high || isColourBlindPalette(id)
                ? displayTraceColor({ palette: 'source', hue, index, round: 0 }, theme, id, high)
                : `var(--tr${index})` }} />
            ))}
          </span>
        </button>
      ))}
    </div>
  );
}

/** App-wide display and export preferences, stored in this browser. */
const largerGrids = [['4', 'Off (4 × 4)'], ['6', '6 × 6'], ['8', '8 × 8']] as const;

export function SettingsSheet({ onClose, onShowShortcuts, onAbout, onPreferencesChange }: {
  onClose: () => void;
  onShowShortcuts?: () => void;
  onAbout?: () => void;
  onPreferencesChange?: (preferences: AppPreferences) => void;
}) {
  const sheet = useSheetFocus<HTMLElement>();
  const [prefs, setPrefs] = useState(readAppPreferences);
  const { preference, setPreference } = useThemePreference();
  const { maxGrid, setMaxGrid } = usePaneLimit();
  const pluginStore = useOptionalPlugins();
  const uiDispatch = useUiDispatch();

  const update = (next: AppPreferences) => {
    setPrefs(next);
    applyAppSize(next.size);
    applyAppAppearance(next);
    try {
      localStorage.setItem(appPreferencesKey, JSON.stringify(next));
    } catch { /* Storage may be unavailable. */ }
    if (next.palette !== prefs.palette) {
      uiDispatch({ type: 'SET', payload: { key: 'huePalette', value: next.palette } });
    }
    window.dispatchEvent(new Event('mergen-preferences'));
    onPreferencesChange?.(next);
  };

  const reset = () => {
    update(defaultAppPreferences);
    setPreference('system');
    setMaxGrid(4);
    pluginStore?.reset();
  };

  return (
    <aside ref={sheet} className="ss" role="dialog" aria-labelledby="ss-title" tabIndex={-1}>
      <header className="ss-head">
        <FooterIcon name="settings" />
        <div>
          <h2 className="t-title" id="ss-title">App settings</h2>
          <p className="t-caption">All panes · saved in this browser</p>
        </div>
        <button className="ss-close t-title" type="button" onClick={onClose} aria-label="Close settings"><CloseIcon size={14} /></button>
      </header>
      <div className="ss-body">
        <section className="ss-section">
          <h3 className="t-section">Appearance</h3>
          <SegmentRow label="Theme" value={preference} options={[['light', 'Light'], ['dark', 'Dark'], ['system', 'System']]} onChange={setPreference} />
          <SegmentRow label="Size" value={prefs.size} options={[['compact', 'Compact'], ['comfortable', 'Comfortable'], ['large', 'Large']]}
            onChange={size => update({ ...prefs, size })} caption="Compact 24 px controls, 26 px rows · Comfortable 28 / 30 · Large 32 / 34" />
          <SegmentRow label="Neutral tint" value={prefs.neutral} options={appNeutrals.map(neutral => [neutral, appNeutralLabels[neutral]])} wrap
            onChange={neutral => update({ ...prefs, neutral })} caption="Changes the greys of the whole app, not the trace or tool colours." />
          <SegmentRow label="Contrast" value={prefs.contrast} options={[['normal', 'Normal'], ['high', 'High']]}
            onChange={contrast => update({ ...prefs, contrast })} />
        </section>
        <section className="ss-section">
          <h3 className="t-section">Colours</h3>
          <SettingsRow label="Palette">
            <PaletteCards value={prefs.palette} onChange={palette => update({ ...prefs, palette })} />
          </SettingsRow>
          <SegmentRow label="Trace symbols" value={prefs.traceSymbols} options={[['off', 'Off'], ['repeat', 'Repeat'], ['always', 'Always']]}
            onChange={traceSymbols => update({ ...prefs, traceSymbols })} caption="Repeat shows symbols when colours repeat." />
        </section>
        {pluginStore && pluginStore.plugins.length > 0 && (
          <section className="ss-section">
            <h3 className="t-section">Plugins</h3>
            {pluginStore.plugins.map((plugin) => (
              <SegmentRow
                key={plugin.id}
                label={plugin.name}
                value={pluginStore.isEnabled(plugin.id) ? 'on' : 'off'}
                options={[['off', 'Off'], ['on', 'On']]}
                onChange={(value) => pluginStore.setEnabled(plugin.id, value === 'on')}
                caption={pluginCaption(plugin)}
              />
            ))}
          </section>
        )}
        <section className="ss-section">
          <h3 className="t-section">Experimental</h3>
          <SegmentRow label="Larger grids" value={String(maxGrid)} options={largerGrids}
            onChange={value => setMaxGrid(value === '8' ? 8 : value === '6' ? 6 : 4)}
            caption="Not tested for speed above 4 × 4." />
        </section>
        <div className="ss-divider" aria-hidden="true" />
        <button type="button" className="ss-link t-label" onClick={onShowShortcuts}>Keyboard shortcuts <ChevronRightIcon /></button>
        <button type="button" className="ss-link t-label" onClick={onAbout}>About <ChevronRightIcon /></button>
        <p className="ss-hint t-caption">Grid, markers, lines and Smith options are set per pane, with the sliders button in each pane header.</p>
      </div>
      <footer className="ss-foot">
        <button type="button" className="t-label" onClick={reset}>Reset all to defaults</button>
      </footer>
    </aside>
  );
}
