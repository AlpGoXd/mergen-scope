import { useMemo, useRef } from 'react';
import { useAnalysisState } from '../stores/analysis-store';
import type { AnalysisInstance } from '../types/analysis-instance';
import type { Trace } from '../types/trace';

const EMPTY_EYE_CARDS: readonly AnalysisInstance[] = [];

function sameBitLinesCard(a: AnalysisInstance, b: AnalysisInstance): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.source.traceId !== b.source.traceId
    || a.source.secondTraceId !== b.source.secondTraceId || a.source.lineId !== b.source.lineId
    || a.name !== b.name || a.outputTraceIds !== b.outputTraceIds) return false;
  // Auto timing reads the eye compute result. Shading only affects its display.
  const keys = Object.keys(a.params).filter(key => key !== 'shading');
  return keys.length === Object.keys(b.params).filter(key => key !== 'shading').length
    && keys.every(key => Object.is(a.params[key], b.params[key]));
}

export function usePaneEyeCards(sourceTraces: readonly Trace[], enabled = true): readonly AnalysisInstance[] {
  const { analyses } = useAnalysisState();
  const previous = useRef(EMPTY_EYE_CARDS);
  return useMemo(() => {
    if (!enabled || sourceTraces.length === 0) {
      previous.current = EMPTY_EYE_CARDS;
      return EMPTY_EYE_CARDS;
    }
    const sourceIds = new Set(sourceTraces.map(trace => trace.id));
    const cards = analyses.filter(card => card.toolId === 'eye-diagram'
      && card.source.traceId !== null && sourceIds.has(card.source.traceId));
    const prev = previous.current;
    if (cards.length === prev.length && cards.every((card, index) => {
      const prior = prev[index];
      return prior !== undefined && sameBitLinesCard(card, prior);
    })) return prev;
    previous.current = cards.length ? cards : EMPTY_EYE_CARDS;
    return previous.current;
  }, [analyses, sourceTraces, enabled]);
}
