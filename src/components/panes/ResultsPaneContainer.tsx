import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { useCachedAnalysisResult } from '../../hooks/use-analysis-cache';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { usePaneDispatch, usePaneState } from '../../stores/pane-store';
import { useUiDispatch } from '../../stores/ui-store';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useToast } from '../../stores/toast-store';
import { IconRuler } from '../analysis/kit/icons';
import { PopoverAt } from '../shared/Controls';
import {
  analysisCardSourceText,
  analysisCardTitle,
  canShowInResultsPane,
  buildResultsPaneView,
  formatResultsTsv,
} from '../../domain/analysis/results-pane-view';
import type { CardUnits } from '../../domain/analysis/card-view';
import { paneName } from '../../domain/line-view';
import { removalUndoSteps } from '../../domain/results-pane-undo';
import type { AnalysisInstance } from '../../types/analysis-instance';
import { ResultsCardListbox, ResultsPane } from './ResultsPane';
import type { MeasureCardChoice } from './ResultsPane';

// Remembers the last seen title of each analysis card in the current session so a removed card
// displays "<title> was removed" (and "Removed card" when unknown, e.g. after loading a file).
const lastKnownTitles = new Map<string, string>();

export function rememberAnalysisCardTitle(instanceId: string, title: string): void {
  lastKnownTitles.set(instanceId, title);
}

export function getLastKnownAnalysisCardTitle(instanceId: string | null | undefined): string | undefined {
  return instanceId ? lastKnownTitles.get(instanceId) : undefined;
}

function flashElement(el: HTMLElement): void {
  el.classList.remove('is-results-flash');
  void el.offsetWidth;
  el.classList.add('is-results-flash');
  window.setTimeout(() => el.classList.remove('is-results-flash'), 650);
}

function buildMeasureCardChoices(
  analyses: readonly AnalysisInstance[],
  ctx: ReturnType<typeof useAnalysisContext>,
  excludeId?: string | null,
): MeasureCardChoice[] {
  return analyses
    .filter(item => canShowInResultsPane(item.toolId) && item.id !== excludeId)
    .map(item => {
      const itemLine = item.source.lineId != null
        ? ctx.refLines.find(ref => ref.id === item.source.lineId)
        : undefined;
      const itemTrace = item.source.traceId ? ctx.traceById.get(item.source.traceId) : undefined;
      const firstPaneId = itemTrace ? ctx.tracePaneMap[itemTrace.name]?.[0] : undefined;
      const firstPaneName = firstPaneId ? paneName(ctx.panes, firstPaneId) : undefined;
      const itemUnits: CardUnits = {
        x: itemTrace?.units.x ?? ctx.targetTrace?.units.x ?? 'Hz',
        y: itemTrace?.units.y ?? ctx.targetTrace?.units.y,
      };
      return {
        id: item.id,
        title: analysisCardTitle(item, itemLine),
        source: analysisCardSourceText(item, itemTrace, firstPaneName, ctx.target.trace ?? undefined, itemLine, itemUnits),
      };
    });
}

/** Header source chip for a Results pane (SPEC 5): icon + card title, jumps to card in Analysis panel, with optional card switcher. */
export function ResultsSourceChip({ paneId, sourceId }: { paneId: string; sourceId: string | null }) {
  const { analyses } = useAnalysisState();
  const analysisDispatch = useAnalysisDispatch();
  const paneDispatch = usePaneDispatch();
  const uiDispatch = useUiDispatch();
  const ctx = useAnalysisContext();
  const [switchAnchor, setSwitchAnchor] = useState<HTMLElement | null>(null);

  const instance = sourceId ? analyses.find(item => item.id === sourceId) : undefined;
  const line = instance?.source.lineId != null
    ? ctx.refLines.find(item => item.id === instance.source.lineId)
    : undefined;
  const title = instance ? analysisCardTitle(instance, line) : (getLastKnownAnalysisCardTitle(sourceId) ?? 'Removed card');

  const switchableCards = useMemo(
    () => buildMeasureCardChoices(analyses, ctx, sourceId),
    [analyses, ctx, sourceId],
  );

  useEffect(() => {
    if (instance) rememberAnalysisCardTitle(instance.id, title);
  }, [instance, title]);

  const handleClick = () => {
    if (!instance) return;
    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
    if (instance.collapsed) {
      analysisDispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: instance.id, collapsed: false } });
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(`[data-testid="analysis-card-${instance.id}"]`);
        if (!card) return;
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        flashElement(card);
      });
    });
  };

  const showSwitch = switchableCards.length > 0;

  return (
    <span className={`ph-source-group${showSwitch ? ' has-switch' : ''}`}>
      <button
        type="button"
        className={`ph-source-chip${instance ? '' : ' is-removed'}`}
        data-testid={`results-source-chip-${paneId}`}
        title={instance ? 'Shows this analysis card. Click to find it in the Analysis panel.' : 'This analysis card was removed.'}
        disabled={!instance}
        onClick={event => {
          event.stopPropagation();
          handleClick();
        }}
      >
        <IconRuler size={12} />
        <span className="ph-source-chip__label">{title}</span>
      </button>
      {showSwitch && (
        <button
          type="button"
          className="ph-source-switch"
          data-testid={`results-source-switch-${paneId}`}
          aria-label="Switch analysis card"
          aria-haspopup="listbox"
          aria-expanded={switchAnchor !== null}
          title="Switch analysis card"
          onClick={event => {
            event.stopPropagation();
            setSwitchAnchor(prev => (prev ? null : event.currentTarget));
          }}
        >
          ▾
        </button>
      )}
      {switchAnchor && (
        <PopoverAt label="Switch analysis card" at={switchAnchor} onClose={() => setSwitchAnchor(null)}>
          <ResultsCardListbox
            label="Measure analysis cards"
            cards={switchableCards}
            onPick={instanceId => {
              paneDispatch({ type: 'SHOW_RESULTS_IN_PANE', payload: { paneId, instanceId } });
              setSwitchAnchor(null);
            }}
            onCancel={() => setSwitchAnchor(null)}
          />
        </PopoverAt>
      )}
    </span>
  );
}

const FALLBACK_INSTANCE: AnalysisInstance = {
  id: '__missing__',
  toolId: 'range-stats',
  source: { traceId: null },
  params: {},
  outputTraceId: null,
  collapsed: false,
};

export function ResultsPaneContainer({ paneId }: { paneId: string; fitRequest?: number }) {
  const { panes } = usePaneState();
  const paneDispatch = usePaneDispatch();
  const { analyses } = useAnalysisState();
  const ctx = useAnalysisContext();
  const aggregate = useOptionalAggregateWorkspace();
  const toast = useToast();

  const pane = panes.find(item => item.id === paneId);
  const sourceId = pane?.resultsSource ?? null;
  const instance = sourceId ? analyses.find(item => item.id === sourceId) : undefined;

  const line = instance?.source.lineId != null
    ? ctx.refLines.find(item => item.id === instance.source.lineId)
    : undefined;
  const sourceTrace = instance?.source.traceId ? ctx.traceById.get(instance.source.traceId) : undefined;
  const units: CardUnits = {
    x: sourceTrace?.units.x ?? ctx.targetTrace?.units.x ?? 'Hz',
    y: sourceTrace?.units.y ?? ctx.targetTrace?.units.y,
  };

  const title = instance ? analysisCardTitle(instance, line) : undefined;
  useEffect(() => {
    if (instance && title) rememberAnalysisCardTitle(instance.id, title);
  }, [instance, title]);

  const { result } = useCachedAnalysisResult(
    instance ?? FALLBACK_INSTANCE,
    ctx.inputs,
    ctx.traceById,
    instance !== undefined,
  );

  const paneLabel = useCallback((id: string) => paneName(ctx.panes, id), [ctx.panes]);
  const paneOrder = useMemo(() => ctx.panes.map(item => item.id), [ctx.panes]);

  const view = useMemo(() => {
    if (!instance) return null;
    const firstPaneId = sourceTrace ? ctx.tracePaneMap[sourceTrace.name]?.[0] : undefined;
    return buildResultsPaneView(instance, result, units, {
      paneOrder,
      paneId: firstPaneId,
      traceName: sourceTrace ? (sourceTrace.dn || sourceTrace.name) : undefined,
      lineType: line?.type,
      paneLabel,
    });
  }, [instance, result, units.x, units.y, paneOrder, sourceTrace, ctx.tracePaneMap, line?.type, paneLabel]);

  const sourceCaption = useMemo(() => {
    if (!instance) return '';
    const firstPaneId = sourceTrace ? ctx.tracePaneMap[sourceTrace.name]?.[0] : undefined;
    const firstPaneName = firstPaneId ? paneName(ctx.panes, firstPaneId) : undefined;
    return analysisCardSourceText(instance, sourceTrace, firstPaneName, ctx.target.trace ?? undefined, line, units);
  }, [instance, sourceTrace, ctx.tracePaneMap, ctx.panes, ctx.target.trace, line, units.x, units.y]);

  const otherCards = useMemo<MeasureCardChoice[]>(
    () => buildMeasureCardChoices(analyses, ctx),
    [analyses, ctx],
  );

  // Undo only when the removal is the latest real step; steps that only changed the active pane don't count,
  // since clicking the pane (or this button) is one of them (SPEC 6.3).
  const undoSteps = !instance && sourceId && aggregate ? removalUndoSteps(aggregate.history.past, sourceId) : 0;
  const canUndoRemoval = undoSteps > 0;

  const handleCopyShortcut = useCallback(() => {
    if (!view || view.state !== 'results') return;
    const tsv = formatResultsTsv(view);
    if (!tsv) return;
    void navigator.clipboard?.writeText(tsv).then(
      () => toast.show({ message: 'Copied results', kind: 'info' }),
      () => toast.show({ message: 'Could not copy to clipboard', kind: 'error' }),
    );
  }, [view, toast]);

  return (
    <ResultsPane
      paneId={paneId}
      view={view}
      sourceCaption={sourceCaption}
      removedTitle={getLastKnownAnalysisCardTitle(sourceId)}
      canUndoRemoval={canUndoRemoval}
      onUndoRemoval={canUndoRemoval ? () => { for (let step = 0; step < undoSteps; step++) aggregate?.historyDispatch({ type: 'undo' }); } : undefined}
      otherCards={otherCards}
      onPickCard={instanceId => paneDispatch({ type: 'SHOW_RESULTS_IN_PANE', payload: { paneId, instanceId } })}
      onCopyShortcut={handleCopyShortcut}
    />
  );
}
