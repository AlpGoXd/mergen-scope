# Keyboard and mouse

**The list lives in `src/domain/shortcuts.ts`.** It binds the keys, fills Help and picks the footer hints. It is not copied here; change a gesture and its entry together.

## Rules

- Keys never fire in a text field. A plain key (no Ctrl) also yields to a focused button, menu or slider.
- Esc cancels or closes the innermost thing first: an open sheet before an armed tool.
- Every pointer action that changes the workspace has Undo.
- A drag or a held key press is one Undo step.
- Gestures mean the same on every pane type; where a type cannot do one (a Smith pane has no X range), it does the nearest thing.

## Gestures

Right-drag or Shift+drag box zoom · right-click menu · scroll Y scale (Smith, Polar: zoom) · Ctrl+scroll X zoom at the cursor · Shift+scroll Y offset · Ctrl+drag pan · double-click fit.

**On a Mac** the same list reads ⌘ for Ctrl, ⇧, ⌥ and ⌫, in Help, titles, menus and the footer. ⌘+drag pans and ⌘+scroll or a pinch zooms X, because Ctrl+click is a right-click there. ⌫ removes the selected marker or line, and with nothing selected goes back one zoom. ⌥ copies a dragged trace. No gesture needs Ctrl+click or a right-drag.

## Code

`src/domain/shortcuts.ts`, `src/stores/shortcut-store.tsx`, `src/hooks/use-keyboard.ts`, `src/domain/zoom-history.ts`

## Tests

`shortcuts`, `keyboard-scope`, `keyboard-text-entry` (unit) · `shortcuts`, `chart-drag-lifecycle` (e2e)
