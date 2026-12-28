# Polar pane

Magnitude against angle.

## Rules

- Two kinds of data: **network** (a complex parameter; angle is its phase) and **pattern** (any trace whose X is an angle, such as an antenna cut). One pane shows one kind at a time.
- Pattern gain in dBi or dBd is power gain (10·log10); other values are amplitude (20·log10).

## Behaviour

- **Radius:** Auto, Linear or dB. Auto picks dB only when every trace is an angle pattern already in dB. dB mode shows a 40 dB span by default; ring limits can be set by hand.
- **Angle:** zero at the right or top; counter-clockwise or clockwise.
- **Frequency range** applies to network traces, and follows a linked Hz chart.
- Scroll or a pinch zooms the radius; double-click fits. Markers can be placed and dragged.

## Code

`src/components/panes/PolarPane.tsx`, `src/domain/polar.ts`

## Tests

`polar`, `antenna-far-field` (unit) · `polar-pane`, `antenna-far-field` (e2e)
