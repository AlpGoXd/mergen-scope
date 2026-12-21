import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeviceRunner } from '../../src/domain/device-runner';
import type { DeviceStatus } from '../../src/domain/device-runner';
import { externalDevice, readPluginManifest } from '../../src/plugins/sandbox';
import { openSandbox } from '../../src/plugins/sandbox/frame';
import { createSandboxPeer } from '../../src/plugins/sandbox/peer';
import { MAX_BUNDLED_SOURCE_BYTES, MAX_INSTALLED_SOURCE_BYTES } from '../../src/plugins/plugin-source';
import type { HostMessage, Operation, Reply } from '../../src/plugins/sandbox/protocol';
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
    const adapter = externalDevice(record, { ...device, transport: { kind: 'none' } }, MAX_INSTALLED_SOURCE_BYTES);
    expect(adapter).toMatchObject({ id: 'bridge/bench', name: 'Bench VNA', transport: device.transport });
    expect(() => externalDevice(record, { ...device, id: 'other' }, MAX_INSTALLED_SOURCE_BYTES))
      .toThrow('missing from the installed plugin manifest');
  });

  it('checks UTF-8 limits by origin before creating a sandbox', async () => {
    const atLimit = '\u00e9'.repeat(MAX_INSTALLED_SOURCE_BYTES / 2);
    const tooLarge = `${atLimit}x`;
    const start = vi.mocked(openSandbox).mockImplementation(() => { throw new Error('Sandbox reached'); });
    await expect(readPluginManifest(tooLarge, MAX_INSTALLED_SOURCE_BYTES)).resolves.toEqual({
      ok: false, reason: 'Plugin file must be at most 1 MiB.',
    });
    expect(start).not.toHaveBeenCalled();
    await expect(readPluginManifest(atLimit, MAX_INSTALLED_SOURCE_BYTES)).resolves.toMatchObject({ reason: 'Sandbox reached' });
    await expect(readPluginManifest(tooLarge, MAX_BUNDLED_SOURCE_BYTES)).resolves.toMatchObject({ reason: 'Sandbox reached' });
    expect(start).toHaveBeenCalledTimes(2);
    start.mockReset();
  });

  describe('operation deadlines and invalid replies', () => {
    type Responder = (reply: (value: unknown) => void) => void;

    function instrument(responders: Partial<Record<Operation, Responder>>, readTimeoutMs?: number) {
      const defaults: Partial<Record<Operation, unknown>> = {
        connect: { check: true, action: true }, identify: { model: 'Bench' }, check: null,
      };
      const requests: Operation[] = [];
      const remove = vi.fn();
      const onStatus = vi.fn<(status: DeviceStatus) => void>();
      const port = {
        onmessage: null as ((event: { data: Reply }) => void) | null,
        start() {},
        close() {},
        postMessage(request: HostMessage) {
          if (request.type !== 'call') return;
          requests.push(request.op);
          const reply = (value: unknown) => port.onmessage?.({
            data: { type: 'result', id: request.id, ok: true, value },
          });
          const respond = responders[request.op];
          if (respond) respond(reply);
          else reply(defaults[request.op]);
        },
      };
      vi.mocked(openSandbox).mockImplementation((_source, options) =>
        createSandboxPeer(port as unknown as MessagePort, { ...options, remove }),
      );
      const withTimeout = {
        ...device,
        panel: { calibrate: { kind: 'action', title: 'Calibrate' } } as const,
        ...(readTimeoutMs === undefined ? {} : { readTimeoutMs }),
      };
      const runner = createDeviceRunner({
        device: externalDevice({
          ...record, manifest: { ...record.manifest, contributes: { devices: [withTimeout] } },
        }, withTimeout, MAX_INSTALLED_SOURCE_BYTES),
        openLink: async () => ({
          link: { send: async () => {}, receive: async () => null },
          close: async () => {},
        }),
        onStatus,
        onReading() {},
      });
      return { runner, requests, remove, status: () => onStatus.mock.lastCall?.[0] };
    }

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.mocked(openSandbox).mockReset();
      vi.useRealTimers();
    });

    it('allows a seven-second connect, identify and action', async () => {
      const h = instrument({
        connect: (reply) => { setTimeout(() => reply({ check: true, action: true }), 7_000); },
        identify: (reply) => { setTimeout(() => reply({ model: 'Slow bench' }), 7_000); },
        action: (reply) => { setTimeout(() => reply(undefined), 7_000); },
      }, 8_000);
      const connecting = h.runner.connect();
      await vi.advanceTimersByTimeAsync(14_000);
      await connecting;
      expect(h.status()).toMatchObject({ phase: 'ready', identity: { model: 'Slow bench' } });

      const action = h.runner.action('calibrate');
      await vi.advanceTimersByTimeAsync(7_000);
      await action;
      expect(h.requests).toContain('action');
      expect(h.status()).toMatchObject({ phase: 'ready' });
      await h.runner.disconnect();
    });

    it.each([
      { op: 'connect', limit: 30_000 },
      { op: 'identify', limit: 30_000 },
      { op: 'action', limit: 30_000 },
      { op: 'action', limit: 8_000, readTimeoutMs: 8_000 },
    ] as const)('times out an unanswered $op after $limit ms', async (testCase) => {
      const { op, limit } = testCase;
      const h = instrument({ [op]: () => {} }, 'readTimeoutMs' in testCase ? testCase.readTimeoutMs : undefined);
      let pending = h.runner.connect();
      if (op === 'action') {
        await pending;
        pending = h.runner.action('calibrate');
      }
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(h.requests).toContain(op);
      expect(h.status()?.phase).toBe(op === 'action' ? 'action' : 'connecting');
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      // The runner reports action deadlines (the sandbox call allows 100 ms more), like reads.
      const error = op === 'action'
        ? `Device action "Calibrate" timed out after ${limit} ms.`
        : `Plugin ${op} timed out after ${limit} ms.`;
      expect(h.status()).toMatchObject({ phase: 'error', error });
      expect(h.remove).toHaveBeenCalledTimes(1);
    });

    it.each(['connect', 'identify'] as const)('disconnects without waiting for the pending %s deadline', async (op) => {
      const h = instrument({ [op]: () => {} });
      const connecting = h.runner.connect();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.requests.at(-1)).toBe(op);
      await h.runner.disconnect();
      await connecting;
      expect(h.status()).toEqual({ phase: 'idle' });
      expect(h.remove).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      { op: 'identify', value: {} },
      { op: 'identify', value: { model: 5 } },
      { op: 'check', value: true },
    ] as const)('reports an invalid $op result without advancing the clock', async ({ op, value }) => {
      const respond: Responder = (reply) => reply(value);
      const h = instrument({ [op]: respond });
      const connecting = h.runner.connect();
      if (op === 'check') {
        await connecting;
        h.runner.updateSettings({});
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(h.status()).toMatchObject({ phase: 'error', error: `Plugin returned an invalid ${op} result.` });
      await connecting;
      expect(h.remove).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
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
      }, withPanel, MAX_INSTALLED_SOURCE_BYTES),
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
