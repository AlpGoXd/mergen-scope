# Eye pane

The picture of an [Eye diagram](../features/eye-diagram.md) card.

## Rules

- **One card, one pane, one trace.** The type is locked, drops are refused, and it never appears in the pane picker.
- Closing the pane keeps the card ("Not shown", with Show in a pane). Removing the card removes both, with Undo.
- It counts toward the pane limit. With no free pane the card offers to take over one, moving that pane's traces.
- **Overlays never change with the colour map.**

## Behaviour

- X in UI with 0 at a crossing (or in time); Y in the trace's unit.
- Density is a 2-D histogram, log by default.
- **Shading** is one setting shown in both card and pane: Trace hue (default) and Grey follow the theme; Viridis, Inferno, Cividis and Scope always use a dark plot. Scope is uneven and not colour-blind safe, and its hint says so.
- **Overlays:** eye height and width bars (never a diamond, which means a mask), crossing dots, mask regions with hits, BER contour (off by default).
- Cursor reads time, level and how many passes cross the point. There are no markers or lines.
- Scroll scales Y, Ctrl+scroll or a pinch zooms UI, a sideways swipe pans UI, double-click fits.
- Export redraws the density at the target size.

## Code

`src/components/panes/EyePane.tsx`, `src/domain/analysis/eye/` (`eye-pane-model.ts`, `colour-maps.ts`)

## Tests

`eye-pane`, `eye-pane-model` (unit) · `eye-diagram` (e2e)
