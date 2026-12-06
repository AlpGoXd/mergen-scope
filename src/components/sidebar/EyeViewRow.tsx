import { useState } from 'react';
import type { AnalysisInstance } from '../../types/analysis-instance';
import { eyeDiagramTool } from '../../domain/analysis/tools/eye-diagram';
import { usePaneDispatch } from '../../stores/pane-store';
import { useUiDispatch } from '../../stores/ui-store';
import { EyePaneChoice, useEyePanePlacement } from '../analysis/EyePaneChoice';
import { TraceNameCell } from '../left-panel/Rows';
import { PaneTypeIcon } from '../panes/pane-type-icons';
import { ANALYSIS_DRAG_MIME, beginAnalysisCardDrag, endAnalysisCardDrag } from '../panes/results-drag';

function viewRowTooltip(name: string, shown: boolean): string {
  return shown
    ? `${name} · Drag onto a pane to show or move the eye. Click to select its pane.`
    : `${name} · Not shown. Drag onto a pane, or use — to pick one.`;
}

const paneTypeName = 'Eye';

export function EyeViewRow({ card, name, paneNumber, active, sourceName, rowKey, tabIndex, highlighted }: {
  card: AnalysisInstance;
  name: string;
  paneNumber?: number;
  active: boolean;
  sourceName?: string;
  rowKey: string;
  tabIndex: number;
  highlighted: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const paneDispatch = usePaneDispatch();
  const uiDispatch = useUiDispatch();
  const placement = useEyePanePlacement(card.id, paneNumber === undefined);
  const paneId = paneNumber === undefined ? null : card.ownedPaneId;
  const ui = card.params['uiShown'] ?? eyeDiagramTool.params.uiShown.defaultValue;
  const clock = card.params['clock'] === 'constant' ? 'Steady' : 'Receiver';
  const source = sourceName ? ` · from ƒ ${sourceName}` : '';
  const subtitle = (paneId
    ? `${paneTypeName} pane · ${ui} UI · ${clock}`
    : placement.newEyePlan?.ok === false ? 'Not shown · all panes in use' : 'Not shown · closed') + source;
  const badgeTitle = `Pane ${paneNumber} is the ${paneTypeName} pane of this card. Close it from the card.`;
  const activate = () => {
    if (!paneId) return;
    paneDispatch({ type: 'SET_ACTIVE_PANE', payload: paneId });
    uiDispatch({ type: 'SET', payload: { key: 'paneHighlight', value: { paneId } } });
  };
  const goToCard = () => {
    uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
    uiDispatch({ type: 'SET', payload: { key: 'focusAnalysisId', value: card.id } });
  };
  return <div className={`lp-trace-view-row${highlighted ? ' lp-output-highlight' : ''}${dragging ? ' is-trace-dragging' : ''}`} data-testid={`view-output-${card.id}`}
    tabIndex={tabIndex} aria-level={2} data-trace-list-row={rowKey} draggable
    onDragStart={event => {
      event.stopPropagation();
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(ANALYSIS_DRAG_MIME, card.id);
      event.dataTransfer.setDragImage(event.currentTarget, 8, 10);
      beginAnalysisCardDrag({ id: card.id, title: eyeDiagramTool.meta.title, kind: 'eye' });
      setDragging(true);
    }}
    onDragEnd={() => { setDragging(false); endAnalysisCardDrag(); }}
    onClick={activate} onKeyDown={event => {
      if (paneId && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        activate();
      }
    }}>
    <div className={`lp-trace lp-trace--inset lp-trace--view${active ? ' is-active' : ''}`}>
      <div className="lp-trace-grid">
        <span className="lp-trace__view-icon">
          <span className="lp-trace__handle" aria-hidden="true" title="Drag onto a pane" />
          <PaneTypeIcon name="eye" size={14} />
        </span>
        <TraceNameCell name={name} subtitle={subtitle} tooltip={viewRowTooltip(name, Boolean(paneId))} />
        <span />
        {paneId ? <span className="lp-pane lp-pane--eye" role="img" aria-label={badgeTitle} title={badgeTitle}
          onClick={event => event.stopPropagation()}>P{paneNumber}</span>
          : <button className="lp-pane lp-pane--none" type="button" aria-label="Show in a pane" aria-haspopup="menu"
            aria-expanded={anchor !== null} disabled={!placement.newEyePlan}
            onClick={event => { event.stopPropagation(); setAnchor(event.currentTarget); }}>—</button>}
        <button type="button" className="lp-icon-btn" aria-label={`Go to the ${name} card`} title="Go to the card"
          onClick={event => { event.stopPropagation(); goToCard(); }}>↗</button>
      </div>
      {anchor && !paneId && <EyePaneChoice anchor={anchor} placement={placement} onClose={() => setAnchor(null)} />}
    </div>
  </div>;
}
