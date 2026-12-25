# Workspaces, history and demos

## Workspace files

- A saved workspace holds the work: files and their data, traces, panes and layout, markers, lines, analysis cards and zooms. Never browser preferences.
- Format **v5** is the only one written. Every older version still loads through migrations.
- Changing the saved shape needs a migration and a test.
- A loaded file is untrusted: it is validated before use.
- A save that cannot be written downloads nothing and says **Workspace NOT saved** with the reason, in a message that does not time out. A workspace too large for one file is not split: it could not be opened again.

## Undo

- One user action is one step; a drag is one step.
- History is bounded (50 steps or 128 MB); the oldest drop silently. The last step done, undone or redone is kept even if it alone is over 128 MB (removing a very large file stays undoable); the next edit drops it.
- Anything destructive is either undoable or asks first.
- Live device sweeps update in place without adding undo steps, and undo never brings back an older sweep.

## Kept in the browser

Theme and appearance, pane-grid limit, export options, recent analyses, collapsed panel sections, saved eye masks.

## Demos

Demos are ordinary workspaces built from sample files, so they exercise the real open path. `?demo=<id>` opens one; `?embed=1` is the landing page's frame (no side panels, toasts or Help).

## Code

`src/hooks/use-workspace-v5.ts`, `src/types/workspace-v5.ts`, `src/domain/workspace-migrate-v5.ts`, `workspace-migrate-v4.ts`, `transaction-history.ts`; `src/stores/workspace/`; `src/demo/`

## Tests

`workspace-v5`, `aggregate-workspace`, `demo-data`, `demo-recipes` (unit) · `demos`, `demo-workspace`, `embed-mode`, `history-warning` (e2e) · `demo-local` (static)
