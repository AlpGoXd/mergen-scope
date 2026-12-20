import { useEffect, useRef, useState } from 'react';
import { useOptionalDevice } from '../../stores/device-store';
import { Btn } from '../shared/Btn';
import { Menu, MessageBar, Tooltip } from '../shared/Controls';
import { PluginForm } from '../shared/PluginForm';
import './device-section.css';

export function DeviceSection() {
  const device = useOptionalDevice();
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
    if (phase !== 'reading') {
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
          </div>
          <MessageBar status="danger">{status.error || 'Device error.'}</MessageBar>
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
          </div>
        </div>
      </section>
    );
  }

  const isReading = phase === 'reading';
  const isContinuous = phase === 'continuous';
  const settingsErrorValues = Object.values(settingsErrors);
  const hasSettingsErrors = settingsErrorValues.length > 0;
  const firstSettingsError = settingsErrorValues[0] ?? null;

  const readDisabled = isReading || isContinuous || hasSettingsErrors;
  const readReason = isContinuous
    ? 'Pause continuous reading first'
    : isReading
      ? 'Reading in progress'
      : firstSettingsError;

  const continuousDisabled = !isContinuous && (isReading || hasSettingsErrors);
  const continuousReason = isReading ? 'Reading in progress' : firstSettingsError;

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

        {showLog && (
          <pre className="lp-info__raw device-section__log">
            {logs.length > 0 ? logs.join('\n') : 'No log entries yet'}
          </pre>
        )}

        <PluginForm
          schema={status.panel ?? activeDevice?.panel ?? {}}
          values={settings}
          errors={settingsErrors}
          actionDisabledReason={isReading || isContinuous ? 'Wait for the current reading to finish' : null}
          onChange={setSettings}
          onAction={action}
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

        {isReading && showReadingStatus ? (
          <div className="t-caption" role="status">Reading…</div>
        ) : phase === 'ready' && status.error ? (
          <MessageBar status="warning">{status.error}</MessageBar>
        ) : null}
      </div>
    </section>
  );
}
