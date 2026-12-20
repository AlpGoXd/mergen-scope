# Opening files

Open button, drop on a pane, drop elsewhere and the empty app all follow **one path**: read and parse first, then plan, then apply as one step.

## Rules

- Content decides the format where it can; the extension is a hint.
- Files are untrusted input: bounds are checked, and a file that fails stays listed with its reason.
- Large files warn at 50 MB and are refused at 500 MB.
- Drop feedback is local to what would receive the drop.

## Decisions asked of the user

| Case | Choices |
|---|---|
| A workspace over open work | Replace (says what is lost) or Cancel |
| A file name already open | Replace (traces keep colour, panes and markers where they still exist) or add as a new file |
| Layout not recognised | the [import wizard](import-wizard.md) |

## Which traces appear

A single trace file: its trace. A table: the Y columns (up to 8 when recognised without the wizard). Touchstone: see [Touchstone](../features/touchstone.md#what-opens-by-default).

## Where they go

Dropped on a pane: that pane, or the drop is refused with the reason. Otherwise: the target pane if it fits, else the first that fits, else a new pane, else "not in a pane" with the reason.

## Formats

R&S `.dat`, CSV / TSV / text, Touchstone, oscilloscope binaries (Keysight, Rigol, LeCroy, Siglent, Tektronix, OWON), WAV, NumPy, raw samples and I/Q, and saved workspaces. Decoders are our own, written from public specifications.

## Code

`src/hooks/use-file-import.ts`, `src/domain/open-files-plan.ts`, `open-file-read.ts`, `prepare-open-input.ts`, `file-size-policy.ts`, `parsers/`

## Tests

`open-files-plan`, `open-file-read`, `prepare-open-input`, `file-size-policy`, `parser-hostile-input`, `parsers` (unit) · `workflows`, `large-files` (e2e)
