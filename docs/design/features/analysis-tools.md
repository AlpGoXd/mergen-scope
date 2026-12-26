# Analysis tools

Card behaviour is in the [analysis panel](../shell/analysis-panel.md).

## Contract

Each tool is one module plus one registry line: **kind** (measure or math) · **meta** (title, description, search aliases) · **appliesTo** (yes, or the reason) · **params** (a schema the form is built from) · **compute** (pure, may run in a worker) · **outputs** (numbers, table, overlay, traces).

A new tool also needs a task group, or a test fails.

## Tools

| Group | Tools |
|---|---|
| Signal integrity | [Eye diagram](eye-diagram.md) · [Equalizer](equalizer.md) · Threshold crossings · Waveform |
| Spectrum & RF | FFT · Harmonics · Noise PSD · Channel power · Occupied bandwidth · IP3 |
| Network & antenna | Reciprocity / isolation · Two-port stability · Antenna far field |
| Measure | Peak table · Range statistics · Bandwidth · Ripple |
| Math | Trace math · Offset / scale · Resample · Smoothing |

Line crossings is added from a line, not from the menu. VSWR, return loss and group delay are [matrix views](touchstone.md), not tools.

## Rules for results

- A value that cannot be measured is shown as "—" with the reason, never estimated silently.
- Tools that integrate power need density units; others say what they need.
- A difference of two levels is dB, not the level unit: ripple of a dBm trace and the ΔY of two horizontal lines read in dB.
- Bandwidth's drop in dB is subtracted on a dB trace and applied as a factor on a V, A, Ω or W trace. Any other unit, or none, is refused.
- IP3 takes tone levels in dBm, dBW, dBV, dBµV, dBmV or dBFS and labels its results in that unit.
- Harmonics: if one of H2–H10 shares bins with the fundamental or DC (short record, or aliasing), there is no THD, SINAD, ENOB, THD+N or SFDR.
- Waveform: noise removes what it decides, in this order: overshoot; then rise and fall time; then, on a signal without clear levels, frequency and duty cycle.
- Channel power integrates exactly the band asked for (edges between samples are interpolated) and refuses a band wider than the trace.
- A peak is a sample or flat run with lower values on both sides, listed once.
- Noise PSD takes a spectrum in dBm and gives dBm/Hz. Its RBW is the one typed on the card, else the one in the file header (R&S `.dat`); it is never guessed from the point spacing.
- Min/max envelope data (decimated captures) is refused by tools that would give wrong answers on it.

### Trace math

- Same X points: computed point by point.
- Different points: show the mismatch and make the user choose the points (A's, B's, both) and the fill method. No default.
- Compute only where both exist. Hz against s, or no overlap, is refused.
- Units combine by one table (`trace-math-units.ts`: for example dBm − dBm = dB); other pairs are allowed with a warning and no unit.
- Every unit written dB… is logarithmic. level ± dB keeps the level; a level or density minus the same one is dB; dB + dB is dB; dBm + dBi is dBm. Two levels or densities are never added, dBc and dBFS are never turned into an absolute level, and nothing in dB is multiplied or divided.

## Outputs

A math output is a created trace nested under its first source. It goes to a pane with matching units, else a new pane, else it is "not in a pane" with the reason. Renaming it keeps the name across setting changes. If it cannot be recomputed from its inputs, it is emptied and shows the reason until it can; if an input was removed, it keeps its last samples.

## Code

`src/domain/analysis/` (`tools/`, `tool-registry.ts`, `instances.ts`, `trace-math-align.ts`, `output-placement.ts` in `domain/`), `src/stores/analysis-store.tsx`, `analysis-cache-store.tsx`

## Tests

`analysis-registry`, `analysis-tools`, `analysis-instances`, `analysis-math-lifecycle`, `trace-math-align`, `output-placement` (unit) · `analysis-*`, `ip3`, `fft-placement` (e2e)
