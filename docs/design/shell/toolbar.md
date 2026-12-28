# Top bar and tools

One row: brand · Left | Open · Connect | Save ▾ · Export… | tool groups | Plugins · Analysis.

Enabled preset or mode plugins add **Presets & modes** next to **Plugins**. It becomes a **Full workspace** button while a mode is active. A mode may filter the tool groups and show a guide below the toolbar. Open and Connect stay available. Returning to Full workspace restores the shell view and group folding from before the mode.

## Rules

- Three groups in a fixed order: **Mark · Search · Pane**. Mark and Pane are open at first, Search is folded. Each is one bordered strip: a label cell, and when open its tools as square cells split by dividers. No per-group colour.
- Opening a group only pushes groups to its right. The label cell has the same box open and closed.
- Tools act on the **target pane**.
- Rest: neutral. **Armed** (V line, H line, + Marker, Edit layout, Link X): solid accent. **On** (Focus, Left, Analysis): selection fill.
- One tool armed at a time. Esc cancels. The hint for what the next click does is in the footer only.

## Behaviour

- **Wrapping:** only a click opens or closes a group. A group that does not fit moves to a second line under the first group. Mark and Pane share one row from 1280 px up, and all three from about 1770 px (1707 px in Compact).
- **Words:** Save and Export show theirs from 2020 px up. The brand drops "Scope" below 1500 px; below 1400 px the brand is only its mark and Open and Plugins drop their words, so Mark and Pane fit side by side down to 1280 px. Connect always has its word. Accessible names stay.
- **Motion:** tools glide out and back in about 120 ms; closing tools are inert; none under reduced motion.
- **Export** is disabled with no trace to export.
- **Open** opens data files, workspaces and plugins alike, the same as Files → Open… and Ctrl+O. A plugin's `.js` file, opened or dropped, opens the Plugins window, which asks before it installs.
- **Save** saves in one click. Its arrow holds **Open workspace…** and **Clear workspace…** (danger, undoable; also in the Files menu).
- **Plugins** opens a window, in the same frame as the import windows (header, install strip, list, Done), to install plugins, turn them on or off, reload and remove them. App settings → Plugins has the same list.
- **Connect** is a chain icon with its word, the same size in every state, so connecting never moves the toolbar. It is always shown (except in embed mode). Each part says one thing:
  - **Chain:** open links with no working device, joined links with at least one, dots between them while connecting. The button looks pressed only while its menu is open.
  - **Outline:** an accent outline while a device measures.
  - **Corner:** the number of devices from two up, in ink (`--on-ink`), not tint, because a reddish tint would look like an error. If any device failed, a red `!` (`--solid-danger`; `--danger-line` in high contrast) replaces the number. This small mark is an icon, so it may be filled.
- **Connect menu:** the connected devices, each with the Live mark while it measures and **Disconnect** (`Cancel` while connecting); a failed one names the failed step in red and adds **Reconnect**. Below, *Add a device*, up to four at once. With no device it says so. Each device to add shows a **Connect** button. Everything that can be pressed looks like a button or a link. It always ends with **Install a plugin…** (the Plugins window) and "No plugin for your instrument? **Vibecode one yourself**", a link to the plugin guide on GitHub. See [Devices](../features/devices.md).
- **Embed mode** (landing page frame): brand links back to the site, and only the tool groups remain.

| Group | Tools |
|---|---|
| Mark | + Marker split button · V line · H line |
| Search | Peak · Next peak · Min · Next min · search direction. They move the selected marker along its trace, or place one on the selected trace |
| Pane | Edit layout · Grid size · Focus · Fit all · Link X |

**+ Marker:** the main part arms a normal marker; the caret offers a delta from the selected or a named marker. While a delta is armed the button reads "+ Δ M1" and keeps its width, so nothing moves. Unavailable choices say what to do first.

There is no trace picker: a new marker goes on the curve nearest to the click.

## Code

`src/components/layout/` (`TopBar`, `ToolGroups`, `MarkerSplitButton`, `SaveSplitButton`, `DevicesButton`, `ExportMenu`, `ConnectMenu`, `tool-zones.css`), `src/components/settings/` (`PluginsWindow`, `PluginsSection`), `src/hooks/use-interaction-mode.ts`, `src/domain/default-trace.ts`

## Tests

`tool-groups`, `armed-single`, `device-ui-mounted` (unit) · `toolbar-one-row`, `armed-tools`, `marker-split-button`, `marker-toolbar-visual`, `device-panel`, `plugin-install` (e2e)
