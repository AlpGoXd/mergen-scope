import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { PluginDefinition } from '../types/plugin';
import { BUILTIN_PLUGINS, DEFAULT_ENABLED_PLUGIN_IDS, enabledPlugins } from '../plugins/registry';

export const PLUGIN_STORAGE_KEY = 'mergen-plugins';

export interface PluginContextValue {
  readonly plugins: readonly PluginDefinition[];
  readonly enabled: readonly PluginDefinition[];
  isEnabled(id: string): boolean;
  setEnabled(id: string, on: boolean): void;
  reset(): void;
}

type PluginChoices = Readonly<Record<string, boolean>>;

const PluginContext = createContext<PluginContextValue | null>(null);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function readPluginChoices(): PluginChoices {
  try {
    const raw = localStorage.getItem(PLUGIN_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return {};
    const clean: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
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
  plugins = BUILTIN_PLUGINS,
}: {
  children: React.ReactNode;
  plugins?: readonly PluginDefinition[];
}) {
  const [choices, setChoices] = useState<PluginChoices>(readPluginChoices);

  const enabled = useMemo(() => enabledPlugins(plugins, choices), [plugins, choices]);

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
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') return;
    setChoices((prev) => {
      if (Object.prototype.hasOwnProperty.call(prev, id) && prev[id] === on) {
        return prev;
      }
      const next: Record<string, boolean> = { ...prev, [id]: on };
      writePluginChoices(next);
      return next;
    });
  }, []);

  const reset = useCallback((): void => {
    setChoices((prev) => {
      writePluginChoices({});
      if (Object.keys(prev).length === 0) {
        return prev;
      }
      return {};
    });
  }, []);

  const value = useMemo<PluginContextValue>(
    () => ({
      plugins,
      enabled,
      isEnabled,
      setEnabled,
      reset,
    }),
    [plugins, enabled, isEnabled, setEnabled, reset],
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
