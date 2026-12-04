export function defaultTitle(index: number): string { return `Pane ${index + 1}`; }
export function isDefaultTitle(title: string): boolean { return /^Pane [1-9]\d*$/.test(title); }
export function renumberTitles<T extends { title: string; customTitle?: boolean }>(panes: readonly T[]): T[] {
  return panes.map((pane, index) => !pane.customTitle && isDefaultTitle(pane.title) && pane.title !== defaultTitle(index) ? { ...pane, title: defaultTitle(index) } : pane);
}

export function layoutPaneHint({
  picked,
  joins,
  hasSelection,
  merged,
  narrow,
}: {
  picked: boolean;
  joins: boolean;
  hasSelection: boolean;
  merged: boolean;
  narrow: boolean;
}): { full: string; text: string } {
  const full = picked ? '✓ Selected · tap to drop'
    : joins ? 'Joins the merge'
    : hasSelection ? 'Tap to add'
    : merged ? 'Tap to select · split or merge'
    : 'Tap to select · merge';
  if (!narrow) return { full, text: full };
  const text = picked ? '✓' : joins ? 'Joins' : hasSelection ? 'Add' : 'Tap';
  return { full, text };
}

export interface BoxRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SelectionBarPlacement {
  readonly left: number;
  readonly top: number;
  readonly docked: boolean;
  readonly opensUp: boolean;
}

const SELECTION_BAR_MARGIN = 4;

/** Place a selection bar under the pane header when it fits, or dock it to the top edge of the grid area. */
export function placeSelectionBar({
  visible,
  regionWidth,
  regionHeight,
  selection,
  gridBox,
  barSize,
  headerHeight,
}: {
  visible: BoxRect;
  regionWidth: number;
  regionHeight: number;
  selection: BoxRect;
  gridBox?: BoxRect;
  barSize: { readonly width: number; readonly height: number };
  headerHeight: number;
}): SelectionBarPlacement {
  const measured = selection.width > 0 && selection.height > 0 && barSize.width > 0 && barSize.height > 0;
  const docked = measured && (
    selection.width < barSize.width
    || selection.height < headerHeight + barSize.height + SELECTION_BAR_MARGIN
  );

  const hasGridWidth = gridBox !== undefined && gridBox.width > 0;
  const hasGridHeight = gridBox !== undefined && gridBox.height > 0;

  const gridLeft = hasGridWidth
    ? Math.max(visible.left + SELECTION_BAR_MARGIN, gridBox.left + 2)
    : visible.left + SELECTION_BAR_MARGIN;
  const gridRight = hasGridWidth
    ? Math.min(visible.left + regionWidth - SELECTION_BAR_MARGIN, gridBox.left + gridBox.width - 2)
    : visible.left + regionWidth - SELECTION_BAR_MARGIN;
  const gridTop = hasGridHeight
    ? Math.max(visible.top + SELECTION_BAR_MARGIN, gridBox.top + 2)
    : visible.top + SELECTION_BAR_MARGIN;
  const gridBottom = hasGridHeight
    ? Math.min(visible.top + regionHeight - SELECTION_BAR_MARGIN, gridBox.top + gridBox.height - 2)
    : visible.top + regionHeight - SELECTION_BAR_MARGIN;

  const centeredLeft = selection.left + (selection.width - barSize.width) / 2;
  const rightLimit = gridRight - barSize.width;
  const clampedLeft = Math.max(gridLeft, Math.min(centeredLeft, rightLimit));

  const rawTop = docked ? gridTop : selection.top + headerHeight;
  const bottomLimit = gridBottom - barSize.height;
  const clampedTop = Math.max(gridTop, Math.min(rawTop, bottomLimit));

  const opensUp = !docked && hasGridHeight && clampedTop - gridBox.top >= gridBox.height / 2;

  return {
    left: clampedLeft - selection.left,
    top: clampedTop - selection.top,
    docked,
    opensUp,
  };
}
