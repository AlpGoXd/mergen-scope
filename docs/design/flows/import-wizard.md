# Import wizard

For files whose layout the app cannot be sure of. Two dialogs: **text tables** and **binary data**.

## Rules

- Settings on one side, a **live preview** on the other. What you see is what will be created.
- Exactly one X column; choosing a new one frees the old.
- Units are picked as units, not as multipliers; a manual multiplier is the advanced case.
- The confirm button names what it will do and is disabled with the reason when it cannot.
- Several files: one at a time, with "use these settings for the others" and Skip.
- **Import settings** on an open file reopens the wizard with its real previous settings and says what will happen to existing traces.

## Text tables

Delimiter, rows to skip, X and Y quantity and unit, column roles; S-parameter tables map columns to a matrix with format, angle unit and reference impedance.

## Binary

Auto-detects a known container, or the user picks the parser; raw data takes sample type, layout and skip bytes, with a hex view. Very large captures show a point budget and offer reduction.

## Code

`src/components/wizard/`, `src/domain/import-wizard.ts`, `point-budget.ts`, `parsers/tabular*.ts`, `binary-*.ts`, `raw-binary.ts`

## Tests

`import-wizard`, `binary-wizard`, `binary-reduce`, `point-budget`, `tabular-column-identity` (unit) · `import-wizard`, `binary-point-budget`, `wavebin-import` (e2e)
