import { useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react';
import './settings-sheet.css';
import { displayTraceColor, isColourBlindPalette } from '../../domain/trace-colors';
import { SOURCE_HUES } from '../../domain/trace-palette';
import { useAppHighContrast } from '../../hooks/use-app-high-contrast';
import { useTheme } from '../../hooks/use-theme';
import { useSheetFocus } from '../../hooks/use-sheet-focus';
import { useAsk } from '../../stores/dialog-store';
import { usePaneLimit } from '../../stores/pane-store';
import { useOptionalPlugins } from '../../stores/plugin-store';
import type { PluginContextValue } from '../../stores/plugin-store';
import { useThemePreference, useUiDispatch } from '../../stores/ui-store';
import { pluginCaption } from '../../plugins/registry';
import { pickPluginFile, readPluginFile } from '../../plugins/plugin-file';
import type { InstalledPluginRecord, PluginFileHandle, PluginManifest } from '../../types/plugin';
import { FooterIcon } from '../layout/footer-icons';
import { Btn } from '../shared/Btn';
import { MessageBar } from '../shared/Controls';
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

function SegmentRow<T extends string>({ label, value, options, onChange, caption, wrap, action }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  caption?: string;
  wrap?: boolean;
  action?: ReactNode;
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
      {action}
    </SettingsRow>
  );
}

function installDetails(manifest: PluginManifest): string[] {
  const { devices = [] } = manifest.contributes;
  const ports = new Set(devices.flatMap(({ transport }) =>
    transport.kind === 'websocket' ? [transport.defaultPort] : []));
  const serial = devices.some(({ transport }) => transport.kind === 'serial');
  return [
    `Version ${manifest.version} · ${manifest.author}`,
    ...(devices.length ? [`${devices.length} ${devices.length === 1 ? 'device' : 'devices'}: ${devices.map(device => device.name).join(', ')}`] : []),
    ...(serial ? ['Uses a USB serial port that you choose'] : []),
    ...[...ports].map(port => `Connects to a program on this computer, port ${port}`),
    ...(serial || ports.size ? [] : ['No connections']),
    'Not reviewed by Mergen Scope',
  ];
}

function PluginsSection({ store }: { store: PluginContextValue }) {
  const ask = useAsk();
  const picker = useRef<HTMLInputElement>(null);
  const reloadTarget = useRef<InstalledPluginRecord | undefined>(undefined);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<{ message: string; sequence: number }>();
  const reloadSequence = useRef(0);
  const loading = store.persistence === 'loading';

  const run = async (operation: () => Promise<void>, fallback: string, reloading?: InstalledPluginRecord) => {
    if (running.current || loading) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      await operation();
    } catch (failure) {
      const message = failure instanceof Error && failure.message ? failure.message : fallback;
      // Say which plugin failed and that the installed copy is unchanged.
      setError(reloading ? `${reloading.manifest.name} was not reloaded; the installed version stays. ${message}` : message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const applyFile = async (file: File, target?: InstalledPluginRecord, handle?: PluginFileHandle) => {
    const source = await readPluginFile(file);
    if (!picker.current) return;
    const candidate = target ? await store.prepareReload(target, source, handle) : await store.prepareInstall(source, handle);
    if (!picker.current) return;
    const { manifest, replaces, requiresConfirmation } = candidate;
    if (requiresConfirmation) {
      const answer = await ask({
        title: target ? `Reload ${target.manifest.name}?` : replaces ? `Replace ${replaces.name}?` : `Install ${manifest.name}?`,
        message: replaces
          ? `Replace version ${replaces.version} with ${manifest.name} version ${manifest.version}? Any connected device from this plugin will disconnect. ${manifest.description}`
          : manifest.description,
        details: [
          ...(replaces && replaces.id !== manifest.id ? [`Plugin ID changes from ${replaces.id} to ${manifest.id}.`] : []),
          ...installDetails(manifest),
        ],
        confirmLabel: target ? 'Reload' : 'Install',
      });
      if (answer !== 'confirm' || !picker.current) return;
    }
    await store.install(candidate);
    if (target) setStatus({ message: `Reloaded ${manifest.name} version ${manifest.version}.`, sequence: ++reloadSequence.current });
  };

  const selectFile = (target?: InstalledPluginRecord) => {
    void run(async () => {
      if (target) {
        const remembered = await store.readReloadFile(target);
        if (remembered) {
          await applyFile(remembered.file, target, remembered.handle);
          return;
        }
      }
      if (!picker.current) return;
      const picked = await pickPluginFile(window);
      if (picked === 'fallback') {
        reloadTarget.current = target;
        picker.current?.click();
      } else if (picked && picker.current) {
        await applyFile(await picked.getFile(), target, picked);
      }
    }, target ? 'Could not reload the plugin.' : 'Could not install the plugin.', target);
  };

  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = ''; // Let the user retry the same file after an error or cancellation.
    const target = reloadTarget.current;
    reloadTarget.current = undefined;
    if (file) {
      void run(() => applyFile(file, target), target ? 'Could not reload the plugin.' : 'Could not install the plugin.', target);
    }
  };

  const remove = (record: InstalledPluginRecord) => {
    void run(async () => {
      const answer = await ask({
        title: `Remove ${record.manifest.name}?`,
        message: 'This removes the installed plugin and disconnects its device if connected. Any live file from the device stays in the workspace.',
        confirmLabel: 'Remove',
        danger: true,
      });
      if (answer === 'confirm' && picker.current) await store.remove(record);
    }, 'Could not remove the plugin.');
  };

  const installedById = new Map(store.installed.map(record => [record.id, record]));
  return (
    <section className="ss-section ss-plugins" aria-labelledby="ss-plugins-heading">
      <h3 className="t-section" id="ss-plugins-heading">Plugins</h3>
      {store.plugins.map(plugin => {
        const record = installedById.get(plugin.id);
        const included = store.included.has(plugin.id);
        return (
          <SegmentRow
            key={plugin.id}
            label={plugin.name}
            value={store.isEnabled(plugin.id) ? 'on' : 'off'}
            options={[['off', 'Off'], ['on', 'On']]}
            onChange={value => store.setEnabled(plugin.id, value === 'on')}
            caption={record || included
              ? `${pluginCaption(plugin)} · ${plugin.author} · v${plugin.version}${included ? ' · Included' : ''}`
              : pluginCaption(plugin)}
            action={record && (
              <div className="ss-plugin-actions">
                <Btn small aria-label={`Reload ${plugin.name}`} title="Read the plugin's file again" aria-disabled={busy} onClick={() => selectFile(record)}>
                  Reload
                </Btn>
                <Btn small aria-label={`Remove ${plugin.name}`} title="Uninstall this plugin" aria-disabled={busy} onClick={() => remove(record)}>
                  Remove
                </Btn>
              </div>
            )}
          />
        );
      })}
      {store.plugins.length === 0 && !loading && (
        <p className="ss-caption t-caption">None installed. A plugin can add devices, file formats, analyses and export formats.</p>
      )}
      <input ref={picker} type="file" accept=".js" aria-label="Plugin file" hidden onChange={chooseFile} />
      <Btn small title="Choose a plugin's .js file" aria-disabled={busy || loading} onClick={() => selectFile()}>
        Install from file…
      </Btn>
      {loading && <p className="ss-caption t-caption" role="status">Loading installed plugins…</p>}
      {store.persistence === 'session' && (
        <MessageBar status="info">Plugin storage is unavailable. Installations last until this page closes.</MessageBar>
      )}
      {error && <MessageBar status="danger">{error}</MessageBar>}
      <div className={status ? 'ss-caption t-caption' : undefined} role="status">
        {status && <span key={status.sequence}>{status.message}</span>}
      </div>
    </section>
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
        {pluginStore && <PluginsSection store={pluginStore} />}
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
