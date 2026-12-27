# Opening files

Open button, drop on a pane, drop elsewhere and the empty app all follow **one path**: read and parse first, then plan, then apply as one step.

## Rules

- Content decides the format where it can; the extension is a hint.
- The app's own formats come first, including Spectre. Files the app recognises, `.json` files and the workspace route never go to a plugin.
- For files that would otherwise fail or open the import wizard, enabled plugin parsers matching the file's suffix (case-insensitive, whole suffix such as `.a.xyz`) are asked in install order before the import wizard; over 100 MiB the app asks first (**Open anyway**) (`detect` 2 s on the first 64 KiB, `parse` 60 s). A failing parser stops asking other parsers, names the plugin and its reason, and still offers **Import wizard…**.
- While a plugin parses, the app stays usable with a status toast showing the plugin, file, optional progress and **Cancel** (skipping only that file). Turning off, removing or replacing the plugin stops the parse and says so. If another workspace is opened during the wait, the late result is dropped with a message.
- Dropping loose Spectre files and results folders together opens one **Open simulation results** session; nothing dropped disappears without a message.
- Files are untrusted input: bounds are checked, and a file that fails stays listed with its reason.
- Large files ask before opening: over 50 MB (may be slow) and over 500 MB (may crash the tab). Both can be opened. The same holds for simulation results over 500 MB, a results folder over 5,000 files and more than 64 selected signals: each asks **Open anyway** and states the risk. What the browser itself cannot hold (for example a text result past about 512 MB) fails with a message.
- A cut-off file (LeCroy, Tektronix ISF and WFM, Siglent, OWON, Keysight/Rigol `.bin`, NumPy, WAV, Touchstone, Spectre and Nutmeg results) opens with every whole sample or point it holds. Its `Import warning` says how many of the declared ones are there. Nothing is padded, and the time or frequency axis stays where the header puts it. A file with nothing usable is refused.
- Warn, never block: a file read under an assumption opens, and the assumption stays in the file's info (`Import warning`), the warning mark on its card and the "Opened" toast, whichever way the file was opened (dialog, drop, either wizard, Spectre or a plugin). LeCroy sequence captures open one trace per segment, timed from its own trigger (64 at a time; the sample window reaches the rest); Tektronix envelope records open as min and max traces; WAV samples in wider slots are read from the end the data shows; a Touchstone port count that disagrees with the file name follows the file. R&S exports take their axis units from the file (zero span is a time axis); a short `Values` block or a second level column is named in the "Opened" toast and the file's info.
- Drop feedback is local to what would receive the drop.
- The file picker accepts enabled parser plugin extensions in addition to the built-in formats.

## Decisions asked of the user

| Case | Choices |
|---|---|
| A workspace over open work | Replace (says what is lost) or Cancel |
| A file name already open | Replace (traces keep colour, panes and markers where they still exist) or add as a new file |
| Layout not recognised | the [import wizard](import-wizard.md) |
| Simulation results (Spectre PSF / Nutmeg) or a results folder | the **Open simulation results** dialog (pick an analysis, search and select up to 64 signals, and choose how complex signals are shown) |

## Which traces appear

A single trace file: its trace. A table: the Y columns (up to 8 when recognised without the wizard). Touchstone: see [Touchstone](../features/touchstone.md#what-opens-by-default).

## Where they go

While a file is dragged over the window, every pane and the left panel say what a drop there does; the one under the pointer is outlined. Dropped on a pane: that pane, which becomes the selected one, or the drop is refused with the reason. Dropped on the **left panel**: only opened, nothing is plotted; the message offers **Plot**, which places the traces as opening would. Otherwise: the target pane if it fits, else the first that fits, else a new pane, else "not in a pane" with the reason.

## Formats

R&S `.dat`, CSV / TSV / text, Touchstone, oscilloscope binaries (Keysight, Rigol, LeCroy, Siglent, Tektronix, OWON), WAV, NumPy, raw samples and I/Q, Cadence Spectre results (PSF binary, PSF ASCII, Nutmeg `.raw` — time and frequency sweeps; PSFXL and LTspice `.raw` are refused with a clear reason), enabled plugin file parsers (networks and frequency/time traces), and saved workspaces. Decoders are our own, written from public specifications.

## Code

`src/hooks/use-file-import.ts`, `src/hooks/drop-transfer.ts`, `src/stores/spectre-import-store.tsx`, `src/stores/plugin-parse-store.tsx`, `src/components/shared/PluginParseToast.tsx`, `src/components/spectre/SpectreImportDialog.tsx`, `src/domain/open-files-plan.ts`, `open-file-read.ts`, `prepare-open-input.ts`, `plugin-parser.ts`, `file-size-policy.ts`, `parsers/`, `parsers/spectre/`

## Tests

`open-files-plan`, `open-file-read`, `prepare-open-input`, `file-size-policy`, `parser-hostile-input`, `parser-measurement-safety`, `parsers`, `spectre-parsers`, `spectre-dialog`, `spectre-import-store`, `plugin-parsers`, `plugin-parsers-worker` (unit) · `workflows`, `large-files`, `spectre-import`, `plugin-parsers` (e2e)
