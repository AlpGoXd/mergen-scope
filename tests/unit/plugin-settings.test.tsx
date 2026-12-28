// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '../../src/components/layout/TopBar';
import { SettingsSheet } from '../../src/components/settings/SettingsSheet';
import { DeviceSection } from '../../src/components/sidebar/DeviceSection';
import * as pluginStorage from '../../src/plugins/plugin-storage';
import * as signature from '../../src/domain/plugin-signature';
import * as sandbox from '../../src/plugins/sandbox';
import { MAX_INSTALLED_SOURCE_BYTES } from '../../src/plugins/plugin-source';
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
import { DeviceProvider } from '../../src/stores/device-store';
import { useDevice } from './device-test-helpers';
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

/** Opens a plugin's ⋯ menu and picks Reload or Remove. */
function pickAction(actions: HTMLElement, action: 'Reload' | 'Remove') {
  fireEvent.click(actions);
  fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${action}`) }));
}

describe('TopBar & SettingsSheet Plugins integration (JOB-3 Section 3 & 4)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('always shows Connect, fills its menu via Settings → Plugins, and resets via Reset all to defaults', async () => {
    const simPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });

    render(
      <AppShell plugins={[simPlugin]}>
        <TopBar />
        <DeviceSection />
        <SettingsSheet onClose={() => undefined} />
      </AppShell>,
    );

    // Initially off: Connect says there is no device
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('menu', { name: 'Connect' })).toHaveTextContent('No devices yet');
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    // Settings → Plugins row exists with caption
    const pluginsHeading = screen.getByRole('heading', { name: 'Plugins' });
    expect(pluginsHeading).toBeInTheDocument();
    const simGroup = screen.getByRole('group', { name: 'Simulated VNA' });
    expect(within(simGroup).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Synthetic two-port filter for demos and testing.')).toBeInTheDocument();

    // Turn on -> the device is in the Connect menu
    fireEvent.click(within(simGroup).getByRole('button', { name: 'On' }));
    const connectBtn = screen.getByRole('button', { name: 'Connect' });
    expect(connectBtn).toBeInTheDocument();

    // Open Connect menu, connect to Simulated VNA
    fireEvent.click(connectBtn);
    fireEvent.click(within(screen.getByRole('menu', { name: 'Connect' })).getByRole('menuitem', { name: /Simulated VNA/ }));
    expect(await screen.findByRole('region', { name: 'Device' })).toBeInTheDocument();

    // Reset all to defaults turns plugin off and disconnects; Connect stays
    fireEvent.click(screen.getByRole('button', { name: 'Reset all to defaults' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Device' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
    expect(within(simGroup).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
  }, 15_000);

  it('updates an open Connect menu when a plugin is switched, and offers installation with an empty list', async () => {
    const simPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });

    const { unmount } = render(
      <AppShell plugins={[simPlugin]}>
        <TopBar />
        <SettingsSheet onClose={() => undefined} />
      </AppShell>,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));
    const simGroup = screen.getByRole('group', { name: 'Simulated VNA' });
    fireEvent.click(within(simGroup).getByRole('button', { name: 'On' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('menu', { name: 'Connect' })).toBeInTheDocument();

    // Turn plugin off while menu is open -> its device leaves the menu; on again, it is back
    fireEvent.click(within(simGroup).getByRole('button', { name: 'Off' }));
    expect(screen.getByRole('menu', { name: 'Connect' })).toHaveTextContent('No devices yet');
    fireEvent.click(within(simGroup).getByRole('button', { name: 'On' }));
    expect(screen.getByRole('menu', { name: 'Connect' })).toHaveTextContent('Simulated VNA');
    unmount();

    // An empty list still needs the installation entry point.
    render(
      <AppShell plugins={[]}>
        <SettingsSheet onClose={() => undefined} />
      </AppShell>,
    );
    const section = within(screen.getByRole('region', { name: 'Plugins' }));
    await waitFor(() => expect(section.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));
    expect(section.queryByRole('group')).toBeNull();
  });
});

describe('Installed plugins in Settings', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
    vi.spyOn(pluginStorage, 'openPluginStorage').mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function showSettings() {
    const view = render(<AppShell><SettingsSheet onClose={() => undefined} /></AppShell>);
    const section = within(screen.getByRole('region', { name: 'Plugins' }));
    return { ...view, section, picker: section.getByLabelText('Plugin file') };
  }

  function pluginFile(name = 'bench.plugin.js', size = 0) {
    const file = new File([new Uint8Array(size)], name);
    const read = vi.fn().mockResolvedValue('plugin source');
    Object.defineProperty(file, 'text', { value: read });
    return { file, read };
  }

  function mockManifest(version: string, withBridge: boolean) {
    return {
      ok: true,
      manifest: {
        id: 'bench-bridge',
        name: 'Bench Bridge',
        version,
        apiVersion: 1,
        author: 'Example Lab',
        description: 'Reads a bench instrument.',
        contributes: {
          devices: [{
            id: 'vna',
            name: 'Bench VNA',
            transport: withBridge ? { kind: 'websocket', defaultPort: 8765 } : { kind: 'none' },
          }],
        },
      },
    } as const;
  }

  it('shows capabilities before install, supports cancelling and retrying the same file, and resets to Off', async () => {
    const preview = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', true));
    const { section, picker } = showSettings();
    const install = section.getByRole('button', { name: 'Install from file…' });
    expect(install).toHaveAttribute('aria-disabled', 'true');
    expect(section.getByText('Loading installed plugins…')).toBeInTheDocument();
    expect(picker).toHaveAttribute('accept', '.js');
    await section.findByText(/Plugin storage is unavailable/);
    expect(install).toHaveAttribute('aria-disabled', 'false');

    const { file } = pluginFile();
    const select = () => fireEvent.change(picker, { target: { files: [file] } });
    select();
    const prompt = within(await screen.findByRole('dialog', { name: 'Install Bench Bridge?' }));
    for (const detail of [
      'Reads a bench instrument.', '1.0.0', 'Example Lab (not verified)', 'Bench VNA', 'That program may have internet access',
      'Connects to a program on this computer, port 8765', /^Not reviewed by Mergen Scope\./,
    ]) expect(prompt.getByText(detail)).toBeInTheDocument();
    expect(section.queryByRole('group', { name: 'Bench Bridge' })).toBeNull();
    fireEvent.keyDown(prompt.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    await waitFor(() => expect(install).toHaveAttribute('aria-disabled', 'false'));
    expect(section.queryByRole('group', { name: 'Bench Bridge' })).toBeNull();

    select();
    const retry = within(await screen.findByRole('dialog', { name: 'Install Bench Bridge?' }));
    fireEvent.click(retry.getByRole('button', { name: 'Install' }));
    const group = within(await section.findByRole('group', { name: 'Bench Bridge' }));
    expect(preview).toHaveBeenCalledTimes(2);
    expect(section.getByText('Reads a bench instrument.')).toBeInTheDocument();
    expect(section.getByText('Device · Example Lab · v1.0.0 · Uses port 8765')).toBeInTheDocument();
    expect(group.getByRole('button', { name: 'On' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Reset all to defaults' }));
    expect(group.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    expect(section.getByRole('button', { name: 'Actions for Bench Bridge' })).toBeInTheDocument();
  });

  it('installs a reviewed plugin without asking, and warns when an unreviewed file replaces it, also on Reload', async () => {
    vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', true));
    const { section, picker } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    const signed = pluginFile();
    signed.read.mockResolvedValue('signed');
    const edited = pluginFile();
    edited.read.mockResolvedValue('edited');
    vi.spyOn(signature, 'reviewedPluginSources').mockImplementation(async sources => new Set(sources.filter(source => source === 'signed')));
    const select = (file: File) => fireEvent.change(picker, { target: { files: [file] } });

    select(signed.file);
    const actions = await section.findByRole('button', { name: 'Actions for Bench Bridge' });
    await waitFor(() => expect(section.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));

    const warning = /^The installed version is reviewed by Mergen Scope\. This one is not\./;
    select(edited.file);
    const replace = within(await screen.findByRole('dialog', { name: 'Replace Bench Bridge?' }));
    expect(replace.getByText(warning)).toBeInTheDocument();
    fireEvent.click(replace.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(section.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));

    const openPicker = vi.spyOn(picker as HTMLInputElement, 'click');
    pickAction(actions, 'Reload');
    await waitFor(() => expect(openPicker).toHaveBeenCalledOnce());
    select(edited.file);
    const reload = within(await screen.findByRole('dialog', { name: 'Reload Bench Bridge?' }));
    expect(reload.getByText(warning)).toBeInTheDocument();
  });

  it('asks when a reviewed update wants a new connection, and shows connections in the row', async () => {
    const manifest = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', false));
    vi.spyOn(signature, 'reviewedPluginSources').mockImplementation(async sources => new Set(sources));
    const { section, picker } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    const select = () => fireEvent.change(picker, { target: { files: [pluginFile().file] } });
    select();
    expect(await section.findByText('Device · Example Lab · v1.0.0')).toBeInTheDocument();

    manifest.mockResolvedValue(mockManifest('1.1.0', true));
    select();
    const question = within(await screen.findByRole('dialog', { name: 'Replace Bench Bridge?' }));
    expect(question.getByText('Reviewed by Mergen Scope')).toBeInTheDocument();
    expect(question.getByText(/It now also uses port 8765\./)).toBeInTheDocument();
    fireEvent.click(question.getByRole('button', { name: 'Install' }));
    expect(await section.findByText('Device · Example Lab · v1.1.0 · Uses port 8765')).toBeInTheDocument();

    manifest.mockResolvedValue(mockManifest('1.2.0', true));
    select();
    expect(await section.findByText('Updated Bench Bridge to version 1.2.0.')).toBeInTheDocument();
  });

  it('installs reviewed files of a batch and asks only about the others, and asks before going back a version', async () => {
    const manifests: Record<string, [string, string]> = { signed: ['a', '1.10.0'], older: ['a', '1.9.0'], plain: ['b', '1.0.0'] };
    vi.spyOn(sandbox, 'readPluginManifest').mockImplementation(async (source) => {
      const { ok, manifest } = mockManifest(manifests[source]?.[1] ?? '', false);
      const id = manifests[source]?.[0] ?? '';
      return { ok, manifest: { ...manifest, id, name: `Plugin ${id}` } };
    });
    vi.spyOn(signature, 'reviewedPluginSources').mockImplementation(async sources => new Set(sources.filter(source => source !== 'plain')));
    const { section, picker } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    const fileOf = (source: string) => {
      const { file, read } = pluginFile(`${source}.plugin.js`);
      read.mockResolvedValue(source);
      return file;
    };
    const select = (...sources: string[]) => fireEvent.change(picker, { target: { files: sources.map(fileOf) } });

    select('signed', 'plain');
    const question = within(await screen.findByRole('dialog', { name: 'Install 1 plugin?' }));
    expect(question.getByText('Plugin b')).toBeInTheDocument();
    expect(question.queryByText('Plugin a')).toBeNull();
    fireEvent.click(question.getByRole('button', { name: 'Cancel' }));
    expect(await section.findByText('Installed 1.')).toBeInTheDocument();
    expect(section.getByRole('group', { name: 'Plugin a' })).toBeInTheDocument();
    expect(section.queryByRole('group', { name: 'Plugin b' })).toBeNull();

    select('older');
    const back = within(await screen.findByRole('dialog', { name: 'Replace Plugin a?' }));
    expect(back.getByText(/^Version 1\.9\.0 is older than the installed 1\.10\.0\./)).toBeInTheDocument();
    fireEvent.click(back.getByRole('button', { name: 'Install' }));
    expect(await section.findByText('Updated Plugin a to version 1.9.0.')).toBeInTheDocument();
    select('signed');
    expect(await section.findByText('Updated Plugin a to version 1.10.0.')).toBeInTheDocument();
  });

  it('names both replacement versions and asks before removal', async () => {
    const preview = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', false));
    const { section, picker } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    const { file } = pluginFile();
    const select = () => fireEvent.change(picker, { target: { files: [file] } });
    select();
    const first = within(await screen.findByRole('dialog', { name: 'Install Bench Bridge?' }));
    expect(first.getByText('No connections')).toBeInTheDocument();
    fireEvent.click(first.getByRole('button', { name: 'Install' }));
    const actions = await section.findByRole('button', { name: 'Actions for Bench Bridge' });

    preview.mockResolvedValue(mockManifest('2.1.0', false));
    select();
    const replacement = within(await screen.findByRole('dialog', { name: 'Replace Bench Bridge?' }));
    expect(replacement.getByText(/Replace version 1\.0\.0 with Bench Bridge version 2\.1\.0/)).toBeInTheDocument();
    fireEvent.click(replacement.getByRole('button', { name: 'Install' }));
    await section.findByText(/Example Lab · v2\.1\.0/);

    pickAction(actions, 'Remove');
    const confirmation = within(await screen.findByRole('dialog', { name: 'Remove Bench Bridge?' }));
    fireEvent.click(confirmation.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Remove Bench Bridge?' })).toBeNull());
    expect(section.getByRole('group', { name: 'Bench Bridge' })).toBeInTheDocument();

    pickAction(actions, 'Remove');
    const second = within(await screen.findByRole('dialog', { name: 'Remove Bench Bridge?' }));
    fireEvent.click(second.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(section.queryByRole('group', { name: 'Bench Bridge' })).toBeNull());
  });

  it('reports byte limits, file read failures and refused manifests in the section', async () => {
    const preview = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue({ ok: false, reason: 'Plugin did not call definePlugin.' });
    const { section, picker } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    const select = (file: File) => fireEvent.change(picker, { target: { files: [file] } });

    const tooLarge = pluginFile('large.js', MAX_INSTALLED_SOURCE_BYTES + 1);
    select(tooLarge.file);
    expect(await section.findByRole('alert')).toHaveTextContent('Plugin file must be at most 1 MiB.');
    expect(tooLarge.read).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();

    const unreadable = pluginFile();
    unreadable.read.mockRejectedValue(new Error('File disappeared'));
    select(unreadable.file);
    expect(await section.findByRole('alert')).toHaveTextContent('Could not read the plugin file.');
    expect(preview).not.toHaveBeenCalled();

    const refused = pluginFile();
    select(refused.file);
    expect(await section.findByRole('alert')).toHaveTextContent('Plugin did not call definePlugin.');
    expect(section.getAllByRole('group')).toHaveLength(BUILTIN_PLUGINS.length);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('reloads a record with no handle, remembers the picked file and announces an unchanged version twice', async () => {
    const preview = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', false));
    const { section, picker } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    const { file } = pluginFile();
    fireEvent.change(picker, { target: { files: [file] } });
    const prompt = within(await screen.findByRole('dialog', { name: 'Install Bench Bridge?' }));
    fireEvent.click(prompt.getByRole('button', { name: 'Install' }));
    const actions = await section.findByRole('button', { name: 'Actions for Bench Bridge' });
    const getFile = vi.fn().mockResolvedValue(file);
    const queryPermission = vi.fn().mockResolvedValueOnce('prompt').mockResolvedValue('granted');
    const requestPermission = vi.fn().mockResolvedValue('granted');
    const native = vi.fn().mockResolvedValue([{ kind: 'file', getFile, queryPermission, requestPermission }]);
    vi.stubGlobal('showOpenFilePicker', native);

    pickAction(actions, 'Reload');
    const first = await section.findByText('Reloaded Bench Bridge version 1.0.0.');
    expect(first.closest('[role="status"]')).not.toBeNull();
    expect(queryPermission).not.toHaveBeenCalled();
    pickAction(actions, 'Reload');
    await waitFor(() => {
      const next = section.getByText('Reloaded Bench Bridge version 1.0.0.');
      expect(next).not.toBe(first);
    });
    expect(preview).toHaveBeenCalledTimes(3);
    expect(native).toHaveBeenCalledOnce();
    expect(queryPermission).toHaveBeenCalledExactlyOnceWith({ mode: 'read' });
    expect(requestPermission).toHaveBeenCalledExactlyOnceWith({ mode: 'read' });
    expect(getFile).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it.each(['missing file', 'refused permission'] as const)('offers a picker after %s and treats its cancellation quietly', async (failure) => {
    const preview = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', false));
    const { file } = pluginFile();
    const getFile = vi.fn().mockResolvedValueOnce(file).mockRejectedValue(new DOMException('', 'NotFoundError'));
    const queryPermission = vi.fn().mockResolvedValue(failure === 'missing file' ? 'granted' : 'prompt');
    const requestPermission = vi.fn().mockResolvedValue('denied');
    const native = vi.fn().mockResolvedValueOnce([{ kind: 'file', getFile, queryPermission, requestPermission }])
      .mockRejectedValueOnce(new DOMException('', 'AbortError'));
    vi.stubGlobal('showOpenFilePicker', native);
    const { section } = showSettings();
    await section.findByText(/Plugin storage is unavailable/);
    fireEvent.click(section.getByRole('button', { name: 'Install from file…' }));
    const prompt = within(await screen.findByRole('dialog', { name: 'Install Bench Bridge?' }));
    fireEvent.click(prompt.getByRole('button', { name: 'Install' }));
    const actions = await section.findByRole('button', { name: 'Actions for Bench Bridge' });
    await waitFor(() => expect(section.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));
    pickAction(actions, 'Reload');
    const alert = await section.findByRole('alert');
    expect(alert).toHaveTextContent(failure === 'missing file' ? 'The plugin file is missing' : 'Permission to read the plugin file was refused');
    expect(alert).toHaveTextContent('Click Reload again to choose a file.');
    expect(alert).toHaveTextContent('Bench Bridge was not reloaded; the installed version stays.');
    expect(preview).toHaveBeenCalledOnce();
    expect(requestPermission).toHaveBeenCalledTimes(failure === 'missing file' ? 0 : 1);
    pickAction(actions, 'Reload');
    await waitFor(() => expect(section.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));
    expect(native).toHaveBeenCalledTimes(2);
    expect(section.queryByRole('alert')).toBeNull();
    expect(section.queryByText(/Reloaded Bench Bridge/)).toBeNull();
  });

  it('uses the file input when the native picker is refused and confirms changed device access', async () => {
    const preview = vi.spyOn(sandbox, 'readPluginManifest').mockResolvedValue(mockManifest('1.0.0', false));
    vi.stubGlobal('showOpenFilePicker', vi.fn().mockRejectedValue(new DOMException('', 'SecurityError')));
    const { section, picker } = showSettings();
    const fallback = vi.spyOn(picker, 'click');
    await section.findByText(/Plugin storage is unavailable/);
    fireEvent.click(section.getByRole('button', { name: 'Install from file…' }));
    await waitFor(() => expect(fallback).toHaveBeenCalledOnce());
    const { file } = pluginFile();
    fireEvent.change(picker, { target: { files: [file] } });
    const install = within(await screen.findByRole('dialog', { name: 'Install Bench Bridge?' }));
    fireEvent.click(install.getByRole('button', { name: 'Install' }));
    const actions = await section.findByRole('button', { name: 'Actions for Bench Bridge' });
    await waitFor(() => expect(section.getByRole('button', { name: 'Install from file…' })).toHaveAttribute('aria-disabled', 'false'));

    preview.mockResolvedValue(mockManifest('2.0.0', true));
    pickAction(actions, 'Reload');
    await waitFor(() => expect(fallback).toHaveBeenCalledTimes(2));
    fireEvent.change(picker, { target: { files: [file] } });
    const confirm = within(await screen.findByRole('dialog', { name: 'Reload Bench Bridge?' }));
    expect(confirm.getByText('Connects to a program on this computer, port 8765')).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Reload' }));
    expect(await section.findByText('Reloaded Bench Bridge version 2.0.0.')).toBeInTheDocument();
  });
});
