import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useAsk } from '../../stores/dialog-store';
import type { AskFactGroup } from '../../stores/dialog-store';
import type { PluginContextValue, PluginInstallCandidate } from '../../stores/plugin-store';
import { pluginContributionLabel } from '../../plugins/registry';
import { pickPluginFiles, readPluginFile } from '../../plugins/plugin-file';
import { onPluginReviewSerialChange, reviewedPluginSources } from '../../domain/plugin-signature';
import { hasPluginSettings } from '../../domain/plugin-settings';
import type { DeviceTransport, InstalledPluginRecord, PluginDefinition, PluginFileHandle, PluginManifest } from '../../types/plugin';
import { FooterIcon } from '../layout/footer-icons';
import { Btn } from '../shared/Btn';
import { MessageBar, TrustLine } from '../shared/Controls';
import { DialogBoundary } from '../shared/ErrorBoundary';
import { ActionMenu } from '../sidebar/PanelSection';
import type { SidebarAction } from '../sidebar/PanelSection';
import { PluginSettingsWindow } from './PluginSettingsWindow';

const PLUGIN_STORE_URL = 'https://github.com/AlpGoXd/mergen-plugins#plugins';


type FactRow = AskFactGroup['rows'][number];

type Connecting = { readonly contributes: { readonly devices?: readonly { readonly transport: DeviceTransport }[] } };

/** What a plugin can connect to: USB serial, and ports on this computer. */
function reach({ contributes: { devices = [] } }: Connecting) {
  return {
    serial: devices.some(({ transport }) => transport.kind === 'serial'),
    ports: [...new Set(devices.flatMap(({ transport }) => transport.kind === 'websocket' ? [transport.defaultPort] : []))],
  };
}

/** For unreviewed code, also what a connection could lead to. */
function connections(manifest: PluginManifest, reviewed: boolean): string[] {
  const { serial, ports } = reach(manifest);
  return serial || ports.length ? [
    ...(serial ? ['Uses a USB serial port that you choose', ...(reviewed ? [] : ['Can send any command to the device on that port'])] : []),
    ...ports.map(port => `Connects to a program on this computer, port ${port}`),
    ...(ports.length && !reviewed ? ['That program may have internet access'] : []),
  ] : ['No connections'];
}

/** Connections an update has that the installed version does not. */
function addedConnections(manifest: PluginManifest, replaces: PluginManifest | null): string[] {
  if (!replaces) return [];
  const before = reach(replaces);
  const after = reach(manifest);
  return [
    ...(after.serial && !before.serial ? ['USB serial'] : []),
    ...after.ports.filter(port => !before.ports.includes(port)).map(port => `port ${port}`),
  ];
}

/** The same, short enough for a plugin's row. */
function rowConnections(plugin: Connecting): string[] {
  const { serial, ports } = reach(plugin);
  return [
    ...(serial ? ['Uses USB serial'] : []),
    ...(ports.length ? [`Uses port ${ports.join(', ')}`] : []),
  ];
}

/** What the plugin can reach, from its manifest. */
function permissions(manifest: PluginManifest, reviewed: boolean): FactRow[] {
  const { devices = [], parsers = [], analyses = [], exporters = [], presets = [], modes = [] } = manifest.contributes;
  const connects = devices.some(({ transport }) => transport.kind !== 'none');
  const data = [
    ...(parsers.length ? ['Reads the files you open with it'] : []),
    ...(analyses.length ? ['Reads the traces you analyse with it'] : []),
    ...(exporters.length ? ['Reads the traces you export, and saves a file'] : []),
  ];
  return [
    { label: 'Connections', values: connections(manifest, reviewed), ...(connects && !reviewed ? { reviewed } : {}) },
    ...(data.length ? [{ label: 'Data', values: data }] : []),
    ...(presets.length || modes.length ? [{ label: 'Screen', values: ['Changes the layout when you choose it'] }] : []),
  ];
}

/** Plugin versions are always x.y.z. */
const isOlder = (manifest: PluginManifest, replaces: PluginManifest | null) =>
  !!replaces && manifest.version.localeCompare(replaces.version, 'en', { numeric: true }) < 0;

/** Anyone can type any name; only the signature vouches for it. */
const author = (manifest: PluginManifest, reviewed: boolean) => reviewed ? manifest.author : `${manifest.author} (not verified)`;

function about(manifest: PluginManifest, reviewed: boolean): FactRow[] {
  const { devices = [], parsers = [], analyses = [], exporters = [], presets = [], modes = [] } = manifest.contributes;
  const names = (label: string, items: readonly ({ readonly name: string } | { readonly title: string })[]): FactRow[] =>
    items.length ? [{ label, values: [items.map(item => ('name' in item ? item.name : item.title)).join(', ')] }] : [];
  return [
    { label: 'Version', values: [manifest.version] },
    { label: 'Author', values: [author(manifest, reviewed)] },
    ...names('Device', devices), ...names('File format', parsers), ...names('Analysis', analyses),
    ...names('Export', exporters), ...names('Preset', presets), ...names('Mode', modes),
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

  const applyFile = async (file: File, target?: InstalledPluginRecord, handle?: PluginFileHandle, dropped = false) => {
    const source = await readPluginFile(file);
    if (!picker.current) return;
    const candidate = target ? await store.prepareReload(target, source, handle) : await store.prepareInstall(source, handle);
    if (!picker.current) return;
    const { manifest, replaces, requiresConfirmation } = candidate;
    const installed = replaces && store.installed.find(({ id }) => id === replaces.id)?.source;
    const checked = await reviewedPluginSources(installed ? [installed, source] : [source]);
    if (!picker.current) return;
    const reviewed = checked.has(source);
    const losesReview = !reviewed && !!installed && checked.has(installed);
    const older = isOlder(manifest, replaces);
    const added = addedConnections(manifest, replaces);
    // Choosing a reviewed file is enough, unless it wants more than the installed version. Going back to an old version
    // may be a mistake, or bring back a fixed fault.
    const routine = !losesReview && reviewed && !older && !added.length;
    if (dropped || losesReview || (requiresConfirmation && !routine)) {
      const answer = await ask({
        title: target ? `Reload ${target.manifest.name}?` : replaces ? `Replace ${replaces.name}?` : `Install ${manifest.name}?`,
        message: replaces
          ? `${older ? `Version ${manifest.version} is older than the installed ${replaces.version}.` : `Replace version ${replaces.version} with ${manifest.name} version ${manifest.version}?`} ${added.length ? `It now also uses ${added.join(' and ')}. ` : ''}Any connected device from this plugin will disconnect. ${manifest.description}`
          : manifest.description,
        trust: reviewed
          ? { reviewed, text: 'Reviewed by Mergen Scope' }
          : { reviewed, text: `${losesReview
            ? 'The installed version is reviewed by Mergen Scope. This one is not.'
            : 'Not reviewed by Mergen Scope.'} Install it only if you trust where it came from.` },
        facts: routine ? [] : [
          { title: 'Plugin', rows: [
            ...(replaces && replaces.id !== manifest.id ? [{ label: 'Plugin ID', values: [`Changes from ${replaces.id} to ${manifest.id}`] }] : []),
            ...about(manifest, reviewed),
          ] },
          { title: 'Permissions', rows: permissions(manifest, reviewed) },
        ],
        confirmLabel: target ? 'Reload' : 'Install',
      });
      if (answer !== 'confirm' || !picker.current) return;
    }
    await store.install(candidate);
    setStatus({
      message: target
        ? `Reloaded ${manifest.name} version ${manifest.version}.`
        : `${replaces && replaces.version !== manifest.version ? `Updated ${manifest.name} to version ${manifest.version}` : `Installed ${manifest.name}`}.${!replaces && manifest.contributes.devices?.length ? ' Its device is in the Connect menu.' : ''}`,
      sequence: ++reloadSequence.current,
    });
  };

  // Several files (a whole folder of plugins, say): unchanged ones are left alone, chosen reviewed ones are installed,
  // and the rest are asked about once. Dropping or opening a file can mean "show me this", so dropped ones always ask.
  const applyFiles = async (files: readonly { file: File; handle?: PluginFileHandle }[], dropped = false) => {
    const [first] = files;
    if (!first) return;
    if (files.length === 1) {
      try {
        await applyFile(first.file, undefined, first.handle, dropped);
      } catch (failure) {
        if (!dropped || !(failure instanceof Error)) throw failure;
        throw new Error(`${first.file.name}: ${failure.message}`);
      }
      return;
    }
    const failures: string[] = [];
    const failed = (name: string, failure: unknown) =>
      failures.push(`${name}: ${failure instanceof Error && failure.message ? failure.message : 'Could not install the plugin.'}`);
    const found: { file: File; source: string; candidate: PluginInstallCandidate }[] = [];
    let current = 0;
    for (const { file, handle } of files) {
      try {
        const source = await readPluginFile(file);
        if (store.installed.some(record => record.source === source)) current++;
        else found.push({ file, source, candidate: await store.prepareInstall(source, handle) });
      } catch (failure) {
        failed(file.name, failure);
      }
    }
    const reviewed = await reviewedPluginSources([...store.installed, ...found].map(({ source }) => source));
    if (!picker.current) return;
    let added = 0;
    let updated = 0;
    const install = async (items: typeof found) => {
      for (const { file, candidate } of items) {
        try {
          await store.install(candidate);
          if (candidate.replaces) updated++;
          else added++;
        } catch (failure) {
          failed(file.name, failure);
        }
      }
    };
    const needsAsking = ({ source, candidate }: (typeof found)[number]) =>
      dropped || !reviewed.has(source) || isOlder(candidate.manifest, candidate.replaces)
      || addedConnections(candidate.manifest, candidate.replaces).length > 0;
    const asked = found.filter(needsAsking);
    await install(found.filter(item => !needsAsking(item)));
    if (!picker.current) return;
    if (asked.length) {
      const updates = asked.filter(({ candidate }) => candidate.replaces).length;
      const installs = asked.length - updates;
      const unreviewed = asked.filter(({ source }) => !reviewed.has(source)).length;
      const what = [installs ? `Install ${installs}` : '', updates ? `${installs ? 'update' : 'Update'} ${updates}` : '']
        .filter(Boolean).join(' and ');
      const answer = await ask({
        title: `${what} ${asked.length === 1 ? 'plugin' : 'plugins'}?`,
        message: updates ? 'Updating disconnects any connected device of that plugin.' : 'These plugins will be added to Mergen Scope.',
        trust: unreviewed
          ? { reviewed: false, text: `${unreviewed} not reviewed by Mergen Scope. Install only what you trust.` }
          : { reviewed: true, text: 'All reviewed by Mergen Scope' },
        facts: [{ title: 'Plugins', rows: asked.map(({ source, candidate: { manifest, replaces } }) => ({
          label: manifest.name,
          reviewed: reviewed.has(source),
          values: [
            `${replaces && replaces.version !== manifest.version ? `${replaces.version} → ${manifest.version}` : manifest.version} · ${author(manifest, reviewed.has(source))}`,
            ...(!reviewed.has(source) && store.installed.some(record => record.id === manifest.id && reviewed.has(record.source))
              ? ['Replaces a version reviewed by Mergen Scope'] : []),
            ...addedConnections(manifest, replaces).map(connection => `Now also uses ${connection}`),
            ...permissions(manifest, reviewed.has(source)).flatMap(({ values }) => values),
          ],
        })) }],
        confirmLabel: updates && installs ? 'Install and update' : `${updates ? 'Update' : 'Install'}${asked.length > 1 ? ' all' : ''}`,
      });
      if (!picker.current) return;
      if (answer === 'confirm') await install(asked);
    }
    const done = [added ? `Installed ${added}.` : '', updated ? `Updated ${updated}.` : '', current ? `${current} already up to date.` : '']
      .filter(Boolean).join(' ');
    if (done) setStatus({ message: done, sequence: ++reloadSequence.current });
    if (failures.length) throw new Error(failures.join(' '));
  };

  // Plugin files opened or dropped in the app.
  const offered = !inSettings && !loading && !busy && store.offeredFiles.length > 0;
  useEffect(() => {
    if (!offered) return;
    const files = store.takeOfferedFiles();
    void run(() => applyFiles(files.map(file => ({ file })), true), 'Could not install the plugin.');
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
      const picked = await pickPluginFiles(window, !target);
      if (picked === 'fallback') {
        reloadTarget.current = target;
        if (picker.current) picker.current.multiple = !target;
        picker.current?.click();
      } else if (picked && picker.current) {
        const files = await Promise.all(picked.map(async handle => ({ file: await handle.getFile(), handle })));
        if (target && files[0]) await applyFile(files[0].file, target, files[0].handle);
        else await applyFiles(files);
      }
    }, target ? 'Could not reload the plugin.' : 'Could not install the plugin.', target);
  };

  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    const [file] = files;
    input.value = ''; // Let the user retry the same file after an error or cancellation.
    const target = reloadTarget.current;
    reloadTarget.current = undefined;
    if (file) {
      void run(() => (target ? applyFile(file, target) : applyFiles(files.map(item => ({ file: item })))), target ? 'Could not reload the plugin.' : 'Could not install the plugin.', target);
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
    <Btn small title="Choose one or more plugin .js files; installed ones are updated" aria-disabled={busy || loading} onClick={() => selectFile()}>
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
          <span className="t-caption">or drop plugin .js files on the app</span>
        </div>
      )}
      {[...store.plugins].sort((a, b) => a.name.localeCompare(b.name, 'en')).map(plugin => {
        const record = installedById.get(plugin.id);
        const included = store.included.has(plugin.id);
        const on = store.isEnabled(plugin.id);
        const hasSettings = hasPluginSettings(plugin.settings);
        const reviewed = record && reviewedSources ? reviewedSources.has(record.source) : undefined;
        const facts = [
          pluginContributionLabel(plugin),
          // Anyone can type any name, so an unreviewed plugin's author is not shown as a fact.
          ...(included || reviewed ? [plugin.author] : []),
          ...(record || included ? [`v${plugin.version}`] : []),
          ...(included ? ['Included'] : []),
          ...rowConnections(plugin),
        ].filter(Boolean);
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
                <TrustLine reviewed={reviewed} className="t-caption" title={reviewed
                  ? "Mergen Scope checked this plugin's code and signed it."
                  : 'Mergen Scope has not reviewed this plugin. It still works; install only what you trust.'}>
                  {reviewed ? 'Reviewed by Mergen Scope' : 'Not reviewed by Mergen Scope'}
                </TrustLine>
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
