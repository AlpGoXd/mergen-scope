# Controls

Shared building blocks. Use these before writing a new one.

## Button roles

| Role | Meaning |
|---|---|
| `neutral` | An action |
| `chip` / `slate` | An on/off toggle or the selected option, in the theme selection fill |
| `armed` | A tool waiting for a click, filled with the accent, so it reads apart from a toggle |
| `solid` | The one confirm of a dialog; with `danger` when it destroys something |
| `secondary` | The other choice in a dialog |

## Shared pieces

`Btn`, and from `Controls`: `Select`, `Segmented`, `Menu`, `SplitButton`, `Popover` / `PopoverAt`, `Tooltip`, `MessageBar`, `Dialog`, `Icon`. Also `EditableValue` (inline editing) and `PretextLabel`.

## Rules

- What a button does goes in its `title`. `Tooltip` is for the reason a control is disabled. Both show only after the pointer rests on the control (`Tooltip`: 0.5 s; at once on keyboard focus).
- Menus and popovers render in one layer above all panes, stay on screen and follow their anchor. A pane never clips them.
- Keyboard: arrows move inside a menu or choice group, Enter picks, Esc closes and returns focus to the opener.
- Focus ring: accent outline with offset. Disabled: faded, with a reason.
- Rename and value editing happen in place, no popup: Enter or blur saves, Esc cancels.
- Questions use the app dialog (`useAsk`), never `window.confirm`. The message says what will be lost.
- Icons are drawn line icons, not emoji or text characters.

## Code

`src/components/shared/`, `src/stores/dialog-store.tsx`

## Tests

`shared-controls`, `shared-icons` (unit) · `shared-controls`, `popover-layer`, `app-dialogs` (e2e)
