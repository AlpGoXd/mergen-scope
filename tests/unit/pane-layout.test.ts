import { expect, it } from 'vitest';
import { defaultTitle, isDefaultTitle, layoutPaneHint, placeSelectionBar, renumberTitles } from '../../src/domain/pane-layout';
import { gridTrackMinimums, isNarrowPaneWidth, minimumTrackExtent, NARROW_PANE_HINT_WIDTH } from '../../src/domain/pane-grid-size';

it('renumbers generated pane titles and preserves typed titles', () => {
  expect(defaultTitle(0)).toBe('Pane 1');
  expect(isDefaultTitle('Pane 2')).toBe(true);
  expect(isDefaultTitle('My pane')).toBe(false);
  expect(renumberTitles([{ title: 'Pane 2' }, { title: 'My pane' }, { title: 'Pane 8', customTitle: true }]))
    .toEqual([{ title: 'Pane 1' }, { title: 'My pane' }, { title: 'Pane 8', customTitle: true }]);
});

it('counts internal gaps towards a merged pane minimum', () => {
  const grid = { cols: 3, rows: 1, colWeights: [0.3, 0.3, 0.4], rowWeights: [1], merges: [{ c0: 0, c1: 1, r0: 0, r1: 0 }] };
  expect(gridTrackMinimums(grid, 'column')).toEqual([76, 76, 160]);
  expect(minimumTrackExtent(gridTrackMinimums(grid, 'column'))).toBe(328);
});

it('switches layout hints to short form only for positive narrow widths while keeping full text', () => {
  expect(isNarrowPaneWidth(0)).toBe(false);
  expect(isNarrowPaneWidth(NARROW_PANE_HINT_WIDTH - 1)).toBe(true);
  expect(isNarrowPaneWidth(NARROW_PANE_HINT_WIDTH)).toBe(false);
  expect(layoutPaneHint({ picked: false, joins: false, hasSelection: false, merged: false, narrow: false }))
    .toEqual({ full: 'Tap to select · merge', text: 'Tap to select · merge' });
  expect(layoutPaneHint({ picked: false, joins: false, hasSelection: false, merged: false, narrow: true }))
    .toEqual({ full: 'Tap to select · merge', text: 'Tap' });
  expect(layoutPaneHint({ picked: false, joins: false, hasSelection: false, merged: true, narrow: true }))
    .toEqual({ full: 'Tap to select · split or merge', text: 'Tap' });
  expect(layoutPaneHint({ picked: true, joins: false, hasSelection: true, merged: false, narrow: true }))
    .toEqual({ full: '✓ Selected · tap to drop', text: '✓' });
  expect(layoutPaneHint({ picked: false, joins: true, hasSelection: true, merged: false, narrow: true }))
    .toEqual({ full: 'Joins the merge', text: 'Joins' });
  expect(layoutPaneHint({ picked: false, joins: false, hasSelection: true, merged: false, narrow: true }))
    .toEqual({ full: 'Tap to add', text: 'Add' });
});

it('places the selection bar under the header when it fits and docks to the grid top edge for narrow or short selections', () => {
  const visible = { left: 0, top: 80, width: 1000, height: 600 };
  const gridBox = { left: 2, top: 82, width: 996, height: 596 };
  const barSize = { width: 280, height: 32 };
  const headerHeight = 30;

  // Wide & tall selection in top-left stays under the pane header, centred horizontally.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 2, top: 82, width: 494, height: 294 },
    gridBox,
    barSize,
    headerHeight,
  })).toEqual({ left: 107, top: 30, docked: false, opensUp: false });

  // Wide & tall selection in the lower half keeps opensUp = true.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 504, top: 384, width: 494, height: 294 },
    gridBox,
    barSize,
    headerHeight,
  })).toEqual({ left: 107, top: 30, docked: false, opensUp: true });

  // Narrow selection in the lower-middle docks to the grid top edge, centred over selection, opensUp = false.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 300, top: 384, width: 180, height: 294 },
    gridBox,
    barSize,
    headerHeight,
  })).toEqual({ left: -50, top: -300, docked: true, opensUp: false });

  // Narrow selection at the right edge clamps inside the grid.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 818, top: 384, width: 180, height: 294 },
    gridBox,
    barSize,
    headerHeight,
  })).toEqual({ left: -102, top: -300, docked: true, opensUp: false });

  // Narrow selection at the left edge clamps inside the grid.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 2, top: 82, width: 180, height: 294 },
    gridBox,
    barSize,
    headerHeight,
  })).toEqual({ left: 2, top: 2, docked: true, opensUp: false });

  // Wide selection that is too short under the header also docks to the grid top edge.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 250, top: 280, width: 400, height: 60 },
    gridBox,
    barSize,
    headerHeight,
  })).toEqual({ left: 60, top: -196, docked: true, opensUp: false });

  // Scrolled grid docks to the top edge of the visible grid area rather than off-screen.
  expect(placeSelectionBar({
    visible,
    regionWidth: 1000,
    regionHeight: 600,
    selection: { left: 300, top: 180, width: 180, height: 200 },
    gridBox: { left: 2, top: -120, width: 996, height: 1000 },
    barSize,
    headerHeight,
  })).toEqual({ left: -50, top: -96, docked: true, opensUp: false });

  // Unmeasured 0x0 rects in jsdom do not falsely dock or set opensUp.
  expect(placeSelectionBar({
    visible: { left: 0, top: 0, width: 0, height: 0 },
    regionWidth: 0,
    regionHeight: 0,
    selection: { left: 0, top: 0, width: 0, height: 0 },
    gridBox: { left: 0, top: 0, width: 0, height: 0 },
    barSize: { width: 0, height: 0 },
    headerHeight: 0,
  })).toEqual({ left: 4, top: 4, docked: false, opensUp: false });
});
