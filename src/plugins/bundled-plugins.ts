import { isPlainRecord, validatePluginManifest } from '../domain/plugin-manifest';
import type { PluginSource } from '../types/plugin';
import { MAX_BUNDLED_SOURCE_BYTES, pluginSourceSize } from './plugin-source';

export const BUNDLED_PLUGINS_ID = 'mergen-bundled-plugins';

export function bundledPluginBlock(plugins: readonly PluginSource[]): string {
  const json = JSON.stringify(plugins).replace(/[<\u2028\u2029]/g, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<script type="application/json" id="${BUNDLED_PLUGINS_ID}">${json}</script>`;
}

export function readBundledPlugins(doc: Document, builtInIds: ReadonlySet<string>): readonly PluginSource[] {
  const block = doc.getElementById(BUNDLED_PLUGINS_ID);
  if (!block) return [];
  let data: unknown;
  try {
    if (block.tagName === 'SCRIPT' && block.getAttribute('type') === 'application/json') {
      data = JSON.parse(block.textContent ?? '');
    }
  } catch { /* The common diagnostic below also covers invalid JSON. */ }
  if (!Array.isArray(data)) {
    console.warn('Could not read included plugins. Expected a JSON array.');
    return [];
  }

  const result: PluginSource[] = [];
  const seen = new Set(builtInIds);
  let total = 0;
  for (const [index, entry] of data.entries()) {
    if (!isPlainRecord(entry) || typeof entry.source !== 'string' || !/\S/.test(entry.source)) {
      console.warn(`Skipping included plugin ${index + 1}. Invalid source.`);
      continue;
    }
    const checked = validatePluginManifest(entry.manifest);
    if (!checked.ok) {
      console.warn(`Skipping included plugin ${index + 1}. ${checked.reason}`);
      continue;
    }
    const { manifest } = checked;
    if (seen.has(manifest.id)) {
      console.warn(`Skipping included plugin "${manifest.id}". Plugin ID is already in use.`);
      continue;
    }
    const remaining = MAX_BUNDLED_SOURCE_BYTES - total;
    const size = entry.source.length > remaining ? Infinity : pluginSourceSize(entry.source);
    if (size > remaining) {
      console.warn(`Skipping included plugin "${manifest.id}". Included sources may total at most 20 MiB.`);
      continue;
    }
    seen.add(manifest.id);
    total += size;
    result.push({ source: entry.source, manifest });
  }
  return result;
}
