# Panes and layout

## Rules

- The layout is a **grid** of columns and rows; neighbouring cells can be merged. Default limit 4 × 4; 6 × 6 and 8 × 8 are experimental settings. Never assume a pane count.
- One pane is the **target**: clicking selects it. New items and tools go there.
- A pane has one **type** and its header says which. Default pane names follow position.
- Changing the layout never deletes traces or lines. They move to the nearest pane that can show them; if none can, they stay in the list "not in a pane" and the app asks first.
- A trace never goes into a pane with a different X unit.
- One trace can be in several panes, once each, with the same colour and markers.

## Pane types

| Type | Chosen how | Accepts |
|---|---|---|
| [Chart](chart.md) | picker | scalar traces |
| [Table](table-and-results.md) | picker | scalar traces |
| [Smith](smith.md) | picker | reflections (S11, S22 …) |
| [Polar](polar.md) | picker | complex network traces or an angle on X |
| [Results](table-and-results.md) | a Measure card | that card's numbers |
| [Eye](eye.md) | an Eye diagram card | its one trace; type locked |
| Spectrogram | not built, shown greyed | |

Types are one registry; each declares what it accepts and gives the refusal reason.

## Behaviour

- **Empty pane:** a picker of types plus "Open file". Dropping a file or trace picks a fitting type.
- **Header:** name · type · trace count · scale (click to edit axis ranges) · X link · Samples · settings. It never wraps; items drop by priority as it narrows and settings always stays.
- **Pane settings** hold everything that belongs to one pane, and its export actions.
- **Drag a header** onto another pane to swap. Dragging a trace moves it; a refused target dims and says why before release; "+ New pane" appears while the grid has room.
- **Resize** by dragging a gap; minimum pane 160 × 120; double-click evens out.

### Edit layout

A session armed from the Pane group: select panes, then Merge, Split, Swap, or insert and delete rows and columns. Done is one Undo step; Cancel restores everything.

### Focus

Shows the target pane alone; the layout is untouched.

### Link X

Opt-in; panes start unlinked. Only panes with the same known X unit can link, and a pane is in at most one group. Linked panes share X zoom and pan. Groups have a letter and a colour. Eye and Results panes cannot link. Choosing is a session in the footer: nothing links until applied.

## Code

`src/domain/pane-grid.ts`, `pane-placement.ts`, `pane-membership.ts`, `pane-type-registry.ts`, `x-link.ts`; `src/components/chart/` (`PaneLayoutGrid`, `PaneHeader`, `LayoutModeOverlay`, `LayoutSelectionBar`, `XLinkOverlay`); `src/stores/pane-store.tsx`

## Tests

`pane-grid`, `pane-grid-spec`, `pane-placement`, `pane-membership` (unit) · `pane-layouts`, `layout-editor`, `pane-close`, `x-link`, `pane-type-picker`, `pane-chrome` (e2e)
