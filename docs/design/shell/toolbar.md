# Top bar and tools

One row: brand · Left · Open · Save · Export… · Connect | tool groups | Analysis.

## Rules

- Four groups in a fixed order: **Markers · Search · Lines · Pane**. Each is one bordered strip: a label cell, and when open its tools as square cells split by dividers. No per-group colour.
- Opening a group only pushes groups to its right. The label cell has the same box open and closed.
- Tools act on the **target pane**.
- Rest: neutral. **Armed** (V line, H line, + Marker, Edit layout, Link X): solid accent. **On** (Focus, Left, Analysis): selection fill.
- One tool armed at a time. Esc cancels. The hint for what the next click does is in the footer only.

## Behaviour

- **Wrapping:** groups wrap as whole groups onto full-width lines below; Analysis stays at the right of the first line.
- **One row at 1920 px:** the four open groups fit beside the file buttons. While **Connect** is shown, Save, Export and the connected device's name show their words only from 2020 px up to make room for it; while Connect is not shown, Save and Export keep their words down to 1280 px.
- **Narrow window** (below 1280 px): Open, Save, Export and Connect drop their words. Accessible names stay.
- **Motion:** tools glide out and back in about 120 ms; closing tools are inert; none under reduced motion.
- **Export** is disabled with no trace to export.
- **Connect** is shown only while at least one enabled plugin brings a device (and never in embed mode). It shows `Connect`, `Connecting…`, or the active device name with a status dot, and opens a menu of available devices, `Cancel`, or `Show device panel` and `Disconnect` (other devices are disabled with `Disconnect <name> first`). If Connect disappears while the menu is open, the menu closes. See [Devices](../features/devices.md).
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
