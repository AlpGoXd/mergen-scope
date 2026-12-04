import { useState } from 'react';
import type { DragEvent } from 'react';
import type { NewResultsPaneOutcome, ResultsPaneTargetOutcome } from '../../domain/results-pane-targets';
import { ANALYSIS_DRAG_MIME, endAnalysisCardDrag } from './results-drag';
import './pane-results.css';

export interface ResultsPaneDropOverlayProps {
  readonly paneId: string;
  readonly outcome: ResultsPaneTargetOutcome;
  readonly onDropCard: (instanceId: string) => void;
  readonly fallbackInstanceId: string;
}

export function ResultsPaneDropOverlay({
  paneId,
  outcome,
  onDropCard,
  fallbackInstanceId,
}: ResultsPaneDropOverlayProps) {
  const [hovered, setHovered] = useState(false);

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(ANALYSIS_DRAG_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = outcome.accepted ? 'move' : 'none';
    if (!hovered) setHovered(true);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setHovered(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(ANALYSIS_DRAG_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    setHovered(false);
    const id = event.dataTransfer.getData(ANALYSIS_DRAG_MIME) || fallbackInstanceId;
    endAnalysisCardDrag();
    if (outcome.accepted && id) onDropCard(id);
  };

  const cls = outcome.accepted
    ? `rp-drop-overlay rp-drop-overlay--accepted${hovered ? ' is-hovered' : ''}`
    : 'rp-drop-overlay rp-drop-overlay--refused';

  return (
    <div
      className={cls}
      data-testid={`results-drop-overlay-${paneId}`}
      data-accepted={outcome.accepted ? 'true' : 'false'}
      role={outcome.accepted ? undefined : 'status'}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <span className="rp-drop-overlay__label">
        {outcome.accepted ? outcome.dropLabel : outcome.dropReason}
      </span>
    </div>
  );
}

export interface ResultsNewPaneStripProps {
  readonly outcome: NewResultsPaneOutcome;
  readonly onDropCard: (instanceId: string) => void;
  readonly fallbackInstanceId: string;
}

export function ResultsNewPaneStrip({
  outcome,
  onDropCard,
  fallbackInstanceId,
}: ResultsNewPaneStripProps) {
  const [hovered, setHovered] = useState(false);

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(ANALYSIS_DRAG_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = outcome.allowed ? 'move' : 'none';
    if (outcome.allowed && !hovered) setHovered(true);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setHovered(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(ANALYSIS_DRAG_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    setHovered(false);
    const id = event.dataTransfer.getData(ANALYSIS_DRAG_MIME) || fallbackInstanceId;
    endAnalysisCardDrag();
    if (outcome.allowed && id) onDropCard(id);
  };

  return (
    <div
      className={`rp-new-pane-strip${outcome.allowed ? '' : ' is-disabled'}${hovered ? ' is-hovered' : ''}`}
      data-testid="results-new-pane-drop-strip"
      data-allowed={outcome.allowed ? 'true' : 'false'}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <span>{outcome.allowed ? outcome.dropLabel : outcome.reason}</span>
    </div>
  );
}
