# Footer, settings and help

## Footer

One line: **what a click does now** · target pane · trace · pointer position … mouse hints · version · Local only · Feedback · Settings · Help.

- The first sentence is the single place for armed hints and for Edit layout / Link X selection state; those two also get Cancel and Done here.
- Mouse hints follow the target pane's type and the armed state. They come from the same registry as Help, so the two cannot disagree.
- As the window narrows it sheds in order: hints to two, then none, then button words, then the trace name. It never wraps.
- It stays visible with no file open.

## Local only and feedback

- "Local only" states that files are read in the browser and not uploaded, with no cookies.
- Feedback opens a pre-filled GitHub issue link. It may carry app version, browser and OS, **never file names or data**.

## App settings

A side sheet over the right side, so charts stay visible and update live. Saved in the browser, never in a workspace.

| Section | Settings |
|---|---|
| Appearance | Theme · Size · Neutral tint · Contrast |
| Colours | Palette · Trace symbols |
| Plugins | Off / On per built-in plugin (Simulated VNA starts off; saved in `mergen-plugins`, omitted if no plugins exist) |
| Experimental | Larger pane grids (up to 8 × 8) |
| Links | Keyboard shortcuts · About |

"Reset all to defaults" restores every setting, including plugin choices (turning off and disconnecting any active plugin). Per-pane options are not here; they are on each pane header.

## Help

Opens from the footer or Shift+/. Lists mouse gestures and keyboard shortcuts from the one registry.

## Code

`src/components/layout/FooterBar.tsx`, `src/domain/footer-state.ts`, `src/components/settings/`, `src/components/help/`

## Tests

`footer-state`, `app-preferences`, `app-version`, `plugin-settings` (unit) · `footer`, `app-settings`, `device-panel` (e2e)
