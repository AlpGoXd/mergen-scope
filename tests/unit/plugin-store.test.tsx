// @vitest-environment jsdom
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import { PLUGIN_VALUES_STORAGE_KEY } from '../../src/domain/plugin-settings';
import type { WebSerialPort } from '../../src/plugins/links/serial-link';
import * as storageModule from '../../src/plugins/plugin-storage';
import * as sandbox from '../../src/plugins/sandbox';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useDevice } from './device-test-helpers';
import { PLUGIN_STORAGE_KEY, PluginProvider, usePlugins } from '../../src/stores/plugin-store';
import type { FormValues, InstalledPluginRecord } from '../../src/types/plugin';

function declaration(id: string, version = '1.0.0', websocket = false) {
  return validatePluginManifest({
    id, version, apiVersion: 1, name: 'Test Plugin', author: 'Test Author', description: 'Test description',
    contributes: { devices: [{ id: 'meter', name: 'Meter', transport: websocket
      ? { kind: 'websocket', defaultPort: 8765 }
      : { kind: 'none' } }] },
  });
}

function stored(id: string, version = '1.0.0'): InstalledPluginRecord {
  const checked = declaration(id, version);
  if (!checked.ok) throw new Error(checked.reason);
  return { id, manifest: checked.manifest, source: id, installedAt: 1 };
}

function installStorage(records: readonly InstalledPluginRecord[] = []) {
  const data = new Map(records.map((record) => [record.id, record]));
  const write = vi.fn(async (previous?: InstalledPluginRecord, next?: InstalledPluginRecord) => {
    if (previous && previous.id !== next?.id) data.delete(previous.id);
    if (next) data.set(next.id, next);
  });
  vi.spyOn(storageModule, 'openPluginStorage').mockImplementation(async () => ({
    records: [...data.values()], write, close: vi.fn(),
  }));
  return { data, write };
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  return { resolve, promise };
}

const useStores = () => ({ plugins: usePlugins(), device: useDevice() });

describe('installed plugins', () => {
  beforeEach(() => {
    const choices = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => choices.get(key) ?? null,
      setItem: (key: string, value: string) => choices.set(key, value),
      removeItem: (key: string) => choices.delete(key),
    });
    vi.spyOn(sandbox, 'readPluginManifest').mockImplementation(async (source) => {
      const [id = '', version, transport] = source.split(':');
      return declaration(id, version, transport === 'ws');
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads device declarations without reading source or opening a sandbox, and resets without removing', async () => {
    installStorage([stored('bridge'), stored('other')]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: true, other: true }));
    const { result } = renderHook(useStores, { wrapper: StoreRoot });
    await waitFor(() => expect(result.current.plugins.persistence).toBe('persistent'));
    expect(sandbox.readPluginManifest).not.toHaveBeenCalled();
    expect(result.current.device.devices.map(({ id }) => id)).toEqual(['bridge/meter', 'other/meter']);
    act(() => result.current.plugins.reset());
    expect(result.current.device.devices).toEqual([]);
    expect(result.current.plugins.installed.map(({ id }) => id)).toEqual(['bridge', 'other']);
  });

  it('uses included source on by default and keeps installed choices and records for other copies', async () => {
    const installed = stored('bridge');
    const bundled = [stored('bridge', '2.0.0')];
    const { data, write } = installStorage([installed]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: false }));
    const wrapper = ({ children }: { children: React.ReactNode }) => <PluginProvider bundled={bundled}>{children}</PluginProvider>;
    const included = renderHook(usePlugins, { wrapper });
    await waitFor(() => expect(included.result.current.persistence).toBe('persistent'));
    expect(included.result.current.installed).toEqual([]);
    expect(included.result.current.enabled.map(({ version }) => version)).toEqual(['2.0.0']);
    expect(sandbox.readPluginManifest).not.toHaveBeenCalled();
    const otherCopy = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(otherCopy.result.current.installed).toEqual([installed]));
    act(() => included.result.current.setEnabled('bridge', false));
    act(() => otherCopy.result.current.setEnabled('bridge', true));
    included.unmount();
    const reopened = renderHook(usePlugins, { wrapper });
    await waitFor(() => expect(reopened.result.current.persistence).toBe('persistent'));
    expect(reopened.result.current.enabled).toEqual([]);
    act(() => reopened.result.current.reset());
    expect(reopened.result.current.enabled.map(({ version }) => version)).toEqual(['2.0.0']);
    expect(JSON.parse(localStorage.getItem(PLUGIN_STORAGE_KEY) ?? '{}')).toEqual({ bridge: true });
    await expect(reopened.result.current.prepareInstall('bridge')).rejects.toThrow('included in this copy');
    expect(data.get('bridge')).toBe(installed);
    expect(write).not.toHaveBeenCalled();
  });

  it('previews before persisting, turns an install on, and reloads the saved version', async () => {
    const { write } = installStorage();
    const first = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(first.result.current.persistence).toBe('persistent'));
    const candidate = await first.result.current.prepareInstall('bridge:1.2.0');
    expect(candidate.manifest.version).toBe('1.2.0');
    expect(candidate.replaces).toBeNull();
    expect(write).not.toHaveBeenCalled();
    await act(async () => { await first.result.current.install(candidate); });
    expect(first.result.current.isEnabled('bridge')).toBe(true);
    first.unmount();
    const second = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(second.result.current.installed[0]?.manifest.version).toBe('1.2.0'));
    expect(second.result.current.isEnabled('bridge')).toBe(true);
    expect(sandbox.readPluginManifest).toHaveBeenCalledOnce();
  });

  it('supports session-only installation and removal when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.persistence).toBe('session'));
    const candidate = await result.current.prepareInstall('bridge');
    await act(async () => { await result.current.install(candidate); });
    const record = result.current.installed[0];
    if (!record) throw new Error('Expected an installed plugin');
    await act(async () => { await result.current.remove(record); });
    expect(result.current.installed).toEqual([]);
    expect(result.current.isEnabled('bridge')).toBe(false);
  });

  it('rejects built-in IDs, invalid definitions, and a 21st installation while allowing replacement at the limit', async () => {
    const { write } = installStorage(Array.from({ length: 20 }, (_, index) => stored(`bridge-${index}`)));
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.installed).toHaveLength(20));
    await expect(result.current.prepareInstall('builtin-simulated-vna')).rejects.toThrow('built-in plugin');
    await expect(result.current.prepareInstall('!')).rejects.toThrow('Invalid plugin ID');
    const extra = await result.current.prepareInstall('extra');
    await expect(result.current.install(extra)).rejects.toThrow('At most 20');
    expect(write).not.toHaveBeenCalled();
    const replacement = await result.current.prepareInstall('bridge-0:2.0.0');
    expect(replacement.replaces?.version).toBe('1.0.0');
    await act(async () => { await result.current.install(replacement); });
    expect(result.current.installed).toHaveLength(20);
    expect(write).toHaveBeenCalledOnce();
  });

  it.each(['reload', 'remove', 'rename'] as const)('keeps the local plugin connected after a cross-tab conflict on %s', async (operation) => {
    const original = stored('bridge');
    const { write } = installStorage([original]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: true }));
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.installed).toEqual([original]));
    const disconnect = vi.fn(async () => {});
    const unsubscribe = result.current.onPluginDisconnect(disconnect);
    const targetId = operation === 'rename' ? 'renamed' : 'bridge';
    const candidate = await result.current.prepareReload(original, `${targetId}:2.0.0`);
    const conflict = operation === 'rename'
      ? 'The new plugin ID is already installed. Choose a file with a different ID.'
      : 'Installed plugins changed in another tab. Reload and try again.';
    write.mockRejectedValueOnce(new Error(conflict));

    const mutation = operation === 'remove' ? result.current.remove(original) : result.current.install(candidate);
    await expect(mutation).rejects.toThrow(conflict);

    expect(write).toHaveBeenCalledExactlyOnceWith(original,
      operation === 'remove' ? undefined : expect.objectContaining({ id: targetId }));
    expect(disconnect).not.toHaveBeenCalled();
    expect(result.current.installed).toEqual([original]);
    expect(result.current.isEnabled('bridge')).toBe(true);
    expect(result.current.connectablePlugins().map(({ id }) => id)).toEqual(['bridge']);
    expect(result.current.isDeviceConnectionBlocked('renamed/meter')).toBe(false);
    unsubscribe();
  });

  it('keeps a refused reload connected, then waits for cleanup and blocks reconnect during an accepted reload', async () => {
    const original = stored('bridge');
    const { data, write } = installStorage([original]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: true }));
    const closing = deferred();
    const close = vi.fn(() => closing.promise);
    const connect = vi.fn(async () => ({
      identify: async () => ({ model: 'test' }),
      read: async () => { throw new Error('No reading expected'); },
      close,
    }));
    vi.spyOn(sandbox, 'externalDevice').mockImplementation((record, device) => ({
      id: `${record.id}/${device.id}`, name: device.name, transport: { kind: 'none' }, connect,
    }));
    const { result } = renderHook(useStores, { wrapper: StoreRoot });
    await waitFor(() => expect(result.current.device.devices).toHaveLength(1));
    await act(async () => { await result.current.device.connect('bridge/meter'); });
    expect(result.current.device.status.phase).toBe('ready');
    await expect(result.current.plugins.prepareReload(original, '!')).rejects.toThrow('Invalid plugin ID');
    expect(result.current.device.status.phase).toBe('ready');
    expect(close).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    const replacement = await result.current.plugins.prepareReload(original, 'bridge:2.0.0');
    expect(replacement.requiresConfirmation).toBe(false);
    const stalePreview = await result.current.plugins.prepareInstall('bridge:3.0.0');
    const installing = result.current.plugins.install(replacement);
    const staleReplace = expect(result.current.plugins.install(stalePreview)).rejects.toThrow('installation changed');
    const staleRemove = expect(result.current.plugins.remove(original)).rejects.toThrow('installation changed');
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledOnce();
    expect(data.get('bridge')?.manifest.version).toBe('2.0.0');
    expect(result.current.plugins.installed).toEqual([original]);
    await act(async () => { await result.current.device.connect('bridge/meter'); });
    expect(connect).toHaveBeenCalledOnce();
    await act(async () => {
      closing.resolve();
      await installing;
      await staleReplace;
      await staleRemove;
    });
    expect(result.current.device.status.phase).toBe('idle');
    expect(data.get('bridge')?.manifest.version).toBe('2.0.0');
    expect(write).toHaveBeenCalledOnce();
    await act(async () => { await result.current.device.connect('bridge/meter'); });
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('reserves both IDs while a renamed reload is queued, saving, and disconnecting', async () => {
    const original = stored('bridge');
    const { data, write } = installStorage([original]);
    const persistOther = deferred();
    const persistRename = deferred();
    const closing = deferred();
    const close = vi.fn(() => closing.promise);
    const connect = vi.fn(async () => ({
      identify: async () => ({ model: 'test' }),
      read: async () => { throw new Error('No reading expected'); },
      close,
    }));
    vi.spyOn(sandbox, 'externalDevice').mockImplementation((record, device) => ({
      id: `${record.id}/${device.id}`, name: device.name, transport: { kind: 'none' }, connect,
    }));
    write.mockImplementationOnce(() => persistOther.promise).mockImplementationOnce(async (previous, next) => {
      await persistRename.promise;
      if (previous && next) {
        data.delete(previous.id);
        data.set(next.id, next);
      }
    });
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: true }));
    const { result } = renderHook(useStores, { wrapper: StoreRoot });
    await waitFor(() => expect(result.current.device.devices).toHaveLength(1));
    await act(async () => { await result.current.device.connect('bridge/meter'); });
    const other = await result.current.plugins.prepareInstall('other');
    const rename = await result.current.plugins.prepareReload(original, 'renamed:2.0.0');
    const installing = result.current.plugins.install(other);
    const renaming = result.current.plugins.install(rename);

    async function tryConnectToBothIds() {
      expect(result.current.plugins.isDeviceConnectionBlocked('bridge/meter')).toBe(true);
      expect(result.current.plugins.isDeviceConnectionBlocked('renamed/meter')).toBe(true);
      await act(async () => {
        await result.current.device.connect('bridge/meter');
        await result.current.device.connect('renamed/meter');
      });
      expect(connect).toHaveBeenCalledOnce();
    }

    await tryConnectToBothIds();
    expect(write).toHaveBeenCalledOnce();
    expect(result.current.device.status.phase).toBe('ready');
    await act(async () => { persistOther.resolve(); await installing; });
    await tryConnectToBothIds();
    expect(write).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
    expect(result.current.device.status.phase).toBe('ready');

    await act(async () => { persistRename.resolve(); });
    expect(close).toHaveBeenCalledOnce();
    expect(data.get('renamed')?.manifest.version).toBe('2.0.0');
    expect(result.current.plugins.installed.map(({ id }) => id)).toEqual(['bridge', 'other']);
    act(() => result.current.plugins.setEnabled('bridge', false));
    await tryConnectToBothIds();
    await act(async () => { closing.resolve(); await renaming; });
    expect(result.current.plugins.installed.map(({ id }) => id)).toEqual(['renamed', 'other']);
    expect(result.current.plugins.isEnabled('renamed')).toBe(false);
    expect(result.current.plugins.isDeviceConnectionBlocked('bridge/meter')).toBe(false);
    expect(result.current.plugins.isDeviceConnectionBlocked('renamed/meter')).toBe(false);
    expect(result.current.device.status.phase).toBe('idle');
    expect(connect).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['id', 'transport', 'port', 'added device'] as const)('requires confirmation for a changed %s', async (change) => {
    const checked = declaration('bridge', '1.0.0', true);
    if (!checked.ok) throw new Error(checked.reason);
    const original = { ...stored('bridge'), manifest: checked.manifest };
    const device = original.manifest.contributes.devices?.[0];
    if (!device) throw new Error('Expected a device');
    const { data, write } = installStorage([original]);
    const manifest = {
      ...original.manifest,
      id: change === 'id' ? 'renamed' : 'bridge',
      contributes: {
        devices: [
          change === 'transport' ? { ...device, transport: { kind: 'none' } as const }
            : change === 'port' ? { ...device, transport: { kind: 'websocket', defaultPort: 9876 } as const } : device,
          ...(change === 'added device' ? [{ ...device, id: 'another' }] : []),
        ],
      },
    };
    vi.mocked(sandbox.readPluginManifest).mockResolvedValueOnce({ ok: true, manifest });
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.installed).toEqual([original]));
    act(() => result.current.setEnabled('bridge', false));
    const candidate = await result.current.prepareReload(original, 'edited source');
    expect(candidate.requiresConfirmation).toBe(true);
    expect(write).not.toHaveBeenCalled();
    await act(async () => { await result.current.install(candidate); });
    expect(result.current.installed.map(({ id }) => id)).toEqual([manifest.id]);
    expect(result.current.isEnabled(manifest.id)).toBe(false);
    expect(data.get(manifest.id)?.source).toBe('edited source');
    expect(data.size).toBe(1);
  });

  it('preserves Off chosen while Reload is writing and rejects a stale reload after Remove', async () => {
    const original = stored('bridge');
    const { write } = installStorage([original]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: true }));
    const gate = deferred();
    write.mockImplementationOnce(() => gate.promise);
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.installed).toEqual([original]));
    const candidate = await result.current.prepareReload(original, 'bridge:2.0.0');
    const writing = result.current.install(candidate);
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    act(() => result.current.setEnabled('bridge', false));
    await act(async () => { gate.resolve(); await writing; });
    expect(result.current.isEnabled('bridge')).toBe(false);
    const current = result.current.installed[0];
    if (!current) throw new Error('Expected an installed plugin');
    const stale = await result.current.prepareReload(current, 'bridge:3.0.0');
    await act(async () => { await result.current.remove(current); });
    await expect(result.current.install(stale)).rejects.toThrow('installation changed');
    expect(result.current.installed).toEqual([]);
  });

  it('closes a socket still connecting before removing its plugin and ignores a late open event', async () => {
    const checked = declaration('bridge', '1.0.0', true);
    if (!checked.ok) throw new Error(checked.reason);
    const record = { ...stored('bridge'), manifest: checked.manifest };
    const { write } = installStorage([record]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ bridge: true }));
    const socket = new EventTarget();
    const close = vi.fn();
    const createSocket = vi.fn(function () { return Object.assign(socket, { close }); });
    vi.stubGlobal('WebSocket', createSocket);
    const { result } = renderHook(useStores, { wrapper: StoreRoot });
    await waitFor(() => expect(result.current.device.devices).toHaveLength(1));
    let connecting: Promise<void> | undefined;
    await act(async () => { connecting = result.current.device.connect('bridge/meter'); });
    expect(createSocket).toHaveBeenCalledWith('ws://127.0.0.1:8765/');
    expect(result.current.device.status.phase).toBe('connecting');
    write.mockImplementationOnce(async () => { expect(close).not.toHaveBeenCalled(); });
    await act(async () => {
      await result.current.plugins.remove(record);
      socket.dispatchEvent(new Event('open'));
      await connecting;
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(record, undefined);
    expect(close).toHaveBeenCalledOnce();
    expect(result.current.device.status.phase).toBe('idle');
    expect(result.current.device.devices).toEqual([]);
  });

  it('keeps a later reset when an earlier installation is still writing', async () => {
    const { write } = installStorage();
    const writing = deferred();
    write.mockImplementationOnce(() => writing.promise);
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.persistence).toBe('persistent'));
    const candidate = await result.current.prepareInstall('bridge');
    const installing = result.current.install(candidate);
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    await act(async () => {
      result.current.reset();
      writing.resolve();
      await installing;
    });
    expect(result.current.installed).toHaveLength(1);
    expect(result.current.isEnabled('bridge')).toBe(false);
  });

  it('keeps the prior record and allows retry after a replacement write fails', async () => {
    const original = stored('bridge');
    const { data, write } = installStorage([original]);
    write.mockRejectedValueOnce(new Error('Could not save installed plugins.'));
    const { result } = renderHook(usePlugins, { wrapper: PluginProvider });
    await waitFor(() => expect(result.current.installed).toEqual([original]));
    const candidate = await result.current.prepareInstall('bridge:2.0.0');
    await expect(result.current.install(candidate)).rejects.toThrow('Could not save installed plugins.');
    expect(result.current.installed).toEqual([original]);
    expect(data.get('bridge')).toBe(original);
    await act(async () => { await result.current.install(candidate); });
    expect(result.current.installed[0]?.manifest.version).toBe('2.0.0');
    expect(data.get('bridge')?.manifest.version).toBe('2.0.0');
  });

  it('remembers a picked serial baud rate across reloads, reopens the same port, keeps it out of read() settings, and forgets it on removal', async () => {
    const checked = validatePluginManifest({
      id: 'serial-probe',
      version: '1.0.0',
      apiVersion: 1,
      name: 'Serial Probe',
      author: 'Test Author',
      description: 'Serial test plugin',
      contributes: {
        devices: [{
          id: 'meter',
          name: 'Serial Meter',
          transport: { kind: 'serial', baudRate: 115200 },
          panel: {
            points: { kind: 'number', title: 'Points', defaultValue: 10, min: 2, max: 100, integer: true },
          },
        }],
      },
    });
    if (!checked.ok) throw new Error(checked.reason);
    const record: InstalledPluginRecord = { id: 'serial-probe', manifest: checked.manifest, source: 'serial-probe', installedAt: 1 };
    installStorage([record]);
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({ 'serial-probe': true }));

    const openedBaudRates: number[] = [];
    let closedCount = 0;
    const seenReadSettings: FormValues[] = [];
    let readable: ReadableStream<Uint8Array> | null = null;
    let writable: WritableStream<Uint8Array> | null = null;
    const port: WebSerialPort = {
      get readable() { return readable; },
      get writable() { return writable; },
      getInfo: () => ({ usbVendorId: 0x303a }),
      async open(options) {
        openedBaudRates.push(options.baudRate);
        readable = new ReadableStream<Uint8Array>({ start() {} });
        writable = new WritableStream<Uint8Array>({ write() {} });
      },
      async close() {
        closedCount += 1;
        readable = null;
        writable = null;
      },
    };
    const requestPort = vi.fn(async () => port);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { getPorts: async () => [port], requestPort },
    });
    vi.spyOn(sandbox, 'externalDevice').mockImplementation((installed, device) => ({
      id: `${installed.id}/${device.id}`,
      name: device.name,
      ...(device.panel ? { panel: device.panel } : {}),
      transport: { kind: 'serial', baudRate: 115200 },
      connect: async () => ({
        identify: async () => ({ model: 'Serial Meter' }),
        read: async (settings) => {
          seenReadSettings.push(settings);
          return {
            kind: 'traces' as const,
            name: 'Serial Meter',
            traces: [{ id: 'v', name: 'Voltage', domain: 'time' as const, x: [0, 1], y: [1, 2], yUnit: 'V' }],
          };
        },
        close: async () => undefined,
      }),
    }));

    try {
      const first = renderHook(useStores, { wrapper: StoreRoot });
      await waitFor(() => expect(first.result.current.device.devices).toHaveLength(1));
      await act(async () => { await first.result.current.device.connect('serial-probe/meter'); });
      expect(openedBaudRates).toEqual([115200]);
      expect(requestPort).toHaveBeenCalledTimes(1);
      expect(first.result.current.device.baudRate).toBe(115200);
      expect(first.result.current.device.diagnostics?.transport).toBe('USB serial, 115200 baud');

      await act(async () => { await first.result.current.device.readOnce(); });
      expect(seenReadSettings).toEqual([{ points: 10 }]);

      // Picking another speed reopens the same port without asking again and persists it.
      await act(async () => { await first.result.current.device.setBaudRate(9600); });
      expect(closedCount).toBe(1);
      expect(openedBaudRates).toEqual([115200, 9600]);
      expect(requestPort).toHaveBeenCalledTimes(1);
      expect(first.result.current.device.baudRate).toBe(9600);
      expect(first.result.current.device.diagnostics?.transport).toBe('USB serial, 9600 baud');
      expect(JSON.parse(localStorage.getItem(PLUGIN_VALUES_STORAGE_KEY) ?? '{}')).toEqual({
        'serial-probe': { deviceBaudRates: { meter: 9600 } },
      });

      await act(async () => { await first.result.current.device.disconnect(); });
      first.unmount();

      // Reloading restores the remembered baud rate.
      const reloaded = renderHook(useStores, { wrapper: StoreRoot });
      await waitFor(() => expect(reloaded.result.current.device.devices).toHaveLength(1));
      await act(async () => { await reloaded.result.current.device.connect('serial-probe/meter'); });
      expect(openedBaudRates).toEqual([115200, 9600, 9600]);
      expect(reloaded.result.current.device.baudRate).toBe(9600);
      expect(reloaded.result.current.device.diagnostics?.transport).toBe('USB serial, 9600 baud');

      // Removing the plugin forgets the remembered baud rate.
      const installedRecord = reloaded.result.current.plugins.installed[0];
      if (!installedRecord) throw new Error('Expected installed serial plugin');
      await act(async () => { await reloaded.result.current.plugins.remove(installedRecord); });
      expect(localStorage.getItem(PLUGIN_VALUES_STORAGE_KEY)).toBeNull();
      reloaded.unmount();
    } finally {
      delete (navigator as { serial?: unknown }).serial;
    }
  });
});
