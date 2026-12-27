# Markers and lines

## Markers

- A marker **belongs to a trace** and shows in every pane that trace is in. It stores an X value; its Y comes from the trace, through the trace's interpolation. An interpolated value is marked as such. Y follows the trace when its samples change; on a trace emptied by a failed recompute it shows "—".
- Normal or **delta** (from a named reference marker). If the reference is deleted, the delta keeps its position and becomes normal.
- Placing: N or "+ Marker", then click. The marker goes on the curve nearest to the click, among the traces of that pane. A click without an armed tool never adds a marker.
- A press on a marker's glyph or tag selects it, and a drag moves it along its own trace. Being at the same X is not enough; of two close markers the nearest one is taken.
- Shift+N: a delta from the selected marker. Arrow keys move the selected one by one sample. Delete removes it.
- Search tools search the selected marker's trace and move that marker. With no marker selected they place a new one on the selected trace, else on the first visible trace of the target pane. A marker never takes another trace's values.
- Right-click on a marker, or on its row: Move to peak · Move to minimum · Next peak left · right · Add Δ from here · Edit position… · Remove.
- Some analyses read **role** markers (IP3 tones and products).

## Lines

- A vertical (V) or horizontal (H) reference line is **one object shown in one or more panes**, with one row in the panel.
- **A line goes only into the pane you click.** Nothing adds it to linked or new panes; more panes come from its "Show in" badges.
- H lines belong to exactly one pane.
- All copies show the pane count, light together on hover, and move together. A copy can be removed from one pane; deleting removes them all.
- Out of a pane's view, a V line leaves an edge tag; clicking it pans there.
- Where lines cross traces, hollow dots mark the crossings. "List crossings" opens a card; each pane counts its own.
- Right-click: Show in · Edit value · List crossings · Remove from pane · Delete.

## On the chart

The glyph shape shows the kind (not colour alone); the tag shows the name (M or DM) and X, and says when the value is interpolated. The selected marker has a ring, and selection is shared with the left panel.

## Not built

Marker tags that avoid each other. See the [roadmap](../../plan.md).

## Code

`src/domain/markers.ts`, `ref-lines.ts`, `line-view.ts`, `chart/marker-placement.ts`; `src/stores/marker-store.tsx`, `ref-line-store.tsx`; `src/components/lines/`, `chart/LinesLayer.tsx`, `sidebar/MarkerItem.tsx`, `sidebar/LiveLineRow.tsx`

## Tests

`marker-placement`, `marker-identity`, `line-view`, `line-membership`, `line-crossings` (unit) · `line-rows`, `line-membership`, `line-context-menu`, `line-crossings`, `line-cursor`, `export-marker-tags` (e2e)
