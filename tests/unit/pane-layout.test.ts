import { expect, it } from 'vitest';
import { defaultTitle, isDefaultTitle, renumberTitles } from '../../src/domain/pane-layout';
import { gridTrackMinimums, minimumTrackExtent } from '../../src/domain/pane-grid';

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
