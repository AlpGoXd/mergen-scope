import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginDisconnectReason } from '../domain/plugin-parser';
import { validateFormValues } from '../domain/plugin-form';
import { isPlainRecord } from '../domain/plugin-manifest';
import {
  PLUGIN_VALUES_STORAGE_KEY,
  linkedSettingKeys,
  localContributionId,
  parseStoredPluginValues,
  pickRememberedValues,
  readStoredPluginValues,
  renameStoredPlugin,
  restoreFormValues,
  withStoredContributionValues,
  withStoredDeviceBaudRate,
  withStoredPluginSettings,
  withoutStoredPlugin,
  writeStoredPluginValues,
} from '../domain/plugin-settings';
import type { StoredPluginValues } from '../domain/plugin-settings';
import type { FormSchema, FormValues, InstalledPluginRecord, PluginDefinition, PluginFileHandle, PluginManifest, PluginSource } from '../types/plugin';
import { MAX_INSTALLED_PLUGINS, openPluginStorage } from '../plugins/plugin-storage';
import type { PluginStorage } from '../plugins/plugin-storage';
import { BUILTIN_PLUGIN_IDS, BUILTIN_PLUGINS, DEFAULT_ENABLED_PLUGIN_IDS, enabledPlugins, externalPluginDefinition, pluginChoiceKey, pluginIsEnabled } from '../plugins/registry';
import { stopPluginRunners } from '../plugins/plugin-runner';
import { readPluginManifest } from '../plugins/sandbox';
import { MAX_BUNDLED_SOURCE_BYTES, MAX_INSTALLED_SOURCE_BYTES } from '../plugins/plugin-source';
import { readRememberedPluginFile } from '../plugins/plugin-file';
import type { BundledMode } from '../plugins/bundled-plugins';

export const PLUGIN_STORAGE_KEY = 'mergen-plugins';

export interface PluginInstallCandidate {
  readonly manifest: PluginManifest;
  readonly replaces: PluginManifest | null;
  readonly requiresConfirmation: boolean;
}

export interface PluginContextValue {
  readonly plugins: readonly PluginDefinition[];
  readonly enabled: readonly PluginDefinition[];
  readonly installed: readonly InstalledPluginRecord[];
  readonly included: ReadonlySet<string>;
  readonly modeOnly: boolean;
  readonly persistence: 'loading' | 'persistent' | 'session';
  isEnabled(id: string): boolean;
  setEnabled(id: string, on: boolean): void;
  reset(): void;
  prepareInstall(source: string, fileHandle?: PluginFileHandle): Promise<PluginInstallCandidate>;
  prepareReload(record: InstalledPluginRecord, source: string, fileHandle?: PluginFileHandle): Promise<PluginInstallCandidate>;
  readReloadFile(record: InstalledPluginRecord): Promise<{ file: File; handle: PluginFileHandle } | undefined>;
  install(candidate: PluginInstallCandidate): Promise<InstalledPluginRecord>;
  remove(record: InstalledPluginRecord): Promise<void>;
  /** Plugin files opened or dropped in the app; the top bar's Plugins window takes them and asks before installing. */
  readonly offeredFiles: readonly File[];
  offerFiles(files: readonly File[]): void;
  takeOfferedFiles(): readonly File[];
  /** Read eligibility immediately, even before React publishes a lifecycle change. */
  connectablePlugins(): readonly PluginDefinition[];
  isDeviceConnectionBlocked(deviceId: string): boolean;
  onPluginDisconnect(listener: (id: string, reason?: PluginDisconnectReason) => Promise<void>): () => void;
  /** Resolved settings for a plugin (saved values overlaid on defaults, invalid entries dropped). */
  getPluginSettings(plugin: Pick<PluginDefinition, 'id' | 'settings'>): FormValues;
  /** Save validated settings for a plugin ID. */
  setPluginSettings(pluginId: string, schema: FormSchema, values: FormValues): void;
  /** Remembered panel values for a device (per plugin ID + device ID). */
  getDeviceValues(pluginId: string, deviceId: string): FormValues;
  /** Remember valid, non-linked panel values for a device. */
  setDeviceValues(pluginId: string, deviceId: string, panel: FormSchema, settingsSchema: FormSchema | undefined, values: FormValues): void;
  /** Remembered serial baud rate for a device (per plugin ID + device ID), if any. */
  getDeviceBaudRate(pluginId: string, deviceId: string): number | undefined;
  /** Remember a serial baud rate for a device (per plugin ID + device ID). */
  setDeviceBaudRate(pluginId: string, deviceId: string, baudRate: number): void;
  /** Remembered option values for an exporter (per plugin ID + exporter ID). */
  getExporterValues(pluginId: string, exporterId: string): FormValues;
  /** Remember valid, non-linked option values for an exporter. */
  setExporterValues(pluginId: string, exporterId: string, optionsSchema: FormSchema, settingsSchema: FormSchema | undefined, values: FormValues): void;
}

type PluginChoices = Readonly<Record<string, boolean>>;

interface Installation {
  readonly record: InstalledPluginRecord;
  readonly definition: PluginDefinition;
}

interface PluginLifetime {
  readonly controller: AbortController;
  readonly ready: Promise<PluginStorage | null>;
  readonly blocked: Map<string, number>;
  pending: Promise<void>;
}

const PluginContext = createContext<PluginContextValue | null>(null);

export function readPluginChoices(): PluginChoices {
  try {
    const raw = localStorage.getItem(PLUGIN_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return {};
    const clean: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key === '__proto__') continue;
      if (typeof value === 'boolean') {
        clean[key] = value;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writePluginChoices(choices: PluginChoices): void {
  try {
    if (Object.keys(choices).length === 0) {
      localStorage.removeItem(PLUGIN_STORAGE_KEY);
    } else {
      localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify(choices));
    }
  } catch {
    /* Storage may be unavailable; in-memory state still works for this session. */
  }
}

const NO_INCLUDED_PLUGINS: readonly PluginSource[] = [];
const STALE_INSTALLATION = 'This installation changed. Check the installed version and try again.';

function sameDeviceAccess(previous: PluginManifest, next: PluginManifest): boolean {
  const devices = previous.contributes.devices ?? [];
  const nextDevices = next.contributes.devices ?? [];
  return previous.id === next.id && devices.length === nextDevices.length
    && nextDevices.every(({ id, transport }) => {
      const before = devices.find((device) => device.id === id)?.transport;
      if (before?.kind === 'websocket' && transport.kind === 'websocket') return before.defaultPort === transport.defaultPort;
      return before !== undefined && JSON.stringify(before) === JSON.stringify(transport);
    });
}

export function PluginProvider({
  children,
  plugins: builtins = BUILTIN_PLUGINS,
  bundled = NO_INCLUDED_PLUGINS,
  bundledMode,
}: {
  children: React.ReactNode;
  plugins?: readonly PluginDefinition[];
  bundled?: readonly PluginSource[];
  bundledMode?: BundledMode;
}) {
  const modeOnly = bundledMode?.fullWorkspace === false;
  const [choices, setChoices] = useState<PluginChoices>(() => {
    const saved = readPluginChoices();
    return bundledMode ? { ...saved, [`included:${bundledMode.pluginId}`]: true } : saved;
  });
  const choicesRef = useRef(choices);
  const storedValuesRef = useRef<StoredPluginValues | null>(null);
  const getStoredValues = useCallback((): StoredPluginValues => {
    storedValuesRef.current ??= readStoredPluginValues();
    return storedValuesRef.current;
  }, []);
  const [entries, setEntries] = useState<readonly Installation[]>([]);
  const entriesRef = useRef(entries);
  const includedPlugins = useMemo(() => bundled.map((plugin) =>
    externalPluginDefinition(plugin, MAX_BUNDLED_SOURCE_BYTES)), [bundled]);
  const included = useMemo(() => new Set(includedPlugins.map(({ id }) => id)), [includedPlugins]);
  const fixedPlugins = useMemo(() => [...builtins, ...includedPlugins], [builtins, includedPlugins]);
  const catalog = useRef({ builtins, fixedPlugins, included });
  catalog.current = { builtins, fixedPlugins, included };
  const lifetimeRef = useRef<PluginLifetime | null>(null);
  const [persistence, setPersistence] = useState<PluginContextValue['persistence']>('loading');
  const listeners = useRef(new Set<(id: string, reason?: PluginDisconnectReason) => Promise<void>>());
  const choiceRevisions = useRef(new Map<string, number>());
  const resetRevision = useRef(0);
  const unavailableFiles = useRef(new WeakSet<InstalledPluginRecord>());
  const candidates = useRef(new WeakMap<PluginInstallCandidate, {
    lifetime: PluginLifetime;
    source: string;
    manifest: PluginManifest;
    previous?: InstalledPluginRecord;
    reload: boolean;
    fileHandle?: PluginFileHandle;
  }>());

  const [offeredFiles, setOfferedFiles] = useState<readonly File[]>([]);
  const offeredRef = useRef(offeredFiles);
  const offerFiles = useCallback((files: readonly File[]) => {
    if (modeOnly) return;
    offeredRef.current = [...offeredRef.current, ...files];
    setOfferedFiles(offeredRef.current);
  }, [modeOnly]);
  const takeOfferedFiles = useCallback(() => {
    const files = offeredRef.current;
    offeredRef.current = [];
    setOfferedFiles(offeredRef.current);
    return files;
  }, []);

  const publishEntries = useCallback((next: readonly Installation[]) => {
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const getLifetime = useCallback((): PluginLifetime => {
    if (lifetimeRef.current) return lifetimeRef.current;
    const controller = new AbortController();
    const excluded = new Set([...BUILTIN_PLUGIN_IDS, ...catalog.current.builtins.map((plugin) => plugin.id)]);
    const ready = openPluginStorage(excluded, controller.signal).then((storage) => {
      if (controller.signal.aborted) {
        storage?.close();
        return null;
      }
      const records = storage?.records ?? [];
      if (records.length || entriesRef.current.length) {
        publishEntries(records.map((record) => ({
          record, definition: externalPluginDefinition(record, MAX_INSTALLED_SOURCE_BYTES),
        })));
      }
      setPersistence(storage ? 'persistent' : 'session');
      return storage;
    });
    const lifetime: PluginLifetime = { controller, ready, blocked: new Map(), pending: Promise.resolve() };
    lifetimeRef.current = lifetime;
    return lifetime;
  }, [publishEntries]);

  useEffect(() => {
    const lifetime = getLifetime();
    return () => {
      lifetimeRef.current = null;
      lifetime.controller.abort();
      void lifetime.ready.then((storage) => storage?.close());
    };
  }, [getLifetime]);

  const visibleEntries = useMemo(() => entries.filter(({ record }) => !included.has(record.id)), [entries, included]);
  const plugins = useMemo(() => [...fixedPlugins, ...visibleEntries.map(({ definition }) => definition)],
    [fixedPlugins, visibleEntries]);
  const installed = useMemo(() => visibleEntries.map(({ record }) => record), [visibleEntries]);

  const enabled = useMemo(() => enabledPlugins(plugins, choices, included), [plugins, choices, included]);

  const enabledNow = useCallback(() => {
    const { fixedPlugins, included } = catalog.current;
    const external = entriesRef.current.filter(({ record }) => !included.has(record.id)).map(({ definition }) => definition);
    return enabledPlugins([...fixedPlugins, ...external], choicesRef.current, included);
  }, []);

  const connectablePlugins = useCallback(() => enabledNow()
    .filter(({ id }) => !lifetimeRef.current?.blocked.has(id)), [enabledNow]);

  const isDeviceConnectionBlocked = useCallback((deviceId: string): boolean => {
    // External device IDs are qualified with the plugin ID.
    const separator = deviceId.indexOf('/');
    return separator !== -1 && !!lifetimeRef.current?.blocked.has(deviceId.slice(0, separator));
  }, []);

  const onPluginDisconnect = useCallback((listener: (id: string, reason?: PluginDisconnectReason) => Promise<void>) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);

  const disconnectPlugin = useCallback(async (id: string, reason?: PluginDisconnectReason) => {
    // Invoke listeners synchronously before stopping runners so listeners can record why.
    const pending = [...listeners.current].map(async (listener) => listener(id, reason));
    stopPluginRunners(id);
    const results = await Promise.allSettled(pending);
    for (const result of results) {
      if (result.status === 'rejected') console.error(`Could not finish disconnecting plugin "${id}".`, result.reason);
    }
  }, []);

  const publishChoices = useCallback((changes: readonly (readonly [string, boolean | undefined])[]) => {
    const next = { ...choicesRef.current };
    const stored = { ...readPluginChoices() };
    for (const [key, value] of changes) {
      if (value === undefined) {
        delete next[key];
        delete stored[key];
      } else {
        next[key] = value;
        stored[key] = value;
      }
    }
    choicesRef.current = next;
    writePluginChoices(stored);
    setChoices(next);
  }, []);

  const mutateStoredValues = useCallback((transform: (current: StoredPluginValues) => StoredPluginValues) => {
    const next = transform(getStoredValues());
    storedValuesRef.current = next;
    let disk: StoredPluginValues | undefined;
    try {
      disk = parseStoredPluginValues(localStorage.getItem(PLUGIN_VALUES_STORAGE_KEY));
    } catch {
      disk = undefined;
    }
    writeStoredPluginValues(disk ? transform(disk) : next);
  }, [getStoredValues]);

  const getPluginSettings = useCallback((plugin: Pick<PluginDefinition, 'id' | 'settings'>): FormValues => {
    if (!plugin.settings) return {};
    const current = getStoredValues();
    const saved = Object.hasOwn(current, plugin.id) ? current[plugin.id]?.settings : undefined;
    return restoreFormValues(plugin.settings, saved);
  }, [getStoredValues]);

  const setPluginSettings = useCallback((pluginId: string, schema: FormSchema, values: FormValues): void => {
    const checked = validateFormValues(schema, values);
    if (!checked.ok) return;
    mutateStoredValues((current) => withStoredPluginSettings(current, pluginId, checked.values));
  }, [mutateStoredValues]);

  const getDeviceValues = useCallback((pluginId: string, deviceId: string): FormValues => {
    const localId = localContributionId(pluginId, deviceId);
    const current = getStoredValues();
    const devices = Object.hasOwn(current, pluginId) ? current[pluginId]?.devices : undefined;
    return devices && Object.hasOwn(devices, localId) ? (devices[localId] ?? {}) : {};
  }, [getStoredValues]);

  const setDeviceValues = useCallback((
    pluginId: string,
    deviceId: string,
    panel: FormSchema,
    settingsSchema: FormSchema | undefined,
    values: FormValues,
  ): void => {
    const localId = localContributionId(pluginId, deviceId);
    const picked = pickRememberedValues(panel, settingsSchema, values);
    const linked = linkedSettingKeys(panel, settingsSchema);
    mutateStoredValues((current) => withStoredContributionValues(current, pluginId, 'devices', localId, picked, linked));
  }, [mutateStoredValues]);

  const getDeviceBaudRate = useCallback((pluginId: string, deviceId: string): number | undefined => {
    const localId = localContributionId(pluginId, deviceId);
    const current = getStoredValues();
    const rates = Object.hasOwn(current, pluginId) ? current[pluginId]?.deviceBaudRates : undefined;
    return rates && Object.hasOwn(rates, localId) ? rates[localId] : undefined;
  }, [getStoredValues]);

  const setDeviceBaudRate = useCallback((pluginId: string, deviceId: string, baudRate: number): void => {
    const localId = localContributionId(pluginId, deviceId);
    mutateStoredValues((current) => withStoredDeviceBaudRate(current, pluginId, localId, baudRate));
  }, [mutateStoredValues]);

  const getExporterValues = useCallback((pluginId: string, exporterId: string): FormValues => {
    const localId = localContributionId(pluginId, exporterId);
    const current = getStoredValues();
    const exporters = Object.hasOwn(current, pluginId) ? current[pluginId]?.exporters : undefined;
    return exporters && Object.hasOwn(exporters, localId) ? (exporters[localId] ?? {}) : {};
  }, [getStoredValues]);

  const setExporterValues = useCallback((
    pluginId: string,
    exporterId: string,
    optionsSchema: FormSchema,
    settingsSchema: FormSchema | undefined,
    values: FormValues,
  ): void => {
    const localId = localContributionId(pluginId, exporterId);
    const picked = pickRememberedValues(optionsSchema, settingsSchema, values);
    const linked = linkedSettingKeys(optionsSchema, settingsSchema);
    mutateStoredValues((current) => withStoredContributionValues(current, pluginId, 'exporters', localId, picked, linked));
  }, [mutateStoredValues]);

  const isEnabled = useCallback((id: string) => pluginIsEnabled(id, choices, included), [choices, included]);

  const setEnabled = useCallback((id: string, on: boolean): void => {
    if (modeOnly || id === '__proto__') return;
    choiceRevisions.current.set(id, (choiceRevisions.current.get(id) ?? 0) + 1);
    const key = pluginChoiceKey(id, catalog.current.included);
    if (choicesRef.current[key] !== on) publishChoices([[key, on]]);
    if (!on) void disconnectPlugin(id, 'disabled');
  }, [disconnectPlugin, modeOnly, publishChoices]);

  const reset = useCallback((): void => {
    if (modeOnly) return;
    resetRevision.current += 1;
    const { included } = catalog.current;
    const turningOff = enabledNow().filter(({ id }) => !included.has(id) && !DEFAULT_ENABLED_PLUGIN_IDS.includes(id));
    const installedKeys = Object.keys({ ...readPluginChoices(), ...choicesRef.current })
      .filter((key) => !key.startsWith('included:') && !included.has(key));
    const includedKeys = [...included].map((id) => pluginChoiceKey(id, included));
    publishChoices([...installedKeys, ...includedKeys].map((key) => [key, undefined]));
    for (const { id } of turningOff) void disconnectPlugin(id, 'disabled');
  }, [disconnectPlugin, enabledNow, modeOnly, publishChoices]);

  const prepare = useCallback(async (source: string, fileHandle?: PluginFileHandle, reloading?: InstalledPluginRecord):
    Promise<PluginInstallCandidate> => {
    const lifetime = getLifetime();
    const checked = await readPluginManifest(source, MAX_INSTALLED_SOURCE_BYTES);
    await lifetime.ready;
    lifetime.controller.signal.throwIfAborted();
    if (!checked.ok) throw new Error(checked.reason);
    const { manifest } = checked;
    const { included, builtins } = catalog.current;
    if (included.has(manifest.id)) {
      throw new Error('This plugin is included in this copy of Mergen Scope.');
    }
    if (BUILTIN_PLUGIN_IDS.includes(manifest.id) || builtins.some(({ id }) => id === manifest.id)) {
      throw new Error('This plugin ID belongs to a built-in plugin.');
    }
    const target = entriesRef.current.find(({ record }) => record.id === manifest.id)?.record;
    if (reloading) {
      if (included.has(reloading.id) || !entriesRef.current.some(({ record }) => record === reloading)) {
        throw new Error(STALE_INSTALLATION);
      }
      if (target && target !== reloading) throw new Error('The new plugin ID is already installed.');
    }
    const previous = reloading ?? target;
    const candidate = {
      manifest, replaces: previous?.manifest ?? null,
      requiresConfirmation: !reloading || !sameDeviceAccess(reloading.manifest, manifest),
    };
    candidates.current.set(candidate, { lifetime, source, manifest, previous, reload: !!reloading, fileHandle });
    return candidate;
  }, [getLifetime]);

  const prepareInstall = useCallback((source: string, fileHandle?: PluginFileHandle) =>
    prepare(source, fileHandle), [prepare]);
  const prepareReload = useCallback((record: InstalledPluginRecord, source: string, fileHandle?: PluginFileHandle) =>
    prepare(source, fileHandle, record), [prepare]);

  const readReloadFile = useCallback(async (record: InstalledPluginRecord) => {
    const handle = record.fileHandle;
    if (!handle || unavailableFiles.current.has(record)) return undefined;
    try {
      return { file: await readRememberedPluginFile(handle), handle };
    } catch (error) {
      unavailableFiles.current.add(record);
      throw error;
    }
  }, []);

  const mutate = useCallback(<T,>(
    ids: readonly string[],
    operation: (lifetime: PluginLifetime, storage: PluginStorage | null) => Promise<T>,
  ): Promise<T> => {
    const lifetime = getLifetime();
    const { blocked } = lifetime;
    for (const id of ids) blocked.set(id, (blocked.get(id) ?? 0) + 1);
    const result = lifetime.pending.then(async () => {
      try {
        const storage = await lifetime.ready;
        lifetime.controller.signal.throwIfAborted();
        return await operation(lifetime, storage);
      } finally {
        for (const id of ids) {
          const count = blocked.get(id) ?? 0;
          if (count > 1) blocked.set(id, count - 1);
          else blocked.delete(id);
        }
      }
    });
    lifetime.pending = result.then(() => undefined, () => undefined);
    return result;
  }, [getLifetime]);

  const install = useCallback(async (candidate: PluginInstallCandidate): Promise<InstalledPluginRecord> => {
    const prepared = candidates.current.get(candidate);
    if (!prepared) throw new Error('Read the plugin file before installing it.');
    const { source, manifest, previous, reload, fileHandle } = prepared;
    const { id } = manifest;
    const oldId = previous?.id ?? id;
    const choiceRevision = choiceRevisions.current.get(id);
    const resetAt = resetRevision.current;
    return mutate(oldId === id ? [id] : [oldId, id], async (lifetime, storage) => {
      if (lifetime !== prepared.lifetime
        || entriesRef.current.find(({ record }) => record.id === oldId)?.record !== previous
        || (oldId !== id && entriesRef.current.some(({ record }) => record.id === id))) {
        throw new Error(STALE_INSTALLATION);
      }
      if (!previous && entriesRef.current.length >= MAX_INSTALLED_PLUGINS) {
        throw new Error('At most 20 plugins can be installed.');
      }
      const savedSource = {
        id, source, manifest, installedAt: Math.max(Date.now(), (previous?.installedAt ?? 0) + 1),
      };
      const next = fileHandle ? { ...savedSource, fileHandle } : savedSource;
      // Commit the cross-tab check before touching the current local connection.
      const saved = await storage?.write(previous, next);
      lifetime.controller.signal.throwIfAborted();
      if (previous) {
        await disconnectPlugin(oldId, 'replaced');
        lifetime.controller.signal.throwIfAborted();
      }
      const record = saved === 'without-file-handle' ? savedSource : next;
      const entry = { record, definition: externalPluginDefinition(record, MAX_INSTALLED_SOURCE_BYTES) };
      publishEntries(previous
        ? entriesRef.current.map((item) => item.record === previous ? entry : item)
        : [...entriesRef.current, entry]);
      if (reload && oldId !== id) {
        publishChoices([[id, pluginIsEnabled(oldId, choicesRef.current, catalog.current.included)], [oldId, undefined]]);
        mutateStoredValues((current) => renameStoredPlugin(current, oldId, id));
      } else if (!reload && resetRevision.current === resetAt && choiceRevisions.current.get(id) === choiceRevision) {
        publishChoices([[id, true]]);
      }
      candidates.current.delete(candidate);
      return record;
    });
  }, [disconnectPlugin, mutate, mutateStoredValues, publishChoices, publishEntries]);

  const remove = useCallback((record: InstalledPluginRecord): Promise<void> => mutate([record.id], async (lifetime, storage) => {
    if (catalog.current.included.has(record.id) || !entriesRef.current.some((item) => item.record === record)) {
      throw new Error(STALE_INSTALLATION);
    }
    await storage?.write(record, undefined);
    lifetime.controller.signal.throwIfAborted();
    await disconnectPlugin(record.id, 'removed');
    lifetime.controller.signal.throwIfAborted();
    publishEntries(entriesRef.current.filter((item) => item.record !== record));
    publishChoices([[record.id, undefined]]);
    mutateStoredValues((current) => withoutStoredPlugin(current, record.id));
  }), [disconnectPlugin, mutate, mutateStoredValues, publishChoices, publishEntries]);

  const value = useMemo<PluginContextValue>(
    () => ({
      plugins,
      enabled,
      installed,
      included,
      modeOnly,
      persistence,
      isEnabled,
      setEnabled,
      reset,
      prepareInstall,
      prepareReload,
      readReloadFile,
      install,
      remove,
      offeredFiles,
      offerFiles,
      takeOfferedFiles,
      connectablePlugins,
      isDeviceConnectionBlocked,
      onPluginDisconnect,
      getPluginSettings,
      setPluginSettings,
      getDeviceValues,
      setDeviceValues,
      getDeviceBaudRate,
      setDeviceBaudRate,
      getExporterValues,
      setExporterValues,
    }),
    [plugins, enabled, installed, included, modeOnly, persistence, isEnabled, setEnabled, reset, prepareInstall, prepareReload, readReloadFile, install, remove,
      offeredFiles, offerFiles, takeOfferedFiles, connectablePlugins, isDeviceConnectionBlocked, onPluginDisconnect,
      getPluginSettings, setPluginSettings, getDeviceValues, setDeviceValues, getDeviceBaudRate, setDeviceBaudRate, getExporterValues, setExporterValues],
  );

  return <PluginContext.Provider value={value}>{children}</PluginContext.Provider>;
}

export function useOptionalPlugins(): PluginContextValue | null {
  return useContext(PluginContext);
}

export function usePlugins(): PluginContextValue {
  const value = useContext(PluginContext);
  if (!value) {
    throw new Error('usePlugins must be used within a PluginProvider');
  }
  return value;
}
