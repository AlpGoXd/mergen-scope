# Left panel

What is loaded and what has been placed: **Device** (when active) → **Files → Traces → Markers → Lines**, in one scroll with sticky section headers.

## Rules

- Files, traces, markers and lines share one box: same fill, border and corners. Trace rows are shorter, with a 2 px gap, so many fit.
- A badge that opens a menu (panes) looks like a button. A badge that only labels stays plain.
- One selected item in the whole panel (trace, marker or line). Selecting one clears the others, and selection is shared with the charts.
- Each section header has a count, collapses, and has a ⋯ menu with its "all" actions.
- **Right-click opens the same menu as ⋯, everywhere there is a ⋯:** section headers, files, devices, their data, traces and analysis cards. Line rows have no ⋯; right-click there opens the line's chart menu, without "Remove from" a pane. It works anywhere on the box, body included: a device card opens the device menu, and the measured data inside it opens its own. Empty space and hints inside a section open the section's menu; below the sections, a menu has Open…, Connect… and Clear workspace…. The rule for the whole app is in [keyboard and mouse](keyboard-and-mouse.md).
- Only Files has a button (Open…).
- An empty section says where its items come from. With no file open, the panel is one drop zone with Open and a demo.
- One word per action: **Remove** for files, traces, markers, lines and cards, **Disconnect** for devices. **Delete** is only for what Undo cannot bring back, such as a saved eye mask.
- Removing asks only when more than the thing itself would be lost (a file with several traces or markers, a trace with markers). Otherwise it just does it, with Undo.

## Files

- Row: format badge · name (middle-shortened) · optional Live mark · **Matrix** (network files) or **Signals** (any other file with more than one trace, and every device) · ⋯ · remove.
- ⋯: Info · Import settings (where a wizard applies) · Rename · Show all / Hide all · Remove.
- **Signals** lists the traces the file holds as chips after the word **Show** (`Show in P2` when there is more than one pane, naming the target pane). A chip is a switch: one click shows the trace in the target pane, another hides it. Tinted fill means shown there. The square has the curve's colour, and is empty while no pane shows it; other panes that show it are named at the end of the chip (`P1`). Hiding a trace in its last pane is the same as `×` in Traces, and asks first when markers would go too. A chip the target pane cannot take is disabled with the reason. With more than two signals and some left, **Show all** follows the chips.
- A device or plugin file with more than 16 traces opens with the first 16 plotted. The others wait as chips, and the row says `16 of 64 traces`.
- A file with no trace plotted turns dashed and opens its Signals.
- Section menu: Remove all files · Try a demo · Clear workspace (danger, undoable). It also removes the cards and created traces that depend on the files; **frozen** copies stay.
- Matrix and Info open under the row. A file with an `Import warning` shows a warning triangle on its card: the hint is the warning, and a click opens Info, where it is shown in full above the Table and Raw views. Unmeasured `S` cells (listed in `Not measured`) and derived families (`Mixed`, `Y`, `Z`, `ABCD`) are disabled with the reason. See [Touchstone](../features/touchstone.md) and [Devices](../features/devices.md).

## Traces

- The list **shows and removes** traces; adding them is the job of Matrix and Signals. `×` takes a trace out of its panes with its markers but never out of its file, so its cell or chip can bring it back.
- **One line per trace**, whatever the list's length: visibility · swatch (with symbol when one is used) · name · pane badges · ⋯ · remove. A network trace shows its parameter first (`S11 · dB`) and its file muted; a renamed trace shows its name first.
- **⋯** and **right-click** open the same popup, so a row never grows: Show in · Interpolation ("Cursor, marker and math values"; it never changes the drawn line) · Colour · Analyse… · Rename · Hide · Remove.
- **Sort** by clicking the column name Name or Pane: up, down, then back to your own order. Sorted or filtered, the list is flat: outputs leave their source, and dragging only goes to panes.
- **Filter** appears above the list with more than 12 traces; Esc empties it, and "Hide the other N" hides what it leaves out.
- Double-click or F2 renames in place; an empty name restores the automatic one, and the name is used everywhere.
- Created traces nest under their first source (a math result that uses B's points nests under B), with ƒ, named by their operation. Outputs can be folded. A trace that also fed another output links to it.
- An Eye diagram card appears as its own row under its source.
- Drag to reorder within siblings, or onto a pane. On a pane a drag **moves** the trace; with **Ctrl** (⌥ on a Mac) it **copies**, and the pane says which. The message after a move offers "Keep in both".
- Interpolation choices: Snap to samples · Linear · Cubic · Sinc (uniform samples only) · Nearest · Previous · Next; can be applied to all traces of the file.
- Pane badges are one rounded box per pane (`P2` `P3`), the same in traces, lines and markers. Hover colours the boxes; no second shape appears behind them.
- Pane badges open "Show in": panes that cannot take the trace are greyed with the reason, plus "New pane".

## Markers and lines

See [markers and lines](../features/markers-and-lines.md).

## Code

`src/components/left-panel/` (presentational), `src/components/sidebar/` (rows wired to stores, `DeviceSection`), `src/components/shared/PluginForm.tsx`, `src/components/layout/Sidebar.tsx`, `src/domain/trace-order.ts`

## Tests

`trace-list-rows`, `phase4-sidebar`, `middle-ellipsis`, `device-ui-mounted` (unit) · `phase4-sidebar`, `sidebar-completion`, `selection-single`, `trace-order`, `trace-rename`, `file-rename`, `left-kit-rename`, `left-kit-interpolation`, `device-panel` (e2e)
