import React from 'react';
import type { ChartScaleProps } from './LinesLayer';
import { OverlaysLayer } from './OverlaysLayer';
import type { MarkerTag } from './OverlaysLayer';
import { useAnalysisOverlays } from '../../hooks/use-analysis-overlays';
import { useAnalysisState } from '../../stores/analysis-store';
import { usePaneState } from '../../stores/pane-store';
import { useTraceState } from '../../stores/trace-store';
import { getAnalysisTool } from '../../domain/analysis/tool-registry';
import type { AnalysisInstance } from '../../types/analysis-instance';

function toolHasOverlayOutput(instance: AnalysisInstance): boolean {
  if (instance.plugin) return Boolean(instance.plugin.result?.marks?.length || instance.plugin.result?.bands?.length);
  const tool = getAnalysisTool(instance.toolId);
  return !!tool?.outputs.some(output => output.type === 'overlay' || output.type === 'shapes');
}

const ActivePaneOverlaysLayer = React.memo(function ActivePaneOverlaysLayer({
  paneId,
  xAxisMap,
  yAxisMap,
  offset,
  tags,
}: ChartScaleProps & { paneId: string; tags?: readonly MarkerTag[] }) {
  const overlays = useAnalysisOverlays(paneId);
  if (overlays.length === 0) return null;
  return <OverlaysLayer overlays={overlays} xAxisMap={xAxisMap} yAxisMap={yAxisMap} offset={offset} {...(tags ? { tags } : {})} />;
});

const ScopedPaneOverlaysLayer = React.memo(function ScopedPaneOverlaysLayer({
  paneId,
  xAxisMap,
  yAxisMap,
  offset,
  tags,
}: ChartScaleProps & { paneId: string; tags?: readonly MarkerTag[] }) {
  const { analyses } = useAnalysisState();
  const { tracePaneMap } = usePaneState();
  const { allKnownTraces, vis } = useTraceState();

  let hasVisiblePaneTrace: boolean | null = null;
  const paneHasVisibleTrace = (): boolean => {
    if (hasVisiblePaneTrace === null) {
      hasVisiblePaneTrace = allKnownTraces.some(
        trace => vis[trace.name] !== false && (tracePaneMap[trace.name]?.includes(paneId) ?? false),
      );
    }
    return hasVisiblePaneTrace;
  };

  const hasOverlayForPane = analyses.some(instance => {
    if (instance.overlay === false || !toolHasOverlayOutput(instance)) return false;
    if (instance.toolId === 'line-crossings') return paneHasVisibleTrace();
    if (!instance.source.traceId) return false;
    const source = allKnownTraces.find(trace => trace.id === instance.source.traceId);
    if (!source) return false;
    return vis[source.name] !== false && (tracePaneMap[source.name]?.includes(paneId) ?? false);
  });

  if (!hasOverlayForPane) return null;
  return <ActivePaneOverlaysLayer paneId={paneId} xAxisMap={xAxisMap} yAxisMap={yAxisMap} offset={offset} {...(tags ? { tags } : {})} />;
});

export const PaneOverlaysLayer = React.memo(function PaneOverlaysLayer({
  paneId,
  xAxisMap,
  yAxisMap,
  offset,
  tags,
}: ChartScaleProps & { paneId: string; tags?: readonly MarkerTag[] }) {
  const { analyses } = useAnalysisState();
  const hasOverlay = analyses.some(instance => instance.overlay !== false && toolHasOverlayOutput(instance));
  if (!hasOverlay) return null;
  return <ScopedPaneOverlaysLayer paneId={paneId} xAxisMap={xAxisMap} yAxisMap={yAxisMap} offset={offset} {...(tags ? { tags } : {})} />;
});
