# Workspaces, history and demos

## Workspace files

- A saved workspace holds the work: files and their data, traces, panes and layout, markers, lines, analysis cards and zooms. Never browser preferences.
- Format **v5** is the only one written. Every older version still loads through migrations.
- Changing the saved shape needs a migration and a test.
- A loaded file is untrusted: it is validated before use.
- A save that cannot be written downloads nothing and says **Workspace NOT saved** with the reason, in a message that does not time out. A workspace too large for one file is not split: it could not be opened again.

## Leaving the page, and failures

- The browser asks before the page is closed or reloaded only when files or created traces are open and differ from the last save, or were never saved. A workspace just opened counts as saved.
- It never asks for an empty app, a demo (until the user adds a file of their own) or `?embed=1`. Selection and hover are not work.
- A part that cannot be drawn (a pane, a side panel, the toolbar, the footer, a dialog) shows what failed with **Retry**; a dialog also offers **Close**. The rest keeps working.
- If the whole app fails, the crash screen offers **Save workspace** and **Reload**. The save does not depend on the part that failed.

## Undo

- One user action is one step; a drag is one step.
- History is bounded (50 steps or 128 MB); the oldest drop silently. The last step done, undone or redone is kept even if it alone is over 128 MB (removing a very large file stays undoable); the next edit drops it.
- Anything destructive is either undoable or asks first.
- Live device sweeps update in place without adding undo steps, and undo never brings back an older sweep.

## Kept in the browser

Theme and appearance, pane-grid limit, export options, recent analyses, collapsed panel sections, saved eye masks.

## Demos

Demos are ordinary workspaces built from sample files, so they exercise the real open path. `?demo=<id>` opens one; `?embed=1` is the landing page's frame (no side panels, toasts or Help). The landing page also hides the toolbar and footer in that frame, because visitors mistook the framed example for the app itself. The framed plots are read-only: the pointer reads values, but clicks, drags and dropped files change nothing.

## Code

`src/hooks/use-workspace-v5.ts`, `src/types/workspace-v5.ts`, `src/domain/workspace-migrate-v5.ts`, `workspace-migrate-v4.ts`, `transaction-history.ts`; `src/stores/workspace/`; `src/stores/work-guard-store.tsx`, `src/components/shared/ErrorBoundary.tsx`, `CrashScreen.tsx`; `src/demo/`

## Tests

`workspace-v5`, `aggregate-workspace`, `demo-data`, `demo-recipes`, `work-guard` (unit) · `demos`, `demo-workspace`, `embed-mode`, `history-warning` (e2e) · `demo-local` (static)
