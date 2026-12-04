import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadDemoRecipeJson, loadDemoRecipeSnapshot } from '../../src/demo/demo-loader';

const DEMO_ASSETS_DIR = resolve('demo-assets');

afterEach(() => vi.unstubAllGlobals());

describe('demo recipe loader', () => {
  it('fetches recipe data files over HTTP, parses them, and builds a v5 snapshot', async () => {
    const s2pText = readFileSync(join(DEMO_ASSETS_DIR, 'vna/cascaded chain.s2p'), 'utf8');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => s2pText });
    vi.stubGlobal('fetch', fetchMock);

    const snapshot = await loadDemoRecipeSnapshot('vna');

    expect(fetchMock).toHaveBeenCalledWith('./demo-assets/vna/cascaded%20chain.s2p');
    expect(snapshot.version).toBe(5);
    expect(snapshot.panes.length).toBe(3);
  });

  it('uses bundled ?raw assets without fetching when opened from file://', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', { location: { protocol: 'file:' } });

    const json = await loadDemoRecipeJson('scope');
    const parsed = JSON.parse(json) as { version?: number; panes?: unknown[] };

    expect(parsed.version).toBe(5);
    expect(parsed.panes?.length).toBe(3);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects failed responses and network errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 404 })
        .mockRejectedValueOnce(new Error('offline')),
    );
    await expect(loadDemoRecipeSnapshot('spectrum')).rejects.toThrow(/404/);
    await expect(loadDemoRecipeSnapshot('spectrum')).rejects.toThrow('offline');
  });
});
