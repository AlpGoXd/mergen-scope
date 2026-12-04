// Undo for a Results pane whose card was removed (SPEC 6.3). React-free.
// Clicking a pane makes it the active pane, and that is an undo step of its own; the pane's Undo button must not
// disappear because of it. So: count back over steps that only changed the active pane, to the removal.

export interface ResultsUndoSnapshot {
  readonly panes: { readonly panes: unknown; readonly activePaneId: string | null };
  readonly analysis: { readonly analyses: readonly { readonly id: string }[] };
  readonly traces: unknown;
  readonly markers: unknown;
  readonly lines: unknown;
  readonly layout: unknown;
}

export interface ResultsUndoStep {
  readonly before: ResultsUndoSnapshot;
  readonly after: ResultsUndoSnapshot;
}

function onlyActivePaneChanged(step: ResultsUndoStep): boolean {
  const { before, after } = step;
  return before.panes.activePaneId !== after.panes.activePaneId
    && before.panes.panes === after.panes.panes
    && before.analysis.analyses === after.analysis.analyses
    && before.traces === after.traces
    && before.markers === after.markers
    && before.lines === after.lines
    && before.layout === after.layout;
}

/** How many undo steps bring the removed card back, or 0 when the removal is not the latest real step. */
export function removalUndoSteps(past: readonly ResultsUndoStep[], instanceId: string): number {
  for (let index = past.length - 1, steps = 1; index >= 0; index--, steps++) {
    const step = past[index];
    if (!step) return 0;
    const removed = step.before.analysis.analyses.some(item => item.id === instanceId)
      && !step.after.analysis.analyses.some(item => item.id === instanceId);
    if (removed) return steps;
    if (!onlyActivePaneChanged(step)) return 0;
  }
  return 0;
}
