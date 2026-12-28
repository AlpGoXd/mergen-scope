// ============================================================================
// Mergen Scope — Built-in Plugin Registry
// ============================================================================
// React-free, no mutable module-level state.
// ============================================================================

import type {
  AnalysisDefinition, DeviceDefinition, ExporterDefinition, ParserDefinition, ParserDetectInput,
  PluginContext, PluginDefinition, PluginSource,
} from '../types/plugin';
import { bindExternalPlugin, openPluginRunner } from './plugin-runner';
import type { PluginCallOptions, PluginRunner } from './plugin-runner';

export { openPluginRunner } from './plugin-runner';
import { simulatedVnaPlugin } from './builtin/simulated-vna';
import { simulatedOscilloscopePlugin } from './builtin/simulated-oscilloscope';
import { simulatedSpectrumAnalyzerPlugin } from './builtin/simulated-spectrum-analyzer';
import { externalDevice } from './sandbox';

/**
 * Simulated devices for people who work on the app or on plugins. A published app that offers
 * invented measurements would confuse, so the production build leaves them and their code out.
 */
export const BUILTIN_PLUGINS: readonly PluginDefinition[] = import.meta.env.DEV
  ? [simulatedVnaPlugin, simulatedSpectrumAnalyzerPlugin, simulatedOscilloscopePlugin]
  : [];

/** No other plugin may use these IDs, also where the built-in plugins are left out. */
export const BUILTIN_PLUGIN_IDS: readonly string[] = [
  'builtin-simulated-vna', 'builtin-simulated-spectrum-analyzer', 'builtin-simulated-oscilloscope',
];

export const DEFAULT_ENABLED_PLUGIN_IDS: readonly string[] = [];
const NO_INCLUDED_IDS: ReadonlySet<string> = new Set();

export function externalPluginDefinition(record: PluginSource, maxBytes: number): PluginDefinition {
  const { manifest } = record;
  async function run<T>(ctx: PluginContext, invoke: (runner: PluginRunner) => Promise<T>): Promise<T> {
    const runner = openPluginRunner(definition, { log: (text) => ctx.log(text) });
    try {
      return await invoke(runner);
    } finally {
      runner.dispose();
    }
  }
  const callbacks = (ctx: PluginContext): PluginCallOptions => ({
    signal: ctx.signal,
    pluginSettings: ctx.settings,
    onProgress: (progress) => { if (progress) ctx.setProgress(progress.fraction, progress.text); },
  });
  const definition: PluginDefinition = {
    ...manifest,
    contributes: {
      presets: manifest.contributes.presets,
      modes: manifest.contributes.modes,
      devices: manifest.contributes.devices?.map((device) => externalDevice(record, device, maxBytes)),
      parsers: manifest.contributes.parsers?.map(({ detect, ...parser }) => ({
        ...parser,
        ...(detect ? { detect: (input: ParserDetectInput, ctx: PluginContext) =>
          run(ctx, (runner) => runner.detect(parser.id, input, callbacks(ctx))) } : {}),
        parse: (input, ctx) => run(ctx, (runner) => runner.parse(parser.id, input, callbacks(ctx))),
      })),
      analyses: manifest.contributes.analyses?.map((analysis) => ({
        ...analysis, compute: (input, params, ctx) => run(ctx, (runner) => runner.compute(analysis.id, input, params, callbacks(ctx))),
      })),
      exporters: manifest.contributes.exporters?.map((exporter) => ({
        ...exporter, export: (input, options, ctx) => run(ctx, (runner) => runner.export(exporter.id, input, options, callbacks(ctx))),
      })),
    },
  };
  bindExternalPlugin(definition, record, maxBytes);
  return definition;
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
  if (plugin.contributes.devices?.length) kinds.push('Device');
  if (plugin.contributes.parsers?.length) kinds.push('Parser');
  if (plugin.contributes.analyses?.length) kinds.push('Analysis');
  if (plugin.contributes.exporters?.length) kinds.push('Exporter');
  if (plugin.contributes.presets?.length) kinds.push('Preset');
  if (plugin.contributes.modes?.length) kinds.push('Mode');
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

/** A contribution from an enabled plugin, qualified for lookup and display. */
export type RegisteredContribution<T> = T & {
  readonly plugin: PluginDefinition;
  readonly pluginName: string;
};

function listContributions<T extends { readonly id: string }>(
  plugins: readonly PluginDefinition[], select: (plugin: PluginDefinition) => readonly T[] | undefined,
): RegisteredContribution<T>[] {
  return plugins.flatMap((plugin) => (select(plugin) ?? []).map((entry) => ({
    ...entry, id: `${plugin.id}/${entry.id}`, plugin, pluginName: plugin.name,
  })));
}

export function listParsers(enabled: readonly PluginDefinition[]): readonly RegisteredContribution<ParserDefinition>[] {
  return listContributions(enabled, (plugin) => plugin.contributes.parsers);
}

export function findParser(enabled: readonly PluginDefinition[], id: string): RegisteredContribution<ParserDefinition> | undefined {
  return listParsers(enabled).find((parser) => parser.id === id);
}

export function listAnalyses(enabled: readonly PluginDefinition[]): readonly RegisteredContribution<AnalysisDefinition>[] {
  return listContributions(enabled, (plugin) => plugin.contributes.analyses);
}

export function findAnalysis(enabled: readonly PluginDefinition[], id: string): RegisteredContribution<AnalysisDefinition> | undefined {
  return listAnalyses(enabled).find((analysis) => analysis.id === id);
}

export function listExporters(enabled: readonly PluginDefinition[]): readonly RegisteredContribution<ExporterDefinition>[] {
  return listContributions(enabled, (plugin) => plugin.contributes.exporters);
}

export function findExporter(enabled: readonly PluginDefinition[], id: string): RegisteredContribution<ExporterDefinition> | undefined {
  return listExporters(enabled).find((exporter) => exporter.id === id);
}
