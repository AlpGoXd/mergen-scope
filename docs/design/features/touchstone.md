# Touchstone network files

`.s1p` to `.sNp` and `.ts`, Touchstone 1.x, 2.0 and 2.1.

## Rules

- **The matrix only adds.** Pick a family and a view, click a cell, and a trace goes into the target pane. The Traces list shows and removes.
- Adding an exact duplicate to the target pane highlights the existing trace instead.
- Parameters are converted from the complex data; a view is computed from them, never from another view.
- Anything that cannot be converted is disabled with the reason.

## Matrix

| Control | Choices |
|---|---|
| Family | S · Mixed · Y · Z · ABCD (2-port only) |
| Plot as | dB · Mag · Phase · Re · Im (no dB for Y, Z, ABCD) |
| More | VSWR · Return loss · Group delay (S only; the first two on Sii only) |
| Quick picks | all reflections, all transmissions, lower triangle (3 or more ports) |

- A grid of cells; large port counts get a list with the grid in a popover. Indices of 10 and above are written with a comma.
- On a Smith target, "Plot as" is ignored and only reflections can be added.

## Mixed mode

Differential and common parameters need port pairs. A file with `[Mixed-Mode Order]` shows its own pairing; otherwise the user sets pairs, starting from adjacent ports. Changing pairs removes traces that no longer exist.

## What opens by default

1 port: S11. 2 ports: S21 and S11. 3 or more: nothing, with the matrix open.

## Code

`src/domain/parsers/touchstone.ts`, `src/domain/touchstone/`, `touchstone-math.ts`, `matrix-add.ts`; `src/components/left-panel/FileRow.tsx`, `sidebar/MixedModePairsControl.tsx`, `sidebar/TouchstoneMatrixPicker.tsx`

## Tests

`parser-touchstone-spec`, `parser-touchstone-deep`, `touchstone-mixed-mode`, `matrix-add` (unit) · `matrix-add`, `touchstone-sparams` (e2e)
