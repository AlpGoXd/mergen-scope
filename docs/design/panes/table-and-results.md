# Table and Results panes

## Table

- **Rows are real samples.** The rows are the union of the traces' own X values; a trace with no sample there has an empty cell. A table never interpolates.
- Columns: X, then each trace with its unit. Markers show on their rows, or between rows.
- Range: All, or Visible when the table is X-linked to a chart with the same unit.
- Select cells, rows, columns or all; Ctrl+C copies tab-separated text with ordinary minus signs.

## Results

- Shows one **Measure** card's numbers, live. Math cards and Eye diagram cannot be shown.
- Put a card there by dragging it onto a pane or from the card menu, including "New pane at the bottom" while the grid has room. A refused pane says why.
- Values and "Copy results" match the card exactly. While inputs are missing it shows named placeholders, not zeros.
- No traces, no X axis, no X link.

## Code

`src/components/panes/` (`TablePane`, `ResultsPane`), `src/domain/table-*.ts`, `src/domain/results-pane-targets.ts`, `src/domain/analysis/results-pane-view.ts`

## Tests

`table-rows`, `table-view`, `table-selection`, `table-markers`, `results-pane-store`, `results-pane-view`, `results-pane-targets` (unit) · `table-pane`, `results-pane` (e2e)
