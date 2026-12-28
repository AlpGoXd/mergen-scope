# Analysis panel

The right panel holds only Analysis, closed by default. Tools themselves are in [analysis tools](../features/analysis-tools.md).

## Rules

- A card is a neutral box with a header (kind · title · source · ⋯ · remove): settings above, results below.
- A tool that cannot run on the target trace is shown with the reason, not hidden.
- **Measure** cards draw outlines on the chart while open; they do not place markers by themselves.
- **Math** cards create nothing when added. "Create trace" makes the output, which then follows its inputs and settings. "Freeze as a copy" makes an independent trace.

## Add analysis

- Search (titles, descriptions, aliases and named outputs), the last three used, then task groups: Signal integrity · Spectrum & RF · Network & antenna · Measure · Math.
- Enabled plugin analyses appear in the same menu, with the plugin name as a searchable caption. Their declared trace kinds determine whether they are available.
- The specialist group with the most usable tools for the selected trace comes first; unusable tools fold under "Not for this trace".
- Arrows and Enter work from the search box.

## Cards

- Collapse to a one-line summary; drag to reorder.
- Right-click anywhere on a card opens its ⋯ menu at the pointer; on the header or the empty space it opens the Add analysis list there. Typing fields, links and selected text keep the browser's menu.
- Plugin cards share this list and its undo actions. They show plugin checks and results in the app's controls. **Add traces** captures the curves as independent data. See [plugin analyses](../plugin-system.md#73-analyses).
- A card can be dragged onto a pane to show its results there ([results pane](../panes/table-and-results.md)); an Eye diagram card drops as its [Eye pane](../panes/eye.md).
- Adding a card, or choosing a threshold list from a line, opens the panel and focuses the card.

## Code

`src/components/analysis/` (`AnalysisPanelStack`, `AnalysisInstanceCard`, `kit/`), `src/stores/analysis-store.tsx`, `src/domain/analysis/tool-groups.ts`

## Tests

`add-analysis-menu`, `analysis-card-results` (unit) · `analysis-panel`, `analysis-math`, `analysis-overlay` (e2e)
