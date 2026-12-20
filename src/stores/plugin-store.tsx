import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isPlainRecord } from '../domain/plugin-manifest';
import type { InstalledPluginRecord, PluginDefinition, PluginManifest } from '../types/plugin';
import { MAX_INSTALLED_PLUGINS, openPluginStorage } from '../plugins/plugin-storage';
import type { PluginStorage } from '../plugins/plugin-storage';
import { BUILTIN_PLUGINS, DEFAULT_ENABLED_PLUGIN_IDS, enabledPlugins, installedPluginDefinition } from '../plugins/registry';
import { readPluginManifest } from '../plugins/sandbox';

export const PLUGIN_STORAGE_KEY = 'mergen-plugins';

export interface PluginInstallCandidate {
  readonly manifest: PluginManifest;
  readonly replaces: PluginManifest | null;
}

export interface PluginContextValue {
  readonly plugins: readonly PluginDefinition[];
  readonly enabled: readonly PluginDefinition[];
  readonly installed: readonly InstalledPluginRecord[];
  readonly persistence: 'loading' | 'persistent' | 'session';
  isEnabled(id: string): boolean;
  setEnabled(id: string, on: boolean): void;
  reset(): void;
  prepareInstall(source: string): Promise<PluginInstallCandidate>;
  install(candidate: PluginInstallCandidate): Promise<InstalledPluginRecord>;
  remove(record: InstalledPluginRecord): Promise<void>;
  /** Read eligibility immediately, even before React publishes a lifecycle change. */
  connectablePlugins(): readonly PluginDefinition[];
  onPluginDisconnect(listener: (id: string) => Promise<void>): () => void;
}

type PluginChoices = Readonly<Record<string, boolean>>;

interface Installation {
  readonly record: InstalledPluginRecord;
  readonly definition: PluginDefinition;
}

interface PluginLifetime {
  readonly controller: AbortController;
  readonly ready: Promise<PluginStorage | null>;
  readonly blocked: Set<string>;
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

export function PluginProvider({
  children,
  plugins: builtins = BUILTIN_PLUGINS,
}: {
  children: React.ReactNode;
  plugins?: readonly PluginDefinition[];
}) {
  const [choices, setChoices] = useState<PluginChoices>(readPluginChoices);
  const choicesRef = useRef(choices);
  const [entries, setEntries] = useState<readonly Installation[]>([]);
  const entriesRef = useRef(entries);
  const builtinsRef = useRef(builtins);
  builtinsRef.current = builtins;
  const lifetimeRef = useRef<PluginLifetime | null>(null);
  const [persistence, setPersistence] = useState<PluginContextValue['persistence']>('loading');
  const listeners = useRef(new Set<(id: string) => Promise<void>>());
  const choiceRevisions = useRef(new Map<string, number>());
  const resetRevision = useRef(0);
  const candidates = useRef(new WeakMap<PluginInstallCandidate, {
    lifetime: PluginLifetime;
    source: string;
    manifest: PluginManifest;
    previous?: InstalledPluginRecord;
  }>());

  const publishEntries = useCallback((next: readonly Installation[]) => {
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const getLifetime = useCallback((): PluginLifetime => {
    if (lifetimeRef.current) return lifetimeRef.current;
    const controller = new AbortController();
    const excluded = new Set([...BUILTIN_PLUGINS, ...builtinsRef.current].map((plugin) => plugin.id));
    const ready = openPluginStorage(excluded, controller.signal).then((storage) => {
      if (controller.signal.aborted) {
        storage?.close();
        return null;
      }
      const records = storage?.records ?? [];
      if (records.length || entriesRef.current.length) {
        publishEntries(records.map((record) => ({ record, definition: installedPluginDefinition(record) })));
      }
      setPersistence(storage ? 'persistent' : 'session');
      return storage;
    });
    const lifetime: PluginLifetime = { controller, ready, blocked: new Set(), pending: Promise.resolve() };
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

  const plugins = useMemo(() => [...builtins, ...entries.map(({ definition }) => definition)], [builtins, entries]);
  const installed = useMemo(() => entries.map(({ record }) => record), [entries]);

  const enabled = useMemo(() => enabledPlugins(plugins, choices), [plugins, choices]);

  const connectablePlugins = useCallback(() => enabledPlugins(
    [...builtinsRef.current, ...entriesRef.current.map(({ definition }) => definition)], choicesRef.current,
  ).filter(({ id }) => !lifetimeRef.current?.blocked.has(id)), []);

  const onPluginDisconnect = useCallback((listener: (id: string) => Promise<void>) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);

  const disconnectPlugin = useCallback(async (id: string) => {
    await Promise.all([...listeners.current].map((listener) => listener(id)));
  }, []);

  const publishChoices = useCallback((next: PluginChoices) => {
    choicesRef.current = next;
    writePluginChoices(next);
    setChoices(next);
  }, []);

  const isEnabled = useCallback(
    (id: string): boolean => {
      if (Object.prototype.hasOwnProperty.call(choices, id)) {
        return choices[id] === true;
      }
      return DEFAULT_ENABLED_PLUGIN_IDS.includes(id);
    },
    [choices],
  );

  const setEnabled = useCallback((id: string, on: boolean): void => {
    if (id === '__proto__') return;
    choiceRevisions.current.set(id, (choiceRevisions.current.get(id) ?? 0) + 1);
    const previous = choicesRef.current;
    if (!Object.prototype.hasOwnProperty.call(previous, id) || previous[id] !== on) {
      publishChoices({ ...previous, [id]: on });
    }
    if (!on) void disconnectPlugin(id);
  }, [disconnectPlugin, publishChoices]);

  const reset = useCallback((): void => {
    resetRevision.current += 1;
    const turningOff = connectablePlugins().filter(({ id }) => !DEFAULT_ENABLED_PLUGIN_IDS.includes(id));
    if (Object.keys(choicesRef.current).length) publishChoices({});
    else writePluginChoices({});
    for (const { id } of turningOff) void disconnectPlugin(id);
  }, [connectablePlugins, disconnectPlugin, publishChoices]);

  const prepareInstall = useCallback(async (source: string): Promise<PluginInstallCandidate> => {
    const lifetime = getLifetime();
    const checked = await readPluginManifest(source);
    await lifetime.ready;
    lifetime.controller.signal.throwIfAborted();
    if (!checked.ok) throw new Error(checked.reason);
    const { manifest } = checked;
    if ([...BUILTIN_PLUGINS, ...builtinsRef.current].some(({ id }) => id === manifest.id)) {
      throw new Error('This plugin ID belongs to a built-in plugin.');
    }
    const previous = entriesRef.current.find(({ record }) => record.id === manifest.id)?.record;
    const candidate = { manifest, replaces: previous?.manifest ?? null };
    candidates.current.set(candidate, { lifetime, source, manifest, ...(previous ? { previous } : {}) });
    return candidate;
  }, [getLifetime]);

  const mutate = useCallback(<T,>(
    id: string,
    operation: (lifetime: PluginLifetime, storage: PluginStorage | null) => Promise<T>,
  ): Promise<T> => {
    const lifetime = getLifetime();
    const result = lifetime.pending.then(async () => {
      const storage = await lifetime.ready;
      lifetime.controller.signal.throwIfAborted();
      lifetime.blocked.add(id);
      try {
        return await operation(lifetime, storage);
      } finally {
        lifetime.blocked.delete(id);
      }
    });
    lifetime.pending = result.then(() => undefined, () => undefined);
    return result;
  }, [getLifetime]);

  const install = useCallback(async (candidate: PluginInstallCandidate): Promise<InstalledPluginRecord> => {
    const prepared = candidates.current.get(candidate);
    if (!prepared) throw new Error('Read the plugin file before installing it.');
    const { source, manifest, previous } = prepared;
    const { id } = manifest;
    const choiceRevision = choiceRevisions.current.get(id);
    const resetAt = resetRevision.current;
    return mutate(id, async (lifetime, storage) => {
      if (lifetime !== prepared.lifetime
        || entriesRef.current.find(({ record }) => record.id === id)?.record !== previous) {
        throw new Error('This installation changed. Check the installed version and try again.');
      }
      if (!previous && entriesRef.current.length >= MAX_INSTALLED_PLUGINS) {
        throw new Error('At most 20 plugins can be installed.');
      }
      if (previous) await disconnectPlugin(id);
      lifetime.controller.signal.throwIfAborted();
      const record = { id, source, manifest, installedAt: Math.max(Date.now(), (previous?.installedAt ?? 0) + 1) };
      const entry = { record, definition: installedPluginDefinition(record) };
      await storage?.write(previous, record);
      lifetime.controller.signal.throwIfAborted();
      publishEntries(previous
        ? entriesRef.current.map((item) => item.record === previous ? entry : item)
        : [...entriesRef.current, entry]);
      if (resetRevision.current === resetAt && choiceRevisions.current.get(id) === choiceRevision) {
        publishChoices({ ...choicesRef.current, [id]: true });
      }
      candidates.current.delete(candidate);
      return record;
    });
  }, [disconnectPlugin, mutate, publishChoices, publishEntries]);

  const remove = useCallback((record: InstalledPluginRecord): Promise<void> => mutate(record.id, async (lifetime, storage) => {
    if (!entriesRef.current.some((item) => item.record === record)) {
      throw new Error('This installation changed. Check the installed version and try again.');
    }
    await disconnectPlugin(record.id);
    lifetime.controller.signal.throwIfAborted();
    await storage?.write(record, undefined);
    lifetime.controller.signal.throwIfAborted();
    publishEntries(entriesRef.current.filter((item) => item.record !== record));
    const next = { ...choicesRef.current };
    delete next[record.id];
    publishChoices(next);
  }), [disconnectPlugin, mutate, publishChoices, publishEntries]);

  const value = useMemo<PluginContextValue>(
    () => ({
      plugins,
      enabled,
      installed,
      persistence,
      isEnabled,
      setEnabled,
      reset,
      prepareInstall,
      install,
      remove,
      connectablePlugins,
      onPluginDisconnect,
    }),
    [plugins, enabled, installed, persistence, isEnabled, setEnabled, reset, prepareInstall, install, remove,
      connectablePlugins, onPluginDisconnect],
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
