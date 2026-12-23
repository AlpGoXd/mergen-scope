# Top bar and tools

One row: brand · Left · Open · Save · Export… · Devices | tool groups | Analysis.

## Rules

- Four groups in a fixed order: **Markers · Search · Lines · Pane**. Each is one bordered strip: a label cell, and when open its tools as square cells split by dividers. No per-group colour.
- Opening a group only pushes groups to its right. The label cell has the same box open and closed.
- Tools act on the **target pane**.
- Rest: neutral. **Armed** (V line, H line, + Marker, Edit layout, Link X): solid accent. **On** (Focus, Left, Analysis): selection fill.
- One tool armed at a time. Esc cancels. The hint for what the next click does is in the footer only.

## Behaviour

- **Wrapping:** groups wrap as whole groups onto full-width lines below; Analysis stays at the right of the first line.
- **One row at 1920 px:** the four open groups fit beside the file buttons. While the **Devices** button is shown, Save and Export show their words only from 2020 px up to make room for it; otherwise they keep them down to 1280 px.
- **Narrow window** (below 1280 px): Open, Save and Export drop their words. Accessible names stay.
- **Motion:** tools glide out and back in about 120 ms; closing tools are inert; none under reduced motion.
- **Export** is disabled with no trace to export.
- **Open** opens data files and workspaces alike, the same as Files → Open… and Ctrl+O.
- **Devices** is a chain icon without a word, 34 px wide in every state, so connecting never moves the toolbar. It is shown only while at least one enabled plugin brings a device (and never in embed mode). Each part says one thing:
  - **Chain:** open links with no working device, joined links and the selection fill with at least one, dots between them while connecting.
  - **Outline:** an accent outline while a device measures.
  - **Corner:** the number of devices from two up, in ink (`--on-ink`), not tint, because a reddish tint would look like an error. If any device failed, a red `!` (`--solid-danger`; `--danger-line` in high contrast) replaces the number. This small mark is an icon, so it may be filled.
- **Devices menu:** the connected devices, each with the Live mark while it measures and **Disconnect** (`Cancel` while connecting); a failed one names the failed step in red and adds **Reconnect**. Below, *Add a device*, up to four at once. If the button disappears while the menu is open, the menu closes. See [Devices](../features/devices.md).
- **Embed mode** (landing page frame): brand links back to the site, and only the tool groups remain.

| Group | Tools |
|---|---|
| Markers | Trace picker (Auto = selected trace, else first visible in the target pane) · + Marker split button |
| Search | Peak · Next peak · Min · Next min · search direction. They move the selected marker, or place one |
| Lines | V line · H line |
| Pane | Edit layout · Grid size · Focus · Fit all · Link X |

**+ Marker:** the main part arms a normal marker; the caret offers a delta from the selected or a named marker. While a delta is armed the button reads "+ Δ from M1". Unavailable choices say what to do first.

Clear workspace is **not** here: it is in the Files menu, so it cannot be hit by accident.

## Code

`src/components/layout/` (`TopBar`, `ToolGroups`, `MarkerSplitButton`, `ExportMenu`, `ConnectMenu`, `tool-zones.css`), `src/hooks/use-interaction-mode.ts`, `src/domain/default-trace.ts`

## Tests

`tool-groups`, `armed-single`, `device-ui-mounted` (unit) · `toolbar-one-row`, `armed-tools`, `marker-split-button`, `marker-toolbar-visual`, `device-panel` (e2e)
