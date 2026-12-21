import type { OpenedLink } from '../../domain/device-runner';
import type { DeviceTransport } from '../../types/plugin';
import { openWebSocketLink } from './websocket-link';

export async function openLink(
  transport: DeviceTransport,
  onLost: (reason: string) => void,
  signal: AbortSignal,
): Promise<OpenedLink> {
  switch (transport.kind) {
    case 'none':
      return { link: null, close: async () => undefined };
    case 'serial':
      throw new Error('This connection type is not available yet.');
    case 'websocket':
      return openWebSocketLink(transport.defaultPort, onLost, signal, transport.binary);
  }
}
