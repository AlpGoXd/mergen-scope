import { useOptionalDevice } from '../../stores/device-store';
import { useUiDispatch } from '../../stores/ui-store';
import { Tooltip } from '../shared/Controls';
import './export-menu.css';
import './connect-menu.css';

export function ConnectMenu({ onClose }: { onClose: () => void }) {
  const device = useOptionalDevice();
  const uiDispatch = useUiDispatch();

  if (!device) {
    return null;
  }

  const { status, devices, activeDevice, connect, disconnect, requestFocusPanel } = device;
  const phase = status.phase;
  const otherDevices = devices.filter((item) => item.id !== activeDevice?.id);
  const disconnectReason = `Disconnect ${activeDevice?.name ?? 'device'} first`;

  return (
    <div className="xm" role="menu" aria-label="Connect">
      {phase === 'idle' && (
        devices.length > 0 ? (
          devices.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="xm-item"
              onClick={() => {
                onClose();
                void connect(item.id);
              }}
            >
              <span className="xm-item__label t-label">
                {item.name}
                {item.note ? <span className="xm-item__note t-caption">{item.note}</span> : null}
              </span>
            </button>
          ))
        ) : (
          <div className="xm-head" role="presentation">
            <div className="t-caption">No devices available</div>
          </div>
        )
      )}

      {phase === 'connecting' && (
        <button
          type="button"
          role="menuitem"
          className="xm-item"
          onClick={() => {
            onClose();
            void disconnect();
          }}
        >
          <span className="xm-item__label t-label">Cancel</span>
        </button>
      )}

      {phase !== 'idle' && phase !== 'connecting' && (
        <>
          <button
            type="button"
            role="menuitem"
            className="xm-item"
            onClick={() => {
              onClose();
              uiDispatch({ type: 'SET', payload: { key: 'showSidebar', value: true } });
              requestFocusPanel();
            }}
          >
            <span className="xm-item__label t-label">Show device panel</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="xm-item"
            onClick={() => {
              onClose();
              void disconnect();
            }}
          >
            <span className="xm-item__label t-label">Disconnect</span>
          </button>
          {otherDevices.length > 0 && (
            <>
              <div className="xm-sep" role="separator" />
              {otherDevices.map((item) => (
                <Tooltip key={item.id} text={disconnectReason}>
                  <button
                    type="button"
                    role="menuitem"
                    className="xm-item"
                    aria-disabled="true"
                    title={disconnectReason}
                  >
                    <span className="xm-item__label t-label">
                      {item.name}
                      {item.note ? <span className="xm-item__note t-caption">{item.note}</span> : null}
                    </span>
                  </button>
                </Tooltip>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
