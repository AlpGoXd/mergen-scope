import { useMemo } from 'react';
import type { PaneTypeDefinition, PaneTypeId } from '../../types/registry-contract';
import { PaneTypeIcon } from '../panes/pane-type-icons';
import { PaneTypePicker, PICKER_TILES } from '../panes/PaneTypePicker';
import type { PickerTile } from '../panes/PaneTypePicker';
import type { MeasureCardChoice } from '../panes/ResultsPane';
import { usePaneDispatch, usePaneState } from '../../stores/pane-store';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { analysisCardSourceText, analysisCardTitle, canShowInResultsPane } from '../../domain/analysis/results-pane-view';
import type { CardUnits } from '../../domain/analysis/card-view';
import { resultsPickerAvailability } from '../../domain/results-pane-targets';
import { paneName } from '../../domain/line-view';
import { emptyStateFor } from './pane-renderers';
import { eyeCardNames } from '../../domain/analysis/instances';
import { eyePaneSourceCapability } from '../../domain/workspace/workspace-pane-removal';
import { Btn } from '../shared/Btn';
import { HelpPointer } from '../help/HelpPointer';
import { useFileState } from '../../stores/file-store';

export interface EmptyChartPaneProps {
  mode?: 'files' | 'traces'; paneId?: string; compact?: boolean;
  types: readonly PaneTypeDefinition[]; currentType: PaneTypeId;
  displayState: 'picker' | 'empty-typed' | 'content';
  onSelectType: (type: PaneTypeDefinition) => void;
}

export function panePickerTiles(types: readonly PaneTypeDefinition[], measureCount?: number): PickerTile[] {
  return PICKER_TILES
    .filter(tile => tile.id !== 'results' || measureCount !== undefined)
    .map(tile => {
      if (tile.id === 'results') {
        const availability = resultsPickerAvailability(measureCount ?? 0);
        return {
          ...tile,
          state: availability.available ? 'available' : 'needs-data',
          reason: availability.available ? undefined : availability.reason,
        };
      }
      const type = types.find(item => item.id === tile.id && item.source !== 'analysis');
      return { ...tile, state: type?.status === 'available' ? 'available' : tile.id === 'spectrogram' ? 'needs-data' : 'later', reason: type?.status === 'available' ? undefined : type?.laterReason ?? tile.reason };
    });
}

export function EmptyChartPane({ mode = 'files', paneId, types, currentType, displayState, onSelectType }: EmptyChartPaneProps) {
  const paneDispatch = usePaneDispatch();
  const { activePaneId } = usePaneState();
  // Nothing open yet, and one pane only: the target.
  const newHere = useFileState().files.length === 0 && mode === 'files' && paneId !== undefined && paneId === activePaneId;
  const analysisDispatch = useAnalysisDispatch();
  const { analyses } = useAnalysisState();
  const ctx = useAnalysisContext();
  const measureCards = useMemo<MeasureCardChoice[]>(() => {
    return analyses
      .filter(item => canShowInResultsPane(item.toolId))
      .map(item => {
        const line = item.source.lineId != null ? ctx.refLines.find(ref => ref.id === item.source.lineId) : undefined;
        const trace = item.source.traceId ? ctx.traceById.get(item.source.traceId) : undefined;
        const firstPaneId = trace ? ctx.tracePaneMap[trace.name]?.[0] : undefined;
        const firstPaneName = firstPaneId ? paneName(ctx.panes, firstPaneId) : undefined;
        const units: CardUnits = {
          x: trace?.units.x ?? ctx.targetTrace?.units.x ?? 'Hz',
          y: trace?.units.y ?? ctx.targetTrace?.units.y,
        };
        return {
          id: item.id,
          title: analysisCardTitle(item, line),
          source: analysisCardSourceText(item, trace, firstPaneName, ctx.target.trace ?? undefined, line, units),
        };
      });
  }, [analyses, ctx.refLines, ctx.traceById, ctx.tracePaneMap, ctx.panes, ctx.targetTrace, ctx.target.trace]);
  const tiles = panePickerTiles(types, measureCards.length);
  const eyeNames = eyeCardNames(analyses);
  const eyes = paneId ? analyses.flatMap(card => {
    const name = eyeNames.get(card.id);
    const trace = card.source.traceId ? ctx.traceById.get(card.source.traceId) : undefined;
    return name && !card.ownedPaneId && eyePaneSourceCapability(trace).allowed ? [{ id: card.id, name }] : [];
  }) : [];
  const eyeChoices = paneId && eyes.length > 0 ? <div className="ptp-eye-choices">
    {eyes.map(({ id, name }) => <Btn key={id} small onClick={event => {
      event.stopPropagation();
      analysisDispatch({ type: 'SHOW_EYE_PANE', payload: { id, paneId } });
    }}>Show Eye diagram · {name}</Btn>)}
  </div> : null;
  const open = () => { if (paneId) paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId }); document.querySelector<HTMLInputElement>('[data-testid="app-open-input"]')?.click(); };
  const openFolder = () => { if (paneId) paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId }); document.querySelector<HTMLInputElement>('[data-testid="app-open-folder-input"]')?.click(); };
  const state = displayState === 'empty-typed' ? emptyStateFor(currentType) : null;
  return <div data-testid={mode === 'traces' ? 'empty-trace-pane-dropzone' : 'empty-chart-dropzone'}
    style={{ height: '100%', position: 'relative', display: 'grid', placeItems: 'center', overflow: 'hidden', color: 'var(--text)' }}>
    {state ? <div style={{ textAlign: 'center' }}><PaneTypeIcon name={currentType} size={28}/><div className="t-card-title">{state.title}</div><p className="t-label">{state.sentence(mode === 'traces')}</p>{eyeChoices}</div> :
      <PaneTypePicker
        tiles={tiles}
        measureCards={measureCards}
        onPickResultsCard={instanceId => { if (paneId) paneDispatch({ type: 'SHOW_RESULTS_IN_PANE', payload: { paneId, instanceId } }); }}
        onPick={id => { const type = types.find(item => item.id === id); if (type?.status === 'available') onSelectType(type); }}
        onOpenFile={open}
        onOpenFolder={openFolder}
      >{eyeChoices}{newHere && <HelpPointer />}</PaneTypePicker>}
  </div>;
}
