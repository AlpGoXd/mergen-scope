/** A pane cleared in place keeps focus in its slot. Otherwise follow the active pane. */
export function paneCloseFocusTarget(
  paneIds: readonly string[],
  activePaneId: string | null,
  closedPaneId: string,
): string | undefined {
  if (paneIds.includes(closedPaneId)) return closedPaneId;
  if (activePaneId && paneIds.includes(activePaneId)) return activePaneId;
  return paneIds[0];
}
