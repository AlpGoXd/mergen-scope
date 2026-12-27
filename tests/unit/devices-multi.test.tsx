// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/components/layout/Sidebar';
import { TopBar } from '../../src/components/layout/TopBar';
import { AnalysisCacheProvider } from '../../src/stores/analysis-cache-store';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { DeviceProvider, MAX_CONNECTED_DEVICES, useDevices, useRunningDeviceFiles } from '../../src/stores/device-store';
import { DialogProvider } from '../../src/stores/dialog-store';
import { PaneViewProvider } from '../../src/stores/pane-view-store';
import { PointerReadoutProvider } from '../../src/stores/pointer-readout-store';
import { SharedHoverProvider } from '../../src/stores/shared-hover-store';
import { ShortcutProvider } from '../../src/stores/shortcut-store';
import { ToastProvider } from '../../src/stores/toast-store';
import type { DeviceDefinition, DeviceReading, PluginDefinition } from '../../src/types/plugin';

/** Devices `dev-1`, `dev-2`, … whose nth reading holds the value n; odd ones are networks, even ones waveforms. */
function bench(count: number) {
  const reads = new Map<string, ReturnType<typeof vi.fn<() => Promise<DeviceReading>>>>();
  const closes = new Map<string, ReturnType<typeof vi.fn<() => Promise<void>>>>();
  const devices = Array.from({ length: count }, (_, index): DeviceDefinition => {
    const id = `dev-${index + 1}`;
    let n = 0;
    const read = vi.fn(async (): Promise<DeviceReading> => {
      n += 1;
      return index % 2 === 0
        ? { kind: 'network', network: { name: `Unit ${index + 1}`, ports: 1, z0: 50, freqHz: [1, 2], s: { S11: { re: [n, n], im: [0, 0] } } } }
        : { kind: 'traces', name: `Unit ${index + 1}`, traces: [{ id: 'a', name: 'A', domain: 'time', yUnit: 'V', x: [0, 1], y: [n, n] }] };
    });
    const close = vi.fn(async () => {});
    reads.set(id, read);
    closes.set(id, close);
    return {
      id, name: `Unit ${index + 1}`, transport: { kind: 'none' },
      panel: { gain: { kind: 'number', title: 'Gain', defaultValue: index } },
      connect: async () => ({ identify: async () => ({ model: `Unit ${index + 1}` }), read, close }),
    };
  });
  const plugin: PluginDefinition = {
    id: 'bench', name: 'Bench', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Several devices', contributes: { devices },
  };

  let hub: ReturnType<typeof useDevices> | undefined;
  let workspace: ReturnType<typeof useAggregateWorkspace> | undefined;
  let running: readonly string[] = [];
  function Probe() {
    hub = useDevices();
    workspace = useAggregateWorkspace();
    running = useRunningDeviceFiles();
    return null;
  }
  const plugins = [plugin];
  const view = render(
    <ToastProvider><DialogProvider><ShortcutProvider><AggregateWorkspaceProvider><AnalysisCacheProvider>
      <PointerReadoutProvider><SharedHoverProvider><PaneViewProvider>
        <DeviceProvider plugins={plugins}><Probe /><TopBar /><Sidebar /></DeviceProvider>
      </PaneViewProvider></SharedHoverProvider></PointerReadoutProvider>
    </AnalysisCacheProvider></AggregateWorkspaceProvider></ShortcutProvider></DialogProvider></ToastProvider>,
  );
  const device = (id: string) => {
    const found = hub?.connections.find(item => item.device.id === id);
    if (!found) throw new Error(`${id} is not connected.`);
    return found;
  };
  const files = () => workspace?.state.files.files ?? [];
  return {
    ...view, reads, closes, device, files,
    get ids() { return hub?.connections.map(item => item.device.id); },
    get running() { return running; },
    get liveIds() { return workspace?.state.files.liveFileIds ?? []; },
    file: (id: string) => files().find(item => String(item.id) === device(id).liveFileId),
    connect: (...ids: string[]) => act(async () => { await Promise.all(ids.map(id => hub?.connect(id))); }),
    disconnect: (id: string) => act(async () => { await hub?.disconnect(id); }),
    read: (id: string) => act(async () => { await device(id).readOnce(); }),
    history: (type: 'undo' | 'redo') => act(() => workspace?.historyDispatch({ type })),
  };
}

it('streams two devices into their own files, and one failing does not touch the other', async () => {
  const b = bench(2);
  await b.connect('dev-1', 'dev-2');
  expect(b.device('dev-1').settings).toEqual({ gain: 0 });
  expect(b.device('dev-2').settings).toEqual({ gain: 1 });
  act(() => { b.device('dev-1').start(); b.device('dev-2').start(); });
  await waitFor(() => expect(b.running).toHaveLength(2));
  await waitFor(() => expect(b.file('dev-1')?.touchstoneNetwork?.samples[0]?.sMatrix[0]?.[0]?.re).toBeGreaterThan(2));
  await waitFor(() => expect(b.file('dev-2')?.traces[0]?.data[0]?.amp).toBeGreaterThan(2));
  expect(b.files()).toHaveLength(2);
  act(() => b.device('dev-1').setSettings({ gain: 9 }));
  expect(b.device('dev-2').settings).toEqual({ gain: 1 });

  const kept = b.device('dev-1').liveFileId;
  b.reads.get('dev-1')?.mockRejectedValueOnce(new Error('Cable removed.'));
  await waitFor(() => expect(b.device('dev-1').status).toMatchObject({ phase: 'error', error: 'Cable removed.' }));
  expect(b.device('dev-2').status.phase).toBe('continuous');
  expect(b.liveIds).toEqual([b.device('dev-2').liveFileId]);
  const before = b.reads.get('dev-2')?.mock.calls.length ?? 0;
  await waitFor(() => expect(b.reads.get('dev-2')?.mock.calls.length).toBeGreaterThan(before + 2));

  // Reconnecting continues the same data with the same settings.
  await b.connect('dev-1');
  await b.read('dev-1');
  expect(b.device('dev-1').liveFileId).toBe(kept);
  expect(b.device('dev-1').settings).toEqual({ gain: 9 });
  expect(b.files()).toHaveLength(2);
  expect(b.liveIds).toHaveLength(2);

  await b.disconnect('dev-1');
  expect(b.ids).toEqual(['dev-2']);
  expect(b.closes.get('dev-2')).not.toHaveBeenCalled();
  expect(b.device('dev-2').status.phase).toBe('continuous');
  b.unmount();
  await waitFor(() => expect(b.closes.get('dev-2')).toHaveBeenCalledTimes(1));
});

it('undo removes only the first reading of one device and keeps the other updating', async () => {
  const b = bench(2);
  await b.connect('dev-1', 'dev-2');
  await b.read('dev-1');
  await b.read('dev-2');
  await b.read('dev-1');
  b.history('undo');
  expect(b.device('dev-2')).toMatchObject({ liveFileId: null, status: { error: 'Live data was removed; measurement paused.' } });
  expect(b.files()).toHaveLength(1);
  expect(b.file('dev-1')?.touchstoneNetwork?.samples[0]?.sMatrix[0]?.[0]?.re).toBe(2);
  await b.read('dev-1');
  await b.read('dev-2');
  expect(b.file('dev-1')?.touchstoneNetwork?.samples[0]?.sMatrix[0]?.[0]?.re).toBe(3);
  expect(b.file('dev-2')?.traces[0]?.data[0]?.amp).toBe(2);
  expect(b.files()).toHaveLength(2);
});

it(`connects at most ${MAX_CONNECTED_DEVICES} devices and says why the rest are unavailable`, async () => {
  const user = userEvent.setup();
  const b = bench(MAX_CONNECTED_DEVICES + 1);
  await b.connect('dev-1', 'dev-2', 'dev-3', 'dev-4', 'dev-5');
  expect(b.ids).toEqual(['dev-1', 'dev-2', 'dev-3', 'dev-4']);
  await user.click(screen.getByRole('button', { name: 'Connect, 4 devices' }));
  const last = within(screen.getByRole('menu', { name: 'Connect' })).getByRole('menuitem', { name: 'Unit 5' });
  expect(last).toHaveAttribute('aria-disabled', 'true');
  expect(last).toHaveAttribute('title', 'Up to 4 devices at once. Disconnect one first');
  await user.click(screen.getByRole('menuitem', { name: 'Disconnect Unit 2' }));
  await waitFor(() => expect(b.ids).toEqual(['dev-1', 'dev-3', 'dev-4']));
  await b.connect('dev-5');
  expect(b.ids).toHaveLength(4);
});

it('waits for a device to finish closing before it connects again', async () => {
  const b = bench(2);
  await b.connect('dev-1', 'dev-2');
  let finish: () => void = () => {};
  b.closes.get('dev-1')?.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Connect, 2 devices' }));
  await user.click(screen.getByRole('menuitem', { name: 'Disconnect Unit 1' }));
  await user.click(screen.getByRole('button', { name: 'Connect, Unit 2' }));
  await user.click(screen.getByRole('menuitem', { name: 'Unit 1' }));
  expect(b.ids).toEqual(['dev-2', 'dev-1']);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(b.device('dev-1').status.phase).toBe('connecting');
  await act(async () => { finish(); });
  await waitFor(() => expect(b.device('dev-1').status.phase).toBe('ready'));
});

it('shows live data in the device card, and lists it as a file only after disconnecting', async () => {
  const user = userEvent.setup();
  const b = bench(2);
  await b.connect('dev-1', 'dev-2');
  await b.read('dev-1');
  await b.read('dev-2');
  const card = within(screen.getByRole('group', { name: 'Unit 1' }));
  expect(card.getByText('1 port · 2 pts')).toBeVisible();
  expect(card.getByRole('button', { name: 'Matrix' })).toBeVisible();
  expect(card.queryByText('Unit 1.s1p')).toBeNull();
  expect(card.queryByRole('button', { name: /^Remove/ })).toBeNull();
  expect(within(screen.getByRole('group', { name: 'Unit 2' })).queryByRole('button', { name: 'Matrix' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove Unit 1.s1p' })).toBeNull();

  expect(screen.queryByText(/^Opened/)).toBeNull();
  expect(screen.queryByText('Drop files here')).toBeNull();
  expect(screen.getByText('No files yet. Capture saves a copy here.')).toBeVisible();

  act(() => b.device('dev-2').capture());
  expect(screen.getByText('Captured to Files')).toBeVisible();
  expect(screen.getByRole('button', { name: /^Remove Unit 2 captured/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Hide Unit 1 settings' }));
  expect(card.getByRole('button', { name: 'Gain', hidden: true })).not.toBeVisible();

  // Closing all files leaves connected devices alone.
  await user.click(screen.getByRole('button', { name: 'Files actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Remove all files…' }));
  await waitFor(() => expect(b.files()).toHaveLength(2));
  expect(b.device('dev-2').status.error).toBeUndefined();

  // Every button in a device card explains itself on hover.
  for (const button of screen.getByRole('group', { name: 'Unit 1' }).querySelectorAll('button')) {
    const tip = document.getElementById((button.getAttribute('aria-describedby') ?? button.parentElement?.getAttribute('aria-describedby')) ?? '');
    expect(button.title || tip?.textContent, button.outerHTML).toBeTruthy();
  }

  await b.disconnect('dev-1');
  expect(screen.queryByRole('group', { name: 'Unit 1' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove Unit 1.s1p' })).toBeVisible();
}, 15_000);

it('takes its data back from Files when a device connects again', async () => {
  const b = bench(1);
  await b.connect('dev-1');
  await b.read('dev-1');
  await b.disconnect('dev-1');
  expect(screen.getByRole('button', { name: 'Remove Unit 1.s1p' })).toBeVisible();
  await b.connect('dev-1');
  expect(screen.queryByRole('button', { name: 'Remove Unit 1.s1p' })).toBeNull();
  await b.read('dev-1');
  expect(b.files()).toHaveLength(1);
  expect(within(screen.getByRole('group', { name: 'Unit 1' })).getByText('1 port · 2 pts')).toBeVisible();
});
