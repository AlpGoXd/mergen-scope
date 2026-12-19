import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ParsedFile } from '../types/file';
import type {
  DeviceReading,
  DeviceTransport,
  FormValues,
  MessageLink,
  PluginDefinition,
  SerialLink,
} from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import { createDeviceRunner } from '../domain/device-runner';
import type { DeviceRunner, DeviceStatus } from '../domain/device-runner';
import { buildNetworkDatasetFromTouchstone } from '../domain/dataset-builders';
import { copyName } from '../domain/open-files-plan';
import { defaultFormValues } from '../domain/plugin-form';
import { metadataFromReading, networkFromReading } from '../domain/plugin-reading';
import { BUILTIN_PLUGINS, findDevice } from '../plugins/registry';
import { useAggregateWorkspace } from './aggregate-workspace-store';
import { usePaneLimit } from './pane-store';

export interface DeviceContextValue {
  readonly status: DeviceStatus;
  readonly logs: readonly string[];
  readonly settings: FormValues;
  readonly liveFileId: string | null;
  connect(deviceId: string): Promise<void>;
  readOnce(settings?: FormValues): Promise<void>;
  start(settings?: FormValues): void;
  pause(): void;
  setSettings(settings: FormValues): void;
  action(id: string): Promise<void>;
  capture(): void;
  disconnect(): Promise<void>;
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

const DeviceContext = createContext<DeviceContextValue | null>(null);

function formatLocalCaptureTime(now: Date): string {
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}-${mm}-${ss}`;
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
  plugins = BUILTIN_PLUGINS,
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

  const pluginsRef = useRef(plugins);
  pluginsRef.current = plugins;

  const [status, setStatus] = useState<DeviceStatus>({ phase: 'idle' });
  const statusRef = useRef<DeviceStatus>(status);
  statusRef.current = status;
  const [logs, setLogs] = useState<readonly string[]>([]);
  const [settings, setSettingsState] = useState<FormValues>({});
  const [liveFileId, setLiveFileId] = useState<string | null>(null);

  const runnerRef = useRef<DeviceRunner | null>(null);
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
      const runner = runnerRef.current;
      runnerRef.current = null;
      unmarkCurrentLiveFile(false);
      void runner?.disconnect();
    };
  }, [unmarkCurrentLiveFile]);

  const connect = useCallback(async (deviceId: string): Promise<void> => {
    const seq = ++connectSeqRef.current;
    pausedByMissingFileRef.current = false;
    pendingNoticeRef.current = null;

    const prev = runnerRef.current;
    runnerRef.current = null;
    unmarkCurrentLiveFile(true);
    await prev?.disconnect();

    if (seq !== connectSeqRef.current) {
      return;
    }

    const device = findDevice(pluginsRef.current, deviceId);
    if (!device) {
      setSettingsState({});
      const errorStatus: DeviceStatus = { phase: 'error', error: `Unknown device '${deviceId}'.` };
      statusRef.current = errorStatus;
      setStatus(errorStatus);
      return;
    }

    let initializedSettings = false;
    const runner: DeviceRunner = createDeviceRunner({
      device,
      openLink: async (transport: DeviceTransport): Promise<null | SerialLink | MessageLink> => {
        if (transport.kind === 'none') {
          return null;
        }
        throw new Error('This connection type is not available yet.');
      },
      onLog: (message: string) => {
        if (runnerRef.current !== runner) return;
        setLogs((prevLogs) => [...prevLogs, message].slice(-MAX_LOG_LINES));
      },
      onStatus: (nextStatus: DeviceStatus) => {
        if (runnerRef.current !== runner) return;
        if (nextStatus.phase === 'ready') {
          if (!initializedSettings) {
            initializedSettings = true;
            setSettingsState(defaultFormValues(nextStatus.panel ?? {}));
          }
          if (pendingNoticeRef.current) {
            const noticedStatus: DeviceStatus = { ...nextStatus, error: pendingNoticeRef.current };
            statusRef.current = noticedStatus;
            setStatus(noticedStatus);
            return;
          }
        } else if (nextStatus.phase === 'idle') {
          setSettingsState({});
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
        const desiredName = `${baseName}.s${reading.network.ports}p`;
        const usedNames = new Set([
          ...workspaceRef.current.state.files.files.map((file) => file.fileName),
          ...pendingNamesRef.current,
        ]);
        const fileName = usedNames.has(desiredName) ? copyName(desiredName, usedNames) : desiredName;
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

    runnerRef.current = runner;
    await runner.connect();
  }, [allocateFileId, unmarkCurrentLiveFile]);

  const readOnce = useCallback(async (nextSettings?: FormValues): Promise<void> => {
    if (statusRef.current.phase === 'ready') {
      pausedByMissingFileRef.current = false;
      pendingNoticeRef.current = null;
      if (nextSettings !== undefined) {
        setSettingsState(nextSettings);
      }
      setStatus(clearReadyError);
    }
    await runnerRef.current?.readOnce(nextSettings);
  }, []);

  const start = useCallback((nextSettings?: FormValues): void => {
    if (statusRef.current.phase === 'ready') {
      pausedByMissingFileRef.current = false;
      pendingNoticeRef.current = null;
      if (nextSettings !== undefined) {
        setSettingsState(nextSettings);
      }
      setStatus(clearReadyError);
    }
    runnerRef.current?.start(nextSettings);
  }, []);

  const pause = useCallback((): void => {
    runnerRef.current?.pause();
  }, []);

  const setSettings = useCallback((nextSettings: FormValues): void => {
    setSettingsState(nextSettings);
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
    const desiredName = `${tracker.baseName} captured ${timestamp}.s${network.portCount}p`;
    const usedNames = new Set([
      ...workspaceRef.current.state.files.files.map((file) => file.fileName),
      ...pendingNamesRef.current,
    ]);
    const fileName = usedNames.has(desiredName) ? copyName(desiredName, usedNames) : desiredName;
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

  const disconnect = useCallback(async (): Promise<void> => {
    connectSeqRef.current += 1;
    pausedByMissingFileRef.current = false;
    pendingNoticeRef.current = null;
    const runner = runnerRef.current;
    runnerRef.current = null;
    unmarkCurrentLiveFile(true);
    setSettingsState({});
    const idleStatus: DeviceStatus = { phase: 'idle' };
    statusRef.current = idleStatus;
    setStatus(idleStatus);
    await runner?.disconnect();
  }, [unmarkCurrentLiveFile]);

  const value = useMemo<DeviceContextValue>(
    () => ({
      status,
      logs,
      settings,
      liveFileId,
      connect,
      readOnce,
      start,
      pause,
      setSettings,
      action,
      capture,
      disconnect,
    }),
    [status, logs, settings, liveFileId, connect, readOnce, start, pause, setSettings, action, capture, disconnect],
  );

  return <DeviceContext.Provider value={value}>{children}</DeviceContext.Provider>;
}

export function useDevice(): DeviceContextValue {
  const value = useContext(DeviceContext);
  if (!value) {
    throw new Error('useDevice must be used within a DeviceProvider');
  }
  return value;
}
