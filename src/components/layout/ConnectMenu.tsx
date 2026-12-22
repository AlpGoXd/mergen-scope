import { MAX_CONNECTED_DEVICES, useOptionalDevices } from '../../stores/device-store';
import type { ConnectedDevice } from '../../stores/device-store';
import { useUiDispatch } from '../../stores/ui-store';
import { Tooltip } from '../shared/Controls';
import './export-menu.css';
import './connect-menu.css';

function stateText({ status }: ConnectedDevice): string {
  switch (status.phase) {
    case 'connecting': return 'Connecting…';
    case 'error': return 'Error';
    case 'continuous': return 'Live';
    default: return 'Connected';
  }
}

/** Connected devices first, then the ones that can be added. */
export function ConnectMenu({ onClose }: { onClose: () => void }) {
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
      {connections.map((connection) => {
        const { device, status } = connection;
        return (
          <div key={device.id} className="xm-device" role="none">
            <button
              type="button"
              role="menuitem"
              className="xm-item"
              aria-label={`Show ${device.name}`}
              onClick={() => {
                onClose();
                uiDispatch({ type: 'SET', payload: { key: 'showSidebar', value: true } });
                requestFocus(device.id);
              }}
            >
              <span className="xm-item__label t-label">
                {device.name}
                <span className="xm-item__note t-caption">{stateText(connection)}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="xm-item t-label"
              aria-label={`${status.phase === 'connecting' ? 'Cancel' : 'Disconnect'} ${device.name}`}
              onClick={() => {
                onClose();
                void disconnect(device.id);
              }}
            >
              {status.phase === 'connecting' ? 'Cancel' : 'Disconnect'}
            </button>
          </div>
        );
      })}
      {connections.length > 0 && available.length > 0 ? <div className="xm-sep" role="separator" /> : null}
      {available.map((item) => {
        const button = (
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
        );
        return fullReason ? <Tooltip key={item.id} text={fullReason}>{button}</Tooltip> : button;
      })}
    </div>
  );
}
