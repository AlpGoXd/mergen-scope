export interface SignalChip {
  readonly id: string;
  readonly name: string;
  /** Its curve's colour while any pane shows it. */
  readonly color: string | null;
  /** Shown in the target pane. */
  readonly shown: boolean;
  /** Short names of the other panes that show it, such as P2. */
  readonly otherPanes: readonly string[];
  /** Why the target pane cannot take it. */
  readonly reason?: string;
}

/**
 * The traces a file or device holds, as switches for the target pane: one click shows a trace, another hides it. The
 * square has the colour of its curve and is empty while no pane shows it.
 */
export function SignalPicker({ signals, targetPaneTitle, targetPaneShort, onToggle, onShowAll }: {
  readonly signals: readonly SignalChip[];
  readonly targetPaneTitle: string;
  /** Named in the label when there is more than one pane to choose from. */
  readonly targetPaneShort: string | null;
  readonly onToggle: (id: string) => void;
  readonly onShowAll: (ids: readonly string[]) => void;
}) {
  const rest = signals.filter(({ shown, reason }) => !shown && reason === undefined).map(({ id }) => id);
  return (
    <div className={`lp-signals${targetPaneShort ? ' lp-signals--pane' : ''}`}>
      <span className="lp-signals__label">{targetPaneShort ? `Show in ${targetPaneShort}` : 'Show'}</span>
      <div className="lp-signals__chips" role="group" aria-label="Signals">
        {signals.map(({ id, name, color, shown, otherPanes, reason }) => (
          <button key={id} type="button" className="lp-signal" aria-pressed={shown} aria-label={`Show ${name} in ${targetPaneTitle}`}
            disabled={reason !== undefined}
            title={reason ?? (shown ? `${name} is shown in ${targetPaneTitle}. Click to hide it` : `Click to show ${name} in ${targetPaneTitle}`)}
            onClick={() => onToggle(id)}>
            <span className="lp-signal__swatch" style={color ? { background: color, borderColor: color } : undefined} aria-hidden="true" />
            <span className="lp-signal__name">{name}</span>
            {otherPanes.length > 0 ? <span className="lp-signal__panes">{otherPanes.join(' ')}</span> : null}
          </button>
        ))}
        {signals.length > 2 && rest.length > 0 ? (
          <button type="button" className="lp-link" title={`Show ${rest.length} more in ${targetPaneTitle}`} onClick={() => onShowAll(rest)}>Show all</button>
        ) : null}
      </div>
    </div>
  );
}
