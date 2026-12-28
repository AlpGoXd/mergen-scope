// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLED_MODE_ID, BUNDLED_PLUGINS_ID, bundledPluginBlock, readBundledMode, readBundledPlugins, selectBundledMode,
} from '../../src/plugins/bundled-plugins';
import { MAX_BUNDLED_SOURCE_BYTES, MAX_INSTALLED_SOURCE_BYTES } from '../../src/plugins/plugin-source';
import { BUILTIN_PLUGINS, externalPluginDefinition } from '../../src/plugins/registry';
import type { PluginSource } from '../../src/types/plugin';

function plugin(id: string, source = 'definePlugin({});'): PluginSource {
  return {
    manifest: {
      id, name: id, version: '1.0.0', apiVersion: 1, author: 'Example', description: 'Test plugin',
      contributes: { devices: [{ id: 'meter', name: 'Meter', transport: { kind: 'none' } }] },
    },
    source,
  };
}

function read(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return readBundledPlugins(doc, new Set(BUILTIN_PLUGINS.map(({ id }) => id)));
}

describe('included plugin data', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it('round-trips source with HTML end tags, escaped script states and UTF-8 characters', () => {
    const hostile = plugin('hostile', '/* </script> <!--<script </body> $& \u2028 \u2029 \u{1F600} */');
    const block = bundledPluginBlock([hostile]);
    expect(block.match(/<\/script>/gi)).toHaveLength(1);
    expect(read(`<!doctype html><body>${block}<div id="after"></div></body>`)).toEqual([hostile]);
  });

  it('starts with an absent or damaged block', () => {
    expect(read('<div></div>')).toEqual([]);
    expect(read(`<script type="application/json" id="${BUNDLED_PLUGINS_ID}">[{</script>`)).toEqual([]);
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it('validates included presets and modes and registers them from data alone', () => {
    const base = plugin('guide', 'throw new Error("Source must stay unloaded");');
    const preset = {
      id: 'preset', name: 'Preset', description: 'Sets up a chart.', requires: {},
      layout: { grid: { rows: 1, cols: 1 }, panes: [{ type: 'chart', cell: [0, 0], traces: [] }] },
    } as const;
    const mode = {
      id: 'mode', name: 'Mode', preset: preset.id,
      show: { sidebar: false, rightPanel: false, footer: false, toolbar: [] },
      guide: { title: 'Guide', readouts: [] },
    };
    const included: PluginSource = { ...base, manifest: { ...base.manifest, contributes: { presets: [preset], modes: [mode] } } };
    const bad: PluginSource = { ...included, manifest: { ...included.manifest, id: 'bad-mode',
      contributes: { presets: [preset], modes: [{ ...mode, preset: 'missing' }] },
    } };
    const entries = read(bundledPluginBlock([included, bad]));
    expect(entries).toEqual([included]);
    const entry = entries[0];
    if (!entry) throw new Error('Expected the valid included plugin.');
    expect(externalPluginDefinition(entry, MAX_BUNDLED_SOURCE_BYTES).contributes).toMatchObject({ presets: [preset], modes: [mode] });
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Mode "mode"'));
    for (const fullWorkspace of [false, true]) {
      const startup = selectBundledMode([included], 'mode', fullWorkspace);
      const doc = new DOMParser().parseFromString(bundledPluginBlock([included], startup), 'text/html');
      expect(readBundledMode(doc, entries)).toEqual({ mode: { pluginId: 'guide', modeId: 'mode', fullWorkspace }, title: 'Mode' });
      expect(readBundledMode(doc, [])).toMatchObject({ error: expect.stringContaining('Full workspace is open') });
      const block = doc.getElementById(BUNDLED_MODE_ID);
      if (!block) throw new Error('Expected startup metadata.');
      block.textContent = JSON.stringify({ ...startup, fullWorkspace: 'false' });
      expect(readBundledMode(doc, entries)).toMatchObject({ error: expect.stringContaining('could not start') });
    }
    expect(() => selectBundledMode([included], 'other', false)).toThrow('Unknown mode "other"');
    const duplicate = { ...included, manifest: { ...included.manifest, id: 'second-guide' } };
    expect(() => selectBundledMode([included, duplicate], 'mode', false)).toThrow('Ambiguous mode "mode"');
  });

  it('skips a malformed entry, duplicate ID and built-in ID while keeping its good neighbors', () => {
    const first = plugin('first');
    const last = plugin('last');
    const entries = [first, { source: 'abc', manifest: { id: '!bad' } }, plugin('first', 'duplicate'),
      plugin('builtin-simulated-vna'), last];
    expect(read(`<script type="application/json" id="${BUNDLED_PLUGINS_ID}">${JSON.stringify(entries)}</script>`))
      .toEqual([first, last]);
    expect(console.warn).toHaveBeenCalledTimes(3);
  });

  it('accepts one plugin above 1 MiB and enforces a 20 MiB UTF-8 total', () => {
    const first = plugin('first', '\u00e9'.repeat(MAX_INSTALLED_SOURCE_BYTES / 2 + 1));
    const last = plugin('last', 'x'.repeat(MAX_BUNDLED_SOURCE_BYTES - MAX_INSTALLED_SOURCE_BYTES - 2));
    const over = plugin('over', 'x');
    const doc = document.implementation.createHTMLDocument();
    const block = doc.createElement('script');
    block.id = BUNDLED_PLUGINS_ID;
    block.type = 'application/json';
    block.textContent = JSON.stringify([first, last, over]);
    doc.body.append(block);
    expect(readBundledPlugins(doc, new Set()).map(({ manifest }) => manifest.id)).toEqual(['first', 'last']);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('at most 20 MiB'));
  });
});
