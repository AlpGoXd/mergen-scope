import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useAsk } from '../../stores/dialog-store';
import type { PluginContextValue } from '../../stores/plugin-store';
import { pluginContributionLabel } from '../../plugins/registry';
import { pickPluginFile, readPluginFile } from '../../plugins/plugin-file';
import { isReviewedPlugin, onPluginReviewSerialChange, reviewedPluginSources } from '../../domain/plugin-signature';
import { hasPluginSettings } from '../../domain/plugin-settings';
import type { InstalledPluginRecord, PluginDefinition, PluginFileHandle, PluginManifest } from '../../types/plugin';
import { FooterIcon } from '../layout/footer-icons';
import { Btn } from '../shared/Btn';
import { MessageBar } from '../shared/Controls';
import { DialogBoundary } from '../shared/ErrorBoundary';
import { WarningIcon } from '../shared/Icons';
import { ActionMenu } from '../sidebar/PanelSection';
import type { SidebarAction } from '../sidebar/PanelSection';
import { PluginSettingsWindow } from './PluginSettingsWindow';

const PLUGIN_STORE_URL = 'https://github.com/AlpGoXd/mergen-plugins#plugins';

function installDetails(manifest: PluginManifest, reviewed: boolean): string[] {
  const { devices = [], presets = [], modes = [] } = manifest.contributes;
  const ports = new Set(devices.flatMap(({ transport }) =>
    transport.kind === 'websocket' ? [transport.defaultPort] : []));
  const serial = devices.some(({ transport }) => transport.kind === 'serial');
  return [
    `Version ${manifest.version} · ${manifest.author}`,
    ...(devices.length ? [`${devices.length} ${devices.length === 1 ? 'device' : 'devices'}: ${devices.map(device => device.name).join(', ')}`] : []),
    ...(presets.length ? [`Presets · ${presets.map(preset => preset.name).join(', ')}`] : []),
    ...(modes.length ? [`Modes · ${modes.map(mode => mode.name).join(', ')}`] : []),
    ...(serial ? ['Uses a USB serial port that you choose'] : []),
    ...[...ports].map(port => `Connects to a program on this computer, port ${port}`),
    ...(serial || ports.size ? [] : ['No connections']),
    reviewed ? 'Reviewed by Mergen Scope' : 'Not reviewed by Mergen Scope',
  ];
}

/**
 * Installs, switches and removes plugins. Shown in App settings and in the top bar's Plugins window; only the window
 * takes the offered files, so a plugin file opened or dropped in the app is installed once.
 */
export function PluginsSection({ store, place }: { store: PluginContextValue; place: 'settings' | 'window' }) {
  const inSettings = place === 'settings';
  const ask = useAsk();
  const sectionRef = useRef<HTMLElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const reloadTarget = useRef<InstalledPluginRecord | undefined>(undefined);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<{ message: string; sequence: number }>();
  const [editingSettings, setEditingSettings] = useState<{ readonly pluginId: string; readonly returnFocusTo: HTMLElement | null } | null>(null);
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
    const reviewed = await isReviewedPlugin(source);
    if (!picker.current) return;
    if (requiresConfirmation) {
      const answer = await ask({
        title: target ? `Reload ${target.manifest.name}?` : replaces ? `Replace ${replaces.name}?` : `Install ${manifest.name}?`,
        message: replaces
          ? `Replace version ${replaces.version} with ${manifest.name} version ${manifest.version}? Any connected device from this plugin will disconnect. ${manifest.description}`
          : manifest.description,
        details: [
          ...(replaces && replaces.id !== manifest.id ? [`Plugin ID changes from ${replaces.id} to ${manifest.id}.`] : []),
          ...installDetails(manifest, reviewed),
        ],
        confirmLabel: target ? 'Reload' : 'Install',
      });
      if (answer !== 'confirm' || !picker.current) return;
    }
    await store.install(candidate);
    setStatus({
      message: target
        ? `Reloaded ${manifest.name} version ${manifest.version}.`
        : `Installed ${manifest.name}.${manifest.contributes.devices?.length ? ' Its device is in the Connect menu.' : ''}`,
      sequence: ++reloadSequence.current,
    });
  };

  // Plugin files opened or dropped in the app: ask about each one in turn.
  const offered = !inSettings && !loading && !busy && store.offeredFiles.length > 0;
  useEffect(() => {
    if (!offered) return;
    const files = store.takeOfferedFiles();
    void run(async () => {
      const failures: string[] = [];
      for (const file of files) {
        try {
          await applyFile(file);
        } catch (failure) {
          failures.push(`${file.name}: ${failure instanceof Error && failure.message ? failure.message : 'Could not install the plugin.'}`);
        }
      }
      if (failures.length) throw new Error(failures.join(' '));
    }, 'Could not install the plugin.');
  }, [offered]);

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

  const [reviewedSources, setReviewedSources] = useState<ReadonlySet<string>>(); // Unknown until the check has run.
  useEffect(() => {
    let check = 0;
    const refresh = () => {
      const pending = ++check;
      void reviewedPluginSources(store.installed.map(({ source }) => source))
        .then((sources) => { if (pending === check) setReviewedSources(sources); });
    };
    const unsubscribe = onPluginReviewSerialChange(refresh);
    refresh();
    return () => {
      check++;
      unsubscribe();
    };
  }, [store.installed]);

  const openSettings = (plugin: PluginDefinition, trigger?: HTMLElement | null) => {
    const label = `Actions for ${plugin.name}`;
    const target = trigger ?? Array.from(sectionRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((button) => button.getAttribute('aria-label') === label) ?? null;
    setEditingSettings({ pluginId: plugin.id, returnFocusTo: target });
  };

  const editingPlugin = editingSettings ? store.plugins.find((plugin) => plugin.id === editingSettings.pluginId) : undefined;
  const editingSchema = editingPlugin && hasPluginSettings(editingPlugin.settings) ? editingPlugin.settings : undefined;

  const installedById = new Map(store.installed.map(record => [record.id, record]));
  const installButton = (
    <Btn small title="Choose a plugin's .js file" aria-disabled={busy || loading} onClick={() => selectFile()}>
      Install from file…
    </Btn>
  );
  const storeLink = (
    <a className="ui-btn is-small" href={PLUGIN_STORE_URL} target="_blank" rel="noopener noreferrer" title="Opens the plugin store on GitHub">
      Get plugins ↗
    </a>
  );
  return (
    <section ref={sectionRef} className="ss-section ss-plugins" aria-label="Plugins">
      {inSettings ? <h3 className="t-section">Plugins</h3> : (
        <div className="ss-plugins__install">
          {installButton}
          {storeLink}
          <span className="t-caption">or drop a plugin's .js file on the app</span>
        </div>
      )}
      {[...store.plugins].sort((a, b) => a.name.localeCompare(b.name, 'en')).map(plugin => {
        const record = installedById.get(plugin.id);
        const included = store.included.has(plugin.id);
        const on = store.isEnabled(plugin.id);
        const hasSettings = hasPluginSettings(plugin.settings);
        const facts = [
          pluginContributionLabel(plugin),
          ...(record || included ? [plugin.author, `v${plugin.version}`] : []),
          ...(included ? ['Included'] : []),
        ].filter(Boolean);
        const reviewed = record && reviewedSources ? reviewedSources.has(record.source) : undefined;
        const actions: SidebarAction[] = [
          ...(hasSettings ? [{ label: 'Settings…', run: () => openSettings(plugin) }] : []),
          ...(record ? [
            { label: 'Reload', note: 'Read its file again', disabled: busy, reason: 'Wait for the current step to finish', separatorBefore: hasSettings, run: () => selectFile(record) },
            { label: 'Remove…', danger: true, disabled: busy, reason: 'Wait for the current step to finish', run: () => remove(record) },
          ] : []),
        ];
        const menuTitle = record
          ? (hasSettings ? 'Settings, reload or remove this plugin' : 'Reload or remove this plugin')
          : 'Plugin settings';
        return (
          <div className="pl-row" key={plugin.id} data-context-menu={actions.length > 0 ? true : undefined}>
            <span className="pl-row__head">
              <span className="pl-row__name t-label">{plugin.name}</span>
              {reviewed !== undefined && (
                reviewed ? (
                  <span className="pl-row__mark t-caption is-reviewed" title="Reviewed by Mergen Scope">✓ Reviewed</span>
                ) : (
                  <span className="pl-row__mark t-caption" title="Mergen Scope has not reviewed this plugin. It still works; install only what you trust.">
                    <WarningIcon size={14} className="pl-row__warn" />Not reviewed by Mergen Scope
                  </span>
                )
              )}
            </span>
            <div className="ss-seg" role="group" aria-label={plugin.name}>
              {([['Off', false], ['On', true]] as const).map(([name, value]) => (
                <button className="t-label" key={name} type="button" aria-pressed={on === value} onClick={() => store.setEnabled(plugin.id, value)}>
                  {name}
                </button>
              ))}
            </div>
            <span className="pl-row__settings">
              {hasSettings && (
                <Btn
                  className="pl-row__settings-btn"
                  aria-label={`Settings for ${plugin.name}`}
                  title="Plugin settings"
                  onClick={(event) => openSettings(plugin, event.currentTarget)}
                >
                  <FooterIcon name="settings" />
                </Btn>
              )}
            </span>
            <span className="pl-row__more">
              {actions.length > 0 && <ActionMenu label={`Actions for ${plugin.name}`} title={menuTitle} actions={actions} />}
            </span>
            <p className="pl-row__text pl-row__about t-caption" title={plugin.description}>{plugin.description}</p>
            <p className="pl-row__text pl-row__facts t-caption">{facts.join(' · ')}</p>
          </div>
        );
      })}
      {store.plugins.length === 0 && !loading && (
        inSettings
          ? <p className="ss-caption t-caption">None installed. A plugin can add devices, file formats, analyses and export formats.</p>
          : <div className="ss-plugins__none"><span className="t-section">No plugins installed</span><span className="t-caption">A plugin can add devices, file formats, analyses and export formats.</span></div>
      )}
      <input ref={picker} type="file" accept=".js" aria-label="Plugin file" hidden onChange={chooseFile} />
      {inSettings && <div className="ss-plugins__install">{installButton}{storeLink}</div>}
      {loading && <p className="ss-caption t-caption" role="status">Loading installed plugins…</p>}
      {store.persistence === 'session' && (
        <MessageBar status="info">Plugin storage is unavailable. Installations last until this page closes.</MessageBar>
      )}
      {error && <MessageBar status="danger">{error}</MessageBar>}
      <div className={status ? 'ss-caption t-caption' : undefined} role="status">
        {status && <span key={status.sequence}>{status.message}</span>}
      </div>
      {editingPlugin && editingSchema && (
        <DialogBoundary what="Plugin settings" onClose={() => setEditingSettings(null)}>
          <PluginSettingsWindow
            key={editingPlugin.id}
            pluginName={editingPlugin.name}
            schema={editingSchema}
            initialValues={store.getPluginSettings(editingPlugin)}
            returnFocusTo={editingSettings?.returnFocusTo ?? null}
            onSave={(values) => {
              store.setPluginSettings(editingPlugin.id, editingSchema, values);
              setEditingSettings(null);
            }}
            onClose={() => setEditingSettings(null)}
          />
        </DialogBoundary>
      )}
    </section>
  );
}
