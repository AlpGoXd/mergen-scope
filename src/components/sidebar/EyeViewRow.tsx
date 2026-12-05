import { useState } from 'react';
import type { AnalysisInstance } from '../../types/analysis-instance';
import { eyeDiagramTool } from '../../domain/analysis/tools/eye-diagram';
import { usePaneDispatch } from '../../stores/pane-store';
import { useUiDispatch } from '../../stores/ui-store';
import { EyePaneChoice, useEyePanePlacement } from '../analysis/EyePaneChoice';
import { TraceNameCell } from '../left-panel/Rows';
import { PaneTypeIcon } from '../panes/pane-type-icons';

function viewRowTooltip(name: string, paneTypeName: string): string {
  const article = /^[aeiou]/i.test(paneTypeName) ? 'An' : 'A';
  return `${name} · ${article} ${paneTypeName} pane is shown while it is open. Close it from the card or the pane.`;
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
  const paneDispatch = usePaneDispatch();
  const uiDispatch = useUiDispatch();
  const placement = useEyePanePlacement(card.id, paneNumber === undefined);
  const paneId = paneNumber === undefined ? null : card.ownedPaneId;
  const ui = card.params['uiShown'] ?? eyeDiagramTool.params.uiShown.defaultValue;
  const clock = card.params['clock'] === 'constant' ? 'Constant' : 'PLL';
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
  return <div className={`lp-trace-view-row${highlighted ? ' lp-output-highlight' : ''}`} data-testid={`view-output-${card.id}`}
    tabIndex={tabIndex} aria-level={2} data-trace-list-row={rowKey}
    onClick={activate} onKeyDown={event => {
      if (paneId && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        activate();
      }
    }}>
    <div className={`lp-trace lp-trace--inset lp-trace--view${active ? ' is-active' : ''}`}>
      <div className="lp-trace-grid">
        <span className="lp-trace__view-icon"><PaneTypeIcon name="eye" size={14} /></span>
        <TraceNameCell name={name} subtitle={subtitle} tooltip={viewRowTooltip(name, paneTypeName)} />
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
