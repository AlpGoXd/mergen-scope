import { useSyncExternalStore } from 'react';

export const ANALYSIS_DRAG_MIME = 'application/x-mergen-analysis';

export interface ActiveAnalysisDrag {
  readonly id: string;
  readonly title: string;
  readonly kind: 'eye' | 'results';
}

let activeCard: ActiveAnalysisDrag | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function beginAnalysisCardDrag(card: ActiveAnalysisDrag): void {
  activeCard = card;
  notify();
}

export function endAnalysisCardDrag(): void {
  if (activeCard === null) return;
  activeCard = null;
  notify();
}

export function getActiveAnalysisDrag(): ActiveAnalysisDrag | null {
  return activeCard;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useActiveAnalysisDrag(): ActiveAnalysisDrag | null {
  return useSyncExternalStore(subscribe, getActiveAnalysisDrag, () => null);
}
