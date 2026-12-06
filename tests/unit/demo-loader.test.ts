import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadDemoRecipeJson, loadDemoRecipeSnapshot } from '../../src/demo/demo-loader';

const DEMO_ASSETS_DIR = resolve('demo-assets');

afterEach(() => vi.unstubAllGlobals());

describe('demo recipe loader', () => {
  it.each([
    ['vna', 'vna/ZX75BP-1450.s2p'],
    ['eye', 'eye/prbs7_pcie_2g5.csv'],
  ] as const)('fetches %s recipe data over HTTP and builds a v5 snapshot', async (id, path) => {
    const text = readFileSync(join(DEMO_ASSETS_DIR, path), 'utf8');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => text });
    vi.stubGlobal('fetch', fetchMock);

    const snapshot = await loadDemoRecipeSnapshot(id);

    expect(fetchMock).toHaveBeenCalledWith(`./demo-assets/${path}`);
    expect(snapshot.version).toBe(5);
    expect(snapshot.panes.length).toBe(3);
  });

  it.each(['scope', 'eye'] as const)('uses bundled ?raw assets without fetching for %s from file://', async (id) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', { location: { protocol: 'file:' } });

    const json = await loadDemoRecipeJson(id);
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
