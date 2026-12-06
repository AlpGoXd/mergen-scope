import { expect, it } from 'vitest';
import { paneCloseFocusTarget } from '../../src/domain/pane-close-focus';

it('keeps focus on a cleared pane even when another pane is active', () => {
  expect(paneCloseFocusTarget(['pane-1', 'pane-3'], 'pane-1', 'pane-3')).toBe('pane-3');
});

it('follows the active pane after the closed pane is removed', () => {
  expect(paneCloseFocusTarget(['pane-1', 'pane-3'], 'pane-3', 'pane-2')).toBe('pane-3');
});

it('falls back to the first remaining pane when the active pane is unavailable', () => {
  expect(paneCloseFocusTarget(['pane-3'], 'pane-2', 'pane-2')).toBe('pane-3');
  expect(paneCloseFocusTarget(['pane-3'], null, 'pane-2')).toBe('pane-3');
  expect(paneCloseFocusTarget([], null, 'pane-2')).toBeUndefined();
});
