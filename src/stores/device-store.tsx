import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ParsedFile } from '../types/file';
import type {
  DeviceDefinition,
  DeviceReading,
  FormValues,
  PluginDefinition,
} from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import { createDeviceRunner } from '../domain/device-runner';
import type { DeviceRunner, DeviceStatus } from '../domain/device-runner';
import { buildNetworkDatasetFromTouchstone } from '../domain/dataset-builders';
import { defaultFormValues } from '../domain/plugin-form';
import { metadataFromReading, networkFromReading } from '../domain/plugin-reading';
import { findDevice, listDevices } from '../plugins/registry';
import { openLink } from '../plugins/links/open-link';
import { useAggregateWorkspace } from './aggregate-workspace-store';
import { usePaneLimit } from './pane-store';
import { useOptionalPlugins } from './plugin-store';

export interface DeviceContextValue {
  readonly status: DeviceStatus;
  readonly logs: readonly string[];
  readonly settings: FormValues;
  readonly settingsErrors: Readonly<Record<string, string>>;
  readonly liveFileId: string | null;
  readonly devices: readonly DeviceDefinition[];
  readonly activeDevice: DeviceDefinition | null;
  readonly panelFocusSeq: number;
  connect(deviceId: string): Promise<void>;
  readOnce(settings?: FormValues): Promise<void>;
  start(settings?: FormValues): void;
  pause(): void;
  setSettings(settings: FormValues): void;
  action(id: string): Promise<void>;
  capture(): void;
  disconnect(): Promise<void>;
  requestFocusPanel(): void;
}

interface LiveFileTracker {
  readonly fileId: string;
  readonly shapeKey: string;
  readonly baseName: string;
  lastNetwork: TouchstoneNetwork;
  seenInState: boolean;
  readonly dispatchedAtRevision: number;
}

const MAX_LOG_LINES = 100;
const EMPTY_PLUGINS: readonly PluginDefinition[] = [];

const DeviceContext = createContext<DeviceContextValue | null>(null);

function formatLocalCaptureTime(now: Date): string {
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}-${mm}-${ss}`;
}

/** "name.s2p", or "name (2).s2p" when taken: the number goes before the extension, which names the file's format. */
function freeFileName(stem: string, ports: number, used: ReadonlySet<string>): string {
  let name = `${stem}.s${ports}p`;
  for (let n = 2; used.has(name); n++) name = `${stem} (${n}).s${ports}p`;
  return name;
}

function readingShapeKey(reading: DeviceReading): string {
  return `${reading.network.ports}:${Object.keys(reading.network.s).sort().join(',')}`;
}

function clearReadyError(prev: DeviceStatus): DeviceStatus {
  if (prev.phase !== 'ready' || !prev.error) return prev;
  const { error: _error, ...rest } = prev;
  return rest;
}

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
  const effectivePlugins = plugins ?? pluginStore?.enabled ?? EMPTY_PLUGINS;
  const pluginsRef = useRef(effectivePlugins);
  pluginsRef.current = effectivePlugins;
  const connectablePlugins = plugins === undefined ? pluginStore?.connectablePlugins : undefined;
  const isDeviceConnectionBlocked = plugins === undefined ? pluginStore?.isDeviceConnectionBlocked : undefined;
  const onPluginDisconnect = plugins === undefined ? pluginStore?.onPluginDisconnect : undefined;
  const devices = useMemo(() => listDevices(effectivePlugins), [effectivePlugins]);

  const [status, setStatus] = useState<DeviceStatus>({ phase: 'idle' });
  const statusRef = useRef<DeviceStatus>(status);
  statusRef.current = status;
  const [logs, setLogs] = useState<readonly string[]>([]);
  const [settings, setSettingsState] = useState<FormValues>({});
  const settingsRef = useRef<FormValues>(settings);
  const [settingsErrors, setSettingsErrors] = useState<Readonly<Record<string, string>>>({});
  const [liveFileId, setLiveFileId] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<DeviceDefinition | null>(null);
  const [panelFocusSeq, setPanelFocusSeq] = useState(0);

  const runnerRef = useRef<DeviceRunner | null>(null);
  const runnerPluginId = useRef<string | null>(null);
  const closingRunner = useRef<{ pluginId: string | null; done: Promise<void> } | null>(null);
  const connectSeqRef = useRef(0);
  const fileCounterRef = useRef(0);
  const liveFileRef = useRef<LiveFileTracker | null>(null);
  const pausedByMissingFileRef = useRef(false);
  const pendingNoticeRef = useRef<string | null>(null);
  const pendingNamesRef = useRef<Set<string>>(new Set());

  const allocateFileId = useCallback((prefix: string): string => {
    const usedIds = new Set(workspaceRef.current.state.files.files.map((file) => String(file.id)));
    let candidate = `${prefix}-${++fileCounterRef.current}`;
    while (usedIds.has(candidate)) {
      candidate = `${prefix}-${++fileCounterRef.current}`;
    }
    return candidate;
  }, []);

  const unmarkCurrentLiveFile = useCallback((updateReactState: boolean): void => {
    const tracker = liveFileRef.current;
    if (!tracker) return;
    liveFileRef.current = null;
    if (updateReactState) {
      setLiveFileId(null);
    }
    workspaceRef.current.historyDispatch({
      type: 'change',
      command: {
        slice: 'files',
        action: { type: 'SET_LIVE_FILE', payload: { fileId: tracker.fileId, live: false } },
      },
    });
  }, []);

  const closeRunner = useCallback((): Promise<void> | undefined => {
    const runner = runnerRef.current;
    if (!runner) return closingRunner.current?.done;
    runnerRef.current = null;
    const close = { pluginId: runnerPluginId.current, done: runner.disconnect() };
    runnerPluginId.current = null;
    closingRunner.current = close;
    void close.done.finally(() => {
      if (closingRunner.current === close) closingRunner.current = null;
    });
    return close.done;
  }, []);

  const disconnect = useCallback(async (): Promise<void> => {
    connectSeqRef.current += 1;
    pausedByMissingFileRef.current = false;
    pendingNoticeRef.current = null;
    unmarkCurrentLiveFile(true);
    settingsRef.current = {};
    setSettingsState({});
    setSettingsErrors({});
    setActiveDevice(null);
    const idleStatus: DeviceStatus = { phase: 'idle' };
    statusRef.current = idleStatus;
    setStatus(idleStatus);
    await closeRunner();
  }, [closeRunner, unmarkCurrentLiveFile]);

  useEffect(() => onPluginDisconnect?.(async (id) => {
    if (runnerPluginId.current === id) await disconnect();
    else if (closingRunner.current?.pluginId === id) await closingRunner.current.done;
  }), [onPluginDisconnect, disconnect]);

  useEffect(() => {
    pendingNamesRef.current.clear();
  }, [workspace.state.files.files, workspace.state.revision]);

  useEffect(() => {
    const tracker = liveFileRef.current;
    if (!tracker) return;

    const files = workspace.state.files.files;
    const liveIds = workspace.state.files.liveFileIds ?? [];
    const inFiles = files.some((file) => String(file.id) === tracker.fileId);
    const inLiveIds = liveIds.includes(tracker.fileId);

    if (inFiles && inLiveIds) {
      tracker.seenInState = true;
      return;
    }

    if (tracker.seenInState && (!inFiles || !inLiveIds)) {
      const notice = 'Live file was removed; measurement paused.';
      pausedByMissingFileRef.current = true;
      pendingNoticeRef.current = notice;
      liveFileRef.current = null;
      setLiveFileId(null);
      runnerRef.current?.pause();
      if (statusRef.current.phase === 'ready') {
        setStatus((prev) => (prev.phase === 'ready' ? { ...prev, error: notice } : prev));
      }
      return;
    }

    if (!tracker.seenInState && workspace.state.revision > tracker.dispatchedAtRevision) {
      const notice =
        workspace.state.ui.paneAssignmentWarning?.message
        ?? 'Could not open live file; measurement paused.';
      pausedByMissingFileRef.current = true;
      pendingNoticeRef.current = notice;
      liveFileRef.current = null;
      setLiveFileId(null);
      runnerRef.current?.pause();
      if (statusRef.current.phase === 'ready') {
        setStatus((prev) => (prev.phase === 'ready' ? { ...prev, error: notice } : prev));
      }
    }
  }, [
    workspace.state.files.files,
    workspace.state.files.liveFileIds,
    workspace.state.revision,
    workspace.state.ui.paneAssignmentWarning,
  ]);

  useEffect(() => {
    return () => {
      connectSeqRef.current += 1;
      pendingNamesRef.current.clear();
      unmarkCurrentLiveFile(false);
      void closeRunner();
    };
  }, [closeRunner, unmarkCurrentLiveFile]);

  const connect = useCallback(async (deviceId: string): Promise<void> => {
    if (isDeviceConnectionBlocked?.(deviceId)) return;
    const available = () => connectablePlugins?.() ?? pluginsRef.current;
    const offered = available();
    const device = findDevice(offered, deviceId);
    const shown = findDevice(pluginsRef.current, deviceId);
    if (shown && shown !== device) return;

    const seq = ++connectSeqRef.current;
    pausedByMissingFileRef.current = false;
    pendingNoticeRef.current = null;
    setSettingsErrors({});

    unmarkCurrentLiveFile(true);
    await closeRunner();

    if (seq !== connectSeqRef.current) {
      return;
    }

    if (device !== findDevice(available(), deviceId)) {
      await disconnect();
      return;
    }
    if (!device) {
      settingsRef.current = {};
      setSettingsState({});
      setSettingsErrors({});
      setActiveDevice(null);
      const errorStatus: DeviceStatus = { phase: 'error', error: `Unknown device '${deviceId}'.` };
      statusRef.current = errorStatus;
      setStatus(errorStatus);
      return;
    }

    setActiveDevice(device);
    let initializedSettings = false;
    const runner: DeviceRunner = createDeviceRunner({
      device,
      openLink,
      onLog: (message: string) => {
        if (runnerRef.current !== runner) return;
        setLogs((prevLogs) => [...prevLogs, message].slice(-MAX_LOG_LINES));
      },
      onSettingsErrors: (errors) => {
        if (runnerRef.current === runner) setSettingsErrors(errors);
      },
      onStatus: (nextStatus: DeviceStatus) => {
        if (runnerRef.current !== runner) return;
        if (nextStatus.phase === 'ready') {
          let initialDefaults: FormValues | null = null;
          if (!initializedSettings) {
            initializedSettings = true;
            initialDefaults = defaultFormValues(nextStatus.panel ?? {});
            settingsRef.current = initialDefaults;
            setSettingsState(initialDefaults);
          }
          if (pendingNoticeRef.current) {
            const noticedStatus: DeviceStatus = { ...nextStatus, error: pendingNoticeRef.current };
            statusRef.current = noticedStatus;
            setStatus(noticedStatus);
          } else {
            statusRef.current = nextStatus;
            setStatus(nextStatus);
          }
          if (initialDefaults !== null) {
            runner.updateSettings(initialDefaults);
          }
          return;
        } else if (nextStatus.phase === 'idle') {
          settingsRef.current = {};
          setSettingsState({});
          setSettingsErrors({});
          setActiveDevice(null);
        } else if (nextStatus.phase === 'error') {
          setSettingsErrors({});
        }
        statusRef.current = nextStatus;
        setStatus(nextStatus);
      },
      onReading: (reading: DeviceReading) => {
        if (runnerRef.current !== runner || pausedByMissingFileRef.current) {
          return;
        }

        const shapeKey = readingShapeKey(reading);
        const touchstoneNetwork = networkFromReading(reading.network);
        const currentTracker = liveFileRef.current;

        if (currentTracker && currentTracker.shapeKey === shapeKey) {
          workspaceRef.current.historyDispatch({
            type: 'change',
            command: {
              slice: 'files',
              action: {
                type: 'UPDATE_LIVE_NETWORK',
                payload: { fileId: currentTracker.fileId, network: touchstoneNetwork },
              },
            },
          });
          currentTracker.lastNetwork = touchstoneNetwork;
          return;
        }

        if (currentTracker) {
          workspaceRef.current.historyDispatch({
            type: 'change',
            command: {
              slice: 'files',
              action: {
                type: 'SET_LIVE_FILE',
                payload: { fileId: currentTracker.fileId, live: false },
              },
            },
          });
        }

        const baseName = reading.network.name;
        const usedNames = new Set([
          ...workspaceRef.current.state.files.files.map((file) => file.fileName),
          ...pendingNamesRef.current,
        ]);
        const fileName = freeFileName(baseName, reading.network.ports, usedNames);
        pendingNamesRef.current.add(fileName);
        const newFileId = allocateFileId('device-live');
        const dataset = buildNetworkDatasetFromTouchstone(touchstoneNetwork, fileName, newFileId);
        const parsed: ParsedFile = {
          format: 'touchstone',
          meta: metadataFromReading(reading.network),
          touchstoneNetwork,
          traces: [],
          datasets: [dataset],
          displayTraces: [],
        };

        const dispatchedAtRevision = workspaceRef.current.state.revision;
        liveFileRef.current = {
          fileId: newFileId,
          shapeKey,
          baseName,
          lastNetwork: touchstoneNetwork,
          seenInState: false,
          dispatchedAtRevision,
        };
        setLiveFileId(newFileId);

        workspaceRef.current.historyDispatch({
          type: 'change',
          command: {
            slice: 'open-data',
            inputs: [{ id: newFileId, name: fileName, text: '', parsed }],
            maxGrid: maxGridRef.current,
          },
        });
        workspaceRef.current.historyDispatch({
          type: 'change',
          command: {
            slice: 'files',
            action: {
              type: 'SET_LIVE_FILE',
              payload: { fileId: newFileId, live: true },
            },
          },
        });
      },
    });

    runnerPluginId.current = offered.find((plugin) => plugin.contributes.devices?.includes(device))?.id ?? null;
    runnerRef.current = runner;
    await runner.connect();
  }, [allocateFileId, closeRunner, connectablePlugins, disconnect, isDeviceConnectionBlocked, unmarkCurrentLiveFile]);

  const readOnce = useCallback(async (nextSettings?: FormValues): Promise<void> => {
    if (statusRef.current.phase === 'ready') {
      pausedByMissingFileRef.current = false;
      pendingNoticeRef.current = null;
      if (nextSettings !== undefined) {
        settingsRef.current = nextSettings;
        setSettingsState(nextSettings);
        setSettingsErrors({});
      }
      setStatus(clearReadyError);
    }
    await runnerRef.current?.readOnce(nextSettings ?? settingsRef.current);
  }, []);

  const start = useCallback((nextSettings?: FormValues): void => {
    if (statusRef.current.phase === 'ready') {
      pausedByMissingFileRef.current = false;
      pendingNoticeRef.current = null;
      if (nextSettings !== undefined) {
        settingsRef.current = nextSettings;
        setSettingsState(nextSettings);
        setSettingsErrors({});
      }
      setStatus(clearReadyError);
    }
    runnerRef.current?.start(nextSettings ?? settingsRef.current);
  }, []);

  const pause = useCallback((): void => {
    runnerRef.current?.pause();
  }, []);

  const setSettings = useCallback((nextSettings: FormValues): void => {
    settingsRef.current = nextSettings;
    setSettingsState(nextSettings);
    setSettingsErrors({});
    runnerRef.current?.updateSettings(nextSettings);
  }, []);

  const action = useCallback(async (id: string): Promise<void> => {
    await runnerRef.current?.action(id);
  }, []);

  const capture = useCallback((): void => {
    const tracker = liveFileRef.current;
    if (!tracker) return;

    const liveFile = workspaceRef.current.state.files.files.find(
      (file) => String(file.id) === tracker.fileId,
    );
    const network = liveFile?.touchstoneNetwork ?? tracker.lastNetwork;
    if (!network) return;

    const timestamp = formatLocalCaptureTime(new Date());
    const usedNames = new Set([
      ...workspaceRef.current.state.files.files.map((file) => file.fileName),
      ...pendingNamesRef.current,
    ]);
    const fileName = freeFileName(`${tracker.baseName} captured ${timestamp}`, network.portCount, usedNames);
    pendingNamesRef.current.add(fileName);
    const captureFileId = allocateFileId('device-capture');

    const meta = liveFile?.meta
      ? { ...liveFile.meta }
      : {
          Format: 'Live device',
          'Port Count': String(network.portCount),
          'Data Format': network.dataFormat,
          'Frequency Unit': network.freqUnit,
          Reference: String(network.referenceOhms[0] ?? 50),
        };
    const dataset = buildNetworkDatasetFromTouchstone(network, fileName, captureFileId);
    const parsed: ParsedFile = {
      format: 'touchstone',
      meta,
      touchstoneNetwork: network,
      traces: [],
      datasets: [dataset],
      displayTraces: [],
    };

    workspaceRef.current.historyDispatch({
      type: 'change',
      command: {
        slice: 'open-data',
        inputs: [{ id: captureFileId, name: fileName, text: '', parsed }],
        maxGrid: maxGridRef.current,
      },
    });
  }, [allocateFileId]);

  const requestFocusPanel = useCallback((): void => {
    setPanelFocusSeq((seq) => seq + 1);
  }, []);

  useEffect(() => {
    if (!activeDevice) return;
    if (!devices.includes(activeDevice)) {
      void disconnect();
    }
  }, [activeDevice, devices, disconnect]);

  const value = useMemo<DeviceContextValue>(
    () => ({
      status,
      logs,
      settings,
      settingsErrors,
      liveFileId,
      devices,
      activeDevice,
      panelFocusSeq,
      connect,
      readOnce,
      start,
      pause,
      setSettings,
      action,
      capture,
      disconnect,
      requestFocusPanel,
    }),
    [
      status,
      logs,
      settings,
      settingsErrors,
      liveFileId,
      devices,
      activeDevice,
      panelFocusSeq,
      connect,
      readOnce,
      start,
      pause,
      setSettings,
      action,
      capture,
      disconnect,
      requestFocusPanel,
    ],
  );

  return <DeviceContext.Provider value={value}>{children}</DeviceContext.Provider>;
}

export function useOptionalDevice(): DeviceContextValue | null {
  return useContext(DeviceContext);
}

export function useDevice(): DeviceContextValue {
  const value = useContext(DeviceContext);
  if (!value) {
    throw new Error('useDevice must be used within a DeviceProvider');
  }
  return value;
}
