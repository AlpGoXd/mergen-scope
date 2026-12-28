// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportDocumentDialog } from '../../src/components/chart/export/ExportDocumentDialog';
import * as exportPng from '../../src/components/chart/export/export-png';
import { PluginForm } from '../../src/components/shared/PluginForm';
import { buildNetworkProjectionDisplayTrace } from '../../src/domain/dataset-builders';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import * as pluginStorage from '../../src/plugins/plugin-storage';
import * as pluginRegistry from '../../src/plugins/registry';
import type { PluginCallOptions, PluginRunner } from '../../src/plugins/plugin-runner';
import { AggregateWorkspaceProvider } from '../../src/stores/aggregate-workspace-store';
import { DialogProvider } from '../../src/stores/dialog-store';
import { useFileDispatch } from '../../src/stores/file-store';
import { usePaneDispatch } from '../../src/stores/pane-store';
import { PaneViewProvider } from '../../src/stores/pane-view-store';
import { PluginProvider, usePlugins } from '../../src/stores/plugin-store';
import { PointerReadoutProvider } from '../../src/stores/pointer-readout-store';
import { SharedHoverProvider } from '../../src/stores/shared-hover-store';
import { ShortcutProvider } from '../../src/stores/shortcut-store';
import { ToastProvider } from '../../src/stores/toast-store';
import { useTraceState } from '../../src/stores/trace-store';
import type { ExportInput, ExportResult, FormSchema, FormValues, PluginContext, PluginDefinition } from '../../src/types/plugin';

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SAMPLE_S2P = [
  '# GHz S RI R 50',
  '1.0 -0.3 0.1 0.8 -0.1 0.8 -0.1 -0.2 0.1',
  '2.0  0.1 0.2 0.7 -0.2 0.7 -0.2  0.1 0.2',
].join('\n');

function MountedExportShell({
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
                  <PluginProvider plugins={plugins}>{children}</PluginProvider>
                </AggregateWorkspaceProvider>
              </PaneViewProvider>
            </PointerReadoutProvider>
          </SharedHoverProvider>
        </ShortcutProvider>
      </DialogProvider>
    </ToastProvider>
  );
}

describe('PluginForm new fields: text, section, shownWhen, and step', () => {
  it('renders text with defaultValue and maxLength, hides/shows sections and shownWhen fields, preserves hidden values, and reveals hidden fields on error', async () => {
    const user = userEvent.setup();
    const schema: FormSchema = {
      mode: { kind: 'choice', title: 'Mode', options: ['Simple', 'Custom'], defaultValue: 'Simple' },
      annotate: { kind: 'boolean', title: 'Include note', defaultValue: false },
      customSec: { kind: 'section', title: 'Custom options' },
      title: {
        kind: 'text',
        title: 'Report title',
        defaultValue: 'Bench sweep',
        shownWhen: { field: 'mode', values: ['Custom'] },
      },
      shortCode: {
        kind: 'text',
        title: 'Short code',
        defaultValue: 'A1',
        maxLength: 5,
        shownWhen: { field: 'mode', values: ['Custom'] },
      },
      noteSec: { kind: 'section', title: 'Annotations' },
      note: {
        kind: 'text',
        title: 'Note',
        defaultValue: '',
        shownWhen: { field: 'annotate', values: [true] },
      },
    };

    const latestValues = { current: { mode: 'Simple', annotate: false, title: 'Bench sweep', shortCode: 'A1', note: '' } as FormValues };

    function Controlled({ errors }: { readonly errors?: Readonly<Record<string, string>> }) {
      const [values, setValues] = React.useState<FormValues>(latestValues.current);
      return (
        <PluginForm
          schema={schema}
          values={values}
          errors={errors}
          onChange={(next) => {
            latestValues.current = next;
            setValues(next);
          }}
        />
      );
    }

    const { rerender } = render(<Controlled />);

    // Dependent fields and sections whose fields are all hidden are not rendered.
    expect(screen.queryByRole('heading', { name: 'Custom options' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Annotations' })).toBeNull();
    expect(screen.queryByLabelText('Report title')).toBeNull();
    expect(screen.queryByLabelText('Note')).toBeNull();

    // Switching choice to Custom reveals section and both text fields with their maxLength.
    await user.selectOptions(screen.getByLabelText('Mode'), 'Custom');
    expect(screen.getByRole('heading', { name: 'Custom options' })).toBeInTheDocument();
    const titleInput = screen.getByLabelText('Report title');
    const codeInput = screen.getByLabelText('Short code');
    expect(titleInput).toHaveValue('Bench sweep');
    expect(titleInput).toHaveAttribute('maxlength', '120');
    expect(codeInput).toHaveValue('A1');
    expect(codeInput).toHaveAttribute('maxlength', '5');

    await user.clear(titleInput);
    await user.type(titleInput, 'Antenna run');
    expect(latestValues.current['title']).toBe('Antenna run');

    // Hiding the field again keeps its edited value intact.
    await user.selectOptions(screen.getByLabelText('Mode'), 'Simple');
    expect(screen.queryByRole('heading', { name: 'Custom options' })).toBeNull();
    expect(latestValues.current['title']).toBe('Antenna run');

    // Switching boolean on reveals the Annotations section and Note field.
    await user.click(screen.getByRole('button', { name: 'Include note' }));
    expect(screen.getByRole('heading', { name: 'Annotations' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toBeInTheDocument();

    // An error on a hidden field forces that field (and its section) to show with the alert.
    rerender(<Controlled errors={{ shortCode: 'Short code must be text up to 5 characters.' }} />);
    expect(screen.getByRole('heading', { name: 'Custom options' })).toBeInTheDocument();
    expect(screen.getByLabelText('Short code')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Short code must be text up to 5 characters.');
    expect(screen.queryByLabelText('Report title')).toBeNull();
  });

  it('steps number fields with step without floating-point leftovers and clamps to min/max, while keeping default stepping without step', async () => {
    const user = userEvent.setup();
    const schema: FormSchema = {
      level: { kind: 'number', title: 'Level', unit: 'dB', defaultValue: 0.1, min: 0, max: 0.5, step: 0.2 },
      plain: { kind: 'number', title: 'Plain', defaultValue: 1.5 },
    };

    function Controlled() {
      const [values, setValues] = React.useState<FormValues>({ level: 0.1, plain: 1.5 });
      return <PluginForm schema={schema} values={values} onChange={setValues} />;
    }

    render(<Controlled />);

    // Field with step: 0.1 + 0.2 = 0.3 (not 0.30000000000000004), clamped at 0.5 and 0.
    await user.click(screen.getByRole('button', { name: 'Level' }));
    const levelInput = screen.getByRole('textbox', { name: 'Level' });
    fireEvent.keyDown(levelInput, { key: 'ArrowUp' });
    expect(levelInput).toHaveValue('0.3');
    fireEvent.keyDown(levelInput, { key: 'ArrowUp' });
    expect(levelInput).toHaveValue('0.5');
    fireEvent.keyDown(levelInput, { key: 'ArrowUp' });
    expect(levelInput).toHaveValue('0.5');
    fireEvent.keyDown(levelInput, { key: 'ArrowDown', shiftKey: true });
    expect(levelInput).toHaveValue('0');
    fireEvent.keyDown(levelInput, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Level' })).toHaveTextContent('0 dB');

    // Field without step keeps EditableValue's default last-digit stepping (1.5 -> 1.6).
    await user.click(screen.getByRole('button', { name: 'Plain' }));
    const plainInput = screen.getByRole('textbox', { name: 'Plain' });
    fireEvent.keyDown(plainInput, { key: 'ArrowUp' });
    expect(plainInput).toHaveValue('1.6');
  });
});

describe('ExportDocumentDialog plugin exporters', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
    vi.spyOn(pluginStorage, 'openPluginStorage').mockResolvedValue(null);
    // jsdom does not implement HTMLDialogElement.prototype.showModal / close.
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open');
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const renderPane = vi.fn().mockRejectedValue(new Error('not used'));

  function SeedTrace({ withTrace = true, enablePluginIds = [] as string[] }: { withTrace?: boolean; enablePluginIds?: string[] }) {
    const fileDispatch = useFileDispatch();
    const paneDispatch = usePaneDispatch();
    const { allTraces } = useTraceState();
    const plugins = usePlugins();
    const seededFile = React.useRef(false);
    const seededPane = React.useRef(false);

    React.useEffect(() => {
      if (seededFile.current) return;
      seededFile.current = true;
      for (const id of enablePluginIds) {
        plugins.setEnabled(id, true);
      }
      if (!withTrace) return;
      const parsed = parseMeasurementFile(SAMPLE_S2P, 'bench.s2p');
      const dataset = parsed.datasets?.find((entry) => entry.family === 'network');
      if (!dataset || dataset.family !== 'network') throw new Error('Expected network dataset');
      const displayS11 = buildNetworkProjectionDisplayTrace(dataset, { row: 0, col: 0, component: 'magnitude-db', label: 'S11' });
      const displayS21 = buildNetworkProjectionDisplayTrace(dataset, { row: 1, col: 0, component: 'magnitude-db', label: 'S21' });
      fileDispatch({
        type: 'ADD_PARSED_FILE',
        payload: {
          id: 'file-1',
          fileName: 'bench.s2p',
          text: SAMPLE_S2P,
          parsed: { ...parsed, displayTraces: [displayS11, displayS21] },
        },
      });
    }, [fileDispatch, plugins, withTrace, enablePluginIds]);

    React.useEffect(() => {
      if (!withTrace || seededPane.current || allTraces.length === 0) return;
      seededPane.current = true;
      for (const trace of allTraces) {
        paneDispatch({
          type: 'ASSIGN_TRACE_TO_PANE',
          payload: { trace, targetPaneId: 'pane-1', allTraces },
        });
      }
    }, [allTraces, paneDispatch, withTrace]);

    return null;
  }

  it('shows no Plugin formats row when no enabled plugin contributes an exporter', () => {
    render(
      <MountedExportShell plugins={[]}>
        <SeedTrace />
        <ExportDocumentDialog paneId="pane-1" close={vi.fn()} renderPane={renderPane} />
      </MountedExportShell>,
    );
    expect(screen.queryByRole('group', { name: 'Plugin formats' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Format' })).toBeInTheDocument();
  });

  it('lists exporters with plugin captions, locks scope to This pane, remembers valid options for the session only, and downloads cleaned files', async () => {
    const user = userEvent.setup();
    const downloadSpy = vi.spyOn(exportPng, 'downloadBlob').mockImplementation(() => undefined);
    const received: { input: ExportInput; options: FormValues }[] = [];

    const exporterPlugin: PluginDefinition = {
      id: 'lab-pack',
      name: 'Lab Pack',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Lab',
      description: 'Lab exporters.',
      contributes: {
        exporters: [
          {
            id: 'report',
            title: 'Lab report (.txt)',
            fileExtension: '.txt',
            options: {
              header: { kind: 'text', title: 'Header', defaultValue: 'Default header', maxLength: 40 },
              scale: { kind: 'number', title: 'Scale', defaultValue: 1, min: 1, max: 10, step: 1 },
            },
            export(input, options) {
              received.push({ input, options });
              return { data: `${String(options['header'])}:${input.traces.length}:${input.networks.length}`, fileName: '../../CON.exe' };
            },
          },
          {
            id: 'raw-bin',
            title: 'Binary dump (.bin)',
            fileExtension: '.bin',
            export() {
              return { data: new Uint8Array([1, 2, 3]), fileName: 'my-dump' };
            },
          },
        ],
      },
    };

    const optionsCache = new Map<string, FormValues>();
    const onClose = vi.fn();

    const { rerender } = render(
      <MountedExportShell plugins={[exporterPlugin]}>
        <SeedTrace enablePluginIds={['lab-pack']} />
        <ExportDocumentDialog paneId="pane-1" close={onClose} renderPane={renderPane} pluginOptionsCache={optionsCache} />
      </MountedExportShell>,
    );

    const pluginGroup = await screen.findByRole('group', { name: 'Plugin formats' });
    const reportBtn = within(pluginGroup).getByRole('button', { name: /Lab report \(\.txt\)/ });
    await waitFor(() => expect(reportBtn).not.toHaveAttribute('aria-disabled', 'true'));
    expect(reportBtn).toHaveTextContent('Lab Pack');
    expect(received).toHaveLength(0);

    // Selecting a plugin format deselects built-in Format, fixes What to This pane, shows no preview, and does NOT run the plugin yet.
    await user.click(reportBtn);
    expect(reportBtn).toHaveAttribute('aria-pressed', 'true');
    const formatGroup = screen.getByRole('group', { name: 'Format' });
    expect(within(formatGroup).getByRole('button', { name: 'PNG' })).toHaveAttribute('aria-pressed', 'false');

    const whatGroup = screen.getByRole('group', { name: 'What' });
    expect(within(whatGroup).getByRole('button', { name: 'This pane' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(whatGroup).getByRole('button', { name: 'All panes' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(whatGroup).getByRole('button', { name: 'Pick…' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('No preview for plugin formats')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull();
    expect(received).toHaveLength(0);

    // Edit options in PluginForm, verify invalid option blocks Save, then fix and save.
    const headerInput = screen.getByLabelText('Header');
    await user.clear(headerInput);
    await user.type(headerInput, 'Antenna check');

    await user.click(screen.getByRole('button', { name: 'Scale' }));
    const scaleInput = screen.getByRole('textbox', { name: 'Scale' });
    await user.clear(scaleInput);
    await user.type(scaleInput, '99{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Scale must be at most 10.');
    expect(screen.getByRole('button', { name: 'Save .txt' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Scale' }));
    const scaleInput2 = screen.getByRole('textbox', { name: 'Scale' });
    await user.clear(scaleInput2);
    await user.type(scaleInput2, '3{Enter}');
    expect(screen.getByRole('button', { name: 'Save .txt' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Save .txt' }));
    await waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(1));

    expect(received).toHaveLength(1);
    expect(received[0]?.options).toEqual({ header: 'Antenna check', scale: 3 });
    expect(received[0]?.input.name).toBe('Pane 1');
    expect(received[0]?.input.traces).toHaveLength(2);
    expect(received[0]?.input.networks).toHaveLength(1);

    // '../../CON.exe' cleans to 'CON.exe' (reserved Windows name!) -> falls back to pane name + declared .txt.
    const [fileName, blob] = downloadSpy.mock.calls[0] ?? [];
    expect(fileName).toBe('Pane 1.txt');
    expect(blob?.type).toBe('text/plain;charset=utf-8');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Options are remembered across reloads, with the plugin's other values, not with the built-in export options.
    expect(JSON.parse(localStorage.getItem('mergen-plugin-values') ?? '{}'))
      .toEqual({ 'lab-pack': { exporters: { report: { header: 'Antenna check', scale: 3 } } } });
    expect(localStorage.getItem('mergen-export-document-options')).toBeNull();

    // Re-mounting the dialog restores the remembered options and supports binary downloads with no options section.
    rerender(
      <MountedExportShell plugins={[exporterPlugin]}>
        <SeedTrace enablePluginIds={['lab-pack']} />
        <ExportDocumentDialog key="reopened" paneId="pane-1" close={onClose} renderPane={renderPane} pluginOptionsCache={optionsCache} />
      </MountedExportShell>,
    );
    const pluginGroup2 = await screen.findByRole('group', { name: 'Plugin formats' });
    await user.click(within(pluginGroup2).getByRole('button', { name: /Lab report \(\.txt\)/ }));
    expect(screen.getByLabelText('Header')).toHaveValue('Antenna check');

    // Switch to binary exporter (no options).
    await user.click(within(pluginGroup2).getByRole('button', { name: /Binary dump \(\.bin\)/ }));
    expect(screen.queryByText('Options')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save .bin' }));
    await waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(2));
    const [binName, binBlob] = downloadSpy.mock.calls[1] ?? [];
    expect(binName).toBe('my-dump.bin');
    expect(binBlob?.type).toBe('application/octet-stream');
  });

  it('disables plugin formats with a reason when the target pane has no traces', async () => {
    const exporterPlugin: PluginDefinition = {
      id: 'empty-check',
      name: 'Empty Check',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Lab',
      description: 'Test',
      contributes: {
        exporters: [{
          id: 'out',
          title: 'Plain (.txt)',
          fileExtension: '.txt',
          export: () => ({ data: 'ok' }),
        }],
      },
    };

    render(
      <MountedExportShell plugins={[exporterPlugin]}>
        <SeedTrace withTrace={false} enablePluginIds={['empty-check']} />
        <ExportDocumentDialog paneId="pane-1" close={vi.fn()} renderPane={renderPane} />
      </MountedExportShell>,
    );

    const group = await screen.findByRole('group', { name: 'Plugin formats' });
    const btn = within(group).getByRole('button', { name: /Plain \(\.txt\)/ });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAttribute('title', 'Pane 1 has no traces to export');
  });

  it('shows progress, cancels an in-flight export, shows plugin name on error, and falls back when plugin is turned off', async () => {
    const user = userEvent.setup();
    let activeGate = deferred<ExportResult>();
    let lastCtx: PluginContext | null = null;
    let shouldFail = false;

    const slowPlugin: PluginDefinition = {
      id: 'slow-pack',
      name: 'Slow Pack',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Lab',
      description: 'Slow exporter',
      contributes: {
        exporters: [{
          id: 'slow',
          title: 'Slow report (.txt)',
          fileExtension: '.txt',
          export(_input, _options, ctx) {
            lastCtx = ctx;
            if (shouldFail) throw new Error('Disk format unsupported.');
            return activeGate.promise;
          },
        }],
      },
    };

    let pluginApi: ReturnType<typeof usePlugins> | null = null;
    function Probe() {
      pluginApi = usePlugins();
      return null;
    }

    const onClose = vi.fn();
    render(
      <MountedExportShell plugins={[slowPlugin]}>
        <Probe />
        <SeedTrace enablePluginIds={['slow-pack']} />
        <ExportDocumentDialog paneId="pane-1" close={onClose} renderPane={renderPane} />
      </MountedExportShell>,
    );

    const group = await screen.findByRole('group', { name: 'Plugin formats' });
    const slowBtn = within(group).getByRole('button', { name: /Slow report/ });
    await waitFor(() => expect(slowBtn).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(slowBtn);
    await user.click(screen.getByRole('button', { name: 'Save .txt' }));

    // While running, progress is shown and Save is disabled so a second export cannot start.
    const progressEl = await screen.findByTestId('plugin-export-progress');
    expect(progressEl).toHaveTextContent('Exporting Slow report (.txt)…');
    expect(screen.getByRole('button', { name: 'Exporting…' })).toBeDisabled();

    act(() => {
      lastCtx?.setProgress(0.4, 'Formatting traces…');
    });
    expect(progressEl).toHaveTextContent('Formatting traces…');
    expect(progressEl).toHaveTextContent('40%');

    // Clicking Cancel aborts the signal and stops the export cleanly without showing an error.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('plugin-export-progress')).toBeNull());
    expect(lastCtx?.signal.aborted).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save .txt' })).toBeEnabled();

    // Failing exporter displays plugin name and reason in role="alert".
    shouldFail = true;
    activeGate = deferred<ExportResult>();
    await user.click(screen.getByRole('button', { name: 'Save .txt' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Slow Pack: Disk format unsupported.');

    // Closing the dialog while an export is running aborts it and invokes close.
    shouldFail = false;
    activeGate = deferred<ExportResult>();
    await user.click(screen.getByRole('button', { name: 'Save .txt' }));
    await screen.findByTestId('plugin-export-progress');
    await user.click(screen.getByRole('button', { name: 'Close export' }));
    expect(lastCtx?.signal.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Turning off the plugin while its format is selected falls back to the built-in format.
    act(() => {
      pluginApi?.setEnabled('slow-pack', false);
    });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Plugin formats' })).toBeNull());
    const formatGroup = screen.getByRole('group', { name: 'Format' });
    expect(within(formatGroup).getByRole('button', { name: 'PNG' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not let a cancelled run settling late clear the saving state or progress of a newer run', async () => {
    const user = userEvent.setup();
    const downloadSpy = vi.spyOn(exportPng, 'downloadBlob').mockImplementation(() => undefined);
    const firstGate = deferred<ExportResult>();
    const secondGate = deferred<ExportResult>();
    const calls: { options?: PluginCallOptions; dispose: ReturnType<typeof vi.fn> }[] = [];

    vi.spyOn(pluginRegistry, 'openPluginRunner').mockImplementation(() => {
      const index = calls.length;
      const dispose = vi.fn();
      const entry: { options?: PluginCallOptions; dispose: ReturnType<typeof vi.fn> } = { dispose };
      calls.push(entry);
      const runner: PluginRunner = {
        detect: vi.fn(),
        parse: vi.fn(),
        compute: vi.fn(),
        export: (_id, _input, _values, callOptions) => {
          entry.options = callOptions;
          return index === 0 ? firstGate.promise : secondGate.promise;
        },
        dispose,
      };
      return runner;
    });

    const slowPlugin: PluginDefinition = {
      id: 'race-pack',
      name: 'Race Pack',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Lab',
      description: 'Tests late-settling cancelled runs.',
      contributes: {
        exporters: [{
          id: 'report',
          title: 'Race report (.txt)',
          fileExtension: '.txt',
          export: () => ({ data: 'unused' }),
        }],
      },
    };

    const onClose = vi.fn();
    render(
      <MountedExportShell plugins={[slowPlugin]}>
        <SeedTrace enablePluginIds={['race-pack']} />
        <ExportDocumentDialog paneId="pane-1" close={onClose} renderPane={renderPane} />
      </MountedExportShell>,
    );

    const group = await screen.findByRole('group', { name: 'Plugin formats' });
    const btn = within(group).getByRole('button', { name: /Race report/ });
    await waitFor(() => expect(btn).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(btn);

    // Start run 1, report progress, then cancel it while its promise stays unsettled.
    await user.click(screen.getByRole('button', { name: 'Save .txt' }));
    const progress1 = await screen.findByTestId('plugin-export-progress');
    act(() => {
      calls[0]?.options?.onProgress?.({ fraction: 0.2, text: 'Run 1…' });
    });
    expect(progress1).toHaveTextContent('Run 1…');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('plugin-export-progress')).toBeNull());
    expect(calls[0]?.dispose).toHaveBeenCalled();

    // Start run 2 and report its progress.
    await user.click(screen.getByRole('button', { name: 'Save .txt' }));
    const progress2 = await screen.findByTestId('plugin-export-progress');
    act(() => {
      calls[1]?.options?.onProgress?.({ fraction: 0.6, text: 'Run 2…' });
    });
    expect(progress2).toHaveTextContent('Run 2…');
    expect(progress2).toHaveTextContent('60%');

    // Run 1 now fires a late progress update and rejects late (running its finally block).
    await act(async () => {
      calls[0]?.options?.onProgress?.({ fraction: 0.9, text: 'Stale run 1' });
      firstGate.reject(new Error('Late failure from run 1'));
      await Promise.resolve();
    });

    // Run 2's saving state and progress must remain intact, with no error alert.
    expect(screen.getByTestId('plugin-export-progress')).toHaveTextContent('Run 2…');
    expect(screen.getByTestId('plugin-export-progress')).toHaveTextContent('60%');
    expect(screen.getByRole('button', { name: 'Exporting…' })).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();

    // Completing run 2 downloads cleanly and closes the dialog.
    await act(async () => {
      secondGate.resolve({ data: 'fresh-data', fileName: 'run-2' });
    });
    await waitFor(() => expect(downloadSpy).toHaveBeenCalledTimes(1));
    expect(downloadSpy.mock.calls[0]?.[0]).toBe('run-2.txt');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(calls[1]?.dispose).toHaveBeenCalled();
  });
});
