import { useEffect, useId, useRef, useState } from 'react';
import type { DeviceErrorKind } from '../../domain/device-runner';
import { useDeviceLive, useOptionalDevice } from '../../stores/device-store';
import type { DeviceDiagnostics } from '../../stores/device-store';
import { Btn } from '../shared/Btn';
import { Menu, MessageBar, Tooltip } from '../shared/Controls';
import { PluginForm } from '../shared/PluginForm';
import './device-section.css';

const ERROR_KIND_LABEL: Readonly<Record<DeviceErrorKind, string>> = {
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

export function DeviceSection() {
  const device = useOptionalDevice();
  const { readouts, lastReadMs, progress } = useDeviceLive();
  const progressTextId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [showLog, setShowLog] = useState(false);
  const [showReadingStatus, setShowReadingStatus] = useState(false);

  const phase = device?.status.phase ?? 'idle';
  const panelFocusSeq = device?.panelFocusSeq ?? 0;

  useEffect(() => {
    if (panelFocusSeq > 0 && phase !== 'idle') {
      sectionRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [panelFocusSeq, phase]);

  useEffect(() => {
    if (phase !== 'reading' && phase !== 'action') {
      setShowReadingStatus(false);
      return;
    }
    const timer = setTimeout(() => {
      setShowReadingStatus(true);
    }, 300);
    return () => clearTimeout(timer);
  }, [phase]);

  if (!device || phase === 'idle') {
    return null;
  }

  const {
    status,
    logs,
    settings,
    settingsErrors,
    settingsPending,
    diagnostics,
    liveFileId,
    activeDevice,
    connect,
    readOnce,
    start,
    pause,
    setSettings,
    action,
    capture,
    disconnect,
  } = device;

  const deviceTitle = status.identity?.model ?? activeDevice?.name ?? 'Device';

  if (phase === 'connecting') {
    return (
      <section ref={sectionRef} className="lp-section device-section" aria-label="Device">
        <div className="lp-head">
          <span className="lp-head__title">Device</span>
        </div>
        <div className="device-section__card">
          <div className="device-section__title-row">
            <div className="device-section__identity">
              <span className="t-card-title device-section__name">{activeDevice?.name ?? 'Device'}</span>
              <span className="t-caption">Connecting…</span>
            </div>
            <Btn small onClick={() => void disconnect()}>Cancel</Btn>
          </div>
        </div>
      </section>
    );
  }

  if (phase === 'error') {
    return (
      <section ref={sectionRef} className="lp-section device-section" aria-label="Device">
        <div className="lp-head">
          <span className="lp-head__title">Device</span>
        </div>
        <div className="device-section__card">
          <div className="device-section__identity">
            <span className="t-card-title device-section__name">
              {activeDevice?.name ?? status.identity?.model ?? 'Device'}
            </span>
            {status.errorKind ? <span className="t-caption">{ERROR_KIND_LABEL[status.errorKind]}</span> : null}
          </div>
          <MessageBar status="danger">{status.error || 'Device error.'}</MessageBar>
          {showLog && <DeviceLog logs={logs} diagnostics={diagnostics} phase={phase} lastReadMs={lastReadMs} />}
          <div className="device-section__actions">
            <Btn
              variant="solid"
              small
              disabled={!activeDevice}
              onClick={() => {
                if (activeDevice) {
                  void connect(activeDevice.id);
                }
              }}
            >
              Reconnect
            </Btn>
            <Btn small onClick={() => void disconnect()}>Close</Btn>
            <Btn small variant="chip" active={showLog} onClick={() => setShowLog((prev) => !prev)}>Log</Btn>
          </div>
        </div>
      </section>
    );
  }

  const isReading = phase === 'reading';
  const isContinuous = phase === 'continuous';
  const isActing = phase === 'action';
  const settingsErrorValues = Object.values(settingsErrors);
  const hasSettingsErrors = settingsErrorValues.length > 0;
  const firstSettingsError = settingsErrorValues[0] ?? null;
  const schema = status.panel ?? activeDevice?.panel ?? {};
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

  const readButton = (
    <Btn small disabled={readDisabled} onClick={() => void readOnce(settings)}>
      Read
    </Btn>
  );

  const continuousButton = (
    <Btn
      variant="chip"
      small
      active={isContinuous}
      disabled={continuousDisabled}
      onClick={() => (isContinuous ? pause() : start(settings))}
    >
      {isContinuous ? 'Pause' : 'Continuous'}
    </Btn>
  );

  const captureButton = (
    <Btn small disabled={!liveFileId} onClick={() => capture()}>
      Capture
    </Btn>
  );

  return (
    <section ref={sectionRef} className="lp-section device-section" aria-label="Device">
      <div className="lp-head">
        <span className="lp-head__title">Device</span>
      </div>
      <div className="device-section__card">
        <div className="device-section__title-row">
          <div className="device-section__identity">
            <span className="t-card-title device-section__name">{deviceTitle}</span>
            {status.identity?.firmware ? (
              <span className="t-caption">{status.identity.firmware}</span>
            ) : null}
          </div>
          <Menu
            icon="more"
            iconOnly
            label="Device actions"
            items={[
              {
                label: 'Log',
                onSelect: () => setShowLog((prev) => !prev),
              },
              {
                label: 'Disconnect',
                onSelect: () => { void disconnect(); },
              },
            ]}
          />
        </div>

        {showLog && <DeviceLog logs={logs} diagnostics={diagnostics} phase={phase} lastReadMs={lastReadMs} />}

        <PluginForm
          schema={schema}
          values={settings}
          errors={settingsErrors}
          actionDisabledReason={actionDisabledReason}
          readouts={readouts}
          onChange={setSettings}
          onAction={(id, values) => action(id, values, status)}
        />

        <div className="device-section__actions">
          {readDisabled && readReason ? <Tooltip text={readReason}>{readButton}</Tooltip> : readButton}
          {continuousDisabled && continuousReason ? (
            <Tooltip text={continuousReason}>{continuousButton}</Tooltip>
          ) : (
            continuousButton
          )}
          {!liveFileId ? <Tooltip text="Take a reading first">{captureButton}</Tooltip> : captureButton}
        </div>

        {progress && (isReading || isContinuous || isActing) ? (
          <div>
            <progress
              className="device-section__progress"
              aria-label={isActing ? 'Action progress' : 'Reading progress'}
              aria-describedby={progress.text ? progressTextId : undefined}
              value={progress.fraction ?? undefined}
              max={1}
            />
            {progress.text && <div id={progressTextId} className="t-caption">{progress.text}</div>}
          </div>
        ) : isReading && showReadingStatus ? (
          <div className="t-caption" role="status">Reading…</div>
        ) : isActing && showReadingStatus ? (
          <div className="t-caption" role="status">{actionBusyText}</div>
        ) : phase === 'ready' && status.error ? (
          <MessageBar status="warning">{status.error}</MessageBar>
        ) : null}
      </div>
    </section>
  );
}
