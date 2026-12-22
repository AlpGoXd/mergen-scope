import { Tooltip } from '../shared/Controls';

export interface SignalCell {
  readonly id: string;
  readonly name: string;
  /** Titles of the panes that show it now. */
  readonly panes: readonly string[];
  readonly inTarget: boolean;
  /** Why the target pane cannot take it. */
  readonly reason?: string;
}

/** The traces a file or device holds, as cells that look and work like the matrix cells of a network. */
export function SignalPicker({ signals, targetPaneTitle, onPick, onPickAll }: {
  readonly signals: readonly SignalCell[];
  readonly targetPaneTitle: string;
  readonly onPick: (id: string) => void;
  readonly onPickAll: (ids: readonly string[]) => void;
}) {
  const rest = signals.filter(({ inTarget, reason }) => !inTarget && reason === undefined).map(({ id }) => id);
  return <>
    {signals.length > 2 ? (
      <div className="lp-picks lp-signals__head">
        <button type="button" className="lp-chip" disabled={rest.length === 0} onClick={() => onPickAll(rest)}
          title={rest.length > 0 ? `Add ${rest.length} more ${rest.length === 1 ? 'signal' : 'signals'} to ${targetPaneTitle}` : `Nothing left to add to ${targetPaneTitle}`}>All</button>
      </div>
    ) : null}
    <div className="lp-signals" role="grid" aria-label="Signals">
      {signals.map(({ id, name, panes, inTarget, reason }) => {
        const action = inTarget ? `${name} is already in ${targetPaneTitle}: click to show it` : `Add ${name} to ${targetPaneTitle}`;
        return (
          <Tooltip key={id} text={[reason ?? action, panes.length ? panes.join(', ') : 'Not in a pane'].join('\n')}>
            <button type="button" role="gridcell" className={`lp-cell${panes.length > 0 ? ' is-plotted' : ''}`} aria-label={action} aria-selected={inTarget || undefined} disabled={reason !== undefined}
              title={reason ?? action} onClick={() => onPick(id)}>
              <span className="lp-cell__name">{name}</span>
              {panes.length > 0 ? <span className="lp-cell__count">{panes.length}</span> : null}
            </button>
          </Tooltip>
        );
      })}
    </div>
  </>;
}
