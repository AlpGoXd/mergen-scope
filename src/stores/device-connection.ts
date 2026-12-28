import type { FileMetadata, ParsedFile } from '../types/file';
import type { DeviceDefinition, FormSchema, FormValues, PluginDefinition } from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import { createDeviceRunner } from '../domain/device-runner';
import type { DeviceRunner, DeviceStatus } from '../domain/device-runner';
import type { ReadoutValues } from '../domain/plugin-form';
import type { PluginProgress } from '../domain/plugin-results';
import { buildNetworkDatasetFromTouchstone } from '../domain/dataset-builders';
import { INCOMPLETE_META, makeLivePreview, networkCurves, traceCurves } from '../domain/live-preview';
import type { LivePreviewStore } from '../domain/live-preview';
import { pluginTracesToFile } from '../domain/plugin-conversion';
import { metadataFromReading, networkFromReading, continuesReading, readingShape } from '../domain/plugin-reading';
import type { NormalizedPluginData, ReadingShape } from '../domain/plugin-reading';
import { openLink } from '../plugins/links/open-link';
import { resolveSerialBaudRate } from '../domain/plugin-settings';
import { PortNotChosen } from '../plugins/links/serial-link';
import type { SerialChoice } from '../plugins/links/serial-link';
import type { useAggregateWorkspace } from './aggregate-workspace-store';
import type { FileAction } from './file-store';
import type { usePaneLimit } from './pane-store';

type Workspace = ReturnType<typeof useAggregateWorkspace>;

/** What the host knows about a device, for the Log view. No payloads or plugin source. */
export interface DeviceDiagnostics {
  readonly pluginName?: string;
  readonly pluginVersion?: string;
  readonly apiVersion?: number;
  /** 'No connection', the serial speed or the loopback address the host opened. */
  readonly transport: string;
}

export interface DeviceConnectionState {
  readonly status: DeviceStatus;
  readonly logs: readonly string[];
  readonly settings: FormValues;
  /** Selected serial speed for serial devices; undefined for other transports. */
  readonly baudRate?: number;
  readonly settingsErrors: Readonly<Record<string, string>>;
  /** True while an asynchronous settings check for the visible settings is running. */
  readonly settingsPending: boolean;
  /** The file that shows this device's data. It stays with the device after a failure, so a reconnect can continue it. */
  readonly liveFileId: string | null;
  /** The live file has a complete reading, so Capture has something to copy. */
  readonly hasReading: boolean;
  /** The running read is showing its points as they come in. */
  readonly drawing: boolean;
}

/** Values that change with every reading. Kept apart so only the device's own card re-renders. */
export interface DeviceLiveValue {
  readonly readouts: ReadoutValues;
  readonly progress?: PluginProgress;
  /** Duration of the last successful read in milliseconds. */
  readonly lastReadMs: number | null;
  /** Why the last read gave no data, for example 'No trigger'. Null once data arrives. */
  readonly noReading: string | null;
}

export interface DeviceConnection {
  readonly device: DeviceDefinition;
  readonly pluginId: string | null;
  readonly diagnostics: DeviceDiagnostics;
  getState(): DeviceConnectionState;
  getLive(): DeviceLiveValue;
  subscribeLive(listener: () => void): () => void;
  /** Connect, or connect again. Waits for `earlier`, the previous connection to this device. */
  open(earlier: Promise<unknown> | undefined): Promise<void>;
  /** What a later connection to this device needs to go on with the same data. */
  getData(): DeviceData | null;
  /** Release the data to the Files list and close the device. */
  close(): Promise<void>;
  /** Compare the live file with the workspace after each change to it. */
  syncWorkspace(): void;
  readOnce(settings?: FormValues): Promise<void>;
  start(settings?: FormValues): void;
  pause(): void;
  setSettings(settings: FormValues): void;
  /** Pick another serial speed. Reconnects on the same port when active; on the error card, applies on the next Reconnect. */
  setBaudRate(baudRate: number): Promise<void>;
  /**
   * Run a panel action with the visible settings. Pass the settings seen when the user clicked
   * to refuse the action if they changed while a confirmation was open.
   */
  action(id: string, settingsAtClick?: FormValues, statusAtClick?: DeviceStatus): Promise<void>;
  capture(): void;
}

export interface DeviceConnectionHost {
  workspace(): Workspace;
  maxGrid(): ReturnType<typeof usePaneLimit>['maxGrid'];
  allocateFileId(prefix: string): string;
  /** Names of files opened by any device that the workspace does not show yet. */
  readonly pendingNames: Set<string>;
  /** Readings still being measured, for the charts. */
  readonly previews: LivePreviewStore;
  /** The data of an earlier connection to this device, if any. */
  readonly earlierData: DeviceData | null;
  /** The settings of an earlier connection to this device, if any. */
  readonly earlierSettings: FormValues;
  /** Remembered serial baud rate for this device, if any. */
  readonly earlierBaudRate?: number;
  /** Current plugin settings for the owning plugin, read on each connect. */
  readonly getPluginSettings?: () => FormValues;
  /** Latest remembered panel values for this device, read on each connect. */
  readonly getRememberedSettings?: () => FormValues;
  /** Persist valid, non-linked panel values for this device. */
  readonly onRememberSettings?: (panel: FormSchema, values: FormValues) => void;
  /** Persist a picked serial baud rate for this device. */
  readonly onRememberBaudRate?: (baudRate: number) => void;
  /** False once the device was turned off, removed or replaced. */
  isAvailable(device: DeviceDefinition): boolean;
  onChange(): void;
  /** The connection ended by itself. */
  onEnded(): void;
}

interface LiveFileTracker {
  readonly fileId: string;
  /** File IDs are unique within one workspace only: opening a saved one can bring back the same ID. */
  readonly workspace: object | undefined;
  shape: ReadingShape;
  readonly baseName: string;
  /** The last complete reading; null while the first one is being measured. */
  lastReading: { kind: 'network'; network: TouchstoneNetwork; meta: FileMetadata } | Extract<NormalizedPluginData, { kind: 'traces' }> | null;
  /** False after the device failed: the file is no longer marked live. */
  attached: boolean;
  /** Taken over from an earlier connection, and no reading has come in yet. */
  resumed?: boolean;
  seenInState: boolean;
  dispatchedAtRevision: number;
}

/** The file a device wrote, as it was when the device let go of it. */
export interface DeviceData {
  readonly tracker: Readonly<LiveFileTracker>;
  readonly fileName: string;
}

/** Go on with the earlier file while it is still the device's own: in the same workspace and not renamed, which means keep. */
function resumedTracker(data: DeviceData | null, { state }: Workspace): LiveFileTracker | null {
  if (!data || state.workspaceIdentity !== data.tracker.workspace) return null;
  const file = state.files.files.find((item) => String(item.id) === data.tracker.fileId);
  return file?.fileName === data.fileName ? { ...data.tracker, attached: false, resumed: true } : null;
}

const MAX_LOG_LINES = 100;
const MAX_LOG_LINE_LENGTH = 500;
export const EMPTY_DEVICE_LIVE: DeviceLiveValue = { readouts: {}, lastReadMs: null, noReading: null };

function sameValues(a: FormValues, b: FormValues): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

function transportLabel(device: DeviceDefinition, baudRate?: number): string {
  switch (device.transport.kind) {
    case 'none': return 'No connection';
    case 'serial': return `USB serial, ${resolveSerialBaudRate(device.transport.baudRate, baudRate)} baud`;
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

function clearReadyError(status: DeviceStatus): DeviceStatus {
  if (status.phase !== 'ready' || !status.error) return status;
  const { error: _error, ...rest } = status;
  return rest;
}

/** One device with its own session, settings, log and live file. Connections never touch each other's state. */
export function createDeviceConnection(
  device: DeviceDefinition,
  owner: PluginDefinition | undefined,
  host: DeviceConnectionHost,
): DeviceConnection {
  let tracker = resumedTracker(host.earlierData, host.workspace());
  const initialBaudRate = device.transport.kind === 'serial'
    ? resolveSerialBaudRate(device.transport.baudRate, host.earlierBaudRate)
    : undefined;
  let state: DeviceConnectionState = {
    status: { phase: 'connecting' }, logs: [], settings: host.earlierSettings,
    ...(initialBaudRate !== undefined ? { baudRate: initialBaudRate } : {}),
    settingsErrors: {}, settingsPending: false,
    liveFileId: tracker?.fileId ?? null, hasReading: !!tracker?.lastReading, drawing: false,
  };
  let live = EMPTY_DEVICE_LIVE;
  const liveListeners = new Set<() => void>();
  let runner: DeviceRunner | null = null;
  let closing: Promise<void> | undefined;
  /** Increases with every open and close, so an overtaken one stops. */
  let sequence = 0;
  /** The points so far of a first reading, kept in case it never finishes. */
  let unfinished: NormalizedPluginData | null = null;
  let pausedByMissingFile = false;
  let pendingNotice: string | null = null;
  const serialChoice: SerialChoice = {};
  let wasReady = false;

  function makeDiagnostics(baudRate?: number): DeviceDiagnostics {
    return {
      ...(owner ? { pluginName: owner.name, pluginVersion: owner.version, apiVersion: owner.apiVersion } : {}),
      transport: transportLabel(device, baudRate),
    };
  }
  let diagnostics: DeviceDiagnostics = makeDiagnostics(initialBaudRate);

  function update(patch: Partial<DeviceConnectionState>): void {
    state = { ...state, ...patch };
    host.onChange();
  }

  function updateLive(patch: Partial<DeviceLiveValue> | null): void {
    live = patch ? { ...live, ...patch } : EMPTY_DEVICE_LIVE;
    for (const listener of liveListeners) listener();
  }

  function addLog(line: string): void {
    const text = line.length > MAX_LOG_LINE_LENGTH ? `${line.slice(0, MAX_LOG_LINE_LENGTH)}…` : line;
    update({ logs: [...state.logs, text].slice(-MAX_LOG_LINES) });
  }

  function dispatchFile(action: FileAction): void {
    host.workspace().historyDispatch({ type: 'change', command: { slice: 'files', action } });
  }

  /** The running read ended early. Go back to the last complete reading, or keep the points of a first one, marked as incomplete. */
  function dropPreview(): void {
    if (!tracker) return;
    const { fileId } = tracker;
    host.previews.set(fileId, null);
    const reading = unfinished;
    unfinished = null;
    if (!reading) return;
    if (reading.kind === 'network') {
      const meta = { ...metadataFromReading(reading.network), ...INCOMPLETE_META };
      dispatchFile({ type: 'UPDATE_LIVE_NETWORK', payload: { fileId, network: networkFromReading(reading.network), meta } });
    } else {
      const file = pluginTracesToFile(reading, fileId);
      dispatchFile({ type: 'UPDATE_LIVE_TRACES', payload: { fileId, reading: { ...file, meta: { ...file.meta, ...INCOMPLETE_META } } } });
    }
    addLog('The first reading did not finish. The points measured so far were kept.');
  }

  function detachLiveFile(): void {
    if (!tracker?.attached) return;
    const { fileId } = tracker;
    tracker.attached = false;
    dropPreview();
    dispatchFile({ type: 'SET_LIVE_FILE', payload: { fileId, live: false } });
  }

  function usedNames(): Set<string> {
    return new Set([...host.workspace().state.files.files.map((file) => file.fileName), ...host.pendingNames]);
  }

  function openFile(source: 'device' | 'capture', fileId: string, fileName: string, parsed: ParsedFile): void {
    host.pendingNames.add(fileName);
    host.workspace().historyDispatch({
      type: 'change',
      command: { slice: 'open-data', source, inputs: [{ id: fileId, name: fileName, text: '', parsed }], maxGrid: host.maxGrid() },
    });
  }

  function closeRunner(): Promise<void> | undefined {
    const ending = runner;
    if (!ending) return closing;
    // Cleared first: the runner reports 'idle' while it closes, which must not end this connection.
    runner = null;
    const done = ending.disconnect();
    closing = done;
    void done.finally(() => { if (closing === done) closing = undefined; });
    return done;
  }

  function pauseForMissingFile(notice: string): void {
    pausedByMissingFile = true;
    pendingNotice = notice;
    if (tracker) host.previews.set(tracker.fileId, null);
    unfinished = null;
    tracker = null;
    runner?.pause();
    update({
      liveFileId: null,
      hasReading: false,
      drawing: false,
      ...(state.status.phase === 'ready' ? { status: { ...state.status, error: notice } } : {}),
    });
  }

  function noteNoReading(noReading: string | null): void {
    if (live.noReading !== noReading) updateLive({ noReading });
  }

  function receiveReading(reading: NormalizedPluginData): void {
    noteNoReading(null);
    showReading(reading, false);
    if (tracker) host.previews.set(tracker.fileId, null);
    unfinished = null;
    showReadingState(false);
  }

  /** Draw the points measured so far. The workspace keeps the last complete reading. */
  function receivePartial(reading: NormalizedPluginData, endX: number | undefined): void {
    const isNew = !tracker?.attached || !continuesReading(tracker.shape, readingShape(reading));
    if (isNew) showReading(reading, true);
    if (!tracker) return;
    const { fileId, lastReading } = tracker;
    if (!lastReading) unfinished = reading;
    const file = host.workspace().state.files.files.find((item) => String(item.id) === fileId);
    const curves = reading.kind === 'traces' ? traceCurves(reading, fileId)
      : file ? networkCurves(file, networkFromReading(reading.network)) : new Map();
    const previousStart = (lastReading?.kind === 'network' ? lastReading.network.samples[0]?.freq : lastReading?.traces[0]?.x[0]) ?? null;
    host.previews.set(fileId, makeLivePreview(curves, endX, previousStart));
    showReadingState(true);
  }

  /** `partial`: only the first points of a new reading, which opens its file. */
  function showReading(reading: NormalizedPluginData, partial: boolean): void {
    const shape = readingShape(reading);
    const latest = reading.kind === 'network'
      ? { kind: 'network' as const, network: networkFromReading(reading.network), meta: metadataFromReading(reading.network) }
      : reading;

    const baseName = reading.kind === 'network' ? reading.network.name : reading.name;
    const { workspaceIdentity } = host.workspace().state;
    // After connecting again, another name means another measurement.
    if (tracker && tracker.workspace === workspaceIdentity && !(tracker.resumed && tracker.baseName !== baseName) && continuesReading(tracker.shape, shape)) {
      const { fileId } = tracker;
      tracker.resumed = false;
      if (!tracker.attached) {
        // The device failed and is back: continue the same file.
        tracker.attached = true;
        tracker.seenInState = false;
        tracker.dispatchedAtRevision = host.workspace().state.revision;
        dispatchFile({ type: 'SET_LIVE_FILE', payload: { fileId, live: true } });
      }
      if (partial) return;
      dispatchFile(latest.kind === 'network'
        ? { type: 'UPDATE_LIVE_NETWORK', payload: { fileId, network: latest.network, meta: latest.meta } }
        : { type: 'UPDATE_LIVE_TRACES', payload: { fileId, reading: pluginTracesToFile(latest, fileId) } });
      tracker.lastReading = latest;
      tracker.shape = shape;
      return;
    }

    detachLiveFile();
    const extension = reading.kind === 'network' ? `.s${reading.network.ports}p` : '';
    const fileName = freeFileName(baseName, extension, usedNames());
    const fileId = host.allocateFileId('device-live');
    const opened: ParsedFile = latest.kind === 'traces' ? pluginTracesToFile(latest, fileId, fileName) : {
      format: 'touchstone',
      meta: latest.meta,
      touchstoneNetwork: latest.network,
      traces: [],
      datasets: [buildNetworkDatasetFromTouchstone(latest.network, fileName, fileId)],
      displayTraces: [],
    };
    tracker = {
      fileId, workspace: workspaceIdentity, shape, baseName, lastReading: partial ? null : latest, attached: true, seenInState: false,
      dispatchedAtRevision: host.workspace().state.revision,
    };
    const parsed = partial ? { ...opened, meta: { ...opened.meta, ...INCOMPLETE_META } } : opened;
    update({ liveFileId: fileId });
    openFile('device', fileId, fileName, parsed);
    dispatchFile({ type: 'SET_LIVE_FILE', payload: { fileId, live: true } });
  }

  function showReadingState(drawing: boolean): void {
    const hasReading = !!tracker?.lastReading;
    if (state.drawing !== drawing || state.hasReading !== hasReading) update({ drawing, hasReading });
  }

  function createRunner(): DeviceRunner {
    let initializedSettings = false;
    /** Ignore everything a replaced runner still reports. */
    const current = <A extends readonly unknown[]>(handle: (...args: A) => void) => (...args: A): void => {
      if (runner === created) handle(...args);
    };
    const pluginSettings = host.getPluginSettings?.();
    const activeBaudRate = state.baudRate;
    diagnostics = makeDiagnostics(activeBaudRate);
    const created: DeviceRunner = createDeviceRunner({
      device,
      ...(activeBaudRate !== undefined ? { baudRate: activeBaudRate } : {}),
      pluginSettingsSchema: owner?.settings,
      pluginSettings,
      async openLink(transport, onLost, signal) {
        try {
          return await openLink(transport, onLost, signal, serialChoice);
        } catch (error) {
          // Closing the browser's list of ports on the first try means "never mind", not a failure.
          if (error instanceof PortNotChosen && !wasReady) host.onEnded();
          throw error;
        }
      },
      earlierSettings: host.getRememberedSettings ? host.getRememberedSettings() : state.settings,
      onLog: current(addLog),
      onSettingsErrors: current((settingsErrors) => update({ settingsErrors })),
      onSettingsPending: current((settingsPending) => update({ settingsPending })),
      onSettings: current((settings) => update({ settings })),
      onProgress: current((progress) => updateLive({ progress })),
      onReadouts: current((readouts) => updateLive({ readouts })),
      onReadComplete: current((lastReadMs) => updateLive({ lastReadMs })),
      onNoReading: current((reason) => {
        dropPreview();
        showReadingState(false);
        noteNoReading(reason);
      }),
      onStatus: current((status) => {
        if (status.phase === 'ready') {
          wasReady = true;
          update({ status: pendingNotice ? { ...status, error: pendingNotice } : status });
          if (!initializedSettings) {
            initializedSettings = true;
            created.updateSettings(state.settings);
          }
        } else if (status.phase === 'idle') {
          host.onEnded();
        } else if (status.phase === 'error') {
          detachLiveFile();
          update({ status, settingsErrors: {}, settingsPending: false, drawing: false });
          addLog(`Error: ${status.error ?? 'Device error.'}`);
        } else {
          update({ status });
        }
      }),
      onReading: current((reading) => { if (!pausedByMissingFile) receiveReading(reading); }),
      onPartialReading: current((reading, endX) => { if (!pausedByMissingFile) receivePartial(reading, endX); }),
    });
    return created;
  }

  /** A read or start by the user: forget the notice about a removed file. */
  /** Reading again after every trace was closed means the user wants to see them. */
  function showClosedTraces(): void {
    if (!tracker) return;
    const { fileId } = tracker;
    const file = host.workspace().state.files.files.find((item) => String(item.id) === fileId);
    if (file && (file.displayTraces ?? []).every((display) => display.hidden)) {
      host.workspace().historyDispatch({ type: 'change', command: { slice: 'plotTraces', fileId } });
    }
  }

  function prepareToRead(settings: FormValues | undefined): void {
    if (state.status.phase !== 'ready') return;
    pausedByMissingFile = false;
    pendingNotice = null;
    noteNoReading(null);
    update({
      status: clearReadyError(state.status),
      ...(settings !== undefined ? { settings, settingsErrors: {} } : {}),
    });
  }

  async function openConnection(earlier: Promise<unknown> | undefined): Promise<void> {
    const run = ++sequence;
    pausedByMissingFile = false;
    pendingNotice = null;
    detachLiveFile();
    updateLive(null);
    update({ status: { phase: 'connecting' }, settingsErrors: {}, settingsPending: false, drawing: false });
    await Promise.all([closeRunner(), earlier]);
    if (run !== sequence) return;
    if (!host.isAvailable(device)) {
      host.onEnded();
      return;
    }
    runner = createRunner();
    await runner.connect();
  }

  return {
    device,
    pluginId: owner?.id ?? null,
    get diagnostics() {
      return diagnostics;
    },
    getState: () => state,
    getLive: () => live,
    subscribeLive(listener) {
      liveListeners.add(listener);
      return () => { liveListeners.delete(listener); };
    },
    open: openConnection,
    getData() {
      const { state: workspace } = host.workspace();
      const file = tracker && workspace.files.files.find((item) => String(item.id) === tracker?.fileId);
      return tracker && file && tracker.workspace === workspace.workspaceIdentity ? { tracker, fileName: file.fileName } : null;
    },
    async close() {
      sequence += 1;
      detachLiveFile();
      tracker = null;
      await closeRunner();
    },
    syncWorkspace() {
      if (!tracker) return;
      const { fileId, workspace } = tracker;
      const { files, revision, ui, workspaceIdentity } = host.workspace().state;
      const inFiles = workspace === workspaceIdentity && files.files.some((file) => String(file.id) === fileId);
      if (!tracker.attached) {
        if (inFiles) return;
        tracker = null;
        update({ liveFileId: null, hasReading: false, drawing: false });
      } else if (inFiles && (files.liveFileIds ?? []).includes(fileId)) {
        tracker.seenInState = true;
      } else if (tracker.seenInState) {
        pauseForMissingFile('Live data was removed; measurement paused.');
      } else if (revision > tracker.dispatchedAtRevision) {
        pauseForMissingFile(ui.paneAssignmentWarning?.message ?? 'Could not show the live data; measurement paused.');
      }
    },
    async readOnce(settings) {
      if (settings !== undefined) host.onRememberSettings?.(state.status.panel ?? device.panel ?? {}, settings);
      prepareToRead(settings);
      showClosedTraces();
      await runner?.readOnce(settings ?? state.settings);
    },
    start(settings) {
      if (settings !== undefined) host.onRememberSettings?.(state.status.panel ?? device.panel ?? {}, settings);
      prepareToRead(settings);
      showClosedTraces();
      runner?.start(settings ?? state.settings);
    },
    pause() {
      runner?.pause();
    },
    setSettings(settings) {
      host.onRememberSettings?.(state.status.panel ?? device.panel ?? {}, settings);
      update({ settings, settingsErrors: {} });
      runner?.updateSettings(settings);
    },
    async setBaudRate(baudRate) {
      if (device.transport.kind !== 'serial') return;
      const resolved = resolveSerialBaudRate(device.transport.baudRate, baudRate);
      if (resolved === state.baudRate) return;
      host.onRememberBaudRate?.(resolved);
      update({ baudRate: resolved });
      if (state.status.phase !== 'error' && state.status.phase !== 'idle') {
        await openConnection(undefined);
      }
    },
    async action(id, settingsAtClick, statusAtClick) {
      if (!runner) return;
      const { status } = state;
      // A confirmation dialog can stay open while settings or the device state change.
      const refusal = status.phase !== 'ready'
        ? 'The device became busy while the action was waiting. Run it again when the device is ready.'
        : statusAtClick !== undefined && (statusAtClick.identity !== status.identity || statusAtClick.panel !== status.panel)
          ? 'The device or panel changed while the action was waiting. Check the action and run it again.'
          : settingsAtClick !== undefined && !sameValues(settingsAtClick, state.settings)
            ? 'Settings changed while the action was waiting for confirmation. Check them and run it again.'
            : null;
      if (refusal) {
        if (status.phase === 'ready') update({ status: { ...status, error: refusal } });
        else addLog(refusal);
        return;
      }
      update({ status: clearReadyError(status) });
      await runner.action(id, state.settings);
    },
    capture() {
      if (!tracker?.lastReading) return;
      const { fileId, lastReading: latest, baseName } = tracker;
      const liveFile = host.workspace().state.files.files.find((file) => String(file.id) === fileId);
      const network = liveFile?.touchstoneNetwork ?? (latest.kind === 'network' ? latest.network : undefined);
      const extension = network ? `.s${network.portCount}p` : '';
      const fileName = freeFileName(`${baseName} captured ${formatLocalCaptureTime(new Date())}`, extension, usedNames());
      const captureId = host.allocateFileId('device-capture');
      // A capture shows what the device shows, unless everything is closed.
      const shown = new Set(liveFile?.traces.map((trace) => trace.name));
      const closed = latest.kind === 'traces' && shown.size > 0
        ? (index: number) => !shown.has(`${fileId}:plugin:${latest.traces[index]?.id ?? ''}`) : undefined;
      openFile('capture', captureId, fileName, latest.kind === 'traces' ? pluginTracesToFile(latest, captureId, fileName, closed) : {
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
        datasets: [buildNetworkDatasetFromTouchstone(network ?? latest.network, fileName, captureId)],
        displayTraces: [],
      });
    },
  };
}
