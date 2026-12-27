import { useId } from 'react';
import type { ReactNode } from 'react';
import type { InterpolationStrategy } from '../../types/interpolation';
import { cssColorToHex } from '../../domain/color-hue';
import { Menu } from '../left-panel/Menu';
import { Btn } from '../shared/Btn';

export const INTERPOLATION_CHOICES: readonly { value: InterpolationStrategy; label: string; hint: string }[] = [
  { value: 'exact', label: 'Snap to samples', hint: 'Only real samples; markers always snap' },
  { value: 'linear', label: 'Linear', hint: 'Straight line between samples' },
  { value: 'cubic', label: 'Cubic spline', hint: 'Smooth curve through samples' },
  { value: 'sinc', label: 'Sinc', hint: 'Band-limited interpolation on uniform samples' },
  { value: 'nearest', label: 'Nearest', hint: 'Value of the closest sample' },
  { value: 'previous', label: 'Previous', hint: 'Holds the sample to the left' },
  { value: 'next', label: 'Next', hint: 'Holds the sample to the right' },
];

export interface TraceSettingsPane {
  id: string;
  name: string;
  shown: boolean;
  disabledReason?: string;
}

function Row({ label, labelId, children }: { label: string; labelId?: string; children: ReactNode }) {
  return <div className="lp-tset__row"><span className="lp-tset__label" id={labelId}>{label}</span><div className="lp-tset__control">{children}</div></div>;
}

/** Everything about one trace, in one popup: ⋯ and a right-click both open it. */
export function TraceSettings({ name, panes, onTogglePane, onNewPane, newPaneDisabledReason, interpolation, sincDisabledReason, onInterpolation, onApplyToFile, color, onColor, visible, onVisible, onAnalyse, onRename, onRemove }: {
  name: string;
  panes: readonly TraceSettingsPane[];
  onTogglePane: (paneId: string) => void;
  onNewPane: () => void;
  newPaneDisabledReason?: string;
  interpolation: InterpolationStrategy;
  sincDisabledReason?: string;
  onInterpolation: (value: InterpolationStrategy) => void;
  onApplyToFile: () => void;
  color: string;
  onColor: (color: string) => void;
  visible: boolean;
  onVisible: () => void;
  onAnalyse: () => void;
  onRename: () => void;
  onRemove: () => void;
}) {
  const id = useId();
  const selected = interpolation === 'snap' ? 'exact' : interpolation === 'auto' ? 'linear' : interpolation;
  return <div className="lp-tset" role="dialog" aria-label={`${name} settings`}>
    <div className="lp-tset__title" title={name}>{name}</div>
    <Row label="Show in" labelId={`${id}-panes`}>
      <div className="lp-tset__panes" role="group" aria-labelledby={`${id}-panes`}>
        {panes.map(pane => <Btn key={pane.id} small variant="chip" active={pane.shown} aria-disabled={pane.disabledReason ? true : undefined}
          title={pane.disabledReason ?? (pane.shown ? `Take it out of ${pane.name}` : `Show it in ${pane.name}`)}
          onClick={pane.disabledReason ? undefined : () => onTogglePane(pane.id)}>{pane.name}</Btn>)}
        <Btn small aria-disabled={newPaneDisabledReason ? true : undefined} title={newPaneDisabledReason ?? 'Show it in a new pane'}
          onClick={newPaneDisabledReason ? undefined : onNewPane}>+ New pane</Btn>
      </div>
    </Row>
    <Row label="Interpolation" labelId={`${id}-interp`}>
      <select className="ui-select" aria-labelledby={`${id}-interp`} aria-describedby={`${id}-interp-note`} value={selected}
        title={INTERPOLATION_CHOICES.find(choice => choice.value === selected)?.hint}
        onChange={event => { const next = INTERPOLATION_CHOICES.find(choice => choice.value === event.target.value); if (next) onInterpolation(next.value); }}>
        {INTERPOLATION_CHOICES.map(choice => <option key={choice.value} value={choice.value} disabled={choice.value === 'sinc' && Boolean(sincDisabledReason)}
          title={choice.value === 'sinc' && sincDisabledReason ? sincDisabledReason : choice.hint}>{choice.label}</option>)}
      </select>
      <span className="lp-tset__note" id={`${id}-interp-note`}>Cursor, marker and math values</span>
      <button type="button" className="lp-link" onClick={onApplyToFile}>Apply to all traces from this file</button>
    </Row>
    <Row label="Colour" labelId={`${id}-colour`}>
      <input type="color" className="lp-tset__colour" aria-labelledby={`${id}-colour`} title="Change the colour" value={cssColorToHex(color) ?? '#000000'} onChange={event => onColor(event.target.value)} />
    </Row>
    <div className="lp-tset__actions context-menu"><Menu label={`${name} actions`} entries={[
      { label: 'Analyse…', hint: 'Add an analysis of this trace', onSelect: onAnalyse },
      { label: 'Rename', aside: 'F2', onSelect: onRename },
      { id: 'visible', label: visible ? 'Hide' : 'Show', hint: visible ? 'Hide it in every pane' : 'Show it again in its panes', onSelect: onVisible },
      { label: 'Remove', hint: 'Take it out of its panes', danger: true, onSelect: onRemove },
    ]} /></div>
  </div>;
}
