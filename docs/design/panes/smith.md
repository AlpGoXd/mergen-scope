# Smith pane

An own SVG renderer, no chart library.

## Rules

- **Reflections only** (Sii, single-ended or mixed-mode), converted with the port's reference impedance. Other traces are refused with the reason.
- The point is Γ: switching the grid never moves traces or markers.
- Markers store a frequency, like chart markers.
- |Γ| > 1 is shown, not clipped away.

## Behaviour

- **Grid:** Z, Y or both; labels normalised, ohms or off. More circles appear as you zoom.
- **Direction:** chevrons, labelled ends, or off.
- **Frequency range:** a bar under the plot limits what is drawn; data outside is hidden or faint. Linked to a Hz chart, it follows that chart's visible band, and shows the full range if the band misses every sample.
- **Readout strip:** the selected marker as Z, Y, |Γ|∠, VSWR, return loss (chosen in settings); steps through the pane's markers.
- **Zoom and pan** belong to this pane only. Scroll or a pinch zooms around the cursor; double-click fits.
- Markers can be dragged along their own trace.

## Not built

Marker right-click menu, saved zoom, thinning of very large traces. See the [roadmap](../../plan.md).

## Code

`src/components/smith/`, `src/domain/smith/`, `src/domain/smith-pane-model.ts`

## Tests

`smith-grid`, `smith-labels`, `smith-readout`, `smith-range`, `smith-pane-model` (unit) · `smith-pane`, `smith-range` (e2e)
