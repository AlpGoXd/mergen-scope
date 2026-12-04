import { eyeResultOf, useCachedAnalysisResult } from '../../hooks/use-analysis-cache';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useAnalysisState } from '../../stores/analysis-store';
import type { AnalysisInstance } from '../../types/analysis-instance';

function useEyePaneResult(instance: AnalysisInstance) {
  const { inputs, traceById } = useAnalysisContext();
  const { result } = useCachedAnalysisResult(instance, inputs, traceById, true);
  return eyeResultOf(result);
}

export function EyeFoldedCount({ instance }: { instance: AnalysisInstance }) {
  const timing = useEyePaneResult(instance)?.timing;
  return timing ? <>{timing.uiCount.toLocaleString()} UI folded</> : null;
}

function EyePlaceholder({ instance }: { instance: AnalysisInstance }) {
  const result = useEyePaneResult(instance);
  return <div data-testid="eye-pane" data-eye-ready={result?.histogram ? 'true' : undefined}
    style={{ height: '100%', display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>Eye pane</div>;
}

export function EyePane({ paneId }: { paneId: string }) {
  const { analyses } = useAnalysisState();
  const owner = analyses.find(item => item.toolId === 'eye-diagram' && item.ownedPaneId === paneId);
  return owner ? <EyePlaceholder instance={owner} /> : null;
}
