# Colour

Tokens, trace colours and symbols. Exact OKLCH numbers are in [colour-values.md](../colour-values.md), which unit tests read; do not copy numbers here.

## Theme axes

| Axis | Choices |
|---|---|
| Theme | Light · Dark · System |
| Neutral tint | Storm (default) · Sand · Mist · Ocean · Moss · Amethyst · Sakura · Ember |
| Contrast | Normal · High |
| Palette | Standard · Universal · Protan · Deutan · Tritan |

The tint supplies surface, plot, grid, border, text, accent and selection tokens. It does not change trace or status colours. Mist has no chroma on surfaces. The stored tint ids (`slate`, `stone`, …) differ from the display names and must stay stable.

High contrast has its own values: plot equals background, selection fills with the accent, thicker lines and focus rings, underlined links, full-strength grid.

## Rules

- Components use tokens only: surfaces (`--bg --panel --raised --plot`), lines (`--border --border-strong --grid`), text (`--text --text-muted`), selection (`--on-fill --on-line --on-ink`), `--accent`, `--solid`.
- There are no per-group UI hues. A control is never coloured by the area it belongs to.
- Status hues (danger, warning, success, info) are for messages and warnings only: border and icon, never a filled bar.
- Image export defines its own palette and does not follow the live theme or contrast.

## Trace colours

- A **source** trace (read from a file) takes the first free slot in a fixed order of 8 hues, keeps it for life, and a freed slot is reused first.
- A **created** trace (ƒ) uses 8 other hues between the source hues, starting next to its parent.
- With a colour-blind palette, a created trace takes the created tone of its parent's colour and always has a hollow symbol.
- Traces are **never dashed** on screen. Source lines are thinner than created lines.
- A colour set by hand on a trace overrides the slot.

## Symbols

- Setting: Off · Repeat (default; only when a colour is used a second time) · Always. Graph export defaults to Always.
- Order: ○ □ △ ◇ ▽ + × ☆, hollow, spaced along the line, and shown in the row swatch and in exports too.
- With sample dots on, a symbol snaps to a real sample and is stroke-only so the dot stays visible.

## Code

- `src/appearance-colours.css` (tints, contrast), `src/index.css` (base and status tokens)
- `src/domain/trace-palette.ts` (allocation), `trace-colors.ts` (colour-blind and high contrast), `trace-symbols.ts`, `dots-and-symbols.ts`, `x-link-colours.ts`

## Tests

`app-neutral-contrast`, `trace-hues`, `dots-and-symbols` (unit) · `trace-colours`, `dots-symbols`, `app-settings` (e2e)
