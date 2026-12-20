// @vitest-environment jsdom
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import * as storageModule from '../../src/plugins/plugin-storage';
import * as sandbox from '../../src/plugins/sandbox';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useDevice } from '../../src/stores/device-store';
import { PLUGIN_STORAGE_KEY, PluginProvider, usePlugins } from '../../src/stores/plugin-store';
import type { InstalledPluginRecord } from '../../src/types/plugin';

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
    if (next) data.set(next.id, next);
    else if (previous) data.delete(previous.id);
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

  it('waits for active cleanup, blocks reconnect during a same-ID replacement, and rejects stale queued mutations', async () => {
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
    const replacement = await result.current.plugins.prepareInstall('bridge:2.0.0');
    const stalePreview = await result.current.plugins.prepareInstall('bridge:3.0.0');
    const installing = result.current.plugins.install(replacement);
    const staleReplace = expect(result.current.plugins.install(stalePreview)).rejects.toThrow('installation changed');
    const staleRemove = expect(result.current.plugins.remove(original)).rejects.toThrow('installation changed');
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(write).not.toHaveBeenCalled();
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
    write.mockImplementationOnce(async () => { expect(close).toHaveBeenCalledOnce(); });
    await act(async () => {
      await result.current.plugins.remove(record);
      socket.dispatchEvent(new Event('open'));
      await connecting;
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(record, undefined);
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
});
