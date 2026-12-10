# Type, size and spacing

## Type

- IBM Plex Sans (400, 600, 700) for the interface; JetBrains Mono (400 only) for readouts. Never bold Mono.
- Seven text roles and nothing else, as classes: `t-title`, `t-section`, `t-card-title`, `t-label`, `t-value`, `t-caption`, `t-readout`. Add `t-muted` for the muted form.
- Components never type a size, weight or line height. A rule that changes one property uses the `--font-*`, `--lh-*` and `--fw-*` variables.

## Size setting

Compact · Comfortable (default) · Large, applied as `html[data-size]`. Control, row, bar, footer, input, gap and padding sizes and the type scale all follow it, so layouts use the variables and never fixed pixel heights.

## Spacing and shape

- Spacing steps `--space-1` to `--space-5` (4 · 8 · 12 · 16 · 24).
- Radii: control, card, input and badge each have a token. Top-bar keys have their own shape (see [toolbar](../shell/toolbar.md)).
- Narrow places shed content in a fixed order and never wrap text inside a control.

## Window

Designed for 1024 × 640 and up. Below 1280 px the side panels overlay the panes.

## Code

`src/index.css` (size tokens), `src/text-roles.css`, `src/components/settings/app-size.ts`

## Tests

`app-size` (unit) · `app-size`, `text-roles` (e2e)
