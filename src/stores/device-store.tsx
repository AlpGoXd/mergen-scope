import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { DeviceDefinition, FormValues, PluginDefinition } from '../types/plugin';
import { triggerSettings } from '../domain/trigger-markers';
import type { TriggerSetting } from '../domain/trigger-markers';
import { findDevice, listDevices } from '../plugins/registry';
import { useAggregateWorkspace } from './aggregate-workspace-store';
import { createDeviceConnection, EMPTY_DEVICE_LIVE } from './device-connection';
import type { DeviceConnection, DeviceConnectionState, DeviceData, DeviceLiveValue } from './device-connection';
import { createLivePreviewStore } from '../domain/live-preview';
import type { LivePreview, LivePreviews, LivePreviewStore } from '../domain/live-preview';
import { usePaneLimit } from './pane-store';
import { useOptionalPlugins } from './plugin-store';

/** Devices connected at the same time. Each external one runs its own worker. */
export const MAX_CONNECTED_DEVICES = 4;

/** A connected device as shown now, with its controls. A new object whenever its state changes. */
export interface ConnectedDevice extends DeviceConnectionState, Pick<DeviceConnection,
  'device' | 'diagnostics' | 'getLive' | 'subscribeLive' | 'readOnce' | 'start' | 'pause' | 'setSettings' | 'setBaudRate' | 'action' | 'capture'> {}

export interface DevicesContextValue {
  /** Every device the enabled plugins offer. */
  readonly devices: readonly DeviceDefinition[];
  /** In the order they were connected, including those that are connecting or failed. */
  readonly connections: readonly ConnectedDevice[];
  /** The device card to bring into view. */
  readonly focus: { readonly deviceId: string; readonly sequence: number } | null;
  /** Connect a device, or connect it again. Does nothing beyond MAX_CONNECTED_DEVICES. */
  connect(deviceId: string): Promise<void>;
  /** Disconnect one device. Its data stays in the workspace as an ordinary file. */
  disconnect(deviceId: string): Promise<void>;
  requestFocus(deviceId: string): void;
}

/** The trigger settings of a connected device, for the charts that show its live file. */
export interface DeviceTrigger {
  readonly fileId: string;
  readonly deviceName: string;
  readonly settings: readonly TriggerSetting[];
  set(fieldId: string, value: number): void;
}

const EMPTY_PLUGINS: readonly PluginDefinition[] = [];
const NO_FILES: readonly string[] = [];
const NO_TRIGGERS: readonly DeviceTrigger[] = [];
const noSubscription = () => () => {};
const emptyLive = () => EMPTY_DEVICE_LIVE;

const DevicesContext = createContext<DevicesContextValue | null>(null);
const RunningFilesContext = createContext<readonly string[]>(NO_FILES);
const DeviceTriggersContext = createContext<readonly DeviceTrigger[]>(NO_TRIGGERS);
const LivePreviewContext = createContext<LivePreviewStore>(createLivePreviewStore());

export function DeviceProvider({
  children,
  plugins,
}: {
  children: React.ReactNode;
  plugins?: readonly PluginDefinition[];
}) {
  const workspace = useAggregateWorkspace();
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const { maxGrid } = usePaneLimit();
  const maxGridRef = useRef(maxGrid);
  maxGridRef.current = maxGrid;

  const pluginStore = useOptionalPlugins();
  const pluginStoreRef = useRef(pluginStore);
  pluginStoreRef.current = pluginStore;
  const effectivePlugins = plugins ?? pluginStore?.enabled ?? EMPTY_PLUGINS;
  const pluginsRef = useRef(effectivePlugins);
  pluginsRef.current = effectivePlugins;
  const connectablePlugins = plugins === undefined ? pluginStore?.connectablePlugins : undefined;
  const isDeviceConnectionBlocked = plugins === undefined ? pluginStore?.isDeviceConnectionBlocked : undefined;
  const onPluginDisconnect = plugins === undefined ? pluginStore?.onPluginDisconnect : undefined;
  const devices = useMemo(() => listDevices(effectivePlugins), [effectivePlugins]);

  const [connections, setConnections] = useState<readonly ConnectedDevice[]>([]);
  const [focus, setFocus] = useState<DevicesContextValue['focus']>(null);
  const openRef = useRef(new Map<string, DeviceConnection>());
  /** Disconnected devices whose session is still closing. */
  const closingRef = useRef(new Map<string, { readonly pluginId: string | null; readonly done: Promise<unknown> }>());
  /** Settings and data of disconnected devices, until the page closes, so a later connection goes on with them. */
  const earlierRef = useRef(new Map<string, { readonly pluginId: string | null; readonly settings: FormValues; readonly baudRate?: number; readonly data: DeviceData | null }>());
  const fileCounterRef = useRef(0);
  const pendingNamesRef = useRef<Set<string>>(new Set());
  const [previews] = useState(createLivePreviewStore);

  const publish = useCallback((): void => {
    setConnections((previous) => {
      const next = [...openRef.current.values()].map((connection): ConnectedDevice => {
        const state = connection.getState();
        const shown = previous.find((item) => item.getLive === connection.getLive);
        if (shown && shown.diagnostics === connection.diagnostics
          && (Object.keys(state) as (keyof DeviceConnectionState)[]).every((key) => shown[key] === state[key])) return shown;
        const { device, diagnostics, getLive, subscribeLive, readOnce, start, pause, setSettings, setBaudRate, action, capture } = connection;
        return { ...state, device, diagnostics, getLive, subscribeLive, readOnce, start, pause, setSettings, setBaudRate, action, capture };
      });
      return next.length === previous.length && next.every((item, index) => item === previous[index]) ? previous : next;
    });
  }, []);

  const release = useCallback((deviceId: string): Promise<unknown> | undefined => {
    const connection = openRef.current.get(deviceId);
    if (!connection) return closingRef.current.get(deviceId)?.done;
    openRef.current.delete(deviceId);
    earlierRef.current.set(deviceId, {
      pluginId: connection.pluginId,
      settings: connection.getState().settings,
      baudRate: connection.getState().baudRate,
      data: connection.getData(),
    });
    const closing = {
      pluginId: connection.pluginId,
      done: Promise.all([closingRef.current.get(deviceId)?.done, connection.close()]),
    };
    closingRef.current.set(deviceId, closing);
    void closing.done.finally(() => {
      if (closingRef.current.get(deviceId) === closing) closingRef.current.delete(deviceId);
    });
    return closing.done;
  }, []);

  const disconnect = useCallback(async (deviceId: string): Promise<void> => {
    const done = release(deviceId);
    publish();
    await done;
  }, [publish, release]);

  const connect = useCallback(async (deviceId: string): Promise<void> => {
    if (isDeviceConnectionBlocked?.(deviceId)) return;
    const available = () => connectablePlugins?.() ?? pluginsRef.current;
    const offered = available();
    const device = findDevice(offered, deviceId);
    const shown = findDevice(pluginsRef.current, deviceId);
    if (!device || (shown && shown !== device)) return;

    const open = openRef.current;
    if (open.has(deviceId) && open.get(deviceId)?.device !== device) void release(deviceId);
    let connection = open.get(deviceId);
    if (!connection) {
      if (open.size >= MAX_CONNECTED_DEVICES) return;
      const owner = offered.find((plugin) => plugin.contributes.devices?.includes(device));
      const store = plugins === undefined ? pluginStoreRef.current : null;
      const rememberedSettings = store && owner
        ? store.getDeviceValues(owner.id, deviceId)
        : earlierRef.current.get(deviceId)?.settings ?? {};
      const rememberedBaudRate = store && owner
        ? store.getDeviceBaudRate(owner.id, deviceId)
        : earlierRef.current.get(deviceId)?.baudRate;
      const created = createDeviceConnection(device, owner, {
        workspace: () => workspaceRef.current,
        maxGrid: () => maxGridRef.current,
        allocateFileId(prefix) {
          const usedIds = new Set(workspaceRef.current.state.files.files.map((file) => String(file.id)));
          let candidate: string;
          do candidate = `${prefix}-${++fileCounterRef.current}`; while (usedIds.has(candidate));
          return candidate;
        },
        pendingNames: pendingNamesRef.current,
        previews,
        earlierSettings: rememberedSettings,
        earlierBaudRate: rememberedBaudRate,
        earlierData: earlierRef.current.get(deviceId)?.data ?? null,
        ...(store && owner ? {
          getPluginSettings: () => pluginStoreRef.current?.getPluginSettings(owner) ?? {},
          getRememberedSettings: () => pluginStoreRef.current?.getDeviceValues(owner.id, deviceId) ?? {},
          onRememberSettings: (panel, values) => {
            pluginStoreRef.current?.setDeviceValues(owner.id, deviceId, panel, owner.settings, values);
          },
          onRememberBaudRate: (baudRate) => {
            pluginStoreRef.current?.setDeviceBaudRate(owner.id, deviceId, baudRate);
          },
        } : {}),
        isAvailable: (item) => findDevice(available(), item.id) === item,
        onChange: () => { if (openRef.current.get(deviceId) === created) publish(); },
        onEnded: () => { if (openRef.current.get(deviceId) === created) void disconnect(deviceId); },
      });
      connection = created;
      open.set(deviceId, created);
    }
    await connection.open(closingRef.current.get(deviceId)?.done);
  }, [connectablePlugins, disconnect, isDeviceConnectionBlocked, previews, publish, release]);

  useEffect(() => onPluginDisconnect?.(async (pluginId, reason) => {
    if (reason === 'removed') {
      for (const [deviceId, entry] of [...earlierRef.current]) {
        if (entry.pluginId === pluginId) earlierRef.current.delete(deviceId);
      }
    }
    const ids = [...openRef.current].filter(([, connection]) => connection.pluginId === pluginId).map(([id]) => id);
    const closing = [...closingRef.current.values()].filter((item) => item.pluginId === pluginId).map((item) => item.done);
    await Promise.all([...ids.map(disconnect), ...closing]);
  }), [onPluginDisconnect, disconnect]);

  // A device whose plugin was turned off, removed or replaced.
  useEffect(() => {
    for (const { device } of connections) {
      if (!devices.includes(device)) void disconnect(device.id);
    }
  }, [connections, devices, disconnect]);

  useEffect(() => {
    pendingNamesRef.current.clear();
  }, [workspace.state.files.files, workspace.state.revision]);

  useEffect(() => {
    for (const connection of openRef.current.values()) connection.syncWorkspace();
    // A file that was removed or belongs to another workspace cannot be continued, so do not hold its samples.
    for (const [deviceId, entry] of earlierRef.current) {
      const { data } = entry;
      const kept = data?.tracker.workspace === workspace.state.workspaceIdentity
        && workspace.state.files.files.some((file) => String(file.id) === data?.tracker.fileId);
      if (data && !kept) earlierRef.current.set(deviceId, { ...entry, data: null });
    }
  }, [
    workspace.state.files.files,
    workspace.state.files.liveFileIds,
    workspace.state.revision,
    workspace.state.ui.paneAssignmentWarning,
  ]);

  useEffect(() => () => {
    pendingNamesRef.current.clear();
    for (const deviceId of [...openRef.current.keys()]) void release(deviceId);
  }, [release]);

  const requestFocus = useCallback((deviceId: string): void => {
    setFocus((previous) => ({ deviceId, sequence: (previous?.sequence ?? 0) + 1 }));
  }, []);

  const value = useMemo<DevicesContextValue>(
    () => ({ devices, connections, focus, connect, disconnect, requestFocus }),
    [devices, connections, focus, connect, disconnect, requestFocus],
  );

  // Charts only need to know which files are updating, so they do not re-render with every device change.
  const runningKey = connections.flatMap((item) => ((item.status.phase === 'continuous' || item.drawing) && item.liveFileId !== null ? [item.liveFileId] : [])).join('\n');
  const runningFiles = useMemo(() => (runningKey ? runningKey.split('\n') : NO_FILES), [runningKey]);

  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;
  const triggerKey = JSON.stringify(connections.flatMap((item) => {
    if (item.liveFileId === null || item.status.phase === 'error') return [];
    const settings = triggerSettings(item.status.panel ?? item.device.panel ?? {}, item.settings);
    return settings.length ? [{ fileId: item.liveFileId, deviceId: item.device.id, deviceName: item.device.name, settings }] : [];
  }));
  const triggers = useMemo(() => {
    const found = JSON.parse(triggerKey) as (Omit<DeviceTrigger, 'set'> & { readonly deviceId: string })[];
    return found.length ? found.map(({ deviceId, ...trigger }): DeviceTrigger => ({
      ...trigger,
      set(fieldId, next) {
        const connection = connectionsRef.current.find((item) => item.device.id === deviceId);
        connection?.setSettings({ ...connection.settings, [fieldId]: next });
      },
    })) : NO_TRIGGERS;
  }, [triggerKey]);

  return (
    <DevicesContext.Provider value={value}>
      <RunningFilesContext.Provider value={runningFiles}>
        <DeviceTriggersContext.Provider value={triggers}>
          <LivePreviewContext.Provider value={previews}>{children}</LivePreviewContext.Provider>
        </DeviceTriggersContext.Provider>
      </RunningFilesContext.Provider>
    </DevicesContext.Provider>
  );
}

/** Readouts, progress and read timing of one connected device; empty without one. */
export function useDeviceLive(connection: Pick<ConnectedDevice, 'getLive' | 'subscribeLive'> | undefined): DeviceLiveValue {
  return useSyncExternalStore(connection?.subscribeLive ?? noSubscription, connection?.getLive ?? emptyLive);
}

/** Files that a device is updating now: continuously, or point by point during one long read. */
export function useRunningDeviceFiles(): readonly string[] {
  return useContext(RunningFilesContext);
}

/** Trigger settings of the connected devices. Changes only when one of them does. */
export function useDeviceTriggers(): readonly DeviceTrigger[] {
  return useContext(DeviceTriggersContext);
}

/** Readings still being measured into these files, or null. Re-renders only when one of them changes. */
export function useLivePreviews(fileIds: readonly string[]): LivePreviews | null {
  const store = useContext(LivePreviewContext);
  const version = useSyncExternalStore(store.subscribe, () => store.version(fileIds));
  return useMemo(() => {
    const found = new Map<string, LivePreview>();
    for (const fileId of fileIds) {
      const preview = store.get(fileId);
      if (preview) found.set(fileId, preview);
    }
    return found.size ? found : null;
    // `version` stands for the store's content.
  }, [store, fileIds, version]);
}

export function useOptionalDevices(): DevicesContextValue | null {
  return useContext(DevicesContext);
}

export function useDevices(): DevicesContextValue {
  const value = useContext(DevicesContext);
  if (!value) {
    throw new Error('useDevices must be used within a DeviceProvider');
  }
  return value;
}
