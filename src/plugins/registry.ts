// ============================================================================
// Mergen Scope — Built-in Plugin Registry
// ============================================================================
// React-free, no mutable module-level state.
// ============================================================================

import type { DeviceDefinition, InstalledPluginRecord, PluginDefinition } from '../types/plugin';
import { simulatedVnaPlugin } from './builtin/simulated-vna';
import { externalDevice } from './sandbox';

export const BUILTIN_PLUGINS: readonly PluginDefinition[] = [simulatedVnaPlugin];

export const DEFAULT_ENABLED_PLUGIN_IDS: readonly string[] = [];

export function installedPluginDefinition(record: InstalledPluginRecord): PluginDefinition {
  const { manifest } = record;
  return {
    ...manifest,
    contributes: { devices: manifest.contributes.devices.map((device) => externalDevice(record, device)) },
  };
}

export function enabledPlugins(
  plugins: readonly PluginDefinition[],
  choices: Readonly<Record<string, boolean>>,
): readonly PluginDefinition[] {
  return plugins.filter((plugin) => {
    if (Object.prototype.hasOwnProperty.call(choices, plugin.id)) {
      return choices[plugin.id] === true;
    }
    return DEFAULT_ENABLED_PLUGIN_IDS.includes(plugin.id);
  });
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
