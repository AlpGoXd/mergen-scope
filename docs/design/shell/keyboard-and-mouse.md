# Keyboard and mouse

**The list lives in `src/domain/shortcuts.ts`.** It binds the keys, fills Help and picks the footer hints. It is not copied here; change a gesture and its entry together.

## Rules

- Keys never fire in a text field. A plain key (no Ctrl) also yields to a focused button, menu or slider.
- Esc cancels or closes the innermost thing first: an open sheet before an armed tool.
- Every pointer action that changes the workspace has Undo.
- A drag or a held key press is one Undo step.
- Gestures mean the same on every pane type; where a type cannot do one (a Smith pane has no X range), it does the nearest thing.

## Gestures

Right-drag or Shift+drag box zoom · right-click menu · scroll Y scale (Smith, Polar: zoom) · Ctrl+scroll or pinch X zoom at the cursor (Smith, Polar: pinch zooms) · Shift+scroll Y offset · Ctrl+drag or sideways swipe pan (swipe: X only) · double-click fit.

**Trackpads.** Zoom and offset follow the scroll distance: a wheel notch is one step, a smaller delta the same fraction of a step, never more than one per event. A pinch scales as far as the fingers spread. A swipe keeps the direction it started in until a 150 ms pause, so a vertical swipe never pans and a sideways one never scales Y. A sideways swipe at the fitted view does nothing and never leaves the page.

**On a Mac** the same list reads ⌘ for Ctrl, ⇧, ⌥ and ⌫, in Help, titles, menus and the footer. ⌘+drag or a sideways swipe pans and ⌘+scroll or a pinch zooms X, because Ctrl+click is a right-click there. ⌫ removes the selected marker or line, and with nothing selected goes back one zoom. ⌥ copies a dragged trace. No gesture needs Ctrl+click or a right-drag.

## Code

`src/domain/shortcuts.ts`, `src/stores/shortcut-store.tsx`, `src/hooks/use-keyboard.ts`, `src/domain/zoom-history.ts`, `src/domain/chart/wheel-gesture.ts`, `src/hooks/wheel-gestures.ts`

## Tests

`shortcuts`, `keyboard-scope`, `keyboard-text-entry`, `wheel-gesture` (unit) · `shortcuts`, `chart-drag-lifecycle`, `trackpad-gestures` (e2e)
