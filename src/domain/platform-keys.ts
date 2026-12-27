/** Apple keyboards: ⌘ instead of Ctrl. Ctrl+click is a right-click there, so no gesture may need it. */
export const isApplePlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** The key that copies a dragged trace instead of moving it. */
export const copyKeyLabel = isApplePlatform ? '⌥' : 'Ctrl';

const APPLE_KEYS: Readonly<Record<string, string>> = { Ctrl: '⌘', Shift: '⇧', Alt: '⌥', Delete: '⌫', Backspace: '⌫' };

/** A key's name on this keyboard: "Ctrl" is "⌘" on a Mac. */
export function keyLabel(key: string, apple = isApplePlatform): string {
  return apple ? APPLE_KEYS[key] ?? key : key;
}

/** "Ctrl+Shift+C" on Windows and Linux, "⌘⇧C" on a Mac. */
export function comboText(keys: readonly string[], apple = isApplePlatform): string {
  return keys.map(key => keyLabel(key, apple)).join(apple ? '' : '+');
}

interface Modifiers { readonly ctrlKey: boolean; readonly metaKey: boolean }

/** The modifier that turns a left drag into a pan: Ctrl, or ⌘ on a Mac. */
export function isPanModifier(event: Modifiers, apple = isApplePlatform): boolean {
  return apple ? event.metaKey : event.ctrlKey;
}

/** The wheel zooms X with Ctrl or ⌘; a trackpad pinch arrives as a wheel with Ctrl. */
export const isZoomXModifier = (event: Modifiers): boolean => event.ctrlKey || event.metaKey;

/** A wheel's vertical step. Macs turn Shift+scroll into sideways scrolling. */
export function wheelDelta(event: { readonly deltaX: number; readonly deltaY: number; readonly shiftKey: boolean }): number {
  return event.deltaY || (event.shiftKey ? event.deltaX : 0);
}
