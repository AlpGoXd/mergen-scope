import type { OpenedLink } from '../../domain/device-runner';
import type { DeviceTransport } from '../../types/plugin';
import { openSerialLink } from './serial-link';
import type { SerialChoice } from './serial-link';
import { openWebSocketLink } from './websocket-link';

export async function openLink(
  transport: DeviceTransport,
  onLost: (reason: string) => void,
  signal: AbortSignal,
  serialChoice?: SerialChoice,
): Promise<OpenedLink> {
  switch (transport.kind) {
    case 'none':
      return { link: null, close: async () => undefined };
    case 'serial':
      return openSerialLink(transport, onLost, signal, serialChoice);
    case 'websocket':
      return openWebSocketLink(transport.defaultPort, onLost, signal, transport.binary);
  }
}
