import { MAX_CONNECTED_DEVICES, useOptionalDevices } from '../../stores/device-store';
import { useUiDispatch } from '../../stores/ui-store';
import { Icon } from '../shared/Controls';
import { LiveMark } from '../shared/LiveMark';
import { ERROR_KIND_LABEL } from '../sidebar/DeviceSection';
import './export-menu.css';
import './connect-menu.css';

/** The guide an AI assistant can write a plugin from. */
const PLUGIN_GUIDE_URL = 'https://github.com/AlpGoXd/mergen-scope/blob/main/docs/guide/plugin-reference-for-ai.md';

/** Connected devices first, then the ones that can be added, then the way to more of them. */
export function ConnectMenu({ onClose, onPlugins }: { onClose: () => void; onPlugins: () => void }) {
  const hub = useOptionalDevices();
  const uiDispatch = useUiDispatch();

  if (!hub) {
    return null;
  }

  const { devices, connections, connect, disconnect, requestFocus } = hub;
  const available = devices.filter((item) => !connections.some(({ device }) => device.id === item.id));
  const fullReason = connections.length >= MAX_CONNECTED_DEVICES
    ? `Up to ${MAX_CONNECTED_DEVICES} devices at once. Disconnect one first`
    : undefined;

  return (
    <div className="xm" role="menu" aria-label="Connect">
      {connections.length > 0 ? <div className="xm-caption t-caption" role="none">Devices</div> : null}
      {connections.map(({ device, status, drawing }) => {
        const failed = status.phase === 'error';
        const end = status.phase === 'connecting' ? 'Cancel' : 'Disconnect';
        return (
          <div key={device.id} className="xm-device" role="none">
            <button
              type="button"
              role="menuitem"
              className="xm-item"
              aria-label={`Show ${device.name}`}
              title={failed ? status.error : 'Show its card in the left panel'}
              onClick={() => {
                onClose();
                uiDispatch({ type: 'SET', payload: { key: 'showSidebar', value: true } });
                requestFocus(device.id);
              }}
            >
              <span className="xm-item__label t-label">
                {device.name}
                {failed ? (
                  <span className="xm-device__error t-caption"><Icon name="error" />{status.errorKind ? ERROR_KIND_LABEL[status.errorKind] : 'Error'}</span>
                ) : status.phase === 'connecting' ? <span className="xm-item__note t-caption">Connecting…</span> : null}
              </span>
            </button>
            {status.phase === 'continuous' || drawing ? <LiveMark state="live" /> : null}
            {failed ? (
              <button type="button" role="menuitem" className="ui-btn is-small" aria-label={`Reconnect ${device.name}`} title="Connect again and continue the same data"
                onClick={() => { onClose(); void connect(device.id); }}>Reconnect</button>
            ) : null}
            <button type="button" role="menuitem" className="ui-btn is-small" aria-label={`${end} ${device.name}`}
              title={end === 'Cancel' ? 'Stop connecting' : 'Disconnect; its data moves to Files'}
              onClick={() => { onClose(); void disconnect(device.id); }}>{end}</button>
          </div>
        );
      })}
      {connections.length > 0 && available.length > 0 ? (
        <>
          <div className="xm-sep" role="separator" />
          <div className="xm-caption t-caption" role="none">Add a device</div>
        </>
      ) : null}
      {available.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className="xm-item"
          aria-disabled={fullReason ? true : undefined}
          title={fullReason}
          onClick={fullReason ? undefined : () => {
            onClose();
            uiDispatch({ type: 'SET', payload: { key: 'showSidebar', value: true } });
            void connect(item.id);
          }}
        >
          <span className="xm-item__label t-label">
            {item.name}
            {item.note ? <span className="xm-item__note t-caption">{item.note}</span> : null}
          </span>
        </button>
      ))}
      {devices.length === 0 && connections.length === 0 ? (
        <div className="xm-empty" role="none">
          <span className="t-label">No devices yet</span>
          <span className="t-caption">A plugin connects Mergen Scope to your instrument.</span>
        </div>
      ) : <div className="xm-sep" role="separator" />}
      <button type="button" role="menuitem" className="xm-item" onClick={() => { onClose(); onPlugins(); }}>
        <span className="xm-item__label t-label">Install a plugin…</span>
      </button>
      <a role="menuitem" className="xm-item" href={PLUGIN_GUIDE_URL} target="_blank" rel="noopener noreferrer" title="Opens the plugin guide on GitHub" onClick={onClose}>
        <span className="xm-item__label t-label">
          <span className="xm-item__note t-caption">No plugin for your instrument?</span>
          Vibecode one yourself ↗
        </span>
      </a>
    </div>
  );
}
