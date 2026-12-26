# Principles

Rules every screen follows. If a module disagrees with this page, this page wins.

## The product

- A browser tool for reading and analysing RF and signal files. One window, panes of charts, a left panel of what is loaded, a right panel of analysis.
- **Files stay in the browser.** The app does not upload files or use cookies. Fonts are bundled. Network calls are limited to same-site files (demos, lazy-loaded modules) and the host-managed WebSocket for a device bridge on `127.0.0.1` that the user explicitly connects. A USB serial port opens only after the user picks it in the browser's own list, and its data stays in the browser. Feedback only opens a link.

## Data

- **Never invent data.** Interpolated values are marked as such. Math is computed only where all inputs exist; there is no extrapolation.
- **Never hide data.** Symbols, markers and decorations sit on top of samples; no sample dot is removed to make room.
- **Say why.** A disabled control, a greyed tile or a refused drop shows its reason, before the user commits where possible.
- **Units are real.** Axis numbers follow the visible span; a single value (marker, delta, pointer, line) takes its prefix and digits from itself, up to 10 significant digits, and a nonzero value never reads zero. Numbers use a real minus, a space before the unit, and engineering prefixes.

## Interface

- **Colour is data and status only.** Traces, marker tags and X-link chips carry colour; messages carry status colour. Controls, bars and panels are neutral plus the theme tint.
- **One thing at a time.** One armed tool, one selected item in the left panel, one target pane, one toast.
- **Undo before confirm.** Do the action and offer Undo. Ask when user-made work would be lost. Plugin installation also asks for consent and shows what the plugin can connect to before it is enabled.
- **Nothing happens unasked.** A line goes only into the pane you click; adding a Math card creates no trace; tools do not add markers by themselves.
- **No animation on charts.** Interface motion is short and stops under reduced motion.
- **Every theme, tint, contrast, palette and size works.** Use tokens; never type a colour, font size or weight in a component.

## Workspaces and preferences

- A **workspace** holds what belongs to the work: files, traces, panes, markers, lines, analysis cards, zooms.
- **Preferences** (theme, size, tint, contrast, palette, symbols) stay in the browser and are never written to a workspace.
