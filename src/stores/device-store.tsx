import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { FileMetadata, ParsedFile } from '../types/file';
import type {
  DeviceDefinition,
  FormValues,
  PluginDefinition,
} from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import { createDeviceRunner } from '../domain/device-runner';
import type { DeviceRunner, DeviceStatus } from '../domain/device-runner';
import type { ReadoutValues } from '../domain/plugin-form';
import type { PluginProgress } from '../domain/plugin-results';
import { buildNetworkDatasetFromTouchstone } from '../domain/dataset-builders';
import { pluginTracesToFile } from '../domain/plugin-conversion';
import { metadataFromReading, networkFromReading, readingShapeKey } from '../domain/plugin-reading';
import type { NormalizedPluginData } from '../domain/plugin-reading';
import { findDevice, listDevices } from '../plugins/registry';
import { openLink } from '../plugins/links/open-link';
import { useAggregateWorkspace } from './aggregate-workspace-store';
import { usePaneLimit } from './pane-store';
import { useOptionalPlugins } from './plugin-store';

/** What the host knows about the active device, for the Log view. No payloads or plugin source. */
export interface DeviceDiagnostics {
  readonly pluginName?: string;
  readonly pluginVersion?: string;
  readonly apiVersion?: number;
  /** 'No connection' or the loopback address the host opened. */
  readonly transport: string;
}

export interface DeviceContextValue {
  readonly status: DeviceStatus;
  readonly logs: readonly string[];
  readonly settings: FormValues;
  readonly settingsErrors: Readonly<Record<string, string>>;
  /** True while an asynchronous settings check for the visible settings is running. */
  readonly settingsPending: boolean;
  readonly diagnostics: DeviceDiagnostics | null;
  readonly liveFileId: string | null;
  readonly devices: readonly DeviceDefinition[];
  readonly activeDevice: DeviceDefinition | null;
  readonly panelFocusSeq: number;
  connect(deviceId: string): Promise<void>;
  readOnce(settings?: FormValues): Promise<void>;
  start(settings?: FormValues): void;
  pause(): void;
  setSettings(settings: FormValues): void;
  /**
   * Run a panel action with the visible settings. Pass the settings seen when the user clicked
   * to refuse the action if they changed while a confirmation was open.
   */
  action(id: string, settingsAtClick?: FormValues, statusAtClick?: DeviceStatus): Promise<void>;
  capture(): void;
  disconnect(): Promise<void>;
  requestFocusPanel(): void;
}

interface LiveFileTracker {
  readonly fileId: string;
  readonly shapeKey: string;
  readonly baseName: string;
  lastReading: { kind: 'network'; network: TouchstoneNetwork; meta: FileMetadata } | Extract<NormalizedPluginData, { kind: 'traces' }>;
  seenInState: boolean;
  readonly dispatchedAtRevision: number;
}

/** Values that change with every reading. Kept out of the main context so only the panel re-renders. */
export interface DeviceLiveValue {
  readonly readouts: ReadoutValues;
  readonly progress?: PluginProgress;
  /** Duration of the last successful read in milliseconds. */
  readonly lastReadMs: number | null;
}

const MAX_LOG_LINES = 100;
const MAX_LOG_LINE_LENGTH = 500;
const EMPTY_LIVE: DeviceLiveValue = { readouts: {}, lastReadMs: null };
const EMPTY_PLUGINS: readonly PluginDefinition[] = [];

const DeviceContext = createContext<DeviceContextValue | null>(null);
const DeviceLiveContext = createContext<DeviceLiveValue>(EMPTY_LIVE);

function sameValues(a: FormValues, b: FormValues): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

function transportLabel(device: DeviceDefinition): string {
  switch (device.transport.kind) {
    case 'none': return 'No connection';
    case 'serial': return 'USB serial';
    case 'websocket': return `ws://127.0.0.1:${device.transport.defaultPort}/`;
  }
}

function formatLocalCaptureTime(now: Date): string {
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}-${mm}-${ss}`;
}

/** The number goes before the extension, if any. */
function freeFileName(stem: string, extension: string, used: ReadonlySet<string>): string {
  let name = `${stem}${extension}`;
  for (let n = 2; used.has(name); n++) name = `${stem} (${n})${extension}`;
  return name;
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
  const [settingsPending, setSettingsPending] = useState(false);
  const [live, setLive] = useState<DeviceLiveValue>(EMPTY_LIVE);
  const [diagnostics, setDiagnostics] = useState<DeviceDiagnostics | null>(null);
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
    setSettingsPending(false);
    setLive(EMPTY_LIVE);
    setLogs([]);
    setDiagnostics(null);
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
    setSettingsPending(false);
    setLive(EMPTY_LIVE);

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
    const owner = offered.find((plugin) => plugin.contributes.devices?.includes(device));
    setDiagnostics({
      ...(owner ? { pluginName: owner.name, pluginVersion: owner.version, apiVersion: owner.apiVersion } : {}),
      transport: transportLabel(device),
    });
    let initializedSettings = false;
    const runner: DeviceRunner = createDeviceRunner({
      device,
      openLink,
      onLog: (message: string) => {
        if (runnerRef.current !== runner) return;
        const line = message.length > MAX_LOG_LINE_LENGTH ? `${message.slice(0, MAX_LOG_LINE_LENGTH)}…` : message;
        setLogs((prevLogs) => [...prevLogs, line].slice(-MAX_LOG_LINES));
      },
      onSettingsErrors: (errors) => {
        if (runnerRef.current === runner) setSettingsErrors(errors);
      },
      onSettingsPending: (pending) => {
        if (runnerRef.current === runner) setSettingsPending(pending);
      },
      onSettings: (values) => {
        if (runnerRef.current !== runner) return;
        settingsRef.current = values;
        setSettingsState(values);
      },
      onProgress: (progress) => {
        if (runnerRef.current === runner) setLive((prev) => ({ ...prev, progress }));
      },
      onReadouts: (readouts) => {
        if (runnerRef.current === runner) setLive((prev) => ({ ...prev, readouts }));
      },
      onReadComplete: (durationMs) => {
        if (runnerRef.current === runner) setLive((prev) => ({ ...prev, lastReadMs: durationMs }));
      },
      onStatus: (nextStatus: DeviceStatus) => {
        if (runnerRef.current !== runner) return;
        if (nextStatus.phase === 'ready') {
          if (pendingNoticeRef.current) {
            const noticedStatus: DeviceStatus = { ...nextStatus, error: pendingNoticeRef.current };
            statusRef.current = noticedStatus;
            setStatus(noticedStatus);
          } else {
            statusRef.current = nextStatus;
            setStatus(nextStatus);
          }
          if (!initializedSettings) {
            initializedSettings = true;
            runner.updateSettings(settingsRef.current);
          }
          return;
        } else if (nextStatus.phase === 'idle') {
          settingsRef.current = {};
          setSettingsState({});
          setSettingsErrors({});
          setSettingsPending(false);
          setActiveDevice(null);
        } else if (nextStatus.phase === 'error') {
          unmarkCurrentLiveFile(true);
          setSettingsErrors({});
          setSettingsPending(false);
          setLogs((prevLogs) => [...prevLogs, `Error: ${nextStatus.error ?? 'Device error.'}`.slice(0, MAX_LOG_LINE_LENGTH)]
            .slice(-MAX_LOG_LINES));
        }
        statusRef.current = nextStatus;
        setStatus(nextStatus);
      },
      onReading: (reading) => {
        if (runnerRef.current !== runner || pausedByMissingFileRef.current) {
          return;
        }

        const shapeKey = readingShapeKey(reading);
        const latest = reading.kind === 'network'
          ? { kind: 'network' as const, network: networkFromReading(reading.network), meta: metadataFromReading(reading.network) }
          : reading;
        const currentTracker = liveFileRef.current;

        if (currentTracker && currentTracker.shapeKey === shapeKey) {
          const fileId = currentTracker.fileId;
          workspaceRef.current.historyDispatch({
            type: 'change',
            command: {
              slice: 'files',
              action: latest.kind === 'network' ? {
                type: 'UPDATE_LIVE_NETWORK',
                payload: {
                  fileId,
                  network: latest.network,
                  meta: latest.meta,
                },
              } : {
                type: 'UPDATE_LIVE_TRACES',
                payload: { fileId, reading: pluginTracesToFile(latest, fileId) },
              },
            },
          });
          currentTracker.lastReading = latest;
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

        const baseName = reading.kind === 'network' ? reading.network.name : reading.name;
        const usedNames = new Set([
          ...workspaceRef.current.state.files.files.map((file) => file.fileName),
          ...pendingNamesRef.current,
        ]);
        const extension = reading.kind === 'network' ? `.s${reading.network.ports}p` : '';
        const fileName = freeFileName(baseName, extension, usedNames);
        pendingNamesRef.current.add(fileName);
        const newFileId = allocateFileId('device-live');
        const parsed: ParsedFile = latest.kind === 'traces' ? pluginTracesToFile(latest, newFileId, fileName) : {
          format: 'touchstone',
          meta: latest.meta,
          touchstoneNetwork: latest.network,
          traces: [],
          datasets: [buildNetworkDatasetFromTouchstone(latest.network, fileName, newFileId)],
          displayTraces: [],
        };

        const dispatchedAtRevision = workspaceRef.current.state.revision;
        liveFileRef.current = {
          fileId: newFileId,
          shapeKey,
          baseName,
          lastReading: latest,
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

    runnerPluginId.current = owner?.id ?? null;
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

  const action = useCallback(async (id: string, settingsAtClick?: FormValues, statusAtClick?: DeviceStatus): Promise<void> => {
    const runner = runnerRef.current;
    if (!runner) return;
    const current = statusRef.current;
    // A confirmation dialog can stay open while settings or the device state change.
    const refusal = current.phase !== 'ready'
      ? 'The device became busy while the action was waiting. Run it again when the device is ready.'
      : statusAtClick !== undefined && (statusAtClick.identity !== current.identity || statusAtClick.panel !== current.panel)
        ? 'The device or panel changed while the action was waiting. Check the action and run it again.'
        : settingsAtClick !== undefined && !sameValues(settingsAtClick, settingsRef.current)
          ? 'Settings changed while the action was waiting for confirmation. Check them and run it again.'
          : null;
    if (refusal) {
      if (current.phase === 'ready') {
        const noticed: DeviceStatus = { ...current, error: refusal };
        statusRef.current = noticed;
        setStatus(noticed);
      } else {
        setLogs((prevLogs) => [...prevLogs, refusal].slice(-MAX_LOG_LINES));
      }
      return;
    }
    setStatus(clearReadyError);
    await runner.action(id, settingsRef.current);
  }, []);

  const capture = useCallback((): void => {
    const tracker = liveFileRef.current;
    if (!tracker) return;

    const liveFile = workspaceRef.current.state.files.files.find(
      (file) => String(file.id) === tracker.fileId,
    );
    const timestamp = formatLocalCaptureTime(new Date());
    const usedNames = new Set([
      ...workspaceRef.current.state.files.files.map((file) => file.fileName),
      ...pendingNamesRef.current,
    ]);
    const latest = tracker.lastReading;
    const network = liveFile?.touchstoneNetwork ?? (latest.kind === 'network' ? latest.network : undefined);
    const extension = network ? `.s${network.portCount}p` : '';
    const fileName = freeFileName(`${tracker.baseName} captured ${timestamp}`, extension, usedNames);
    pendingNamesRef.current.add(fileName);
    const captureFileId = allocateFileId('device-capture');

    const parsed: ParsedFile = latest.kind === 'traces' ? pluginTracesToFile(latest, captureFileId, fileName) : {
      format: 'touchstone',
      meta: liveFile ? { ...liveFile.meta } : {
        Format: 'Live device',
        'Port Count': String(latest.network.portCount),
        'Data Format': latest.network.dataFormat,
        'Frequency Unit': latest.network.freqUnit,
        Reference: String(latest.network.referenceOhms[0] ?? 50),
      },
      touchstoneNetwork: network,
      traces: [],
      datasets: [buildNetworkDatasetFromTouchstone(network ?? latest.network, fileName, captureFileId)],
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
      settingsPending,
      diagnostics,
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
      settingsPending,
      diagnostics,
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

  return (
    <DeviceContext.Provider value={value}>
      <DeviceLiveContext.Provider value={live}>{children}</DeviceLiveContext.Provider>
    </DeviceContext.Provider>
  );
}

/** Readouts and read timing of the connected device; empty when idle. */
export function useDeviceLive(): DeviceLiveValue {
  return useContext(DeviceLiveContext);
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
