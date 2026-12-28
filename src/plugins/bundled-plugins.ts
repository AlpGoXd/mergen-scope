import { isPlainRecord, validatePluginManifest } from '../domain/plugin-manifest';
import { defaultFormValues, validateFormValues } from '../domain/plugin-form';
import type { PluginSource } from '../types/plugin';
import { MAX_BUNDLED_SOURCE_BYTES, pluginSourceSize } from './plugin-source';

export const BUNDLED_PLUGINS_ID = 'mergen-bundled-plugins';
export const BUNDLED_MODE_ID = 'mergen-bundled-mode';

export interface BundledMode {
  readonly pluginId: string;
  readonly modeId: string;
  readonly fullWorkspace: boolean;
}

function jsonBlock(id: string, data: unknown): string {
  const json = JSON.stringify(data).replace(/[<\u2028\u2029]/g, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<script type="application/json" id="${id}">${json}</script>`;
}

export function bundledPluginBlock(plugins: readonly PluginSource[], mode?: BundledMode): string {
  return jsonBlock(BUNDLED_PLUGINS_ID, plugins) + (mode ? `\n${jsonBlock(BUNDLED_MODE_ID, mode)}` : '');
}

export function selectBundledMode(plugins: readonly PluginSource[], modeId: string, fullWorkspace: boolean): BundledMode {
  const matches = plugins.filter(({ manifest }) => manifest.contributes.modes?.some(mode => mode.id === modeId));
  const match = matches[0];
  if (!match) throw new Error(`Unknown mode "${modeId}". Use a mode ID from one of the bundled plugins.`);
  if (matches.length > 1) throw new Error(`Ambiguous mode "${modeId}". It appears in ${matches.map(({ manifest }) => manifest.id).join(', ')}.`);
  return { pluginId: match.manifest.id, modeId, fullWorkspace };
}

export function readBundledMode(doc: Document, plugins: readonly PluginSource[]):
  { mode?: BundledMode; title?: string; error?: string } {
  const block = doc.getElementById(BUNDLED_MODE_ID);
  if (!block) return {};
  const error = 'The bundled mode could not start. Full workspace is open.';
  try {
    if (block.tagName !== 'SCRIPT' || block.getAttribute('type') !== 'application/json') return { error };
    const data: unknown = JSON.parse(block.textContent ?? '');
    if (!isPlainRecord(data) || Object.keys(data).length !== 3 || typeof data.fullWorkspace !== 'boolean'
      || typeof data.modeId !== 'string' || typeof data.pluginId !== 'string') return { error };
    const { pluginId, modeId, fullWorkspace } = data;
    const contributions = plugins.find(({ manifest }) => manifest.id === pluginId)?.manifest.contributes;
    const mode = contributions?.modes?.find(item => item.id === modeId);
    const preset = contributions?.presets?.find(item => item.id === mode?.preset);
    if (!mode || !preset) return { error };
    const schema = preset.inputs ?? {};
    if (!validateFormValues(schema, defaultFormValues(schema)).ok) return { error };
    return { mode: { pluginId, modeId, fullWorkspace }, title: mode.name };
  } catch {
    return { error };
  }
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
