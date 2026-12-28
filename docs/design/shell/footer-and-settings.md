# Footer, settings and help

## Footer

One line: **what a click does now** · target pane · trace · pointer position … mouse hints · version · Local only · Feedback · Settings · Help.

- The first sentence is the single place for armed hints and for Edit layout / Link X selection state; those two also get Cancel and Done here. With panes selected, Link X shows its action ("Link 2 panes as A · Hz") between them, and Done only closes.
- Mouse hints follow the target pane's type and the armed state. They come from the same registry as Help, so the two cannot disagree.
- As the window narrows it sheds in order: hints to two, then none, then button words, then the trace name. It never wraps.
- It stays visible with no file open.

## Local only and feedback

- "Local only" states that files are read in the browser and not uploaded, with no cookies.
- Feedback opens a pre-filled GitHub issue link. It may carry app version, browser and OS, **never file names or data**.

## App settings

A side sheet over the right side, so charts stay visible and update live. Saved in the browser, never in a workspace. It never scrolls sideways; it may scroll down in a short window.

| Section | Settings |
|---|---|
| Appearance | Theme · Size · Neutral tint · Contrast |
| Colours | Palette · Trace symbols |
| Experimental | Larger pane grids (up to 8 × 8) |
| Links | About |

Plugins are not in App settings; they are in the **Plugins** window from the top bar. Keyboard shortcuts are in **Help**.

## Plugins window

| Item | Contents |
|---|---|
| List | Off / On for built-in, included and installed plugins · Install from file… · one row per plugin: name, Off / On and ⋯, then the description, then kind · author · version |
| Plugin ⋯ (installed only; also on right-click) | Reload · Remove… |

- Without any plugin the window says `No plugins installed. A plugin can add devices, file formats, analyses and export formats.` The simulated devices exist only in the development version and start off. Plugins marked **Included** start on. Included and installed rows show author and version. Installing a plugin turns it on. The install question shows its name, version, author, description, devices, connection ports and review status. On replacement it names both versions. Removal also asks first.
- **Reload** reads a new version from the remembered file or opens a picker. It asks for confirmation if the plugin changes which devices or connections it declares. A successful reload keeps the **Off / On** choice, disconnects the active device and announces the version.
- Read, validation and storage errors appear in the Plugins window. If installed plugins can only be kept for the current page, the section says so.
- **Reset all to defaults** in App settings does not change plugins.

## Help

Opens from the footer or Shift+/. Two tabs, Mouse and trackpad · Keyboard, both from the one registry. Each row starts with what you want to do; gestures that move a chart have a Mouse and a Trackpad column. The window keeps one height, so the tabs do not move. Only keys you can press are drawn as keys; gestures are plain text. Rows stay one line; details belong in these docs.

With no file open, the empty target pane says `New here? See how to zoom and move around`, which opens Help. A dashed curve in the tint colour, with a few loops, leads from that line to the Help button. It never animates, takes no clicks, and both are left out where the pane is too small. Opening a file hides them; opening Help once removes them for good in this browser. The tiles do not move when they go.

## Code

`src/components/layout/FooterBar.tsx`, `src/domain/footer-state.ts`, `src/components/settings/`, `src/components/help/`

## Tests

`footer-state`, `app-preferences`, `app-version`, `plugin-settings` (unit) · `footer`, `app-settings`, `device-panel` (e2e)
