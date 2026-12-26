// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RootBoundary } from '../../src/components/shared/CrashScreen';
import { DialogBoundary, PartBoundary } from '../../src/components/shared/ErrorBoundary';
import { useFileImport } from '../../src/hooks/use-file-import';
import { useWorkspaceV5 } from '../../src/hooks/use-workspace-v5';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { useOptionalWorkGuard, WorkGuardProvider } from '../../src/stores/work-guard-store';

type Api = ReturnType<typeof useAggregateWorkspace> & {
  importFiles: ReturnType<typeof useFileImport>;
  save: () => void;
  guard: NonNullable<ReturnType<typeof useOptionalWorkGuard>>;
  crash: () => void;
};

let api: Api;
const saved: Blob[] = [];

function Probe() {
  const [crashed, setCrashed] = useState(false);
  api = {
    ...useAggregateWorkspace(), importFiles: useFileImport(), save: useWorkspaceV5().downloadWorkspace,
    guard: useOptionalWorkGuard()!, crash: () => setCrashed(true),
  };
  if (crashed) throw new Error('boom');
  return null;
}

function mount(embed = false) {
  return render(<WorkGuardProvider embed={embed}><RootBoundary><StoreRoot><Probe /></StoreRoot></RootBoundary></WorkGuardProvider>);
}

function file(name: string, text: string) {
  const made = new File([text], name);
  Object.defineProperty(made, 'text', { value: async () => text });
  return made;
}
const data = (name: string) => file(name, '# HZ S DB R 50\n1000000 -1 0\n2000000 -2 0\n3000000 -3 0\n');
const blobText = (blob: Blob) => new Promise<string>(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});
const asks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const open = async (input: File, workspaceRoute = false) => {
  await act(() => api.importFiles([input], undefined, workspaceRoute));
};
const addLine = () => {
  fireEvent.pointerDown(window);
  act(() => api.dispatch({ slice: 'lines', action: { type: 'ADD_LINE', payload: { id: 1, type: 'h', value: -1, label: 'L', paneIds: ['pane-1'] } } }));
};

beforeEach(() => {
  saved.length = 0;
  URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return 'blob:x'; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('leaving the page', () => {
  it('asks only while loaded work differs from the last save', async () => {
    mount();
    expect(asks()).toBe(false);
    await open(data('a.s1p'));
    await waitFor(() => expect(api.state.files.files).toHaveLength(1));
    expect(asks()).toBe(true);
    fireEvent.pointerDown(window);
    act(() => api.save());
    expect(asks()).toBe(false);
    addLine();
    expect(api.state.lines.refLines).toHaveLength(1);
    expect(asks()).toBe(true);
    act(() => api.historyDispatch({ type: 'undo' }));
    expect(asks()).toBe(false);
  });

  it('never asks in embed mode', async () => {
    mount(true);
    await open(data('a.s1p'));
    await waitFor(() => expect(api.state.files.files).toHaveLength(1));
    expect(asks()).toBe(false);
  });

  it('treats an opened workspace as saved, and a demo as not the user\'s work', async () => {
    mount();
    await open(data('a.s1p'));
    await waitFor(() => expect(api.state.files.files).toHaveLength(1));
    act(() => api.save());
    const json = await blobText(saved[0]!);
    cleanup();

    mount();
    await open(file('w.json', json), true);
    await waitFor(() => expect(api.state.files.files).toHaveLength(1));
    expect(asks()).toBe(false);
    addLine();
    expect(asks()).toBe(true);
    cleanup();

    mount();
    const demo = file('vna-demo.json', json);
    api.guard.expectDemo(demo);
    await open(demo, true);
    await waitFor(() => expect(api.state.files.files).toHaveLength(1));
    addLine();
    expect(asks()).toBe(false);
    await open(data('mine.s1p'));
    await waitFor(() => expect(api.state.files.files).toHaveLength(2));
    expect(asks()).toBe(true);
  });
});

describe('render errors', () => {
  it('saves the workspace from the crash screen after the providers are gone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount();
    await open(data('keep.s1p'));
    await waitFor(() => expect(api.state.files.files).toHaveLength(1));
    act(() => api.crash());
    expect(screen.getByTestId('crash-screen').textContent).toContain('boom');
    expect(asks()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(saved).toHaveLength(1);
    expect(await blobText(saved[0]!)).toContain('keep.s1p');
    expect(asks()).toBe(false);
  });

  it('keeps a failing part and a failing dialog from taking the rest with them', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    const close = vi.fn(() => { broken = false; });
    function Part({ label }: { label: string }) {
      if (broken) throw new Error('bad data');
      return <p>{label}</p>;
    }
    render(<>
      <PartBoundary what="This pane"><Part label="pane" /></PartBoundary>
      <DialogBoundary what="The import wizard" onClose={close}><Part label="dialog" /></DialogBoundary>
      <p>rest</p>
    </>);
    expect(screen.getByText('rest')).toBeTruthy();
    expect(screen.getAllByTestId('part-error')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalled();
    expect(screen.getByText('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('pane')).toBeTruthy();
  });
});
