// ============================================================================
// Mergen Scope — Built-in Plugin Registry
// ============================================================================
// React-free, no mutable module-level state.
// ============================================================================

import type { DeviceDefinition, PluginDefinition } from '../types/plugin';
import { simulatedVnaPlugin } from './builtin/simulated-vna';

export const BUILTIN_PLUGINS: readonly PluginDefinition[] = [simulatedVnaPlugin];

export function listDevices(plugins: readonly PluginDefinition[]): readonly DeviceDefinition[] {
  return plugins.flatMap((plugin) => plugin.contributes.devices ?? []);
}

export function findDevice(plugins: readonly PluginDefinition[], id: string): DeviceDefinition | undefined {
  return listDevices(plugins).find((device) => device.id === id);
}
