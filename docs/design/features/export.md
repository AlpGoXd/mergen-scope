# Export

## Rules

- **Redraw, never screenshot.** Output is rendered again at the target size, so it is sharp.
- Screen furniture is never exported: crosshair, selection, cursor card, header buttons.
- Export has its own theme (Print, Dark, As app), independent of the live theme and contrast.
- Paper output is sized in millimetres with text and lines in points, and uses trace symbols so it survives grayscale.

## Paths

- **Quick:** from the shortcuts or pane settings: copy or download the image, download SVG, copy as LaTeX, export data. They use the last options.
- **Dialog:** the Export button or shortcut.

| Option | Choices |
|---|---|
| What | This pane · all panes · picked panes |
| Format | PNG · SVG · PDF · LaTeX (TikZ) · CSV |
| Size | Screen · Slide · Report · IEEE 1 or 2 columns · Custom |
| Include | Title, legend, marker tags, marker table, reference lines, date |
| Names | Full or short; file name pattern `{file}_{pane}_{date}` |

- LaTeX: figure or picture only, inline data or zipped data files, thinned or all points, colour or grayscale.
- CSV: visible range or full data, visible or all traces, optionally markers.
- PDF modules load from the same site only when a PDF is saved.
- Options are remembered in the browser, not the workspace.

## Code

`src/components/chart/export/`, `src/domain/export*.ts`

## Tests

`export-image`, `export-latex`, `export-pdf`, `export-plot`, `export-text-fit` (unit) · `export-image`, `export-svg-latex`, `export-document`, `tikz-preview` (e2e)
