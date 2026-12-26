# Eye diagram

An analysis card that folds a time-domain trace into one bit period and measures it. The picture is the [Eye pane](../panes/eye.md).

## Settings

| Setting | Notes |
|---|---|
| Levels | Auto · NRZ · PAM3/4/6/8 · Custom voltages. Auto checks for direct jumps between the outer levels before calling a signal PAM. N levels give N − 1 eyes |
| Bit timing | Auto, or Manual offset and bit length. Manual can be set by dragging two bit lines in the source pane; dragging in Auto switches to Manual |
| Clock | Steady, or follows drift like a receiver (PLL): Standard (rate ÷ 1667), sourced USB presets, or custom |
| Range | Whole trace, or the source pane's view |
| UI shown, Mask, Shading | |

An eye needs at least 100 UI and is called rough below 10 000.

## Definitions

- **Eye height:** inner opening midway between crossings, from the upper rail's 0.1st and the lower rail's 99.9th percentile (inner extrema below 1000 samples). A 3σ height is reported too.
- **Eye width:** horizontal opening at the crossing level.
- **Q:** (μ1 − μ0) / (σ1 + σ0).
- **Rise, fall and settling time:** each edge is followed past the symbol centre to the threshold (settling: into a band of 5 % of the swing or 3σ, whichever is larger). If more than 2 % of the edges turn back first, the value is "—" with the reason, not a mean of the faster ones.
- **Overshoot and undershoot:** the peak past the new level of the average of all rising (falling) edges, aligned on their 50 % crossings, in percent of the swing. Averaging keeps noise from counting. Fewer than 20 edges give "—".
- **Equalization check:** level right after a transition against level inside a run, in dB: below −0.4 Under, above +0.4 Over, else Balanced.
- **Statistics (always tagged estimated):** random and deterministic jitter from a dual-Dirac fit of the crossing tails; width and total jitter at the target BER from the fitted bathtub. A closed bathtub reads "≥ 1 UI" and width "closed".
- **Worst values (PAM):** a closed eye reads "closed"; if any eye could not be measured the worst value is "—".
- **Masks:** hits and margin (how far the mask can grow before the first hit). The straight line between two samples counts too, as drawn; a line that crosses the mask between clean samples counts as one hit.

## Masks

- **A preset ships only if its geometry comes from a public, citable source.** The source and any approximation are recorded with the preset.
- Users can build a mask (hexagon, rectangle, octagon, bars), import a CSV polygon, and save it.
- A preset that does not cover the measured bit rate says so and draws nothing.

## Created traces

Bathtub · Pulse response · TIE · Jitter histogram · Jitter spectrum · Level histogram.

One live output of each kind per card: asking again selects it. "Freeze as a copy" keeps a snapshot; removing the card keeps the outputs frozen. Each brings its own units and goes only to a pane that matches.

## Performance

Captures of 200 000 samples or more are built in an inline worker, with a main-thread fallback. Shading and density only repaint; timing, clock, levels and range refold.

## Code

`src/domain/analysis/eye/` (mask sources are in `mask-templates.ts` and `masks.ts`), `tools/eye-diagram.ts`, `src/components/analysis/Eye*.tsx`, `src/stores/eye.worker.ts`

## Tests

`eye-engine`, `eye-masks`, `eye-statistics`, `eye-outputs`, `eye-bit-lines`, `eye-worker` (unit) · `eye-diagram`, `eye-mask-wizard`, `eye-outputs` (e2e)
