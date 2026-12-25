// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useWorkspaceV5 } from '../../src/hooks/use-workspace-v5';
import { StoreRoot } from '../../src/stores/StoreRoot';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function save() {
  const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:workspace-test');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { result } = renderHook(useWorkspaceV5, { wrapper: StoreRoot });
  return { click, createUrl, run: () => act(() => result.current.downloadWorkspace()) };
}

const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? '';

describe('a workspace that cannot be saved', () => {
  it('says it was not saved when the text is too long to build', () => {
    const { click, run } = save();
    vi.spyOn(JSON, 'stringify').mockImplementation(() => { throw new RangeError('Invalid string length'); });
    run();
    expect(alertText()).toContain('Workspace NOT saved: it holds too much data for one file.');
    expect(click).not.toHaveBeenCalled();
  });

  it('says why when the file cannot be created', () => {
    const { click, run } = save();
    vi.stubGlobal('Blob', class { constructor() { throw new Error('out of memory'); } });
    run();
    expect(alertText()).toContain('Workspace NOT saved: out of memory');
    expect(click).not.toHaveBeenCalled();
  });

  it('shows no alert when the save works', () => {
    const { click, run } = save();
    run();
    expect(click).toHaveBeenCalledOnce();
    expect(alertText()).toBe('');
  });
});
