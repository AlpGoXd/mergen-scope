import { useLayoutEffect, useMemo, useRef } from 'react';
import { useAggregateWorkspace } from '../stores/aggregate-workspace-store';
import { usePlugins } from '../stores/plugin-store';
import { listAnalyses, openPluginRunner } from '../plugins/registry';
import { useAnalysisContext } from './use-analysis-context';
import { createPluginAnalysisCompute } from '../domain/analysis/plugin-compute';
import type { PluginAnalysisPlan } from '../domain/analysis/plugin-compute';
import { buildPluginAnalysisInput, isPluginTraceLive, pluginAnalysisParameter, pluginAnalysisParams, pluginAnalysisReason, pluginSourceMarkers } from '../domain/analysis/plugin-analysis';
import { sourceVisibleRange } from '../domain/analysis/tools/shared';

export function usePluginAnalysisCompute() {
  const { state, dispatch } = useAggregateWorkspace();
  const pluginStore = usePlugins();
  const pluginStoreRef = useRef(pluginStore);
  pluginStoreRef.current = pluginStore;
  const { enabled } = pluginStore;
  const { traceById, inputs, markers } = useAnalysisContext();
  const definitions = useMemo(() => new Map(listAnalyses(enabled).map(entry => [entry.id, entry])), [enabled]);
  const engine = useMemo(() => createPluginAnalysisCompute(
    (plugin) => openPluginRunner(plugin, { getSettings: () => pluginStoreRef.current.getPluginSettings(plugin) }),
    (id, status, result) => {
      dispatch({ slice: 'analysis', action: { type: 'SET_PLUGIN_ANALYSIS_RUN', payload: { id, status, result } } });
    },
  ), [dispatch]);
  useLayoutEffect(() => () => engine.dispose(), [engine]);

  useLayoutEffect(() => {
    const plans: PluginAnalysisPlan[] = [];
    const liveIds = state.files.liveFileIds;
    const files = new Map(state.files.files.map(file => [String(file.id), file]));
    for (const card of state.analysis.analyses) {
      if (!card.plugin) continue;
      const definition = definitions.get(card.toolId);
      const source = traceById.get(card.source.traceId ?? '');
      if (!definition || !source || pluginAnalysisReason(definition, source)) continue;
      const second = definition.secondTrace ? traceById.get(card.source.secondTraceId ?? '') : undefined;
      if (definition.secondTrace && (!second || pluginAnalysisReason(definition, second))) continue;
      const file = source.kind === 'raw' ? files.get(String(source.networkSource?.parentFileId ?? source.fileId)) : undefined;
      const network = file?.touchstoneNetwork ?? (source.kind === 'raw' ? source.touchstoneNetwork : undefined);
      const sourceMarkers = pluginSourceMarkers(source, markers);
      const range = sourceVisibleRange(inputs, source);
      const visibleRange = range ? { start: range.left, stop: range.right } : undefined;
      const { values: params } = pluginAnalysisParams(definition.params, card.params);
      plans.push({
        id: card.id,
        plugin: definition.plugin,
        analysisId: card.toolId,
        params,
        live: isPluginTraceLive(source, traceById, liveIds) || isPluginTraceLive(second, traceById, liveIds),
        controls: JSON.stringify([
          card.toolId, card.source, card.params, state.analysis.pluginRuns?.[card.id]?.retry ?? 0,
          source.dn, source.units.y, source.domain, source.file, pluginAnalysisParameter(source),
          second?.dn, second?.units.y, second?.domain,
        ]),
        data: [source.data, second?.data, network],
        view: JSON.stringify([sourceMarkers, visibleRange]),
        input: () => buildPluginAnalysisInput(source, second, network, sourceMarkers, visibleRange, file?.meta),
      });
    }
    engine.sync(state.workspaceIdentity, plans);
  }, [engine, state.workspaceIdentity, state.analysis.analyses, state.analysis.pluginRuns, state.files, traceById, inputs, markers, definitions]);
}
