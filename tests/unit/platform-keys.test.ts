import { expect, it } from 'vitest';
import { comboText, isPanModifier, isZoomXModifier, keyLabel, wheelDelta } from '../../src/domain/platform-keys';

it('names keys as each keyboard does', () => {
  expect(comboText(['Ctrl', 'Shift', 'C'], false)).toBe('Ctrl+Shift+C');
  expect(comboText(['Ctrl', 'Shift', 'C'], true)).toBe('⌘⇧C');
  expect(keyLabel('Delete', true)).toBe('⌫');
  expect(keyLabel('F2', true)).toBe('F2');
});

it('pans with Ctrl, or with ⌘ on a Mac, where Ctrl+click is a right-click', () => {
  const ctrl = { ctrlKey: true, metaKey: false }, meta = { ctrlKey: false, metaKey: true };
  expect([isPanModifier(ctrl, false), isPanModifier(meta, false)]).toEqual([true, false]);
  expect([isPanModifier(ctrl, true), isPanModifier(meta, true)]).toEqual([false, true]);
  // A pinch arrives as a wheel with Ctrl on every system.
  expect([isZoomXModifier(ctrl), isZoomXModifier(meta)]).toEqual([true, true]);
});

it('reads Shift+scroll from the sideways axis when the system turned it', () => {
  expect(wheelDelta({ deltaX: 40, deltaY: 0, shiftKey: true })).toBe(40);
  expect(wheelDelta({ deltaX: 40, deltaY: 0, shiftKey: false })).toBe(0);
  expect(wheelDelta({ deltaX: 5, deltaY: -30, shiftKey: true })).toBe(-30);
});
