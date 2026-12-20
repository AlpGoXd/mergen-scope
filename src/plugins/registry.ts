// ============================================================================
// Mergen Scope — Built-in Plugin Registry
// ============================================================================
// React-free, no mutable module-level state.
// ============================================================================

import type { DeviceDefinition, PluginDefinition, PluginSource } from '../types/plugin';
import { simulatedVnaPlugin } from './builtin/simulated-vna';
import { externalDevice } from './sandbox';

export const BUILTIN_PLUGINS: readonly PluginDefinition[] = [simulatedVnaPlugin];

export const DEFAULT_ENABLED_PLUGIN_IDS: readonly string[] = [];
const NO_INCLUDED_IDS: ReadonlySet<string> = new Set();

export function externalPluginDefinition(record: PluginSource, maxBytes: number): PluginDefinition {
  const { manifest } = record;
  return {
    ...manifest,
    contributes: { devices: manifest.contributes.devices.map((device) => externalDevice(record, device, maxBytes)) },
  };
}

export function enabledPlugins(
  plugins: readonly PluginDefinition[],
  choices: Readonly<Record<string, boolean>>,
  included: ReadonlySet<string> = NO_INCLUDED_IDS,
): readonly PluginDefinition[] {
  return plugins.filter(({ id }) => pluginIsEnabled(id, choices, included));
}

export function pluginChoiceKey(id: string, included: ReadonlySet<string>): string {
  return included.has(id) ? `included:${id}` : id;
}

export function pluginIsEnabled(id: string, choices: Readonly<Record<string, boolean>>, included: ReadonlySet<string>): boolean {
  const key = pluginChoiceKey(id, included);
  if (Object.hasOwn(choices, key)) return choices[key] === true;
  return included.has(id) || DEFAULT_ENABLED_PLUGIN_IDS.includes(id);
}

export function pluginContributionLabel(plugin: PluginDefinition): string {
  const kinds: string[] = [];
  if ((plugin.contributes.devices?.length ?? 0) > 0) {
    kinds.push('Device');
  }
  return kinds.join(', ');
}

export function pluginCaption(plugin: PluginDefinition): string {
  const kind = pluginContributionLabel(plugin);
  return kind ? `${kind} · ${plugin.description}` : plugin.description;
}

export function listDevices(plugins: readonly PluginDefinition[]): readonly DeviceDefinition[] {
  return plugins.flatMap((plugin) => plugin.contributes.devices ?? []);
}

export function findDevice(plugins: readonly PluginDefinition[], id: string): DeviceDefinition | undefined {
  return listDevices(plugins).find((device) => device.id === id);
}
