import type { Ref } from 'react';
import type { ConnectedDevice } from '../../stores/device-store';
import { Btn } from '../shared/Btn';
import './connect-menu.css';

const LINKS = <><path d="M9 7H6a5 5 0 0 0 0 10h3" /><path d="M15 7h3a5 5 0 0 1 0 10h-3" /></>;

/**
 * Opens the device menu. Icon only and always the same size, so nothing in the toolbar moves. Each part says one thing:
 * the chain is joined while a device works, the outline means one is measuring, and the corner counts the devices, or
 * shows a red "!" when one failed.
 */
export function DevicesButton({ connections, open, onClick, ref }: {
  readonly connections: readonly ConnectedDevice[];
  readonly open: boolean;
  readonly onClick: (button: HTMLButtonElement) => void;
  readonly ref?: Ref<HTMLButtonElement>;
}) {
  const failed = connections.filter(({ status }) => status.phase === 'error').length;
  const connecting = connections.filter(({ status }) => status.phase === 'connecting' || status.phase === 'idle').length;
  const joined = connections.length > failed + connecting;
  const measuring = connections.some(({ status, drawing }) => status.phase === 'continuous' || drawing);
  const only = connections.length === 1 ? connections[0] : undefined;
  const name = connections.length === 0 ? 'Connect'
    : only ? (connecting ? 'Connecting…' : only.device.name) : `${connections.length} devices`;
  const states = [failed ? (only ? 'failed' : `${failed} failed`) : null, measuring ? 'measuring' : null].filter(Boolean).join(', ');
  const label = states ? `${name}, ${states}` : name;
  return (
    <Btn
      ref={ref}
      variant="slate"
      active={joined || open}
      className={`devices-btn${measuring ? ' is-measuring' : ''}`}
      title={connections.length === 0 ? 'Connect a device' : label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        {LINKS}
        {joined ? <path d="M8 12h8" /> : connecting ? <path d="M8 12h.01M12 12h.01M16 12h.01" strokeWidth="2.4" /> : null}
      </svg>
      {failed || connections.length > 1 ? (
        <span className={`devices-btn__mark${failed ? ' is-error' : ''}`} aria-hidden="true">{failed ? '!' : connections.length}</span>
      ) : null}
    </Btn>
  );
}
