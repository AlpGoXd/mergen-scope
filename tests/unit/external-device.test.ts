import { describe, expect, it, vi } from 'vitest';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus } from '../../src/domain/device-runner';
import { externalDevice, readPluginManifest } from '../../src/plugins/sandbox';
import { openSandbox } from '../../src/plugins/sandbox/frame';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import type { HostMessage, Reply } from '../../src/plugins/sandbox/protocol';
import type { InstalledPluginRecord } from '../../src/types/plugin';

vi.mock('../../src/plugins/sandbox/frame', () => ({ openSandbox: vi.fn() }));

describe('external device adapter', () => {
  const device = { id: 'bench', name: 'Bench VNA', transport: { kind: 'websocket', defaultPort: 8765 } } as const;
  const record: InstalledPluginRecord = {
    id: 'bridge', source: 'throw Error("must only run at Connect");', installedAt: 0,
    manifest: {
      id: 'bridge', apiVersion: 1, name: 'Bridge', version: '1.0.0',
      author: 'Author', description: 'Bench VNA', contributes: { devices: [device] },
    },
  };

  it('uses the stored device declaration and qualifies its id without running source', () => {
    const adapter = externalDevice(record, { ...device, transport: { kind: 'none' } });
    expect(adapter).toMatchObject({ id: 'bridge/bench', name: 'Bench VNA', transport: device.transport });
    expect(() => externalDevice(record, { ...device, id: 'other' })).toThrow('missing from the installed plugin manifest');
  });

  it('checks the UTF-8 file size before creating a sandbox', async () => {
    const tooLarge = 'é'.repeat((1024 * 1024) / 2 + 1);
    await expect(readPluginManifest(tooLarge)).resolves.toEqual({
      ok: false, reason: 'Plugin file must be at most 1 MiB.',
    });
  });

  it('keeps sweeping and accepts the newest of 160 settings edits with unanswered checks', async () => {
    vi.useFakeTimers();
    const checkIds: number[] = [];
    const pointsRead: unknown[] = [];
    const statuses: DeviceStatus[] = [];
    const port = {
      onmessage: null as ((event: { data: Reply }) => void) | null,
      start() {},
      close() {},
      postMessage(request: HostMessage) {
        if (request.type !== 'call') return;
        switch (request.op) {
          case 'connect': reply(request.id, { check: true, action: false }); break;
          case 'identify': reply(request.id, { model: 'Bench' }); break;
          case 'check': checkIds.push(request.id); break;
          case 'read':
            pointsRead.push(request.settings.points);
            reply(request.id, {
              kind: 'network',
              network: {
                name: 'Bench', ports: 1, z0: 50, freqHz: [1, 2],
                s: { S11: { re: [0, 0], im: [0, 0] } },
              },
            });
            break;
          case 'close': reply(request.id, undefined); break;
        }
      },
    };

    function reply(id: number | undefined, value: unknown): void {
      if (id === undefined) throw new Error('Expected a pending check.');
      port.onmessage?.({ data: { type: 'result', id, ok: true, value } });
    }

    vi.mocked(openSandbox).mockImplementation((_source, options) =>
      createSandboxPeer(port as unknown as MessagePort, { ...options, remove() {} }),
    );
    const withPanel = {
      ...device, panel: { points: { kind: 'number', title: 'Points', defaultValue: 1 } },
    } as const;
    const runner = createDeviceRunner({
      device: externalDevice({
        ...record, manifest: { ...record.manifest, contributes: { devices: [withPanel] } },
      }, withPanel),
      openLink: async () => ({
        link: { send: async () => {}, receive: async () => null },
        close: async () => {},
      }),
      onStatus: (status) => statuses.push(status),
      onReading() {},
      minIntervalMs: 50,
    });
    try {
      await runner.connect();
      runner.start({ points: 1 });
      reply(checkIds[0], null);
      await vi.advanceTimersByTimeAsync(0);
      const sweepTimers = vi.getTimerCount();

      for (let points = 2; points <= 161; points += 1) runner.updateSettings({ points });
      await vi.advanceTimersByTimeAsync(50);
      expect(statuses.at(-1)?.phase).toBe('continuous');
      expect(checkIds).toHaveLength(161);
      expect(pointsRead).toEqual([1, 1]);
      expect(vi.getTimerCount()).toBe(sweepTimers + 2);

      reply(checkIds.at(-1), null);
      await vi.advanceTimersByTimeAsync(50);
      for (const id of checkIds.slice(1, -1)) {
        if (id % 2 === 0) reply(id, null);
        else port.onmessage?.({ data: { type: 'result', id, ok: false, error: 'Late check failed' } });
      }
      await vi.advanceTimersByTimeAsync(50);
      expect(pointsRead).toEqual([1, 1, 161, 161]);
      expect(vi.getTimerCount()).toBe(sweepTimers);
      expect(statuses.at(-1)?.phase).toBe('continuous');
    } finally {
      await runner.disconnect();
      vi.mocked(openSandbox).mockReset();
      vi.useRealTimers();
    }
  });
});
