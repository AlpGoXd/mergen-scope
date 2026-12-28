/** Fields you type in. A checkbox and a colour swatch are switches, so they open the row's menu. */
const TYPING_FIELDS = 'input:not([type=checkbox], [type=color]), textarea, select';

function selectionTouches(target: EventTarget | null): boolean {
  const selection = window.getSelection();
  if (!(target instanceof Node) || selection === null || selection.isCollapsed || selection.rangeCount === 0) return false;
  // Ctrl+A selects the whole app, toolbar included: that is not text someone wants to copy.
  if (selection.getRangeAt(0).commonAncestorContainer.contains(document.querySelector('.topbar'))) return false;
  return selection.containsNode(target, true);
}

// Some systems select a word on right-click, so only a selection made before the press counts.
let selectedAtPress: boolean | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', event => { selectedAtPress = selectionTouches(event.target); }, true);
  // The menu key has no press: look at the selection as it is then.
  document.addEventListener('keydown', () => { selectedAtPress = null; }, true);
}

/** True in a field you type in, where the browser's menu has Paste and spelling. */
export function isTypingField(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TYPING_FIELDS) !== null;
}

/** True when a right-click must leave the browser's own menu: typing fields, links and selected text keep it. */
export function keepsBrowserMenu(target: EventTarget | null): boolean {
  if (isTypingField(target) || (target instanceof Element && target.closest('a[href]'))) return true;
  return selectedAtPress ?? selectionTouches(target);
}

/** Everywhere else the browser's menu never appears: a right-click opens the app's menu or nothing. */
if (typeof window !== 'undefined') {
  window.addEventListener('contextmenu', event => {
    if (!event.defaultPrevented && !keepsBrowserMenu(event.target)) event.preventDefault();
  });
}
