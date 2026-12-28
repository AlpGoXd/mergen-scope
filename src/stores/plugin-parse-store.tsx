// ============================================================================
// Mergen Scope — Plugin File Parse Runtime & Progress Store
// ============================================================================
// State-only, ref-backed store scoped to the provider mount (no global
// singletons, no UI components). Exposes a stable context value so callers of
// `useFileImport` (such as ChartPane) NEVER re-render when plugins change or
// when a parse starts, reports progress, or ends. Only `PluginParseToast`
// subscribes to snapshot updates via `useOptionalPluginParseStatus`.
// ============================================================================

import React, { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { defaultFormValues } from '../domain/plugin-form';
import type { PluginDisconnectReason } from '../domain/plugin-parser';
import type { PluginProgress } from '../domain/plugin-results';
import type { FormValues, ParserDefinition, PluginDefinition } from '../types/plugin';
import { listParsers } from '../plugins/registry';
import type { RegisteredContribution } from '../plugins/registry';
import { useOptionalPlugins } from './plugin-store';
import type { PluginContextValue } from './plugin-store';

export interface ActivePluginParseSnapshot {
  readonly id: number;
  readonly fileName: string;
  readonly pluginName: string;
  readonly progress?: PluginProgress;
  readonly queuedCount: number;
  readonly cancel: () => void;
}

export interface PluginParseJobHandle {
  readonly signal: AbortSignal;
  setParser(pluginId: string, pluginName: string): void;
  setProgress(progress: PluginProgress | undefined): void;
  getStopReason(pluginId: string): PluginDisconnectReason | undefined;
  finish(): void;
}

export interface PluginParseRuntime {
  getEnabledParsers(): readonly RegisteredContribution<ParserDefinition>[];
  getPluginSettings(plugin: PluginDefinition): FormValues;
  /** Hands plugin files to the top bar's Plugins window. False when plugins are not available. */
  offerPluginFiles(files: readonly File[]): boolean;
  beginJob(fileName: string, initialPluginId?: string, initialPluginName?: string): PluginParseJobHandle;
}

interface InternalJob {
  readonly id: number;
  readonly fileName: string;
  readonly controller: AbortController;
  readonly cancel: () => void;
  pluginId: string;
  pluginName: string;
  progress?: PluginProgress;
  stopReasons: Map<string, PluginDisconnectReason>;
}

interface InternalStore extends PluginParseRuntime {
  setPluginStore(store: PluginContextValue | null): void;
  handlePluginDisconnect(pluginId: string, reason: PluginDisconnectReason): void;
  abortAll(): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): ActivePluginParseSnapshot | null;
}

const PluginParseContext = createContext<InternalStore | null>(null);

const NOOP_SUBSCRIBE = () => () => {};
const NULL_SNAPSHOT = () => null;

function createPluginParseStore(): InternalStore {
  let pluginStore: PluginContextValue | null = null;
  let nextJobId = 0;
  let jobs: InternalJob[] = [];
  let snapshot: ActivePluginParseSnapshot | null = null;
  const listeners = new Set<() => void>();

  function emit(): void {
    const head = jobs[0];
    snapshot = head
      ? {
          id: head.id,
          fileName: head.fileName,
          pluginName: head.pluginName,
          ...(head.progress ? { progress: head.progress } : {}),
          queuedCount: jobs.length,
          cancel: head.cancel,
        }
      : null;
    for (const listener of listeners) listener();
  }

  return {
    setPluginStore(next) {
      pluginStore = next;
    },
    getEnabledParsers() {
      return listParsers(pluginStore?.connectablePlugins() ?? []);
    },
    getPluginSettings(plugin) {
      return pluginStore ? pluginStore.getPluginSettings(plugin) : defaultFormValues(plugin.settings ?? {});
    },
    offerPluginFiles(files) {
      if (!pluginStore || pluginStore.modeOnly) return false;
      pluginStore.offerFiles(files);
      return true;
    },
    beginJob(fileName, initialPluginId = '', initialPluginName = '') {
      const id = ++nextJobId;
      const controller = new AbortController();
      const job: InternalJob = {
        id,
        fileName,
        controller,
        cancel: () => {
          controller.abort();
        },
        pluginId: initialPluginId,
        pluginName: initialPluginName,
        stopReasons: new Map(),
      };
      jobs = [...jobs, job];
      emit();

      let finished = false;
      return {
        signal: controller.signal,
        setParser(pluginId, pluginName) {
          if (finished) return;
          if (job.pluginId === pluginId && job.pluginName === pluginName && job.progress === undefined) return;
          job.pluginId = pluginId;
          job.pluginName = pluginName;
          job.progress = undefined;
          emit();
        },
        setProgress(progress) {
          if (finished || controller.signal.aborted) return;
          job.progress = progress;
          emit();
        },
        getStopReason(pluginId) {
          return job.stopReasons.get(pluginId);
        },
        finish() {
          if (finished) return;
          finished = true;
          jobs = jobs.filter((item) => item.id !== id);
          emit();
        },
      };
    },
    handlePluginDisconnect(pluginId, reason) {
      let changed = false;
      for (const job of jobs) {
        if (job.pluginId === pluginId) {
          job.stopReasons.set(pluginId, reason);
          job.controller.abort();
          changed = true;
        }
      }
      if (changed) emit();
    },
    abortAll() {
      const active = jobs;
      jobs = [];
      for (const job of active) job.controller.abort();
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
  };
}

export function PluginParseProvider({ children }: { children: React.ReactNode }) {
  const pluginStore = useOptionalPlugins();
  const storeRef = useRef<InternalStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createPluginParseStore();
  }
  storeRef.current.setPluginStore(pluginStore);

  useEffect(() => {
    if (!pluginStore) return;
    return pluginStore.onPluginDisconnect(async (id, reason) => {
      storeRef.current?.handlePluginDisconnect(id, reason ?? 'disabled');
    });
  }, [pluginStore]);

  useEffect(() => () => {
    storeRef.current?.abortAll();
  }, []);

  return (
    <PluginParseContext.Provider value={storeRef.current}>
      {children}
    </PluginParseContext.Provider>
  );
}

export function useOptionalPluginParseRuntime(): PluginParseRuntime | null {
  return useContext(PluginParseContext);
}

/** Subscribe to active plugin file-parse status (only for the progress toast UI). */
export function useOptionalPluginParseStatus(): ActivePluginParseSnapshot | null {
  const store = useContext(PluginParseContext);
  return useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    store ? store.getSnapshot : NULL_SNAPSHOT,
    NULL_SNAPSHOT,
  );
}
