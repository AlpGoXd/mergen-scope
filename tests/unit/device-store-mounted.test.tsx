// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createSimulatedVnaPlugin } from '../../src/plugins/builtin/simulated-vna';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { AggregateWorkspaceProvider, snapshotFromWorkspace, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { DeviceProvider, useDevices, useLivePreviews } from '../../src/stores/device-store';
import { useDevice } from './device-test-helpers';
import type { DeviceContext, DeviceReading, DeviceSession, PluginDefinition } from '../../src/types/plugin';

const NO_FILES: readonly string[] = [];

function makeWrapper(plugins?: readonly PluginDefinition[]) {
  return ({ children }: { children: React.ReactNode }) => (
    <AggregateWorkspaceProvider>
      <DeviceProvider {...(plugins ? { plugins } : {})}>{children}</DeviceProvider>
    </AggregateWorkspaceProvider>
  );
}

function mountTraceDevice() {
  let tick = 0;
  let shape = 'time';
  const read = vi.fn(async (): Promise<DeviceReading> => {
    const time = shape === 'time';
    const next = ++tick;
    return {
      kind: 'traces',
      name: 'Trace device',
      meta: next === 1 ? { Reading: next, Original: 'expires' } : { Reading: next },
      traces: [{
        id: 'ch1', name: 'Channel 1', domain: time ? 'time' : 'frequency', yUnit: time ? 'V' : 'dBm',
        x: { start: next, step: 1 }, y: Float32Array.from(next === 1 ? [1, 2] : [next, 3, 4]),
      }],
    };
  });
  const plugin: PluginDefinition = {
    id: 'test-trace-plugin', name: 'Trace plugin', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Test traces',
    contributes: { devices: [{
      id: 'test-trace-device', name: 'Trace device', transport: { kind: 'none' },
      connect: async () => ({ identify: async () => ({ model: 'Trace device' }), read, close: async () => undefined }),
    }] },
  };
  const { result } = renderHook(() => ({ device: useDevice(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
  return { result, read, changeShape: () => { shape = 'frequency'; } };
}

describe('live trace devices', () => {
  it('updates, streams and pauses one file, then captures and changes shape', async () => {
    const { result, read, changeShape } = mountTraceDevice();
    await act(async () => { await result.current.device.connect('test-trace-device'); });
    await act(async () => { await result.current.device.readOnce(); });
    const first = result.current.workspace.state.files.files[0];
    const traceId = first?.traces[0]?.id;
    const fileId = result.current.device.liveFileId;
    if (!first || !fileId) throw new Error('Expected a live waveform file.');
    expect(first.traces[0]).toMatchObject({ domain: 'time', data: [{ freq: 1, amp: 1 }, { freq: 2, amp: 2 }] });
    expect(first.meta).toEqual({ Reading: '1', Original: 'expires' });

    act(() => result.current.device.start());
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThanOrEqual(3));
    act(() => result.current.device.pause());
    await waitFor(() => expect(result.current.device.status.phase).toBe('ready'));
    const { workspace } = result.current;
    expect(workspace.state.files.files).toHaveLength(1);
    expect(workspace.state.files.liveFileIds).toEqual([fileId]);
    expect(workspace.history.past).toHaveLength(1);
    const latest = workspace.state.files.files[0];
    expect(latest?.traces[0]?.id).toBe(traceId);
    expect(latest?.traces[0]?.data).toHaveLength(3);
    expect(latest?.meta).toEqual({ Reading: String(read.mock.calls.length) });
    expect(latest?.traces[0]?.data[0]?.freq).toBe(read.mock.calls.length);

    act(() => result.current.device.capture());
    const capture = result.current.workspace.state.files.files[1];
    expect(capture?.fileName).toMatch(/^Trace device captured \d{2}-\d{2}-\d{2}$/);
    expect(capture?.meta).toEqual(latest?.meta);
    expect(capture?.traces[0]?.data).toEqual(latest?.traces[0]?.data);
    expect(capture?.traces[0]?.id).not.toBe(traceId);
    await act(async () => { await result.current.device.readOnce(); });
    const newest = result.current.workspace.state.files.files[0]?.traces[0]?.data;
    expect(newest).not.toEqual(capture?.traces[0]?.data);
    expect(result.current.workspace.state.files.files[1]).toBe(capture);
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(result.current.workspace.state.files.files).toHaveLength(1);
    expect(result.current.workspace.state.files.files[0]?.traces[0]?.data).toBe(newest);
    act(() => result.current.workspace.historyDispatch({ type: 'redo' }));
    expect(result.current.workspace.state.files.files[1]?.traces[0]?.data).toEqual(capture?.traces[0]?.data);
    expect(result.current.workspace.state.files.files[0]?.traces[0]?.data).toBe(newest);

    changeShape();
    await act(async () => { await result.current.device.readOnce(); });
    const files = result.current.workspace.state.files.files;
    expect(files[0]?.traces[0]?.data).toBe(newest);
    expect(files[2]?.traces[0]?.domain).toBe('frequency');
    expect(files[2]?.fileName).toBe('Trace device (2)');
    expect(result.current.workspace.state.files.liveFileIds).toEqual([files[2]?.id]);
    await act(async () => { await result.current.device.disconnect(); });
    expect(result.current.device.status.phase).toBe('idle');
    expect(result.current.workspace.state.files.liveFileIds).toEqual([]);
    expect(result.current.workspace.state.files.files).toHaveLength(3);
  });

  it.each(['disconnect', 'error', 'shape change'])('undo and redo keep the last reading after a %s', async (ending) => {
    const { result, read, changeShape } = mountTraceDevice();
    await act(async () => { await result.current.device.connect('test-trace-device'); });
    await act(async () => { await result.current.device.readOnce(); });
    const data = () => result.current.workspace.state.files.files[0]?.traces[0]?.data;
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'ui', action: {
      type: 'SET', payload: { key: 'traceColors', value: { x: '#123456' } },
    } } }));
    await act(async () => { await result.current.device.readOnce(); });
    await act(async () => { await result.current.device.readOnce(); });
    const last = data();
    expect(last?.[0]?.freq).toBe(3);
    if (ending === 'disconnect') await act(async () => { await result.current.device.disconnect(); });
    else if (ending === 'error') {
      read.mockRejectedValueOnce(new Error('Broken.'));
      await act(async () => { await result.current.device.readOnce(); });
      expect(result.current.device.status.phase).toBe('error');
    } else {
      changeShape();
      await act(async () => { await result.current.device.readOnce(); });
      act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    }
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(result.current.workspace.state.ui.traceColors).toEqual({});
    expect(data()).toEqual(last);
    act(() => result.current.workspace.historyDispatch({ type: 'redo' }));
    expect(result.current.workspace.state.ui.traceColors).toEqual({ x: '#123456' });
    expect(data()).toEqual(last);
  });

  it('follows new trace names, but not over a name the user gave', async () => {
    let count = 0;
    const plugin: PluginDefinition = {
      id: 'avg', name: 'Average', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Renames its traces',
      contributes: { devices: [{
        id: 'avg-dev', name: 'Average', transport: { kind: 'none' },
        connect: async () => ({
          identify: async () => ({ model: 'Average' }), close: async () => undefined,
          read: async () => {
            count += 1;
            return { kind: 'traces', name: 'Average', traces: ['a', 'b'].map(id => ({
              id, name: `${id} (${count})`, domain: 'time', yUnit: 'V', x: { start: 0, step: 1 }, y: [1, 2],
            })) };
          },
        }),
      }] },
    };
    const { result } = renderHook(() => ({ device: useDevice(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
    await act(async () => { await result.current.device.connect('avg-dev'); });
    await act(async () => { await result.current.device.readOnce(); });
    const file = () => result.current.workspace.state.files.files[0];
    const names = () => file()?.traces.map(trace => trace.dn);
    expect(names()).toEqual(['a (1)', 'b (1)']);
    const second = file()?.displayTraces?.[1];
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'files', action: {
      type: 'RENAME_DISPLAY_TRACE', payload: { fileId: String(file()?.id), displayTraceId: second?.id ?? '', label: 'Mine' },
    } } }));
    await act(async () => { await result.current.device.readOnce(); });
    expect(names()).toEqual(['a (2)', 'Mine']);
    expect(file()?.displayTraces?.[1]?.compat?.automaticDisplayName).toBe('b (2)');
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    await act(async () => { await result.current.device.readOnce(); });
    expect(names()).toEqual(['a (3)', 'b (3)']);
  });

  it('goes on with its own data when it connects again, so there is one file and one trace', async () => {
    const { result, read, changeShape } = mountTraceDevice();
    const files = () => result.current.workspace.state.files.files;
    const connect = () => act(async () => { await result.current.device.connect('test-trace-device'); });
    const readOnce = () => act(async () => { await result.current.device.readOnce(); });
    const disconnect = () => act(async () => { await result.current.device.disconnect(); });
    await connect();
    await readOnce();
    const id = String(files()[0]?.id);
    await disconnect();
    expect(result.current.workspace.state.files.liveFileIds ?? []).toEqual([]);

    // The card shows the old data at once, before a new reading.
    await connect();
    expect(result.current.device.liveFileId).toBe(id);
    expect(files()[0]?.meta.Reading).toBe('1');
    act(() => result.current.device.capture());
    expect(files()[1]?.fileName).toMatch(/captured/);
    await readOnce();
    expect(files()).toHaveLength(2);
    expect(files()[0]).toMatchObject({ id, meta: { Reading: '2' } });
    expect(files()[0]?.traces).toHaveLength(1);
    expect(result.current.workspace.state.files.liveFileIds).toEqual([id]);

    // Connecting without reading changes nothing, and the next connection still finds the data.
    await disconnect();
    await connect();
    await disconnect();
    expect(files()[0]?.meta.Reading).toBe('2');
    await connect();
    await readOnce();
    expect(files()).toHaveLength(2);

    // Other data, a renamed file or a removed one start new data and leave the old alone.
    await disconnect();
    changeShape();
    await connect();
    await readOnce();
    expect(files()).toHaveLength(3);
    expect(files()[0]?.meta.Reading).toBe('3');
    const second = String(files()[2]?.id);
    await disconnect();
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'files', action: {
      type: 'RENAME_FILE', payload: { fileId: second, name: 'Keep this' },
    } } }));
    await connect();
    expect(result.current.device.liveFileId).toBeNull();
    await readOnce();
    expect(files()).toHaveLength(4);
    expect(files()[2]).toMatchObject({ fileName: 'Keep this', meta: { Reading: '4' } });
    await disconnect();
    const before = files().length;
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'files', action: {
      type: 'REMOVE_FILE', payload: { fileId: String(files()[3]?.id) },
    } } }));
    expect(files()).toHaveLength(before - 1);
    await connect();
    await readOnce();
    expect(files()).toHaveLength(before);
    expect(read).toHaveBeenCalledTimes(6);
  });

  it('starts new data after another workspace was opened, even if that one has a file with the same ID', async () => {
    const { result } = mountTraceDevice();
    const files = () => result.current.workspace.state.files.files;
    const connect = () => act(async () => { await result.current.device.connect('test-trace-device'); });
    const readOnce = () => act(async () => { await result.current.device.readOnce(); });
    await connect();
    await readOnce();
    const saved = snapshotFromWorkspace(result.current.workspace.state);
    if (!saved) throw new Error('Expected a snapshot.');
    await readOnce();
    await act(async () => { await result.current.device.disconnect(); });
    await connect();
    expect(result.current.device.liveFileId).toBe(String(files()[0]?.id));
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'load', snapshot: saved, legacy: false } }));
    expect(result.current.device.liveFileId).toBeNull();
    await readOnce();
    expect(files().map(file => file.meta.Reading)).toEqual(['1', '3']);
    expect(new Set(files().map(file => file.id)).size).toBe(2);
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(files().map(file => file.meta.Reading)).toEqual(['2']);
    expect(result.current.workspace.state.files.liveFileIds ?? []).toEqual([]);
  });

  it('remembers the settings of a disconnected device', async () => {
    const { result } = renderHook(() => ({ device: useDevice() }), { wrapper: makeWrapper([createSimulatedVnaPlugin()]) });
    const id = createSimulatedVnaPlugin().contributes.devices?.[0]?.id ?? '';
    await act(async () => { await result.current.device.connect(id); });
    act(() => result.current.device.setSettings({ ...result.current.device.settings, sweepTime: 8 }));
    await act(async () => { await result.current.device.disconnect(); });
    await act(async () => { await result.current.device.connect(id); });
    expect(result.current.device.status.phase).toBe('ready');
    expect(result.current.device.settings.sweepTime).toBe(8);
  });

  it('a stopped first reading keeps its points as incomplete, and the next one completes the file', async () => {
    let finish = false;
    const plugin: PluginDefinition = {
      id: 'slow', name: 'Slow', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Slow capture',
      contributes: { devices: [{
        id: 'slow-dev', name: 'Slow', transport: { kind: 'none' },
        connect: async (ctx) => ({
          identify: async () => ({ model: 'Slow' }), close: async () => undefined,
          read: (_settings, { signal }) => new Promise((resolve, reject) => {
            const reading = (y: number[]): DeviceReading => ({
              kind: 'traces', name: 'Slow', traces: [{ id: 'ch1', name: 'Channel 1', domain: 'time', yUnit: 'V', x: { start: 0, step: 1 }, y }],
            });
            ctx.setPartialReading(reading([1, 2]), 3);
            if (finish) resolve(reading([1, 2, 3, 4]));
            else signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true });
          }),
        }),
      }] },
    };
    const { result } = renderHook(() => ({ device: useDevice(), hub: useDevices(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
    await act(async () => { await result.current.device.connect('slow-dev'); });
    act(() => { void result.current.device.readOnce(); });
    await waitFor(() => expect(result.current.hub.connections[0]?.drawing).toBe(true));
    await act(async () => { result.current.device.pause(); });
    await waitFor(() => expect(result.current.device.status.phase).toBe('ready'));
    const file = () => result.current.workspace.state.files.files[0];
    expect(file()?.traces[0]?.data).toHaveLength(2);
    expect(file()?.meta).toMatchObject({ Capture: 'Incomplete' });
    expect(result.current.hub.connections[0]).toMatchObject({ drawing: false, hasReading: false });
    finish = true;
    await act(async () => { await result.current.device.readOnce(); });
    expect(result.current.workspace.state.files.files).toHaveLength(1);
    expect(file()?.traces[0]?.data).toHaveLength(4);
    expect(file()?.meta).not.toHaveProperty('Capture');
  });

  it('keeps updating the remaining trace after another one is deleted, also after undo', async () => {
    let tick = 0;
    const plugin: PluginDefinition = {
      id: 'two', name: 'Two', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Two channels',
      contributes: { devices: [{
        id: 'two-dev', name: 'Two channels', transport: { kind: 'none' },
        connect: async () => ({
          identify: async () => ({ model: 'Two' }), close: async () => undefined,
          read: async () => {
            tick += 1;
            return { kind: 'traces', name: 'Two', traces: ['ch1', 'ch2'].map(id => ({
              id, name: id, domain: 'time', yUnit: 'V', x: { start: 0, step: 1 }, y: [tick, tick],
            })) };
          },
        }),
      }] },
    };
    const { result } = renderHook(() => ({ device: useDevice(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
    await act(async () => { await result.current.device.connect('two-dev'); });
    await act(async () => { await result.current.device.readOnce(); });
    const file = () => result.current.workspace.state.files.files[0];
    const amps = () => file()?.traces.map(trace => trace.data[0]?.amp);
    const display = file()?.displayTraces?.[1];
    if (!display) throw new Error('Expected two traces.');
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'files', action: {
      type: 'DELETE_DISPLAY_TRACE', payload: { fileId: String(file()?.id), displayTraceId: display.id },
    } } }));
    expect(amps()).toEqual([1]);
    await act(async () => { await result.current.device.readOnce(); });
    expect(amps()).toEqual([2]);
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(amps()).toEqual([2, 2]);
    await act(async () => { await result.current.device.readOnce(); });
    expect(amps()).toEqual([3, 3]);
  });

  it('keeps a closed channel in the device, and shows all of them again when every one was closed', async () => {
    let tick = 0;
    const plugin: PluginDefinition = {
      id: 'two', name: 'Two', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Two channels',
      contributes: { devices: [{
        id: 'two-dev', name: 'Two channels', transport: { kind: 'none' },
        connect: async () => ({
          identify: async () => ({ model: 'Two' }), close: async () => undefined,
          read: async () => {
            tick += 1;
            return { kind: 'traces', name: 'Two', traces: ['ch1', 'ch2'].map(id => ({
              id, name: id, domain: 'time', yUnit: 'V', x: { start: 0, step: 1 }, y: [tick, tick],
            })) };
          },
        }),
      }] },
    };
    const { result } = renderHook(() => ({ device: useDevice(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
    await act(async () => { await result.current.device.connect('two-dev'); });
    await act(async () => { await result.current.device.readOnce(); });
    const file = () => result.current.workspace.state.files.files[0];
    const amps = () => file()?.traces.map(trace => trace.data[0]?.amp);
    const panesOf = (name: string) => result.current.workspace.state.panes.tracePaneMap[name];
    const close = (index: number) => {
      const trace = file()?.traces[index];
      if (!trace) throw new Error('Expected a trace.');
      act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'deleteTrace', traceId: trace.id } }));
      return trace.name;
    };
    const placed = panesOf(file()?.traces[0]?.name ?? '');
    const name = close(0);
    expect(file()?.displayTraces?.map(display => Boolean(display.hidden))).toEqual([true, false]);
    // Closing one on purpose lasts: later readings update it without showing it.
    await act(async () => { await result.current.device.readOnce(); });
    expect(amps()).toEqual([2]);
    act(() => result.current.workspace.historyDispatch({ type: 'undo' }));
    expect(amps()).toEqual([2, 2]);

    close(0);
    close(0);
    expect(amps()).toEqual([]);
    await act(async () => { await result.current.device.readOnce(); });
    expect(amps()).toEqual([3, 3]);
    expect(panesOf(name)).toEqual(placed);
  });

  it('plots the first 16 of many channels, and a capture shows what the device shows', async () => {
    const plugin: PluginDefinition = {
      id: 'many', name: 'Many', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Many channels',
      contributes: { devices: [{
        id: 'many-dev', name: 'Many channels', transport: { kind: 'none' },
        connect: async () => ({
          identify: async () => ({ model: 'Many' }), close: async () => undefined,
          read: async () => ({ kind: 'traces', name: 'Many', traces: Array.from({ length: 40 }, (_, i) => ({
            id: `ch${i + 1}`, name: `Channel ${i + 1}`, domain: 'time' as const, yUnit: 'V', x: { start: 0, step: 1 }, y: [i, i],
          })) }),
        }),
      }] },
    };
    const { result } = renderHook(() => ({ device: useDevice(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
    await act(async () => { await result.current.device.connect('many-dev'); });
    await act(async () => { await result.current.device.readOnce(); });
    const files = () => result.current.workspace.state.files.files;
    const shown = (index: number) => files()[index]?.traces.map(trace => trace.dn);
    const first = Array.from({ length: 16 }, (_, i) => `Channel ${i + 1}`);
    expect(files()[0]?.displayTraces).toHaveLength(40);
    expect(shown(0)).toEqual(first);
    const last = files()[0]?.displayTraces?.[39];
    if (!last) throw new Error('Expected 40 channels.');
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: {
      slice: 'plotTraces', fileId: String(files()[0]?.id), displayTraceIds: [last.id], paneId: 'pane-1',
    } }));
    await act(async () => { await result.current.device.readOnce(); });
    expect(shown(0)).toEqual([...first, 'Channel 40']);
    act(() => result.current.device.capture());
    expect(shown(1)).toEqual([...first, 'Channel 40']);
    expect(files()[1]?.displayTraces).toHaveLength(40);
  });

  it('adds and drops channels in place, keeping the pane, name and undo history of the others', async () => {
    let channels = ['ch1', 'ch2'];
    let unit = 'V';
    const plugin: PluginDefinition = {
      id: 'some', name: 'Some', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Channels on and off',
      contributes: { devices: [{
        id: 'some-dev', name: 'Some channels', transport: { kind: 'none' },
        connect: async () => ({
          identify: async () => ({ model: 'Some' }), close: async () => undefined,
          read: async () => ({ kind: 'traces', name: 'Some', traces: channels.map((id, i) => ({
            id, name: id, domain: 'time' as const, yUnit: unit, x: { start: 0, step: 1 }, y: [i, i],
          })) }),
        }),
      }] },
    };
    const { result } = renderHook(() => ({ device: useDevice(), workspace: useAggregateWorkspace() }), { wrapper: makeWrapper([plugin]) });
    const state = () => result.current.workspace.state;
    const names = () => state().files.files[0]?.traces.map(trace => trace.dn);
    const read = () => act(async () => { await result.current.device.readOnce(); });
    await act(async () => { await result.current.device.connect('some-dev'); });
    await read();
    const past = result.current.workspace.history.past.length;
    channels = ['ch1', 'ch2', 'ch3', 'ch4'];
    await read();
    expect(state().files.files).toHaveLength(1);
    expect(names()).toEqual(['ch1', 'ch2', 'ch3', 'ch4']);
    for (const trace of state().files.files[0]?.traces ?? []) expect(state().panes.tracePaneMap[trace.name]).toEqual(['pane-1']);
    expect(result.current.workspace.history.past).toHaveLength(past);

    channels = ['ch2', 'ch3'];
    await read();
    expect(names()).toEqual(['ch2', 'ch3']);
    expect(Object.keys(state().panes.tracePaneMap)).toHaveLength(2);
    // Another unit is other data.
    unit = 'A';
    await read();
    expect(state().files.files).toHaveLength(2);
  });

  it('stops marking the file live when the device fails, and clears the log on disconnect', async () => {
    const { result, read } = mountTraceDevice();
    await act(async () => { await result.current.device.connect('test-trace-device'); });
    await act(async () => { await result.current.device.readOnce(); });
    expect(result.current.workspace.state.files.liveFileIds).toHaveLength(1);
    read.mockRejectedValueOnce(new Error('Cable removed.'));
    await act(async () => { await result.current.device.readOnce(); });
    expect(result.current.device.status).toMatchObject({ phase: 'error', error: 'Cable removed.' });
    expect(result.current.workspace.state.files.liveFileIds).toEqual([]);
    expect(result.current.workspace.state.files.files).toHaveLength(1);
    expect(result.current.device.logs.join()).toContain('Cable removed.');
    await act(async () => { await result.current.device.disconnect(); });
    expect(result.current.device.logs).toEqual([]);
  });

  it('keeps the last complete reading while the next one is drawn, and the points of a first reading that is cut off', async () => {
    const finish: (() => void)[] = [];
    let context: DeviceContext<null> | undefined;
    const reading = (points: number): DeviceReading => ({ kind: 'traces', name: 'Slow scope', traces: [{
      id: 'ch1', name: 'Channel 1', domain: 'time', yUnit: 'V', x: { start: -2, step: 1 }, y: new Float32Array(points).fill(finish.length),
    }] });
    const plugin: PluginDefinition = {
      id: 'slow-plugin', name: 'Slow plugin', version: '1.0.0', apiVersion: 1, author: 'Tests', description: 'Slow captures',
      contributes: { devices: [{
        id: 'slow-scope', name: 'Slow scope', transport: { kind: 'none' },
        connect: async (ctx: DeviceContext<null>) => {
          context = ctx;
          return {
            identify: async () => ({ model: 'Slow scope' }),
            read: () => new Promise<DeviceReading>((resolve) => { finish.push(() => resolve(reading(5))); }),
            close: async () => undefined,
          };
        },
      }] },
    };
    const { result } = renderHook(() => {
      const workspace = useAggregateWorkspace();
      const device = useDevice();
      return { device, workspace, hub: useDevices(), previews: useLivePreviews(workspace.state.files.liveFileIds ?? NO_FILES) };
    }, { wrapper: makeWrapper([plugin]) });
    const file = () => result.current.workspace.state.files.files[0];
    const state = () => result.current.hub.connections[0];

    await act(async () => { await result.current.device.connect('slow-scope'); });
    act(() => { void result.current.device.readOnce(); });
    act(() => { context?.setPartialReading(reading(2), 2); });
    expect(file()?.meta).toMatchObject({ Capture: 'Incomplete' });
    expect(state()).toMatchObject({ hasReading: false, drawing: true });
    act(() => result.current.device.capture());
    expect(result.current.workspace.state.files.files).toHaveLength(1);
    await act(async () => { finish[0]?.(); });
    await waitFor(() => expect(state()).toMatchObject({ hasReading: true, drawing: false }));
    expect(file()?.meta).toEqual({});
    expect(file()?.traces[0]?.data).toHaveLength(5);
    expect(result.current.previews).toBeNull();

    // The next reading is only drawn: the file and a capture of it stay complete.
    const complete = file();
    await new Promise((resolve) => { setTimeout(resolve, 120); });
    act(() => { void result.current.device.readOnce(); });
    act(() => { context?.setPartialReading(reading(3), 2); });
    const name = complete?.traces[0]?.name ?? '';
    const [preview] = [...result.current.previews?.values() ?? []];
    expect(preview).toMatchObject({ cursorX: 0, endX: 2, overPrevious: true });
    expect(preview?.curves.get(name)?.x).toHaveLength(3);
    expect(file()).toBe(complete);
    act(() => result.current.device.capture());
    expect(result.current.workspace.state.files.files[1]?.traces[0]?.data).toHaveLength(5);
    await act(async () => { await result.current.device.disconnect(); });
    expect(file()?.traces[0]?.data).toEqual(complete?.traces[0]?.data);
    expect(result.current.previews).toBeNull();

    // A first reading that never finishes keeps what it measured. Renaming the old data keeps it apart.
    act(() => result.current.workspace.historyDispatch({ type: 'change', command: { slice: 'files', action: {
      type: 'RENAME_FILE', payload: { fileId: String(file()?.id), name: 'Before' },
    } } }));
    await act(async () => { await result.current.device.connect('slow-scope'); });
    act(() => { void result.current.device.readOnce(); });
    act(() => { context?.setPartialReading(reading(3), 2); });
    await act(async () => { await result.current.device.disconnect(); });
    const cut = result.current.workspace.state.files.files.at(-1);
    expect(cut?.traces[0]?.data).toHaveLength(3);
    expect(cut?.meta).toMatchObject({ Capture: 'Incomplete' });
  });

  it.each(['remove', 'open workspace', 'undo import'] as const)('pauses streaming on %s and only starts a new live file on request', async operation => {
    const { result } = mountTraceDevice();
    await act(async () => { await result.current.device.connect('test-trace-device'); });
    act(() => result.current.device.start());
    await waitFor(() => expect(result.current.device.liveFileId).not.toBeNull());
    const fileId = result.current.device.liveFileId;
    if (!fileId) throw new Error('Expected a live file.');
    act(() => result.current.workspace.historyDispatch({
      type: 'change', command: { slice: 'files', action: { type: 'RENAME_FILE', payload: { fileId, name: 'Renamed trace file' } } },
    }));
    await waitFor(() => expect(Number(result.current.workspace.state.files.files[0]?.meta.Reading)).toBeGreaterThan(1));
    expect(result.current.workspace.state.files.files[0]?.fileName).toBe('Renamed trace file');
    expect(result.current.workspace.state.files.files[0]?.traces[0]?.file).toBe('Renamed trace file');
    expect(result.current.device.liveFileId).toBe(fileId);
    const snapshot = snapshotFromWorkspace(result.current.workspace.state);
    if (!snapshot) throw new Error('Expected a valid workspace snapshot.');
    act(() => {
      const { historyDispatch } = result.current.workspace;
      if (operation === 'remove') {
        historyDispatch({ type: 'change', command: { slice: 'files', action: { type: 'REMOVE_FILE', payload: { fileId } } } });
      } else if (operation === 'open workspace') {
        historyDispatch({ type: 'change', command: { slice: 'open-data', inputs: [], maxGrid: 4, workspace: { snapshot, legacy: false, choice: 'replace' } } });
      } else {
        historyDispatch({ type: 'undo' }); // Rename.
        historyDispatch({ type: 'undo' }); // Open the live file.
      }
    });
    await waitFor(() => {
      expect(result.current.device.liveFileId).toBeNull();
      expect(result.current.device.status).toMatchObject({ phase: 'ready', error: expect.stringMatching(/paused/i) });
    });
    if (operation === 'undo import') act(() => result.current.workspace.historyDispatch({ type: 'redo' }));
    expect(result.current.workspace.state.files.liveFileIds ?? []).toEqual([]);
    await act(async () => { await result.current.device.readOnce(); });
    expect(result.current.device.liveFileId).not.toBe(fileId);
    expect(result.current.workspace.state.files.liveFileIds).toEqual([result.current.device.liveFileId]);
  });
});

describe('DeviceProvider and StoreRoot mounted (Section 7 #10)', () => {
  it('mounts DeviceProvider inside StoreRoot and exposes idle device context', () => {
    const { result } = renderHook(() => useDevice(), {
      wrapper: ({ children }: { children: React.ReactNode }) => <StoreRoot>{children}</StoreRoot>,
    });

    expect(result.current.status.phase).toBe('idle');
    expect(result.current.liveFileId).toBeNull();
    expect(result.current.logs).toEqual([]);
  });

  it('connects, streams multiple sweeps into one file, pauses, captures, undoes capture, and handles port/parameter change', async () => {
    const testPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });
    const { result } = renderHook(
      () => ({
        device: useDevice(),
        workspace: useAggregateWorkspace(),
      }),
      { wrapper: makeWrapper([testPlugin]) },
    );

    await act(async () => {
      await result.current.device.connect('simulated-vna');
    });

    expect(result.current.device.status.phase).toBe('ready');
    expect(result.current.device.status.identity?.model).toBe('Simulated VNA');
    expect(result.current.device.settings['measure']).toBe('All');

    // Start continuous sweeps: multiple sweeps update one file in place without adding undo entries
    const seenNetworks = new Set<unknown>();
    act(() => {
      result.current.device.start();
    });

    await waitFor(
      () => {
        const net = result.current.workspace.state.files.files[0]?.touchstoneNetwork;
        if (net) seenNetworks.add(net);
        expect(seenNetworks.size).toBeGreaterThanOrEqual(3);
      },
      { timeout: 3000 },
    );

    expect(result.current.workspace.state.files.files).toHaveLength(1);
    const liveFile = result.current.workspace.state.files.files[0];
    expect(liveFile?.fileName).toBe('Simulated VNA.s2p');
    expect(result.current.device.liveFileId).toBe(String(liveFile?.id));
    expect(result.current.workspace.state.files.liveFileIds).toEqual([String(liveFile?.id)]);
    // Only the initial open-data step was recorded in undo history
    expect(result.current.workspace.history.past).toHaveLength(1);

    // Pause returns to ready
    act(() => {
      result.current.device.pause();
    });
    await waitFor(() => expect(result.current.device.status.phase).toBe('ready'));

    // Capture creates a new ordinary non-live file as 1 undo step
    act(() => {
      result.current.device.capture();
    });
    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(2));

    const captured = result.current.workspace.state.files.files[1];
    expect(captured?.fileName).toMatch(/^Simulated VNA captured \d{2}-\d{2}-\d{2}(?: \(\d+\))?\.s2p$/);
    expect(result.current.workspace.state.files.liveFileIds).toEqual([String(liveFile?.id)]);
    expect(result.current.workspace.history.past).toHaveLength(2);

    // Undoing capture removes captured file while leaving the live file intact
    act(() => {
      result.current.workspace.historyDispatch({ type: 'undo' });
    });
    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(1));
    expect(result.current.workspace.state.files.files[0]?.id).toBe(liveFile?.id);
    expect(result.current.workspace.state.files.liveFileIds).toEqual([String(liveFile?.id)]);

    // Switching measured parameters unmarks old file and opens a new live file
    await act(async () => {
      await result.current.device.readOnce({
        ...result.current.device.settings,
        measure: 'S11 + S21',
      });
    });

    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(2));
    const oldFile = result.current.workspace.state.files.files[0];
    const newLiveFile = result.current.workspace.state.files.files[1];
    expect(newLiveFile?.id).not.toBe(oldFile?.id);
    expect(newLiveFile?.fileName).toBe('Simulated VNA (2).s2p');
    expect(newLiveFile?.meta['Not measured']).toBe('S12, S22');
    expect(result.current.workspace.state.files.liveFileIds).toEqual([String(newLiveFile?.id)]);
    expect(result.current.device.liveFileId).toBe(String(newLiveFile?.id));

    await act(async () => {
      await result.current.device.disconnect();
    });
    expect(result.current.device.status.phase).toBe('idle');
    expect(result.current.device.liveFileId).toBeNull();
    expect(result.current.workspace.state.files.liveFileIds ?? []).toEqual([]);
    expect(result.current.workspace.state.files.files).toHaveLength(2);
  });

  it('pauses and surfaces a status notice without recreating the file when the live file is removed', async () => {
    const testPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });
    const { result } = renderHook(
      () => ({
        device: useDevice(),
        workspace: useAggregateWorkspace(),
      }),
      { wrapper: makeWrapper([testPlugin]) },
    );

    await act(async () => {
      await result.current.device.connect('simulated-vna');
    });

    act(() => {
      result.current.device.start();
    });

    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(1));
    const liveId = String(result.current.workspace.state.files.files[0]?.id);

    act(() => {
      result.current.workspace.historyDispatch({
        type: 'change',
        command: { slice: 'files', action: { type: 'REMOVE_FILE', payload: { fileId: liveId } } },
      });
    });

    await waitFor(() => {
      expect(result.current.device.status.phase).toBe('ready');
      expect(result.current.device.status.error).toMatch(/removed/i);
      expect(result.current.device.liveFileId).toBeNull();
    });

    // Wait briefly to confirm the live file is never automatically recreated
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(result.current.workspace.state.files.files).toHaveLength(0);

    await act(async () => {
      await result.current.device.disconnect();
    });
  });

  it('disconnects cleanly on unmount and survives React.StrictMode double mount', async () => {
    const closeSpy = vi.fn(async () => undefined);
    const connectSpy = vi.fn(async (): Promise<DeviceSession> => ({
      identify: async () => ({ model: 'StrictMode Device' }),
      read: async () => ({
        kind: 'network',
        network: {
          name: 'StrictMode',
          ports: 1,
          z0: 50,
          freqHz: [1e6, 2e6],
          s: { S11: { re: [0, 0], im: [0, 0] } },
        },
      }),
      close: closeSpy,
    }));

    const spyPlugin: PluginDefinition = {
      id: 'spy-plugin',
      name: 'Spy',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Test',
      description: 'Test',
      contributes: {
        devices: [
          {
            id: 'spy-dev',
            name: 'Spy Device',
            transport: { kind: 'none' },
            connect: connectSpy,
          },
        ],
      },
    };

    let latestStatus = 'idle';
    function AutoConnectChild() {
      const device = useDevice();
      latestStatus = device.status.phase;
      useEffect(() => {
        void device.connect('spy-dev');
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    }

    const { unmount } = render(
      <React.StrictMode>
        <AggregateWorkspaceProvider>
          <DeviceProvider plugins={[spyPlugin]}>
            <AutoConnectChild />
          </DeviceProvider>
        </AggregateWorkspaceProvider>
      </React.StrictMode>,
    );

    await waitFor(() => expect(latestStatus).toBe('ready'));
    // StrictMode cleanup cancelled mount 1 before it could leak a session; only mount 2 connected
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(0);

    unmount();
    await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
  });

  it('says which browsers have USB serial and reports a failed loopback WebSocket connection', async () => {
    const hardwarePlugin: PluginDefinition = {
      id: 'hw-plugin',
      name: 'Hardware',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Test',
      description: 'Test',
      contributes: {
        devices: [
          {
            id: 'serial-dev',
            name: 'Serial',
            transport: { kind: 'serial', baudRate: 115200, match: [{ usbVendorId: 0x0483 }] },
            connect: async () => {
              throw new Error('Should not connect');
            },
          },
          {
            id: 'ws-dev',
            name: 'WebSocket',
            transport: { kind: 'websocket', defaultPort: 8765 },
            connect: async () => {
              throw new Error('Should not connect');
            },
          },
        ],
      },
    };

    const { result } = renderHook(() => useDevice(), {
      wrapper: makeWrapper([hardwarePlugin]),
    });

    await act(async () => {
      await result.current.connect('serial-dev');
    });
    expect(result.current.status).toEqual({
      phase: 'error',
      error: 'This browser cannot open USB serial ports. Use Chrome, Edge or Firefox on a computer.',
      errorKind: 'connection',
    });
    await act(async () => { await result.current.disconnect(); });

    const createSocket = vi.fn(function () { throw new Error('Connection failed'); });
    vi.stubGlobal('WebSocket', createSocket);
    try {
      await act(async () => {
        await result.current.connect('ws-dev');
      });
      expect(createSocket).toHaveBeenCalledWith('ws://127.0.0.1:8765/');
      expect(result.current.status).toEqual({
        phase: 'error',
        error: 'Nothing answered on 127.0.0.1:8765. Start the program this plugin talks to, then connect again.',
        errorKind: 'connection',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps continuous phase while in-flight sweep settles after live file removal, ignores start() before settle, and never resurrects the file', async () => {
    let resolveSweep2!: (reading: DeviceReading) => void;
    let readCalls = 0;

    const makeSweep = (val: number): DeviceReading => ({
      kind: 'network',
      network: {
        name: 'Slow VNA',
        ports: 1,
        z0: 50,
        freqHz: [1e9, 2e9],
        s: { S11: { re: [val, val], im: [0, 0] } },
      },
    });

    const slowPlugin: PluginDefinition = {
      id: 'slow-plugin',
      name: 'Slow',
      version: '1.0.0',
      apiVersion: 1,
      author: 'Test',
      description: 'Test',
      contributes: {
        devices: [
          {
            id: 'slow-dev',
            name: 'Slow Device',
            transport: { kind: 'none' },
            connect: async () => ({
              identify: async () => ({ model: 'Slow VNA' }),
              read: async () => {
                readCalls += 1;
                if (readCalls === 1) {
                  return makeSweep(0.1);
                }
                return new Promise<DeviceReading>((resolve) => {
                  resolveSweep2 = resolve;
                });
              },
              close: async () => undefined,
            }),
          },
        ],
      },
    };

    const { result } = renderHook(
      () => ({
        device: useDevice(),
        workspace: useAggregateWorkspace(),
      }),
      { wrapper: makeWrapper([slowPlugin]) },
    );

    await act(async () => {
      await result.current.device.connect('slow-dev');
    });

    act(() => {
      result.current.device.start();
    });

    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(1));
    await waitFor(() => expect(readCalls).toBe(2));

    const liveId = String(result.current.workspace.state.files.files[0]?.id);
    act(() => {
      result.current.workspace.historyDispatch({
        type: 'change',
        command: { slice: 'files', action: { type: 'REMOVE_FILE', payload: { fileId: liveId } } },
      });
    });

    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(0));
    expect(result.current.device.liveFileId).toBeNull();
    // Sweep 2 is still in flight, so phase stays continuous rather than falsely emitting ready early
    expect(result.current.device.status.phase).toBe('continuous');

    // Calling start() while Sweep 2 is still settling must NOT re-arm onReading to resurrect the file
    act(() => {
      result.current.device.start();
    });

    await act(async () => {
      resolveSweep2(makeSweep(0.9));
    });

    await waitFor(() => expect(result.current.device.status.phase).toBe('ready'));
    expect(result.current.device.status.error).toMatch(/removed/i);
    expect(result.current.workspace.state.files.files).toHaveLength(0);

    await act(async () => {
      await result.current.device.disconnect();
    });
  });

  it('opens two distinct captured files when capture() is called twice in the same act() without refusal', async () => {
    const testPlugin = createSimulatedVnaPlugin({ seed: 1, sweepMs: 0 });
    const { result } = renderHook(
      () => ({
        device: useDevice(),
        workspace: useAggregateWorkspace(),
      }),
      { wrapper: makeWrapper([testPlugin]) },
    );

    await act(async () => {
      await result.current.device.connect('simulated-vna');
    });
    await act(async () => {
      await result.current.device.readOnce();
    });
    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(1));

    act(() => {
      result.current.device.capture();
      result.current.device.capture();
    });

    await waitFor(() => expect(result.current.workspace.state.files.files).toHaveLength(3));
    const names = result.current.workspace.state.files.files.map((f) => f.fileName);
    expect(names[0]).toBe('Simulated VNA.s2p');
    expect(names[1]).toMatch(/^Simulated VNA captured \d{2}-\d{2}-\d{2}\.s2p$/);
    expect(names[2]).toMatch(/^Simulated VNA captured \d{2}-\d{2}-\d{2}(?: \(2\))?\.s2p$/);
    expect(new Set(names).size).toBe(3);
    expect(result.current.workspace.state.ui.paneAssignmentWarning).toBeNull();
    expect(result.current.workspace.state.files.liveFileIds).toEqual([
      String(result.current.workspace.state.files.files[0]?.id),
    ]);

    await act(async () => {
      await result.current.device.disconnect();
    });
  });

  it('keeps live metadata in step with each reading, and captures snapshot matching network and metadata', async () => {
    const queue: DeviceReading[] = [];
    const reading = (z0: number, meta: Record<string, string | number>, measured: 'All' | 'S11 + S21' = 'All'): DeviceReading => {
      const s11 = { re: [0.1, 0.2], im: [0, 0] };
      const s21 = { re: [0.8, 0.7], im: [0, 0] };
      return {
        kind: 'network',
        network: {
          name: 'Meta VNA',
          ports: 2,
          z0,
          freqHz: [1e9, 2e9],
          s: measured === 'All' ? { S11: s11, S12: s21, S21: s21, S22: s11 } : { S11: s11, S21: s21 },
          meta,
        },
      };
    };
    const metaPlugin: PluginDefinition = {
      id: 'meta-plugin', name: 'Meta', version: '1.0.0', apiVersion: 1, author: 'Test', description: 'Test',
      contributes: {
        devices: [{
          id: 'meta-dev', name: 'Meta VNA', transport: { kind: 'none' },
          connect: async () => ({
            identify: async () => ({ model: 'Meta VNA' }),
            read: async () => {
              const next = queue.shift();
              if (!next) throw new Error('No reading queued.');
              return next;
            },
            close: async () => undefined,
          }),
        }],
      },
    };
    const { result } = renderHook(
      () => ({ device: useDevice(), workspace: useAggregateWorkspace() }),
      { wrapper: makeWrapper([metaPlugin]) },
    );
    const files = () => result.current.workspace.state.files.files;

    await act(async () => {
      await result.current.device.connect('meta-dev');
    });
    queue.push(reading(50, { Temperature: 23, Operator: 'A' }));
    await act(async () => {
      await result.current.device.readOnce();
    });
    await waitFor(() => expect(files()).toHaveLength(1));
    const liveId = files()[0]?.id;
    expect(files()[0]?.meta).toMatchObject({ Reference: '50', Temperature: '23', Operator: 'A' });
    const historyAfterOpen = result.current.workspace.history.past.length;

    // Same shape, new reference impedance and metadata: one live file, updated together.
    queue.push(reading(75, { Temperature: 29 }));
    await act(async () => {
      await result.current.device.readOnce();
    });
    await waitFor(() => expect(files()[0]?.touchstoneNetwork?.referenceOhms).toEqual([75, 75]));
    expect(files()).toHaveLength(1);
    expect(files()[0]?.id).toBe(liveId);
    expect(files()[0]?.meta).toMatchObject({ Reference: '75', Temperature: '29' });
    expect(files()[0]?.meta).not.toHaveProperty('Operator');
    expect(files()[0]?.meta).not.toHaveProperty('Not measured');
    expect(result.current.workspace.history.past).toHaveLength(historyAfterOpen);

    act(() => {
      result.current.device.capture();
    });
    await waitFor(() => expect(files()).toHaveLength(2));
    const firstCapture = files()[1];
    expect(firstCapture?.touchstoneNetwork?.referenceOhms).toEqual([75, 75]);
    expect(firstCapture?.meta).toMatchObject({ Reference: '75', Temperature: '29' });

    // A later reading changes the live file only; the capture stays as it was.
    queue.push(reading(50, { Temperature: 31 }));
    await act(async () => {
      await result.current.device.readOnce();
    });
    await waitFor(() => expect(files()[0]?.meta['Temperature']).toBe('31'));
    expect(files()[0]?.meta['Reference']).toBe('50');
    expect(files()[1]).toBe(firstCapture);
    expect(files()[1]?.meta).toMatchObject({ Reference: '75', Temperature: '29' });

    act(() => {
      result.current.device.capture();
    });
    await waitFor(() => expect(files()).toHaveLength(3));
    expect(files()[2]?.meta).toMatchObject({ Reference: '50', Temperature: '31' });
    expect(files()[2]?.touchstoneNetwork?.referenceOhms).toEqual([50, 50]);
    expect(files()[1]?.meta).toMatchObject({ Reference: '75', Temperature: '29' });

    // Undoing a capture restores history but keeps the newest live network and metadata together.
    act(() => {
      result.current.workspace.historyDispatch({ type: 'undo' });
    });
    await waitFor(() => expect(files()).toHaveLength(2));
    expect(files()[0]?.meta).toMatchObject({ Reference: '50', Temperature: '31' });
    expect(files()[0]?.touchstoneNetwork?.referenceOhms).toEqual([50, 50]);

    // A new set of measured S-parameters opens a new live file with its own Not measured list.
    queue.push(reading(50, { Temperature: 32 }, 'S11 + S21'));
    await act(async () => {
      await result.current.device.readOnce();
    });
    await waitFor(() => expect(files()).toHaveLength(3));
    expect(files()[2]?.meta).toMatchObject({ 'Not measured': 'S12, S22', Temperature: '32' });
    expect(files()[0]?.meta['Temperature']).toBe('31');

    await act(async () => {
      await result.current.device.disconnect();
    });
  });
});
