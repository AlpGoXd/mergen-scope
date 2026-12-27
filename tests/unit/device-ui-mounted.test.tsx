// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/components/layout/Sidebar';
import { TopBar } from '../../src/components/layout/TopBar';
import { FileRow } from '../../src/components/left-panel/FileRow';
import { PluginForm } from '../../src/components/shared/PluginForm';
import { DeviceSection } from '../../src/components/sidebar/DeviceSection';
import { resolveAnalysisTarget } from '../../src/domain/analysis/registry';
import { reciprocityIsolationTool } from '../../src/domain/analysis/tools/reciprocity-isolation';
import { stabilityTool } from '../../src/domain/analysis/tools/stability';
import { createSimulatedVnaPlugin } from '../../src/plugins/builtin/simulated-vna';
import { AnalysisCacheProvider } from '../../src/stores/analysis-cache-store';
import { AggregateWorkspaceProvider, traceView, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { DeviceProvider, useDevices } from '../../src/stores/device-store';
import { useDevice } from './device-test-helpers';
import { DialogProvider } from '../../src/stores/dialog-store';
import { PaneViewProvider } from '../../src/stores/pane-view-store';
import { PointerReadoutProvider } from '../../src/stores/pointer-readout-store';
import { SharedHoverProvider } from '../../src/stores/shared-hover-store';
import { ShortcutProvider } from '../../src/stores/shortcut-store';
import { ToastProvider } from '../../src/stores/toast-store';
import type {
  DeviceContext, DeviceReading, DeviceSession, FormSchema, FormValues, PluginDefinition,
} from '../../src/types/plugin';

function MountedShell({
  plugins,
  children,
}: {
  readonly plugins: readonly PluginDefinition[];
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
                  <DeviceProvider plugins={plugins}>
                    <AnalysisCacheProvider>{children}</AnalysisCacheProvider>
                  </DeviceProvider>
                </AggregateWorkspaceProvider>
              </PaneViewProvider>
            </PointerReadoutProvider>
          </SharedHoverProvider>
        </ShortcutProvider>
      </DialogProvider>
    </ToastProvider>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSimpleReading(name = 'Mock VNA', sKeys: 'S11 + S21' | 'All' = 'All'): DeviceReading {
  const s11 = { re: [0.1, 0.2], im: [0, 0] };
  const s21 = { re: [0.8, 0.7], im: [0, 0] };
  const s = sKeys === 'All'
    ? { S11: s11, S12: s21, S21: s21, S22: s11 }
    : { S11: s11, S21: s21 };
  return {
    kind: 'network',
    network: {
      name,
      ports: 2,
      z0: 50,
      freqHz: [800e6, 1200e6],
      s,
    },
  };
}

const ALL_KINDS_SCHEMA: FormSchema = {
  start: { kind: 'frequency', title: 'Start', defaultValue: 800e6, min: 1e3, max: 6e9 },
  gain: { kind: 'number', title: 'Gain', unit: 'dB', defaultValue: -10, min: -40, max: 20, integer: true },
  mode: { kind: 'choice', title: 'Mode', options: ['Fast', 'Accurate'], defaultValue: 'Fast' },
  drift: { kind: 'boolean', title: 'Drift', defaultValue: true },
  zero: { kind: 'action', title: 'Zero' },
  reset: { kind: 'action', title: 'Reset calibration', help: 'Clears stored calibration.', danger: true },
  temp: { kind: 'readout', title: 'Board temperature', unit: 'C' },
};

describe('Device UI mounted components (Section 5 #4)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders PluginForm with every field kind, an unavailable readout, field/_form errors, and confirms danger actions via useAsk', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onAction = vi.fn();

    function ControlledForm({ errors }: { readonly errors?: Readonly<Record<string, string>> }) {
      const [values, setValues] = React.useState<FormValues>({
        start: 800e6,
        gain: -10,
        mode: 'Fast',
        drift: true,
      });
      return (
        <PluginForm
          schema={ALL_KINDS_SCHEMA}
          values={values}
          errors={errors}
          onChange={(next) => {
            setValues(next);
            onChange(next);
          }}
          onAction={onAction}
        />
      );
    }

    const { rerender } = render(
      <DialogProvider>
        <ControlledForm
          errors={{
            gain: 'Gain must be at most 20.',
            _form: 'Stop frequency must be greater than start frequency.',
          }}
        />
      </DialogProvider>,
    );

    // A readout without a value shows its label and an unavailable mark, not a control
    expect(screen.getByText('Board temperature')).toBeInTheDocument();
    const emptyReadout = document.querySelector('[data-readout="temp"]');
    expect(emptyReadout).toHaveTextContent('\u2014');
    expect(emptyReadout).toHaveAttribute('title', 'Not available');
    expect(screen.queryByRole('button', { name: 'Board temperature' })).toBeNull();

    // Field error under the field + _form error under the form
    const alerts = screen.getAllByRole('alert');
    expect(alerts.some((el) => el.textContent === 'Gain must be at most 20.')).toBe(true);
    expect(alerts.some((el) => el.textContent === 'Stop frequency must be greater than start frequency.')).toBe(true);
    const gainButton = screen.getByRole('button', { name: 'Gain' });
    const gainControl = gainButton.closest('.plugin-form__control');
    expect(gainControl?.querySelector('[role="alert"]')?.textContent).toBe('Gain must be at most 20.');

    // Frequency EditableValue parses 1.2 GHz
    await user.click(screen.getByRole('button', { name: 'Start' }));
    const startInput = screen.getByRole('textbox', { name: 'Start' });
    await user.clear(startInput);
    await user.type(startInput, '1.2 GHz{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ start: 1.2e9 }));

    // A narrow span stays readable: the value is shown to 1 Hz, not rounded to 1 GHz
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await user.clear(screen.getByRole('textbox', { name: 'Start' }));
    await user.type(screen.getByRole('textbox', { name: 'Start' }), '1000.2 MHz{Enter}');
    expect(screen.getByRole('button', { name: 'Start' })).toHaveTextContent('1.0002 GHz');
    expect(gainButton).toHaveTextContent('\u221210 dB');

    // Number EditableValue strips unit and accepts finite number
    await user.click(screen.getByRole('button', { name: 'Gain' }));
    const gainInput = screen.getByRole('textbox', { name: 'Gain' });
    await user.clear(gainInput);
    await user.type(gainInput, '6 dB{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ gain: 6 }));

    // Choice Select
    await user.selectOptions(screen.getByLabelText('Mode'), 'Accurate');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'Accurate' }));

    // Boolean toggle
    const driftToggle = screen.getByRole('button', { name: 'Drift' });
    expect(driftToggle).toHaveTextContent('On');
    await user.click(driftToggle);
    expect(driftToggle).toHaveTextContent('Off');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ drift: false }));

    // Non-danger action fires immediately without dialog
    await user.click(screen.getByRole('button', { name: 'Zero' }));
    expect(onAction).toHaveBeenCalledWith('zero', expect.objectContaining({ drift: false, mode: 'Accurate' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Danger action asks via useAsk DialogProvider: Cancel aborts, Confirm runs
    await user.click(screen.getByRole('button', { name: 'Reset calibration' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reset calibration' });
    expect(dialog).toHaveTextContent('Clears stored calibration.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(onAction).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Reset calibration' }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Reset calibration' });
    await user.click(within(dialog2).getByRole('button', { name: 'Reset calibration' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('reset', expect.objectContaining({ gain: 6 })));

    // Re-rendering without errors clears alert elements
    rerender(
      <DialogProvider>
        <ControlledForm />
      </DialogProvider>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drives DeviceSection buttons, disabled reasons, Reading… status, settings refusal, and error recovery', async () => {
    let connectGate = deferred<DeviceSession>();
    let readGate: ReturnType<typeof deferred<DeviceReading>> | null = null;
    const actionSpy = vi.fn(async () => undefined);

    const customPlugin: PluginDefinition = {
      id: 'bench-plugin',
      name: 'Bench Plugin',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Test',
      description: 'Test',
      contributes: {
        devices: [
          {
            id: 'bench-vna',
            name: 'Bench VNA',
            note: 'Test bench instrument',
            transport: { kind: 'none' },
            panel: {
              start: { kind: 'frequency', title: 'Start', defaultValue: 800e6, min: 1e3, max: 6e9 },
              stop: { kind: 'frequency', title: 'Stop', defaultValue: 1200e6, min: 1e3, max: 6e9 },
              cal: { kind: 'action', title: 'Zero' },
              reset: { kind: 'action', title: 'Reset', help: 'Wipe calibration?', danger: true },
            },
            connect: async () => connectGate.promise,
          },
        ],
      },
    };

    let deviceRef: ReturnType<typeof useDevice> | undefined;
    function Probe() {
      deviceRef = useDevice();
      return null;
    }

    render(
      <MountedShell plugins={[customPlugin]}>
        <Probe />
        <DeviceSection />
      </MountedShell>,
    );

    const getDevice = () => {
      if (!deviceRef) throw new Error('Device context unavailable');
      return deviceRef;
    };

    // Idle renders nothing
    expect(screen.queryByRole('region', { name: 'Device' })).toBeNull();

    // Start connecting -> connecting state
    act(() => {
      void getDevice().connect('bench-vna');
    });
    const connectingRegion = await screen.findByRole('region', { name: 'Device' });
    expect(connectingRegion).toHaveTextContent('Bench VNA');
    expect(connectingRegion).toHaveTextContent('Connecting…');
    expect(within(connectingRegion).getByRole('button', { name: 'Cancel' })).toBeEnabled();

    // Resolve connection -> ready phase
    await act(async () => {
      connectGate.resolve({
        identify: async () => ({ model: 'Bench VNA Pro', firmware: '2.4.1' }),
        check: (settings) => (Number(settings['stop']) <= Number(settings['start']) ? 'Stop must exceed Start.' : null),
        read: async () => {
          if (readGate) {
            return readGate.promise;
          }
          return makeSimpleReading('Bench VNA');
        },
        action: actionSpy,
        close: async () => undefined,
      });
    });

    await waitFor(() => expect(getDevice().status.phase).toBe('ready'));
    const readyRegion = screen.getByRole('region', { name: 'Device' });
    expect(readyRegion).toHaveTextContent('Bench VNA Pro');
    expect(readyRegion).toHaveTextContent('2.4.1');

    // Capture disabled with "Take a reading first" before any live file exists
    const captureBtn = within(readyRegion).getByRole('button', { name: 'Capture' });
    expect(captureBtn).toBeDisabled();
    expect(captureBtn.closest('.ui-tooltip-anchor')).toHaveAttribute('aria-describedby');
    expect(readyRegion).toHaveTextContent('Take a reading first');

    // Invalid settings disable Read and Continuous with the check reason while staying connected
    act(() => {
      getDevice().setSettings({ ...getDevice().settings, stop: 500e6 });
    });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Stop must exceed Start.'));
    expect(within(readyRegion).getByRole('button', { name: 'Read' })).toBeDisabled();
    expect(within(readyRegion).getByRole('button', { name: 'Continuous' })).toBeDisabled();
    expect(getDevice().status.phase).toBe('ready');

    // Fix settings -> Read and Continuous re-enable
    act(() => {
      getDevice().setSettings({ ...getDevice().settings, stop: 1200e6 });
    });
    await waitFor(() => expect(within(readyRegion).getByRole('button', { name: 'Read' })).toBeEnabled());
    expect(within(readyRegion).getByRole('button', { name: 'Continuous' })).toBeEnabled();

    // Slow Read > 300ms shows "Reading…" status and disables buttons & actions
    vi.useFakeTimers();
    readGate = deferred<DeviceReading>();
    act(() => {
      fireEvent.click(within(readyRegion).getByRole('button', { name: 'Read' }));
    });
    expect(getDevice().status.phase).toBe('reading');
    expect(within(readyRegion).getByRole('button', { name: 'Read' })).toBeDisabled();
    expect(within(readyRegion).getByRole('button', { name: 'Continuous' })).toBeDisabled();
    expect(within(readyRegion).getByRole('button', { name: 'Zero' })).toBeDisabled();
    expect(readyRegion).toHaveTextContent('Wait for the current reading to finish');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(310);
    });
    expect(within(readyRegion).getByRole('status')).toHaveTextContent('Reading…');

    await act(async () => {
      readGate?.resolve(makeSimpleReading('Bench VNA'));
      readGate = null;
    });
    vi.useRealTimers();

    await waitFor(() => expect(getDevice().status.phase).toBe('ready'));
    await waitFor(() => expect(within(readyRegion).getByRole('button', { name: 'Capture' })).toBeEnabled());

    // Continuous run turns Continuous -> Pause, disables Read & actions, keeps form editable
    act(() => {
      fireEvent.click(within(readyRegion).getByRole('button', { name: 'Continuous' }));
    });
    await waitFor(() => expect(getDevice().status.phase).toBe('continuous'));
    const pauseBtn = within(readyRegion).getByRole('button', { name: 'Pause' });
    expect(pauseBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(readyRegion).getByRole('button', { name: 'Read' })).toBeDisabled();
    expect(readyRegion).toHaveTextContent('Pause continuous reading first');
    expect(within(readyRegion).getByRole('button', { name: 'Zero' })).toBeDisabled();
    expect(within(readyRegion).getByRole('button', { name: 'Start' })).toBeEnabled();

    // Pause returns to ready
    act(() => {
      fireEvent.click(pauseBtn);
    });
    await waitFor(() => expect(getDevice().status.phase).toBe('ready'));

    // Disconnect then reconnect into an error state to verify error phase UI
    await act(async () => {
      await getDevice().disconnect();
    });
    expect(screen.queryByRole('region', { name: 'Device' })).toBeNull();

    connectGate = deferred<DeviceSession>();
    act(() => {
      void getDevice().connect('bench-vna');
    });
    await act(async () => {
      connectGate.reject(new Error('Cable disconnected.'));
    });
    await waitFor(() => expect(getDevice().status.phase).toBe('error'));
    const errorRegion = screen.getByRole('region', { name: 'Device' });
    expect(errorRegion).toHaveTextContent('Bench VNA');
    expect(within(errorRegion).getByRole('alert')).toHaveTextContent('Cable disconnected.');
    expect(within(errorRegion).getByRole('button', { name: 'Reconnect' })).toBeEnabled();
    expect(within(errorRegion).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });

  it('shows readouts, explains disabled actions, refuses changed settings after confirmation, and shows the busy action', async () => {
    const user = userEvent.setup();
    let pendingCheck = deferred<string | null>();
    let actionGate = deferred<void>();
    const actionSpy = vi.fn(async (_id: string, _settings: FormValues) => actionGate.promise);
    let deviceCtx: DeviceContext<null> | null = null;
    const panel: FormSchema = {
      slot: { kind: 'choice', title: 'Slot', options: ['1', '2', '3', '4'], defaultValue: '1' },
      save: { kind: 'action', title: 'Save calibration', help: 'Overwrite the calibration slot?', danger: true },
      temp: { kind: 'readout', title: 'Temperature', unit: '\u00b0C' },
      mode: { kind: 'readout', title: 'Mode' },
    };
    const plugin: PluginDefinition = {
      id: 'cal-plugin', name: 'Cal Plugin', version: '2.1.0', apiVersion: 1, author: 'Test', description: 'Test',
      contributes: {
        devices: [
          {
            id: 'cal-vna', name: 'Cal VNA', transport: { kind: 'none' }, panel,
            connect: async (ctx) => {
              deviceCtx = ctx;
              return {
                identify: async () => ({ model: 'Cal VNA' }),
                check: (settings) => settings['slot'] === '2' ? pendingCheck.promise
                  : settings['slot'] === '3' ? 'Slot 3 is write-protected.' : null,
                read: async () => makeSimpleReading('Cal VNA'),
                action: actionSpy,
                close: async () => undefined,
              };
            },
          },
          {
            id: 'plain-vna', name: 'Plain VNA', transport: { kind: 'none' }, panel,
            connect: async () => ({
              identify: async () => ({ model: 'Plain VNA' }),
              read: async () => makeSimpleReading('Plain VNA'),
              close: async () => undefined,
            }),
          },
        ],
      },
    };
    let deviceRef: ReturnType<typeof useDevice> | undefined;
    function Probe() {
      deviceRef = useDevice();
      return null;
    }
    const getDevice = () => {
      if (!deviceRef) throw new Error('Device context unavailable');
      return deviceRef;
    };
    render(
      <MountedShell plugins={[plugin]}>
        <Probe />
        <DeviceSection />
      </MountedShell>,
    );
    await act(async () => {
      await getDevice().connect('cal-vna');
    });
    const region = screen.getByRole('region', { name: 'Device' });
    const readout = (id: string) => region.querySelector(`[data-readout="${id}"]`);
    const saveButton = () => within(region).getByRole('button', { name: 'Save calibration' });

    // Readouts start unavailable, then show plugin values with units, without becoming controls.
    expect(readout('temp')).toHaveTextContent('\u2014');
    act(() => {
      deviceCtx?.setReadouts?.({ temp: 23.5, mode: 'Fast' });
    });
    expect(readout('temp')).toHaveTextContent('23.5 \u00b0C');
    expect(readout('mode')).toHaveTextContent('Fast');
    expect(getDevice().settings).toEqual({ slot: '1' });

    // Pending check: action disabled with an explanation; Continuous is unaffected.
    act(() => {
      getDevice().setSettings({ slot: '2' });
    });
    expect(saveButton()).toBeDisabled();
    expect(region).toHaveTextContent('Checking settings…');
    await act(async () => {
      pendingCheck.resolve('Slot 2 is busy.');
    });
    expect(saveButton()).toBeDisabled();
    expect(within(region).getByRole('alert')).toHaveTextContent('Slot 2 is busy.');
    expect(actionSpy).not.toHaveBeenCalled();

    // Recovery after a refusal.
    pendingCheck = deferred<string | null>();
    act(() => {
      getDevice().setSettings({ slot: '1' });
    });
    await waitFor(() => expect(saveButton()).toBeEnabled());

    // Settings change while the confirmation is open: the action is refused, not run with either slot.
    await user.click(saveButton());
    const dialog = await screen.findByRole('dialog', { name: 'Save calibration' });
    act(() => {
      getDevice().setSettings({ slot: '4' });
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save calibration' }));
    await waitFor(() => expect(region).toHaveTextContent('Settings changed while the action was waiting for confirmation'));
    expect(actionSpy).not.toHaveBeenCalled();

    // Confirmed with unchanged settings: runs with the visible slot and shows the busy state.
    await user.click(saveButton());
    const dialog2 = await screen.findByRole('dialog', { name: 'Save calibration' });
    await user.click(within(dialog2).getByRole('button', { name: 'Save calibration' }));
    await waitFor(() => expect(getDevice().status.phase).toBe('action'));
    expect(actionSpy).toHaveBeenCalledWith('save', { slot: '4' });
    expect(within(region).getByRole('button', { name: 'Read' })).toBeDisabled();
    expect(within(region).getByRole('button', { name: 'Continuous' })).toBeDisabled();
    expect(saveButton()).toBeDisabled();
    expect(region).toHaveTextContent('Wait for the current action to finish');
    await waitFor(() => expect(within(region).getByRole('status')).toHaveTextContent('Running Save calibration…'), { timeout: 2000 });
    await act(async () => {
      actionGate.resolve();
    });
    await waitFor(() => expect(getDevice().status.phase).toBe('ready'));
    expect(saveButton()).toBeEnabled();

    // Disconnect clears readouts; a session without an action handler keeps actions disabled.
    actionGate = deferred<void>();
    await act(async () => {
      await getDevice().disconnect();
    });
    await act(async () => {
      await getDevice().connect('plain-vna');
    });
    const plainRegion = screen.getByRole('region', { name: 'Device' });
    expect(plainRegion.querySelector('[data-readout="temp"]')).toHaveTextContent('\u2014');
    expect(within(plainRegion).getByRole('button', { name: 'Save calibration' })).toBeDisabled();
    expect(plainRegion).toHaveTextContent('This device does not handle actions');

    // The Log view shows the lightweight diagnostics.
    await user.click(within(plainRegion).getByRole('button', { name: 'Device actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Log' }));
    const log = within(plainRegion).getByLabelText('Device log');
    expect(log).toHaveTextContent('Plugin: Cal Plugin 2.1.0 · API 1');
    expect(log).toHaveTextContent('Transport: No connection');
    expect(log).toHaveTextContent('State: Connected');
    await act(async () => {
      await getDevice().disconnect();
    });
  });

  it('shows an accessible progress bar and device-driven controls without an undo step', async () => {
    const finish = deferred<void>();
    const plugin: PluginDefinition = {
      id: 'progress-fixture', name: 'Progress fixture', apiVersion: 1, version: '1.0.0',
      author: 'Tests', description: 'Device updates',
      contributes: { devices: [{
        id: 'progress-device', name: 'Progress device', transport: { kind: 'none' },
        panel: {
          range: { kind: 'choice', title: 'Range', options: ['Low', 'High'], defaultValue: 'Low' },
          calibrate: { kind: 'action', title: 'Calibrate' },
        },
        async connect(ctx: DeviceContext<null>) {
          return {
            identify: async () => ({ model: 'Progress device' }),
            read: async () => makeSimpleReading(),
            async action() {
              ctx.setSettings({ range: 'High' });
              ctx.setPanel({ range: { kind: 'choice', title: 'Updated range', options: ['Low', 'High'], defaultValue: 'Low' } });
              ctx.setProgress(0.4, 'Measuring reference');
              await finish.promise;
            },
            close: async () => {},
          };
        },
      }] },
    };
    const device = { current: undefined as ReturnType<typeof useDevice> | undefined };
    const undo = { current: 0 };
    function Probe() {
      device.current = useDevice();
      undo.current = useAggregateWorkspace().history.past.length;
      return null;
    }
    render(<MountedShell plugins={[plugin]}><Probe /><DeviceSection /></MountedShell>);
    await act(async () => { await device.current?.connect('progress-device'); });
    const initialUndo = undo.current;
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Calibrate' }));
    const bar = await screen.findByRole('progressbar', { name: 'Action progress' });
    expect(bar).toHaveAccessibleDescription('Measuring reference');
    expect(bar).toHaveAttribute('value', '0.4');
    expect(bar.closest('[aria-live]')).toBeNull();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Range' })).toHaveValue('High'));
    expect(screen.queryByRole('combobox', { name: 'Updated range' })).toBeNull();
    await act(async () => { finish.resolve(); });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Updated range' })).toHaveValue('High'));
    // Gone for the user, but its space stays so the card does not move with every reading.
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.querySelector('.device-section__progress')).not.toBeVisible();
    expect(undo.current).toBe(initialUndo);
    await act(async () => { await device.current?.disconnect(); });
  });

  it('renders TopBar Connect menu across idle, connecting, and connected states with 2 plugins', async () => {
    const user = userEvent.setup();
    const simPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });
    const connectGate = deferred<DeviceSession>();
    const secondPlugin: PluginDefinition = {
      id: 'second-plugin',
      name: 'Second Plugin',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Test',
      description: 'Test',
      contributes: {
        devices: [
          {
            id: 'bench-vna',
            name: 'Bench VNA',
            note: 'Lab vector analyzer',
            transport: { kind: 'none' },
            connect: async () => connectGate.promise,
          },
        ],
      },
    };

    let focusedDevice: string | undefined;
    let deviceRef: ReturnType<typeof useDevice> | undefined;
    let workspaceRef: ReturnType<typeof useAggregateWorkspace> | undefined;
    function Probe() {
      focusedDevice = useDevices().focus?.deviceId;
      deviceRef = useDevice();
      workspaceRef = useAggregateWorkspace();
      return null;
    }

    render(
      <MountedShell plugins={[simPlugin, secondPlugin]}>
        <Probe />
        <TopBar />
      </MountedShell>,
    );

    const getDevice = () => {
      if (!deviceRef) throw new Error('Missing device');
      return deviceRef;
    };
    const getWorkspace = () => {
      if (!workspaceRef) throw new Error('Missing workspace');
      return workspaceRef;
    };

    // Idle menu: both devices and their notes
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    const idleMenu = screen.getByRole('menu', { name: 'Connect' });
    const simItem = within(idleMenu).getByRole('menuitem', { name: /Simulated VNA/ });
    const benchItem = within(idleMenu).getByRole('menuitem', { name: /Bench VNA/ });
    expect(simItem).toHaveTextContent('Synthetic data, no hardware');
    expect(benchItem).toHaveTextContent('Lab vector analyzer');

    // Connecting state: Bench VNA connect stays pending -> "Connecting…" and Cancel menuitem
    await user.click(benchItem);
    const connectingBtn = await screen.findByRole('button', { name: 'Connect, connecting…' });
    await user.click(connectingBtn);
    const connectingMenu = screen.getByRole('menu', { name: 'Connect' });
    const cancelItem = within(connectingMenu).getByRole('menuitem', { name: 'Cancel Bench VNA' });
    await user.click(cancelItem);
    await waitFor(() => expect(getDevice().status.phase).toBe('idle'));
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();

    // Connect to Simulated VNA -> connected menu
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(within(screen.getByRole('menu', { name: 'Connect' })).getByRole('menuitem', { name: /Simulated VNA/ }));
    const connectedBtn = await screen.findByRole('button', { name: 'Connect, Simulated VNA' });
    expect(connectedBtn).not.toHaveClass('is-active');

    // Hide sidebar first, then show the device from the menu
    act(() => {
      getWorkspace().dispatch({ slice: 'ui', action: { type: 'SET', payload: { key: 'showSidebar', value: false } } });
    });
    expect(getWorkspace().state.ui.showSidebar).toBe(false);
    await user.click(connectedBtn);
    const connectedMenu = screen.getByRole('menu', { name: 'Connect' });
    const showPanelItem = within(connectedMenu).getByRole('menuitem', { name: 'Show Simulated VNA' });
    const disconnectItem = within(connectedMenu).getByRole('menuitem', { name: 'Disconnect Simulated VNA' });
    expect(within(connectedMenu).getByRole('menuitem', { name: /Bench VNA/ })).not.toHaveAttribute('aria-disabled');
    expect(disconnectItem).toBeEnabled();

    await user.click(showPanelItem);
    expect(getWorkspace().state.ui.showSidebar).toBe(true);
    expect(focusedDevice).toBe('simulated-vna');

    // Disconnect via menu returns to idle
    await user.click(screen.getByRole('button', { name: 'Connect, Simulated VNA' }));
    await user.click(within(screen.getByRole('menu', { name: 'Connect' })).getByRole('menuitem', { name: 'Disconnect Simulated VNA' }));
    await waitFor(() => expect(getDevice().status.phase).toBe('idle'));
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('shows Live/Paused badges in FileRow & Sidebar, disables unmeasured matrix cells and MM/Y/Z/ABCD, and blocks stability & reciprocity-isolation tools', async () => {
    const user = userEvent.setup();

    // Direct FileRow badge check
    const { rerender, unmount } = render(
      <FileRow
        format="S2P"
        name="Live.s2p"
        liveStatus="live"
        title="Live.s2p"
        state="ready"
        onMenu={() => undefined}
        onRemove={() => undefined}
      />,
    );
    expect(screen.getByText('Live').parentElement).toHaveClass('live-mark--live');
    rerender(
      <FileRow
        format="S2P"
        name="Live.s2p"
        liveStatus="paused"
        title="Live.s2p"
        state="ready"
        onMenu={() => undefined}
        onRemove={() => undefined}
      />,
    );
    expect(screen.getByText('Paused').parentElement).toHaveClass('live-mark--paused');
    unmount();

    // Full Sidebar + DeviceProvider check with Simulated VNA measuring S11 + S21 (leaving S12, S22 unmeasured)
    const simPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });
    let deviceRef: ReturnType<typeof useDevice> | undefined;
    let workspaceRef: ReturnType<typeof useAggregateWorkspace> | undefined;
    function Probe() {
      deviceRef = useDevice();
      workspaceRef = useAggregateWorkspace();
      return null;
    }

    render(
      <MountedShell plugins={[simPlugin]}>
        <Probe />
        <Sidebar />
      </MountedShell>,
    );

    const getDevice = () => {
      if (!deviceRef) throw new Error('Missing device');
      return deviceRef;
    };
    const getWorkspace = () => {
      if (!workspaceRef) throw new Error('Missing workspace');
      return workspaceRef;
    };

    await act(async () => {
      await getDevice().connect('simulated-vna');
    });
    await act(async () => {
      await getDevice().readOnce({
        ...getDevice().settings,
        measure: 'S11 + S21',
      });
    });

    await waitFor(() => expect(getWorkspace().state.files.files).toHaveLength(1));
    expect(screen.getByText('Paused').parentElement).toHaveClass('live-mark--paused');

    // Continuous run flips badge to Live
    act(() => {
      getDevice().start();
    });
    await waitFor(() => expect(screen.getByText('Live').parentElement).toHaveClass('live-mark--live'));
    act(() => {
      getDevice().pause();
    });
    await waitFor(() => expect(screen.getByText('Paused').parentElement).toHaveClass('live-mark--paused'));

    // Open Matrix if not open, verify S12 & S22 disabled with "S12 was not measured" / "S22 was not measured"
    const matrixBtn = screen.getByRole('button', { name: 'Matrix' });
    if (matrixBtn.getAttribute('aria-expanded') !== 'true') {
      await user.click(matrixBtn);
    }

    const s11Cell = screen.getByTestId('touchstone-cell-S11');
    const s21Cell = screen.getByTestId('touchstone-cell-S21');
    const s12Cell = screen.getByTestId('touchstone-cell-S12');
    const s22Cell = screen.getByTestId('touchstone-cell-S22');
    expect(s11Cell).toBeEnabled();
    expect(s21Cell).toBeEnabled();
    expect(s12Cell).toBeDisabled();
    expect(s12Cell).toHaveAttribute('title', 'S12 was not measured');
    expect(s22Cell).toBeDisabled();
    expect(s22Cell).toHaveAttribute('title', 'S22 was not measured');

    const familyGroup = screen.getByRole('group', { name: 'Parameter family' });
    for (const label of ['Mixed', 'Y', 'Z', 'ABCD']) {
      const btn = within(familyGroup).getByRole('button', { name: label });
      expect(btn).toBeDisabled();
      expect(btn).toHaveAttribute('title', 'Needs all S-parameters');
    }

    // Verify stability and reciprocity-isolation tools return "Needs all S-parameters"
    const liveTraceView = traceView(getWorkspace().state.files, getWorkspace().state.traces);
    const trace = liveTraceView.allTraces[0];
    const targetFile = getWorkspace().state.files.files[0];
    if (!trace || !targetFile) {
      throw new Error('Expected live trace and file');
    }
    const target = resolveAnalysisTarget({
      paneId: 'pane-1',
      paneTraces: [trace],
      activeTraceName: trace.name,
      zoom: null,
      files: [targetFile],
      datasets: targetFile.datasets,
      displayTraces: targetFile.displayTraces,
    });

    expect(target.touchstone?.notMeasured).toEqual(['S12', 'S22']);
    expect(stabilityTool.appliesToInputs?.({ traces: [trace], touchstone: target.touchstone })).toEqual({
      allowed: false,
      reason: 'Needs all S-parameters: some are missing. Measure them, or pick a trace from a complete Touchstone file.',
    });
    expect(reciprocityIsolationTool.appliesToInputs?.({ traces: [trace], touchstone: target.touchstone })).toEqual({
      allowed: false,
      reason: 'Needs all S-parameters: some are missing. Measure them, or pick a trace from a complete Touchstone file.',
    });

    await act(async () => {
      await getDevice().disconnect();
    });
  });
});
