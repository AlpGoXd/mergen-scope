// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '../../src/components/layout/TopBar';
import { SettingsSheet } from '../../src/components/settings/SettingsSheet';
import { DeviceSection } from '../../src/components/sidebar/DeviceSection';
import {
  BUILTIN_PLUGINS,
  DEFAULT_ENABLED_PLUGIN_IDS,
  enabledPlugins,
  pluginCaption,
  pluginContributionLabel,
} from '../../src/plugins/registry';
import { createSimulatedVnaPlugin } from '../../src/plugins/builtin/simulated-vna';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { DeviceProvider, useDevice } from '../../src/stores/device-store';
import { DialogProvider } from '../../src/stores/dialog-store';
import { PaneViewProvider } from '../../src/stores/pane-view-store';
import { PLUGIN_STORAGE_KEY, PluginProvider, readPluginChoices, usePlugins } from '../../src/stores/plugin-store';
import { PointerReadoutProvider } from '../../src/stores/pointer-readout-store';
import { SharedHoverProvider } from '../../src/stores/shared-hover-store';
import { ShortcutProvider } from '../../src/stores/shortcut-store';
import { ToastProvider } from '../../src/stores/toast-store';
import type { DeviceReading, DeviceSession, PluginDefinition } from '../../src/types/plugin';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeReading(name = 'Mock VNA'): DeviceReading {
  return {
    kind: 'network',
    network: {
      name,
      ports: 2,
      z0: 50,
      freqHz: [800e6, 1200e6],
      s: {
        S11: { re: [0.1, 0.2], im: [0, 0] },
        S21: { re: [0.8, 0.7], im: [0, 0] },
      },
    },
  };
}

function makeCustomPlugin(
  id: string,
  deviceId: string,
  name: string,
  connect: () => Promise<DeviceSession>,
): PluginDefinition {
  return {
    id,
    name,
    version: '1.0.0',
    apiVersion: 1,
    author: 'Test',
    description: `${name} description.`,
    contributes: {
      devices: [
        {
          id: deviceId,
          name,
          transport: { kind: 'none' },
          connect,
        },
      ],
    },
  };
}

function AppShell({
  plugins,
  children,
}: {
  readonly plugins?: readonly PluginDefinition[];
  readonly children: React.ReactNode;
}) {
  return (
    <ToastProvider>
      <DialogProvider>
        <ShortcutProvider>
          <SharedHoverProvider>
            <PointerReadoutProvider>
              <PaneViewProvider>
                <AggregateWorkspaceProvider>
                  <PluginProvider {...(plugins ? { plugins } : {})}>
                    <DeviceProvider>{children}</DeviceProvider>
                  </PluginProvider>
                </AggregateWorkspaceProvider>
              </PaneViewProvider>
            </PointerReadoutProvider>
          </SharedHoverProvider>
        </ShortcutProvider>
      </DialogProvider>
    </ToastProvider>
  );
}

describe('Plugin registry helpers (JOB-3 Section 1 & 4)', () => {
  it('defaults Simulated VNA to off, honors explicit on/off, and ignores unknown ids', () => {
    expect(DEFAULT_ENABLED_PLUGIN_IDS).toEqual([]);
    expect(enabledPlugins(BUILTIN_PLUGINS, {})).toEqual([]);
    expect(enabledPlugins(BUILTIN_PLUGINS, { 'unknown-plugin': true })).toEqual([]);

    const enabled = enabledPlugins(BUILTIN_PLUGINS, {
      'builtin-simulated-vna': true,
      'unknown-plugin': true,
    });
    expect(enabled.map((p) => p.id)).toEqual(['builtin-simulated-vna']);

    const disabled = enabledPlugins(BUILTIN_PLUGINS, { 'builtin-simulated-vna': false });
    expect(disabled).toEqual([]);
  });

  it('builds contribution kind label and caption from contributes', () => {
    const sim = createSimulatedVnaPlugin();
    expect(pluginContributionLabel(sim)).toBe('Device');
    expect(pluginCaption(sim)).toBe('Device · Synthetic two-port filter for demos and testing.');

    const emptyPlugin: PluginDefinition = {
      id: 'empty',
      name: 'Empty',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Test',
      description: 'Does nothing yet.',
      contributes: {},
    };
    expect(pluginContributionLabel(emptyPlugin)).toBe('');
    expect(pluginCaption(emptyPlugin)).toBe('Does nothing yet.');
  });
});

function makeMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    clear(): void {
      data.clear();
    },
  };
}

describe('PluginProvider store (JOB-3 Section 1)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('remembers choices in localStorage, resets cleanly, and preserves enabled array identity', () => {
    const { result, rerender } = renderHook(() => usePlugins(), {
      wrapper: ({ children }: { children: React.ReactNode }) => <PluginProvider>{children}</PluginProvider>,
    });

    const initialEnabled = result.current.enabled;
    expect(initialEnabled).toEqual([]);
    expect(result.current.isEnabled('builtin-simulated-vna')).toBe(false);

    // Unrelated rerender keeps same array identity
    rerender();
    expect(result.current.enabled).toBe(initialEnabled);

    // Turn on -> persists to localStorage
    act(() => {
      result.current.setEnabled('builtin-simulated-vna', true);
    });
    const afterOn = result.current.enabled;
    expect(afterOn.map((p) => p.id)).toEqual(['builtin-simulated-vna']);
    expect(result.current.isEnabled('builtin-simulated-vna')).toBe(true);
    expect(JSON.parse(localStorage.getItem(PLUGIN_STORAGE_KEY) ?? '{}')).toEqual({
      'builtin-simulated-vna': true,
    });

    // No-op setEnabled keeps exact same array identity
    act(() => {
      result.current.setEnabled('builtin-simulated-vna', true);
    });
    expect(result.current.enabled).toBe(afterOn);

    // Reset clears storage and turns plugin back off
    act(() => {
      result.current.reset();
    });
    expect(result.current.enabled).toEqual([]);
    expect(result.current.isEnabled('builtin-simulated-vna')).toBe(false);
    expect(localStorage.getItem(PLUGIN_STORAGE_KEY)).toBeNull();
  });

  it('survives broken or hostile localStorage content and keeps unknown ids', () => {
    localStorage.setItem(PLUGIN_STORAGE_KEY, '{not-json');
    expect(readPluginChoices()).toEqual({});

    localStorage.setItem(PLUGIN_STORAGE_KEY, '["builtin-simulated-vna"]');
    expect(readPluginChoices()).toEqual({});

    localStorage.setItem(PLUGIN_STORAGE_KEY, '123');
    expect(readPluginChoices()).toEqual({});

    localStorage.setItem(
      PLUGIN_STORAGE_KEY,
      JSON.stringify({
        'builtin-simulated-vna': true,
        badString: 'true',
        badNumber: 1,
        badNull: null,
        'future-plugin': true,
      }),
    );
    expect(readPluginChoices()).toEqual({
      'builtin-simulated-vna': true,
      'future-plugin': true,
    });

    // Unknown id is preserved when toggling another plugin
    const { result } = renderHook(() => usePlugins(), {
      wrapper: ({ children }: { children: React.ReactNode }) => <PluginProvider>{children}</PluginProvider>,
    });
    expect(result.current.isEnabled('builtin-simulated-vna')).toBe(true);
    act(() => {
      result.current.setEnabled('builtin-simulated-vna', false);
    });
    expect(JSON.parse(localStorage.getItem(PLUGIN_STORAGE_KEY) ?? '{}')).toEqual({
      'builtin-simulated-vna': false,
      'future-plugin': true,
    });
  });

  it('still works in memory when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
      clear: () => {
        throw new Error('SecurityError');
      },
    });

    const { result } = renderHook(() => usePlugins(), {
      wrapper: ({ children }: { children: React.ReactNode }) => <PluginProvider>{children}</PluginProvider>,
    });

    expect(result.current.enabled).toEqual([]);
    act(() => {
      result.current.setEnabled('builtin-simulated-vna', true);
    });
    expect(result.current.isEnabled('builtin-simulated-vna')).toBe(true);
    expect(result.current.enabled).toHaveLength(1);

    act(() => {
      result.current.reset();
    });
    expect(result.current.enabled).toEqual([]);
  });
});

describe('DeviceProvider follows PluginProvider (JOB-3 Section 2)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exposes no devices by default in StoreRoot when no plugin is enabled', () => {
    const { result } = renderHook(() => useDevice(), {
      wrapper: ({ children }: { children: React.ReactNode }) => <StoreRoot>{children}</StoreRoot>,
    });

    expect(result.current.devices).toEqual([]);
    expect(result.current.status.phase).toBe('idle');
  });

  it('disconnects once, keeps file without live mark, and returns to idle when active plugin is turned off while connected', async () => {
    let closeCalls = 0;
    const pluginA = makeCustomPlugin('plugin-a', 'dev-a', 'Device A', async () => ({
      identify: () => ({ model: 'Device A' }),
      read: async () => makeReading('Device A'),
      close: async () => {
        closeCalls += 1;
      },
    }));
    const pluginB = makeCustomPlugin('plugin-b', 'dev-b', 'Device B', async () => ({
      identify: () => ({ model: 'Device B' }),
      read: async () => makeReading('Device B'),
      close: async () => undefined,
    }));

    const { result } = renderHook(
      () => ({
        plugins: usePlugins(),
        device: useDevice(),
        workspace: useAggregateWorkspace(),
      }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <AppShell plugins={[pluginA, pluginB]}>{children}</AppShell>
        ),
      },
    );

    act(() => {
      result.current.plugins.setEnabled('plugin-a', true);
      result.current.plugins.setEnabled('plugin-b', true);
    });
    expect(result.current.device.devices.map((d) => d.id)).toEqual(['dev-a', 'dev-b']);

    await act(async () => {
      await result.current.device.connect('dev-a');
    });
    await act(async () => {
      await result.current.device.readOnce();
    });
    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(1));
    expect(result.current.workspace.state.files.liveFileIds).toHaveLength(1);

    // Turning off unrelated plugin B leaves Device A connected
    act(() => {
      result.current.plugins.setEnabled('plugin-b', false);
    });
    expect(result.current.device.status.phase).toBe('ready');
    expect(result.current.device.activeDevice?.id).toBe('dev-a');
    expect(closeCalls).toBe(0);

    // Turning off active plugin A disconnects once, keeps file as normal file
    act(() => {
      result.current.plugins.setEnabled('plugin-a', false);
    });
    await waitFor(() => expect(result.current.device.status.phase).toBe('idle'));
    expect(result.current.device.activeDevice).toBeNull();
    expect(result.current.device.liveFileId).toBeNull();
    expect(closeCalls).toBe(1);
    expect(result.current.workspace.state.files.files).toHaveLength(1);
    expect(result.current.workspace.state.files.liveFileIds ?? []).toEqual([]);
  });

  it('disconnects cleanly when active plugin is turned off while still connecting', async () => {
    let closeCalls = 0;
    const connectGate = deferred<DeviceSession>();
    const pluginA = makeCustomPlugin('plugin-a', 'dev-a', 'Slow Device', () => connectGate.promise);

    const { result } = renderHook(
      () => ({
        plugins: usePlugins(),
        device: useDevice(),
      }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <AppShell plugins={[pluginA]}>{children}</AppShell>
        ),
      },
    );

    act(() => {
      result.current.plugins.setEnabled('plugin-a', true);
    });

    act(() => {
      void result.current.device.connect('dev-a');
    });
    await waitFor(() => expect(result.current.device.status.phase).toBe('connecting'));

    // Disable while connecting
    act(() => {
      result.current.plugins.setEnabled('plugin-a', false);
    });
    await waitFor(() => expect(result.current.device.status.phase).toBe('idle'));

    // Even if connect resolves late, session is closed once and phase stays idle
    await act(async () => {
      connectGate.resolve({
        identify: () => ({ model: 'Slow Device' }),
        read: async () => makeReading('Slow Device'),
        close: async () => {
          closeCalls += 1;
        },
      });
    });
    await waitFor(() => expect(closeCalls).toBe(1));
    expect(result.current.device.status.phase).toBe('idle');
    expect(result.current.device.activeDevice).toBeNull();
  });
});

describe('TopBar & SettingsSheet Plugins integration (JOB-3 Section 3 & 4)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hides Connect when no device plugin is on, toggles it via Settings → Plugins, and resets via Reset all to defaults', async () => {
    const simPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });

    render(
      <AppShell plugins={[simPlugin]}>
        <TopBar />
        <DeviceSection />
        <SettingsSheet onClose={() => undefined} />
      </AppShell>,
    );

    // Initially off: no Connect button, Save & Export keep normal topbar-action-label (not is-wide-only)
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' }).querySelector('.is-wide-only')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export' }).querySelector('.is-wide-only')).toBeNull();

    // Settings → Plugins row exists with caption
    const pluginsHeading = screen.getByRole('heading', { name: 'Plugins' });
    expect(pluginsHeading).toBeInTheDocument();
    const simGroup = screen.getByRole('group', { name: 'Simulated VNA' });
    expect(within(simGroup).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Device · Synthetic two-port filter for demos and testing.')).toBeInTheDocument();

    // Turn on -> Connect appears, Save & Export become is-wide-only
    fireEvent.click(within(simGroup).getByRole('button', { name: 'On' }));
    const connectBtn = screen.getByRole('button', { name: 'Connect' });
    expect(connectBtn).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' }).querySelector('.is-wide-only')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Export' }).querySelector('.is-wide-only')).not.toBeNull();

    // Open Connect menu, connect to Simulated VNA
    fireEvent.click(connectBtn);
    fireEvent.click(within(screen.getByRole('menu', { name: 'Connect' })).getByRole('menuitem', { name: /Simulated VNA/ }));
    expect(await screen.findByRole('region', { name: 'Device' })).toBeInTheDocument();

    // Reset all to defaults turns plugin off, disconnects, and hides Connect & DeviceSection
    fireEvent.click(screen.getByRole('button', { name: 'Reset all to defaults' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Device' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(within(simGroup).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
  }, 15_000);

  it('closes an open Connect menu if the button disappears and leaves Plugins section out when there are no plugins', () => {
    const simPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });

    const { unmount } = render(
      <AppShell plugins={[simPlugin]}>
        <TopBar />
        <SettingsSheet onClose={() => undefined} />
      </AppShell>,
    );

    const simGroup = screen.getByRole('group', { name: 'Simulated VNA' });
    fireEvent.click(within(simGroup).getByRole('button', { name: 'On' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('menu', { name: 'Connect' })).toBeInTheDocument();

    // Turn plugin off while menu is open -> menu closes and does not reappear when turned back on
    fireEvent.click(within(simGroup).getByRole('button', { name: 'Off' }));
    expect(screen.queryByRole('menu', { name: 'Connect' })).toBeNull();
    fireEvent.click(within(simGroup).getByRole('button', { name: 'On' }));
    expect(screen.queryByRole('menu', { name: 'Connect' })).toBeNull();
    unmount();

    // Empty plugin list omits the Plugins section entirely
    render(
      <AppShell plugins={[]}>
        <SettingsSheet onClose={() => undefined} />
      </AppShell>,
    );
    expect(screen.queryByRole('heading', { name: 'Plugins' })).toBeNull();
  });
});
