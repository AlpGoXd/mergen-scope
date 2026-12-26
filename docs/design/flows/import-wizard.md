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

### What the auto-detect may and may not do

- It never guesses with confidence. When the file does not say what X or a unit is, the unit stays empty (or the guess is named as one), the score drops and the reason is shown under **Auto-detect**.
- Units are per column. One unit fills all Y columns only when every column names it; an unknown unit gives no unit, never V. Upper and lower case count (mHz is not MHz); a unit that hangs on case alone is at most medium.
- X stays in the first column unless another one is named as time, frequency or angle. A unit alone ("Rise time (ns)") is not enough, and a rate ("V/Hz") is never X. When the X column holds dates or text, no X is picked and the user chooses.
- A repeated X column is not a trace. Columns that belong to a second, different X are left out and named.
- Score limits: high is impossible when a row would be lost to a repeated X, or a unit is unknown or assumed. The score is low when more than a tenth of the rows cannot be read or would be lost, a second table starts further down, the header and the data differ in width, or both "," and "." appear as marks.
- Comments (`#`, `!`, `%`, `//`, `;`) between or after rows never change the score. The header is found past comments, rules and empty rows.
- Text may be UTF-8, UTF-16 or Windows-1252. Not-a-number codes (blank, NaN, infinity, 9.91E37) are gaps.

## Binary

Auto-detects a known container, or the user picks the parser; raw data takes sample type, layout and skip bytes, with a hex view. Very large captures show a point budget and offer reduction.

## Code

`src/components/wizard/`, `src/domain/import-wizard.ts`, `point-budget.ts`, `parsers/tabular*.ts`, `import-units.ts`, `text-decoding.ts`, `binary-*.ts`, `raw-binary.ts`

## Tests

`import-wizard`, `csv-real-world`, `binary-wizard`, `binary-reduce`, `point-budget`, `tabular-column-identity` (unit) · `import-wizard`, `binary-point-budget`, `wavebin-import` (e2e)
