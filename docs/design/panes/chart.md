# Chart pane

The Cartesian plot (Recharts).

## Rules

- No animation. Gestures are in [keyboard and mouse](../shell/keyboard-and-mouse.md).
- **Drawing may be thinned, measuring never is.** The plot draws about a min and max per pixel column; markers, analysis and tables read the full data.
- Sample dots mark real samples only, and appear only when they are far enough apart to read.
- Units are written once at the axis ends; precision follows the zoom step.
- A log axis is offered only where the data allows it, otherwise it is refused with the reason and the chart stays linear.

## Behaviour

- **Axes:** per pane, linear or log on X and Y, wrapped or unwrapped phase, dB or linear gain where it applies. Click the scale text in the header to type ranges.
- **Grid** dashed; reference lines dashed differently; traces solid.
- **Cursor:** crosshair, an X tag on the axis and a hover legend with each visible trace's value (16 rows, then `N more`). The legend moves out of the way of the cursor and hover points.
- **Right-drag** or **Shift+drag** box zooms; a flat horizontal drag zooms X and fits Y. Backspace steps back one zoom.
- **Double-click** fits both axes, except while a tool is armed or over a line.
- **Right-click** opens a menu: on a marker its own ([markers](../features/markers-and-lines.md)); elsewhere Add marker, V line or H line here · Fit · Previous zoom · Copy image · Export… · Pane settings…. On the pane header: Chart type… · Focus · Link X… · Pane settings… · Close pane. With a tool armed it only cancels the tool. A right-drag never opens a menu.
- **Live data:** when a pane shows a live device trace without a manual Y zoom, the Y range only grows across sweeps and resets on fit (double-click, Space, Fit all) or trace/unit/scale/X-zoom changes. The header shows the Live mark, and a reading in progress is drawn left to right with a capture cursor ([devices](../features/devices.md)).

## Overlays drawn on a chart

Markers and lines ([markers and lines](../features/markers-and-lines.md)), analysis outlines from open Measure cards, Eye bit lines in the source pane, X-link range chips.

## Code

`src/components/chart/` (`ChartPane`, `ChartPanePlot`, `ChartHoverLegend`, `PaneSettingsPopover`, `LinesLayer`, `SymbolsLayer`, `OverlaysLayer`), `src/domain/chart/`

## Tests

`chart-axis-scale`, `chart-axis-range`, `chart-drag-state`, `plot-thinning`, `decimate`, `live-y-range` (unit) · `line-chart`, `chart-log-axes`, `chart-drag-lifecycle`, `legend-dodge`, `samples-button`, `pane-axis-feedback` (e2e)
