import { useContext, useState } from 'react';
import { planEyePaneReplacement, planNewEyePane } from '../../domain/workspace/workspace-pane-removal';
import { paneName } from '../../domain/line-view';
import { paneTypeOfMode } from '../../domain/pane-type-registry';
import { useAnalysisDispatch } from '../../stores/analysis-store';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { PaneLimitContext } from '../../stores/pane-store';
import { Menu } from '../left-panel/Menu';
import { PopoverAt } from '../shared/Controls';

export function useEyePanePlacement(cardId: string, enabled: boolean) {
  const aggregate = useOptionalAggregateWorkspace();
  const { maxGrid } = useContext(PaneLimitContext) ?? { maxGrid: 4 as const };
  const dispatch = useAnalysisDispatch();
  const state = aggregate?.state;
  const newEyePlan = state && enabled ? planNewEyePane(state, maxGrid) : null;
  const choices = state && newEyePlan && !newEyePlan.ok
    ? state.panes.panes.filter(pane => pane.renderMode !== 'eye').map(pane => {
      const plan = planEyePaneReplacement(state, pane.id);
      const destinations = plan.ok ? [...new Set(plan.plan?.moved.map(move => `P${state.panes.panes.findIndex(item => item.id === move.to) + 1}`))] : [];
      const count = Object.values(state.panes.tracePaneMap).filter(ids => ids.includes(pane.id)).length;
      const type = paneTypeOfMode(pane.renderMode);
      return {
        id: pane.id,
        label: `${paneName(state.panes.panes, pane.id)} · ${type[0]?.toUpperCase()}${type.slice(1)} · ${count} ${count === 1 ? 'trace' : 'traces'}${destinations.length ? ` → ${destinations.join(', ')}` : ''}`,
        allowed: plan.ok,
        reason: plan.ok ? undefined : plan.reason,
      };
    }) : [];
  return {
    newEyePlan,
    choices,
    showEye: (paneId?: string) => dispatch({ type: 'SHOW_EYE_PANE', payload: { id: cardId, paneId } }),
  };
}

export function EyePaneChoice({ anchor, placement, replacementId, onChooseReplacement, onClose }: {
  anchor: HTMLElement;
  placement: ReturnType<typeof useEyePanePlacement>;
  replacementId?: string;
  onChooseReplacement?: (id: string) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | undefined>();
  const { choices, newEyePlan, showEye } = placement;
  const selected = choices.find(choice => choice.allowed && choice.id === (onChooseReplacement ? replacementId : picked));
  const label = 'Show in a pane';
  return <PopoverAt label={label} at={anchor} onClose={onClose}>
    <Menu label={label} title={label} checklist style={{ width: 220 }} entries={newEyePlan?.ok
      ? [{ label: 'New Eye pane', checked: false, onSelect: () => { onClose(); showEye(); } }]
      : choices.length > 0 ? choices.map(choice => ({
        id: choice.id,
        label: choice.label,
        disabledReason: choice.allowed ? undefined : choice.reason ?? 'This pane cannot be replaced.',
        note: choice.reason,
        noteBelow: true,
        checked: choice.id === selected?.id,
        onSelect: () => {
          if (onChooseReplacement) { onChooseReplacement(choice.id); onClose(); }
          else setPicked(choice.id);
        },
      })) : [{ label: 'No compatible pane', disabledReason: 'All panes are in use.' }]}
      footer={!newEyePlan?.ok && !onChooseReplacement && choices.some(choice => choice.allowed)
        ? <button type="button" className="lp-btn" disabled={!selected} onClick={() => {
          if (selected) { onClose(); showEye(selected.id); }
        }}>Show eye</button> : undefined} />
  </PopoverAt>;
}
