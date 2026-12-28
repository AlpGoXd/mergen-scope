import { useDevices } from '../../src/stores/device-store';
import type { ConnectedDevice } from '../../src/stores/device-store';
import type { DeviceStatus } from '../../src/domain/device-runner';
import type { FormValues } from '../../src/types/plugin';

const IDLE: DeviceStatus = { phase: 'idle' };

/** The first connected device with the hub's connect and disconnect, for tests that use one device. */
export function useDevice() {
  const hub = useDevices();
  const first: ConnectedDevice | undefined = hub.connections[0];
  return {
    status: first?.status ?? IDLE,
    logs: first?.logs ?? [],
    settings: first?.settings ?? {},
    baudRate: first?.baudRate,
    settingsErrors: first?.settingsErrors ?? {},
    settingsPending: first?.settingsPending ?? false,
    diagnostics: first?.diagnostics ?? null,
    liveFileId: first?.liveFileId ?? null,
    devices: hub.devices,
    activeDevice: first?.device ?? null,
    connect: hub.connect,
    disconnect: async () => { if (first) await hub.disconnect(first.device.id); },
    readOnce: async (settings?: FormValues) => { await first?.readOnce(settings); },
    start: (settings?: FormValues) => { first?.start(settings); },
    pause: () => { first?.pause(); },
    setSettings: (settings: FormValues) => { first?.setSettings(settings); },
    setBaudRate: async (baudRate: number) => { await first?.setBaudRate(baudRate); },
    action: async (...args: Parameters<ConnectedDevice['action']>) => { await first?.action(...args); },
    capture: () => { first?.capture(); },
  };
}
