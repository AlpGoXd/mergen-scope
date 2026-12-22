# Messages and motion

## Toasts

- Only for: delete, closing a file, Apply to all, moved traces, opened files, layout changes.
- Never for: placing or moving markers and lines, toggles, Undo and Redo, history housekeeping.
- A device's first reading raises none: its data appears in the device card. Capture says `Captured to Files`.
- One at a time; a new one replaces the old. Bottom centre, above the footer.
- Five seconds, paused while hovered or focused. Errors stay until dismissed.
- Undo or one follow-up action sits in the toast.

## Message bars

A neutral bar with a thin status-colour border and a coloured icon, next to the thing it is about. Status colour never fills the bar.

## Motion

- Menus, popovers and tool groups: about 120 ms. Toast entry: about 150 ms.
- Charts and pane sizes never animate.
- Reduced motion turns animations and transitions off.

## Code

`src/stores/toast-store.tsx`, `MessageBar` in `src/components/shared/Controls.tsx`

## Tests

`toast-policy` (unit) · `toasts` (e2e)
