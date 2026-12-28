import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DeviceErrorKind } from '../../domain/device-runner';
import type { PluginProgress } from '../../domain/plugin-results';
import { resolveSerialBaudRate, serialBaudRateOptions } from '../../domain/plugin-settings';
import type { DeviceDiagnostics } from '../../stores/device-connection';
import { useDeviceLive, useOptionalDevices } from '../../stores/device-store';
import type { ConnectedDevice } from '../../stores/device-store';
import { Btn } from '../shared/Btn';
import { MessageBar, Select, Tooltip } from '../shared/Controls';
import { CaretDownIcon } from '../shared/Icons';
import { PluginForm } from '../shared/PluginForm';
import { ActionMenu, PanelSection } from './PanelSection';
import './device-section.css';

export const ERROR_KIND_LABEL: Readonly<Record<DeviceErrorKind, string>> = {
  connection: 'Connection problem',
  identify: 'Identification failed',
  settings: 'Settings check failed',
  read: 'Read failed',
  action: 'Action failed',
  plugin: 'Plugin error',
};

const PHASE_LABEL: Readonly<Record<string, string>> = {
  ready: 'Connected',
  reading: 'Reading',
  continuous: 'Continuous',
  action: 'Running an action',
  error: 'Error',
};

function DeviceLog({
  logs,
  diagnostics,
  phase,
  lastReadMs,
}: {
  readonly logs: readonly string[];
  readonly diagnostics: DeviceDiagnostics | null;
  readonly phase: string;
  readonly lastReadMs: number | null;
}) {
  const plugin = diagnostics?.pluginName
    ? `${diagnostics.pluginName}${diagnostics.pluginVersion ? ` ${diagnostics.pluginVersion}` : ''}`
      + `${diagnostics.apiVersion !== undefined ? ` · API ${diagnostics.apiVersion}` : ''}`
    : null;
  const lines = [
    ...(plugin ? [`Plugin: ${plugin}`] : []),
    ...(diagnostics ? [`Transport: ${diagnostics.transport}`] : []),
    `State: ${PHASE_LABEL[phase] ?? phase}`,
    ...(lastReadMs !== null ? [`Last read: ${lastReadMs} ms`] : []),
  ];
  return (
    <pre className="lp-info__raw device-section__log" aria-label="Device log">
      {`${lines.join('\n')}\n\n${logs.length > 0 ? logs.join('\n') : 'No log entries yet'}`}
    </pre>
  );
}

/** Connected devices. `renderData` draws a device's live file inside its card, so it is not also listed as a file. */
export function DeviceSection({ renderData }: { readonly renderData?: (fileId: string) => ReactNode }) {
  const hub = useOptionalDevices();
  if (!hub || hub.connections.length === 0) return null;
  const { connections, connect, disconnect, focus } = hub;
  const title = connections.length === 1 ? 'Device' : 'Devices';
  return (
    <PanelSection title={title} storageKey="devices" menuLabel="All devices" count={connections.length} openSequence={focus?.sequence} actions={[
      { label: 'Disconnect all', run: () => { for (const { device } of connections) void disconnect(device.id); } },
    ]}>
      {connections.map((connection) => (
        <DeviceCard
          key={connection.device.id}
          connection={connection}
          focusSequence={focus?.deviceId === connection.device.id ? focus.sequence : 0}
          data={connection.liveFileId !== null ? renderData?.(connection.liveFileId) : null}
          onReconnect={() => { void connect(connection.device.id); }}
          onDisconnect={() => { void disconnect(connection.device.id); }}
        />
      ))}
    </PanelSection>
  );
}

/** True once `active` has lasted `ms`, so quick work does not make the card flash. */
function useLasting(active: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!active) {
      setLasting(false);
      return;
    }
    const timer = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && lasting;
}

/** The bar and its text keep their space once a device has used them, so the card does not move with every reading. */
function BusyStatus({ label, progress, busyText, note }: {
  readonly label: string;
  readonly progress: PluginProgress | undefined;
  readonly busyText: string | undefined;
  /** Why the last read gave no data. */
  readonly note: string | undefined;
}) {
  const textId = useId();
  const text = (progress ? progress.text : busyText) || note;
  const [keepBar, setKeepBar] = useState(false);
  const [keepText, setKeepText] = useState(false);
  if (progress && !keepBar) setKeepBar(true);
  if (text && !keepText) setKeepText(true);
  if (!keepBar && !keepText) return null;
  return (
    <div>
      {keepBar ? (
        <progress
          className="device-section__progress"
          style={progress ? undefined : { visibility: 'hidden' }}
          aria-label={label}
          aria-describedby={progress && text ? textId : undefined}
          value={progress ? progress.fraction ?? undefined : 0}
          max={1}
        />
      ) : null}
      {keepText ? (
        <div id={textId} className="t-caption" style={text ? undefined : { visibility: 'hidden' }} role={progress ? undefined : 'status'}>
          {text || '\u00a0'}
        </div>
      ) : null}
    </div>
  );
}

function DeviceCard({ connection, focusSequence, data, onReconnect, onDisconnect }: {
  readonly connection: ConnectedDevice;
  readonly focusSequence: number;
  readonly data: ReactNode;
  readonly onReconnect: () => void;
  readonly onDisconnect: () => void;
}) {
  const {
    device, status, logs, settings, baudRate, settingsErrors, settingsPending, diagnostics, liveFileId, hasReading,
    readOnce, start, pause, setSettings, setBaudRate, action, capture,
  } = connection;
  const { readouts, lastReadMs, noReading, progress } = useDeviceLive(connection);
  const settingsId = useId();
  const baudRateId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const [showLog, setShowLog] = useState(false);
  const [showSettings, setShowSettings] = useState(true);
  const { phase } = status;
  const showReadingStatus = useLasting(phase === 'reading' || phase === 'action', 300);
  const showStopping = useLasting(status.stopping === true, 150);

  const baudRateOptions = device.transport.kind === 'serial'
    ? serialBaudRateOptions(device.transport.baudRate)
    : null;
  const activeBaudRate = device.transport.kind === 'serial'
    ? resolveSerialBaudRate(device.transport.baudRate, baudRate)
    : null;
  const baudRateHelp = phase === 'error'
    ? "Serial speed in bits per second. Pick the instrument's speed and press Reconnect."
    : 'Serial speed in bits per second. Changing it reconnects to this port.';
  const baudRateField = baudRateOptions !== null && activeBaudRate !== null ? (
    <>
      <label className="plugin-form__label t-label" htmlFor={baudRateId} title={baudRateHelp}>
        Baud rate
      </label>
      <div className="plugin-form__control">
        <Select
          id={baudRateId}
          aria-label="Baud rate"
          title={baudRateHelp}
          value={String(activeBaudRate)}
          onChange={(event) => { void setBaudRate(Number(event.target.value)); }}
        >
          {baudRateOptions.map((rate) => (
            <option key={rate} value={String(rate)}>{rate}</option>
          ))}
        </Select>
      </div>
    </>
  ) : null;

  useEffect(() => {
    if (focusSequence > 0) cardRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focusSequence]);

  if (phase === 'connecting' || phase === 'idle') {
    return (
      <div ref={cardRef} className="device-section__card" role="group" aria-label={device.name}>
        <div className="device-section__title-row">
          <div className="device-section__identity">
            <span className="t-card-title device-section__name">{device.name}</span>
            <span className="t-caption">Connecting…</span>
          </div>
          <Btn small title="Stop connecting" onClick={onDisconnect}>Cancel</Btn>
        </div>
        {data}
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div ref={cardRef} className="device-section__card" role="group" aria-label={device.name}>
        <div className="device-section__identity">
          <span className="t-card-title device-section__name">{device.name}</span>
          {status.errorKind ? <span className="t-caption">{ERROR_KIND_LABEL[status.errorKind]}</span> : null}
        </div>
        <MessageBar status="danger">{status.error || 'Device error.'}</MessageBar>
        {showLog && <DeviceLog logs={logs} diagnostics={diagnostics} phase={phase} lastReadMs={lastReadMs} />}
        {baudRateField ? <div className="plugin-form">{baudRateField}</div> : null}
        <div className="device-section__actions">
          <Btn variant="solid" small title="Connect again and continue the same data" onClick={onReconnect}>Reconnect</Btn>
          <Btn small title={liveFileId ? 'Remove this device; its data moves to Files' : 'Remove this device'} onClick={onDisconnect}>Disconnect</Btn>
          <Btn small variant="chip" active={showLog} title="Show what the device reported" onClick={() => setShowLog((prev) => !prev)}>Log</Btn>
        </div>
        {data}
      </div>
    );
  }

  const isReading = phase === 'reading';
  const isContinuous = phase === 'continuous';
  const isActing = phase === 'action';
  const settingsErrorValues = Object.values(settingsErrors);
  const hasSettingsErrors = settingsErrorValues.length > 0;
  const firstSettingsError = settingsErrorValues[0] ?? null;
  const schema = status.panel ?? device.panel ?? {};
  const hasSettings = baudRateField !== null || Object.keys(schema).length > 0;
  // A refused setting must stay visible, because it blocks reading.
  const settingsOpen = showSettings || hasSettingsErrors;
  const runningAction = isActing && status.action !== undefined ? schema[status.action] : undefined;
  const actionBusyText = `Running ${runningAction?.title ?? 'action'}…`;

  const readDisabled = isReading || isContinuous || isActing || hasSettingsErrors;
  const readReason = isContinuous
    ? 'Pause continuous reading first'
    : isReading
      ? 'Reading in progress'
      : isActing
        ? 'Wait for the current action to finish'
        : firstSettingsError;

  const continuousDisabled = !isContinuous && (isReading || isActing || hasSettingsErrors);
  const continuousReason = isReading
    ? 'Reading in progress'
    : isActing
      ? 'Wait for the current action to finish'
      : firstSettingsError;

  // Actions change the instrument, so they need settings that are visible, valid and checked.
  const actionDisabledReason = isContinuous
    ? 'Pause continuous reading first'
    : isReading
      ? 'Wait for the current reading to finish'
      : isActing
        ? 'Wait for the current action to finish'
        : status.actionHandler === false
          ? 'This device does not handle actions'
          : settingsPending
            ? 'Checking settings…'
            : firstSettingsError;

  // A read that takes a while can be stopped with the button that started it.
  const canStopRead = isReading && showReadingStatus;
  const readButton = canStopRead ? (
    <Btn small disabled={status.stopping} title={status.stopping ? undefined : 'Stop this reading; the last complete data stays'} onClick={pause}>
      <span className="device-section__swap" data-other="Read">Stop</span>
    </Btn>
  ) : (
    <Btn small disabled={readDisabled} title={readDisabled ? undefined : 'Take one reading with these settings'} onClick={() => void readOnce(settings)}>
      <span className="device-section__swap" data-other="Stop">Read</span>
    </Btn>
  );

  const continuousButton = (
    <Btn
      variant="chip"
      small
      active={isContinuous}
      disabled={continuousDisabled || status.stopping}
      title={status.stopping ? undefined : isContinuous
        ? 'Stop reading; the last data stays'
        : continuousDisabled ? undefined : 'Keep reading and updating the chart until you pause'}
      onClick={() => (isContinuous ? pause() : start(settings))}
    >
      <span className="device-section__swap" data-other={isContinuous ? 'Continuous' : 'Pause'}>
        {!isContinuous ? 'Continuous' : showStopping ? 'Stopping…' : 'Pause'}
      </span>
    </Btn>
  );

  const captureButton = (
    <Btn small disabled={!hasReading} title={hasReading ? 'Save a copy of the current data to Files' : undefined} onClick={() => capture()}>
      Capture
    </Btn>
  );

  return (
    <div ref={cardRef} className="device-section__card" role="group" aria-label={device.name} data-context-menu>
      <div className="device-section__title-row">
        {hasSettings ? (
          <button
            type="button"
            className="device-section__fold"
            aria-label={`${settingsOpen ? 'Hide' : 'Show'} ${device.name} settings`}
            aria-expanded={settingsOpen}
            aria-controls={settingsId}
            title={settingsOpen ? 'Hide the settings' : 'Show the settings'}
            onClick={() => setShowSettings(!settingsOpen)}
          >
            <CaretDownIcon size={10} />
          </button>
        ) : null}
        <div className="device-section__identity">
          <span className="t-card-title device-section__name">{status.identity?.model ?? device.name}</span>
          {status.identity?.firmware ? (
            <span className="t-caption">{status.identity.firmware}</span>
          ) : null}
        </div>
        <ActionMenu label="Device actions" title="Show the log or disconnect" actions={[
          { label: showLog ? 'Hide log' : 'Log', run: () => setShowLog((prev) => !prev) },
          { label: 'Disconnect', run: onDisconnect },
        ]} />
      </div>

      {showLog && <DeviceLog logs={logs} diagnostics={diagnostics} phase={phase} lastReadMs={lastReadMs} />}

      <div id={settingsId} hidden={!settingsOpen}>
        <PluginForm
          schema={schema}
          values={settings}
          errors={settingsErrors}
          actionDisabledReason={actionDisabledReason}
          readouts={readouts}
          leading={baudRateField}
          onChange={setSettings}
          onAction={(id, values) => action(id, values, status)}
        />
      </div>

      <div className="device-section__actions">
        {readDisabled && readReason && !canStopRead ? <Tooltip text={readReason}>{readButton}</Tooltip> : readButton}
        {continuousDisabled && continuousReason ? (
          <Tooltip text={continuousReason}>{continuousButton}</Tooltip>
        ) : (
          continuousButton
        )}
        {!hasReading ? <Tooltip text="Take a reading first">{captureButton}</Tooltip> : captureButton}
      </div>

      <BusyStatus
        label={isActing ? 'Action progress' : 'Reading progress'}
        progress={isReading || isContinuous || isActing ? progress : undefined}
        busyText={!showReadingStatus ? undefined : isReading ? (showStopping ? 'Stopping…' : 'Reading…') : isActing ? actionBusyText : undefined}
        note={noReading ?? undefined}
      />
      {phase === 'ready' && status.error ? <MessageBar status="warning">{status.error}</MessageBar> : null}
      {data}
    </div>
  );
}
