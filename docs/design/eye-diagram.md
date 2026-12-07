# Eye diagram: design guide (24 Nov 2026)

Status: **The Eye diagram and its six trace outputs are built.** See section 9 for remaining work. This guide is the written source for the eye diagram. It replaces the Eye section of the "P8 — Planned panes" board in [design-review.html](design-review.html) wherever the two differ, and it follows every rule in [design-decisions-2026-11-10.md](design-decisions-2026-11-10.md) unless it says otherwise.

The mockups live in a Claude Design canvas, "Mergen Scope — Eye diagram (P8 update)", with six boards: Main (the app with the card and the Eye pane), States, Shadings, Gallery (twelve kinds of signal), Measurements, and the Create trace flow. The canvas uses simulated 10 Gb/s NRZ data; its typed numbers are examples, not measurements.

## 1. What it is

An eye diagram cuts a time-domain capture into pieces one bit (one **unit interval**, UI) long and draws them on top of each other. A good link looks like an open eye; noise, jitter and inter-symbol interference (ISI) close it. Mergen Scope builds it from a trace the user already has open (a CSV capture or a binary scope file), measures it, and shows it as an intensity-shaded picture.

## 2. Where it lives

- **An Analysis tool, with a pane it owns.** "+ Add analysis › Eye diagram" on a time-domain trace adds the **Eye diagram card** and opens an **Eye pane** for it. The card holds the settings and results; the pane is the picture.
- **The Eye pane is never chosen by the user.** It is not a tile in the empty-pane picker and not in the "Show Pane N as" popover (as today: `source: 'analysis'` in the pane-type registry). Chart, Table, Smith and Polar are picked; Eye is only opened by its card.
- **One card, one pane, one trace.** An Eye pane shows exactly one trace's eye. Traces cannot be dropped on it (the drop shows the reason before release). To compare CH1 and CH2, add two cards: two Eye panes.
- **Why a pane at all:** the card is 320 px wide. The shading, axes, zoom, cursor readout and image export need pane room and the pane machinery that already exists.
- **Locked type.** The pane header's type button reads `Eye · CH1` with a small lock. Clicking it opens a popover instead of the type tiles: "Pane 2 is an Eye pane. It shows the eye from Eye diagram on CH1, so it can't become another type. Traces can't be dropped on it." with **Go to the card** and **Close eye**.
- **Pane limit.** Eye panes count toward `MAX_PANES` (4, or 8 with the experimental setting). When all panes are in use, the card says so (info message) and offers "Show in [Pane N · Chart · 1 trace → P3 ▾] [Show eye]": the chosen pane's traces move to the nearest compatible pane, as one Undo step.
- **Closing the Eye pane** keeps the card and its results; its output row reads "→ Not shown · [Show in a pane ▾]". **× on the card** removes the card and its pane together, with Undo.
- **The source trace's row** in the Traces list shows the Eye pane as a tinted, non-removable badge (eye glyph + `P2`, Analysis tint). Tooltip: "Pane 2 is the Eye pane of the Eye diagram card on CH1. Close it from the card."
- **Name.** The tool stays "Eye diagram" in "+ Add analysis" (the term people search for). Its search also matches "eye analysis", "jitter", "mask", "bathtub" and the names of its created traces (section 7).

## 3. The card

A normal Analysis card (AC-3): neutral, 26–30 px header band in the faint Analysis tint, kind icon (Measure), title "Eye diagram", the source trace's swatch and short name, ⋯ and ×. **No show/hide eye button**: the pane is the picture; Close eye is in ⋯ and in pane settings.

### 3.1 Settings (above the hairline)

| Setting | Control | Default | Notes |
|---|---|---|---|
| Trace | trace picker | the selected trace | Time-domain traces only; others greyed with the reason. |
| Levels | menu | Auto | Auto · NRZ (2) · PAM3 · PAM4 · PAM6 · PAM8 · Custom… (2–8 levels with the user's own voltages). Auto looks for the clearest levels across several phases of the fitted clock, independent of the display offset. It checks for direct jumps between the outer levels before reporting PAM, and notes when it finds NRZ with ISI sub-levels. Each row names where it is used (PAM3: USB4 v2, GDDR7, 100BASE‑T1, MLT‑3 looks alike; PAM4: PCIe 6, 200G–800G Ethernet, GDDR6X; PAM6/8: rare). With N levels the card measures N − 1 eyes. |
| Bit timing | Auto · Manual | Auto | See 3.2. |
| Offset | number, ps | found | Start of bit 1, measured from the start of the capture. Disabled (45 %) in Auto, showing the found value. |
| Bit length | number, ps | found | Shown with the bit rate it implies ("= 10.000 Gb/s"). Disabled in Auto. |
| Clock | Steady · Like a receiver (PLL) | Like a receiver | Steady uses a fixed clock for the whole capture. Like a receiver follows slow drift. The Receiver picker offers Standard (bit rate ÷ 1667), USB 3.2 Gen 1, USB 3.2 Gen 2 and Custom…. Presets show the drift rate they follow. Custom offers Tracking (Simple or Standard, meaning first or second order) and Follows drift up to (the −3 dB loop bandwidth in MHz). Standard tracking also shows Damping (ζ, 0.3–2, default 0.707) and calculated peaking. Clock recovery affects jitter, eye width and TIE. |
| UI shown | number field | 2 | 1 – 8. More UI shows pattern effects. |
| Range | Whole trace · Pane N view | Whole trace | "Pane N view" uses only the samples visible in the source pane. |
| Mask | searchable menu + TX / RX | None | See 3.3. |
| Shading | menu with a ramp swatch | Trace hue | The same setting as the Eye pane's Display › Shading (section 5). |

PLL presets based on a specification require sourced settings. USB 3.2 Gen 1 and Gen 2 both use 2nd order and ζ = 0.707, with a 10 MHz corner for Gen 1 and a 15 MHz corner for Gen 2. The USB options cite the USB 3.2 Specification Rev. 1.1 (June 2022), §6.5.2, Equations 1–3 and Figures 6-14/6-15. The Standard preset retains the existing second-order loop, and older explicit bandwidths open as Custom with their original damping. [USB 3.2 specification](https://www.usb.org/document-library/usb-32-revision-11-june-2022)

### 3.2 Bit timing and the bit lines

- In **Manual**, the user types Offset and Bit length, or drags two vertical lines in the **source pane**: the left line is the start of bit 1 (offset), the right line is its end (offset + bit length). Every later bit repeats it.
- The lines are solid, 1.5 px, in the **Analysis ink** (not the trace colour, not dashed: dashes mean reference lines), with a light Analysis-tint band between them, an 8 × 14 px grip at the top of each line (`ew-resize` cursor), a tag above the band ("Bit 1 · 100 ps") and each line's time as a tag on the X axis ("70 ps", "170 ps").
- Later bit boundaries show as faint ticks (Analysis ink, 50 %) along the top and bottom edges of the plot, so the user can check the timing still lines up far into the capture.
- In **Auto**, the same lines show the found timing, thinner (1 px, 70 %). Dragging one switches the card to Manual. The note under the fields says "Found from 642 edges. Drag a line in Pane 1 to switch to Manual."
- The lines are drawn only while the card exists and only in panes that show the source trace. They are outlines of the tool, never markers (Measure rule).

### 3.3 Mask presets

- The searchable menu lists **None** · Telecom (STM-1 / OC-3, STM-4 / OC-12, STM-16 / OC-48) · Ethernet (10GBASE-SR / LR / ER) · HDMI (HDMI 1.4 TMDS at TP1, HDMI 2.0 TMDS and HDMI 2.1 FRL after equalizer at TP2_EQ) · PCI Express (PCIe 1.x) · USB (USB 2.0 HS Templates 1–6, USB 3.2 Gen 1 and Gen 2 at TP4 after EQ) · **Custom…** (type polygon corners) · **Import mask…** (CSV of polygons).
- Each preset shows its rate. The mask follows the eye's bit period, and **TX / RX** selects the test point when both are available.
- Presets record the source of their limits and any geometry approximations. HDMI 1.4 TMDS uses the source mask in ST AN5121 Rev 3, Figure 4. PCIe 1.x uses Base Specification 1.1 limits reported by Tektronix, NXP/Freescale and Samtec, with the diamond shape based on Samtec's Figure 4.
- The TP2_EQ presets check traces already equalized after the reference cable, such as simulation results, equalized scope acquisitions, or receiver equalizer output. The Eye card uses the measured bit rate to select the diamond dimensions and reports the limits in the Mask group. An unsupported rate displays the reason and leaves the overlay empty. [ST AN5121 Rev 3, Figures 5–6](https://www.st.com/resource/en/application_note/an5121-hdmi-esd-protection-filtering-and-signal-conditioning-products-stmicroelectronics.pdf#page=5)
- The USB 2.0 HS templates use differential volts about the eye middle. Templates 1, 2 and 5 use ±525 mV bars for all UIs. The 475 mV limit for UIs that do not follow a transition is not checked. Templates 3, 4 and 6 show the eyes a receiver must accept. [Universal Serial Bus Specification Revision 2.0, §7.1.2.2, Figures 7-13 to 7-18](https://www.usb.org/document-library/usb-20-specification)
- The USB 3.2 TP4 presets check transmitter traces already equalized by the reference CTLE and, for Gen 2, the 1-tap DFE. The Mask group reports the minimum height and width. Eye width is 1 − TJ (Table 6-20). [Universal Serial Bus 3.2 Specification Revision 1.1 (June 2022), §6.6.1 Figure 6-17 and §6.7.3 Table 6-20](https://www.usb.org/document-library/usb-32-revision-11-june-2022)

### 3.4 Results (below the hairline)

Results are grouped. Each group header is a 26 px button (▾ open, › closed) with a one-line summary on the right, so a closed group still shows its key number. Open state is remembered per card. ⋯ › "Expand all groups". Values use the Value role (Plex Sans 600, tabular digits); secondary parts are muted. Definitions are in section 6.

- **Amplitude** (summary "H 0.64 V · Q 16.4")
- **Timing** ("W 0.79 UI")
- **ISI and equalization** ("Under · −0.9 dB")
- **Mask** ("PCIe 1.x · 0 hits · 22 %", or "no mask")
- **Statistics**, tagged *estimated* ("TJ 51 ps"), with a Target BER menu (1e-9 · 1e-12 · 1e-15)
- **Eyes** and **PAM4** (or PAM-N) groups replace parts of Amplitude and Timing when Levels is not NRZ: one row per eye (height, width, Q) plus level spacing.

Below the results: the **Create trace** section (section 7) and the output row "→ Shown in [P2] Eye pane · 2 UI" with **Copy results**.

### 3.5 Card messages

Neutral, thin status border, coloured icon (SC-3). Results never guess: when a value can't be measured it shows "—".

- Too little data: warning, "Only 38 UI in the Pane 1 view. An eye needs at least 100 UI: pick Whole trace or zoom Pane 1 out."
- No pane free: info, as in section 2.
- Closed eye: the Opening result reads "none found" with a Danger outline; height and width show "—".
- Statistics on a short capture: info, "From 1 284 UI and 642 edges. Below 10 000 UI these are rough; open a longer capture for firmer numbers."

## 4. The Eye pane

- **Header** (the normal pane header): `Pane 2` · locked type button `Eye · CH1` · "1 284 UI folded" · density legend · Opening and Crossings toggles · (spacer) · scale "X 0.25 UI/div · Y 200 mV/div" · settings (sliders). As the header narrows, the type button shortens to `Eye` and keeps the source name in its tooltip and accessible name. The legend goes next, then the toggles, which remain available in pane settings. The header then drops the scale and UI count as needed, and the type button becomes icon-only. Settings stays visible.
- **Plot:** the X axis shows UI with 0 at a crossing, ticks every 0.5 UI at fit and the unit at the end of the axis. The Time option shows ps. The Y axis uses the trace's unit above the ticks. The grid uses a "3 3" dash. The fitted window is `UI shown` wide and centred at `floor((UI shown − 1) / 2) + 0.5` UI. It starts at 0 UI for odd widths and −0.5 UI for even widths.
- **Shading:** a 2-D histogram of how often the signal passed through each point, drawn with the chosen colour map (section 5). Density scale **Log** by default (pane setting: Log · Linear). The header legend reads "rare [ramp] often" with a 40 × 8 px ramp.
- **Overlays** (pane setting Overlay › Show: Opening · Crossings · Mask · Legend default on, BER contour default off):
  - **Opening:** one set of bars on the centre eye of the fitted window, with a vertical bar between the inner rail edges (eye height) and a horizontal bar at the crossing level between the crossings (eye width). The solid 1.5 px bars use the trace colour with a 1.5 px halo in the plot background. They have end ticks and tags such as `H 0.64 V` and `W 0.79 UI`. A diamond represents a mask.
  - **Crossings:** one hollow dot in the trace colour at each crossing where the entire dot and halo fit inside the visible plot, including after zoom or pan.
  - **Mask:** regions dashed "6 4" like reference lines, Danger ink stroke, faint Danger tint fill, with a tag "PCIe 3 · 0 hits". Hits are hollow Danger dots.
  - **BER contour:** one solid 1.5 px line per open eye in the plot text colour with a plot-background halo and a target BER tag. The contour sums the estimated timing error and the equally weighted Gaussian rail error.
  - On a dark plot (section 5) the trace colour uses its light tone.
- **Cursor:** crosshair, the X value as a tag on the X axis ("1.22 UI · 122 ps"), and the cursor card: swatch, value with unit, short trace name, and "214 passes here". The card flips left near the right edge (K-B2).
- **Zoom and pan:** scroll scales Y, Ctrl+scroll zooms UI around the cursor, Ctrl+drag or middle-drag pans, and double-click or Space fits the centred window. Older saved zooms are clamped to that window. Footer hints in an Eye pane say "Scroll Y scale · Ctrl+scroll UI zoom · Ctrl+drag pan · Double-click fit".
- **Markers and lines:** not in the first version (the eye is a density, not a trace). The cursor card is the readout.
- **Pane settings (sliders):** title "Pane 2 · Eye". Display: Shading (same as the card, with the note "Same as the Eye diagram card"), Density (Log · Linear), X axis (UI · Time). Overlay: the chips above. Range: Y from / to with Fit. Actions: Copy image · Download image · **Close eye** (Danger ink). Display only; what is measured lives in the card.
- **Export:** Copy image, Download image and the Export dialog render the shading again at the target size. When included, the density legend sits inside the bottom-right corner of the exported plot.

## 5. Shading

One setting, two places: the card's **Shading** and the Eye pane's **Display › Shading** always show the same value; changing either changes both as one Undo step. Six colour maps:

| Map | Plot background | Character | Ramp (OKLCH, rare → often) |
|---|---|---|---|
| **Trace hue** (default) | chart background, follows Light/Dark | the trace's own colour | light: L 0.86 → 0.40, C 0.035 → 0.165, h = trace hue; dark: L 0.36 → 0.90, C 0.06 → 0.14 |
| **Viridis** | dark | even steps, colour-blind safe | L 0.30 → 0.92, C 0.09 → 0.17, h 295 → 100 |
| **Inferno** | dark | most contrast for rare paths | L 0.30 → 0.96; h 300 → 30 → 100; C peaks near 0.22 |
| **Cividis** | dark | safest for colour-blind viewers | L 0.30 → 0.90, h 255 → 95, low chroma in the middle |
| **Grey** | chart background, follows Light/Dark | for print and reports | light: L 0.86 → 0.28; dark: L 0.35 → 0.95; C 0 |
| **Scope** | dark | classic persistence rainbow | L 0.50 → 0.82, C 0.16, h 265 → 20; **uneven steps, not colour-blind safe**, and its hint says so |

Rules:

- Dark-plot maps use the app's dark plot background, grid, text and muted text for the current neutral tint and contrast. In the light theme only the plot area uses those dark tokens. Image exports use their own palette and its dark plot for these maps.
- The rare end is at least 0.12 lighter than a dark plot or 0.12 darker than a light plot in OKLCH lightness. Empty bins are transparent. Every map except Scope gets steadily lighter on a dark plot or darker on a light plot as density increases.
- Overlays never change with the map (section 4).
- Colour-blind palette on: Trace hue uses the trace's Palette A colour. Scope stays available.
- The closed Shading control shows only the selected map's 72 × 10 px ramp, with the map name in its tooltip and an accessible name such as "Shading: Viridis". Each open list row shows a checkmark column, a 48 × 10 px ramp on its plot background, the map name and a one-line hint beneath it. The selected row has a Slate fill and ✓.

## 6. Measurements

All of these work from one capture, in the browser. Time values are shown in UI and ps.

**Amplitude**
- Eye height is the measured inner opening at the midpoint between the crossings. Use the upper rail's 0.1st percentile and the lower rail's 99.9th percentile. Rails with fewer than 1,000 samples use the inner extrema. Each PAM eye uses its own centre and adjacent rails.
- Eye height (3σ) is the difference between the rail means minus three times the sum of their RMS deviations. Assumes Gaussian noise. Smaller than the opening when ISI dominates.
- Eye amplitude: mean one level − mean zero level. One / zero levels.
- Rail noise: rms of each rail at the eye centre.
- Q factor = (μ1 − μ0) / (σ1 + σ0); SNR in dB.
- Crossing: crossing level as a percentage of the eye amplitude.
- Overshoot / undershoot and settling time (how long until the rail stays inside its band).
- Optical captures: extinction ratio.

**Timing**
- Eye width: the horizontal opening at the crossing level, between the crossing distributions.
- Jitter at the crossing: rms and peak-to-peak.
- DCD (duty-cycle distortion): the time between the rising-edge and falling-edge crossing means.
- Rise / fall time (20–80 % or 10–90 %, a setting) and slew rate.

**ISI and equalization**
- **Equalization check:** every bit is sorted by what came before it: right after a transition (T) or inside a run of equal bits (R). Their mean levels at the eye centre give the ratio 20·log10(T / R) in dB. Below −0.4 dB: **Under** (classic ISI: the rails split inward). Above +0.4 dB: **Over** (too much pre-emphasis or CTLE: a bump after every edge, rails split outward). In between: **Balanced**. Shown as a chip with a Warning (Under / Over) or Success (Balanced) outline, plus "Transition / run 0.352 / 0.388 V".
- ISI jitter (DDJ): how much the crossing time depends on the preceding bit pattern.

**Mask**
- Mask hits (count) and mask margin (how far the mask can grow, in %, before the first hit).
- The telecom and Ethernet optical presets normalize amplitude to the eye's rail span. HDMI and PCIe 1.x presets use absolute differential voltages relative to the measured mid level and require zero hits.

**Statistics (estimated)**
- Random jitter (RJ, rms) and deterministic jitter (DJ, peak-to-peak) from a dual-Dirac fit of the crossing histogram tails.
- Each eye uses a shared Gaussian slope fitted to the outer 1e-2 through 1e-5 of its crossings on a Q scale, limited by the capture size. The fit skips the most extreme sample in each tail and needs at least eight usable samples per tail.
- Eye width at the target BER (default 1e‑12) is the distance between the two crossings of the fitted Bathtub model. TJ is 1 UI minus that width. The model includes transition density, so TJ for an open eye is slightly smaller than the textbook DJ + 2 · Q(BER) · RJ.
- Always tagged *estimated*; a capture needs at least 100 UI for an eye and is called rough below 10 000 UI.

**PAM-N**
- Per-eye height, width and Q; level spacing (RLM); the measured levels; eye skew.

## 7. Created traces

The outputs are **buttons inside the card**, in a "Create trace" section: **Bathtub · Pulse response · TIE · Jitter histogram · Jitter spectrum · Level histogram**. The same list is in the card's ⋯ › Create trace ▸. They are not separate analyses.

- **Click:** a live created trace (ƒ) appears nested under the source trace ("ƒ bathtub · CH1"), in a pane that fits its units; a new pane if none does. One toast: "Bathtub · CH1 added to new Pane 3 · Undo". In the card the button turns into **✓ Bathtub** (Slate) and an output row appears: ƒ · swatch · name · pane badge · ⋯ · ×.
- **One live output of each kind per card.** Its data comes entirely from the card's settings, so a second live copy would always be identical. Clicking ✓ Bathtub again (or choosing it from ⋯ or search) **selects the existing trace** and makes its pane the target. No second trace, no toast.
- **More panes:** the trace's pane badges (Show in), like any trace.
- **A snapshot to compare:** use the output row's ⋯ › **Freeze as a copy**, then change the card. The frozen copy (its own created colour, "frozen copy · no longer follows the card") stays. The card's ⋯ › Create trace ▸ also offers a freeze command for each created output. Settings that should run side by side all the time (PLL vs constant clock, CH1 vs CH2) are **two Eye cards**, each with its own outputs.
- **Live:** changing the card's settings updates its outputs. Removing the card keeps them as frozen traces, with Undo (Math card rules).
- **Difference from the Touchstone matrix:** a matrix cell makes plain traces from file data, so "S11 · dB" can be added again into another pane. Eye outputs belong to their card, like a Math card's output.
- **Search shortcut:** typing an output name in "+ Add analysis" shows "Eye diagram › Bathtub" for the selected trace. On a trace with an Eye card it selects or creates that output. On another time-domain trace it adds the Eye card and pane and creates the output in one Undo step, subject to the pane limit. On an incompatible trace the shortcut shows the Eye tool's reason.

**Units and placement.** The X unit decides where a created trace can go; it never enters a pane with another X unit (the existing rule).

| Output | X axis | Y axis | Goes to |
|---|---|---|---|
| Bathtub | UI (0 – 1) | BER, log | a pane in UI with a log Y, else a new pane |
| Pulse response | UI | V | a pane in UI and V, else a new pane |
| TIE | s | s (ps) | a new pane, X-linked to the source pane |
| Jitter histogram | s (ps) | count | a new pane |
| Jitter spectrum | Hz | s rms (ps) | a Hz pane with the same Y unit, else a new pane |
| Level histogram | V | count | a new pane |

Placement order: a pane with the same X and Y unit → a new pane → "Not in a pane" with the reason when the pane limit is reached.

- **Bathtub:** BER against the sampling position across one UI. Near the crossings almost every bit would be read wrong (the walls); in the middle almost none (the floor). The floor's width at 1e‑12 is the eye width you can count on. The chart shows a dashed reference line at 1e‑12, hollow dots where the curve crosses it and a tag "W @ 1e‑12 0.49 UI". Random jitter makes the walls slope; pattern jitter pushes them inward.
- The Bathtub uses the fitted Gaussian mixture across the whole UI, with transition density 0.5 per wall and a plot floor of 1e-18. Its width uses the same model crossings as the card. For PAM-N the card reports each eye's width separately and the Bathtub plots the highest estimated timing BER across the eyes at each common sampling position. The plotted width is the opening shared by all eyes.
- **Level histogram:** 200 equal-width bins over the span of the samples at the eye centre. Each sample contributes one count.
- **Jitter histogram:** 200 equal-width bins from minus to plus the largest observed crossing error. Use the same crossing errors as the eye width and jitter results. If all errors are zero, show one bin at zero.
- **Pulse response:** the averaged response to a lone 1 (0 1 0). Resample complete windows from −2 to +5 UI at 16 points per UI, with the high bit's centre at 0 UI. Show the cursors h−1, h0, h+1, h+2 as hollow dots and label the side cursors as a percentage of h0.
- **TIE:** measured crossing time minus the nearest recovered clock crossing, plotted at each detected edge. Steady counts slow drift as jitter. Like a receiver (PLL) follows drift within its loop bandwidth.
- **Jitter spectrum:** linearly interpolate TIE between detected edges onto a uniform grid, spaced one bit length apart and aligned to the first ideal crossing. Subtract the mean, apply a Hann window and compute the one-sided FFT through half the bit rate. Each bin is RMS jitter. The sum of the squared bins equals the mean square after windowing, so it includes the Hann window's loss.

## 8. Chart additions this needs

- **"UI" as an X unit**, switchable to ps because the bit length is known.
- **Log Y scale** next to Linear and dB, for BER.
- Created-trace colours and nesting as for Math outputs.
- **Workspace:** the Eye card, its settings, its Eye pane and its created traces are new saved state. This needs a migration in `workspace-migrate-v5.ts` and a test in `tests/unit/workspace-v5.test.ts` (CLAUDE.md rule).
- Computation belongs in `src/domain/` (pure, unit-tested), following the analysis-tool contract (`appliesTo`, `params`, `compute`, `outputs`: numbers, overlay and traces).

### 8.1. Performance on long captures

Node 25.9.0 on an Intel Core i9-13900H, using the deterministic noisy, jittered 10 Gb/s NRZ PRBS7 generator at 20 samples/UI. Each time is the median of three calls to `computeEye` with PLL and Auto levels. The second run uses the 10GBASE mask and a target BER of 1e-15. The default already computes statistics and the 1e-12 contour. Times exclude capture generation, file import, and pane rasterization. Memory is the highest reading immediately after a call for that size across both settings. It includes test-runner allocations and buffers awaiting garbage collection, and may miss a peak inside a call.

| Samples | Default (ms) | Mask + BER (ms) | Max sampled heap (MiB) | Max sampled buffers (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 100,000 | 19 | 40 | 31 | 10 |
| 1,000,000 | 115 | 203 | 64 | 76 |
| 3,000,000 | 364 | 788 | 102 | 160 |
| 10,000,000 | 1,280 | 2,036 | 183 | 534 |

The default builds exceeded the 300 ms budget at 3 million samples and the 1 s budget at 10 million. The browser uses a worker at 200,000 selected samples and above, up to the existing 10 million limit. It transfers the paired sample buffers, keeps the fold in the worker for pane and export binning, and returns the measurements and requested output traces. Vite embeds a classic worker in the built `app.html` for offline use. Small captures and direct calls to `computeEye` run synchronously. If the worker fails or takes more than 10 seconds to return its first build, the main thread computes the eye.

Shading was already excluded from the card's compute cache. Shading and density repaint the existing bins, overlay and legend switches affect display, and zoom or export dimensions can request new bins from the same fold. Range, timing, clock, levels, and UI span change the fold itself. Rise/fall thresholds, mask settings, and target BER affect later calculations but also invalidate the full-result cache, which currently rebuilds the fold. Before the worker, creating an output ran a separate fold and live refreshes batched all outputs in another fold. On large captures the card, pane, and live outputs now share the worker result. When the source, compute settings, or selected range changes, live outputs hold no samples until the matching build completes. Adding an output changes the requested keys and starts a new build.

## 9. Build order

1. **Stage 1 built.** The card and Eye pane, Auto / NRZ / PAM4 levels, Auto and Manual bit timing with bit lines, Clock, UI shown, Range, Trace hue and Grey shading, Amplitude, Timing and ISI/equalization results, opening and crossing overlays, and workspace migration.
2. **Built in stage 2.** All six shadings, PAM3 and other PAM-N modes with per-eye groups, Custom and CSV mask entry with hits and margin, the UI X unit, Level histogram, Jitter histogram, Pulse response, TIE, Jitter spectrum, and the search shortcut for all six outputs.
3. **Built in stage 3.** Estimated Statistics (RJ / DJ, TJ and width at BER), Bathtub with a Log Y scale, and the BER contour on the Eye pane.

Sourced masks now include STM-1 / OC-3, STM-4 / OC-12, STM-16 / OC-48, 10GBASE-SR / LR / ER, HDMI 1.4 TMDS at TP1, HDMI 2.0 TMDS and HDMI 2.1 FRL at TP2_EQ for already-equalized traces, PCIe 1.x at TX and RX, USB 2.0 HS Templates 1–6, and USB 3.2 Gen 1 and Gen 2 at TP4 after EQ. [USB 2.0 Specification Revision 2.0, §7.1.2.2, Figures 7-13 to 7-18](https://www.usb.org/document-library/usb-20-specification), [USB 3.2 Specification Revision 1.1 (June 2022), §6.6.1 Figure 6-17 and §6.7.3 Table 6-20](https://www.usb.org/document-library/usb-32-revision-11-june-2022)

### The Equalizer card (stages E1–E4 built)

A Math card (like Trace math or FFT) that takes a raw time-domain capture and outputs an equalized trace (`EQ · <source name>`). The output can get its own Eye card (**Add Eye card** or **Compare eyes** side by side), so the eye before and after equalization can be compared and after-equalizer masks (such as HDMI 2.0 / 2.1 FRL at TP2_EQ and USB 3.2 at TP4) give a real verdict on a raw capture.

- **E1 (built):** CTLE → FFE signal chain, each stage independently toggleable and collapsed by default with a one-line summary; Auto or manual bit rate (using the Eye card's clock detection); CTLE in three forms (Peaking, Zero and poles, and Poles and zeros list up to 8 poles/zeros with complex conjugate pairs and form-switching conversion), sourced USB 3.2 Gen 1 (Eq. 13, Fig. 6-27) and Gen 2 (Eq. 14, Fig. 6-28) presets, bilinear transform SOS IIR filtering with pre-warping and settling UI exclusion; FFE with 0–4 pre-cursor and 0–8 post-cursor taps (up to 16), 1 UI or ½ UI spacing with linear fractional-delay interpolation, Σ|c| = 1 normalization, and generic de-emphasis/preshoot shortcuts; uneven-sample resampling; 80 px combined analytical `|H(f)|` response plot with Nyquist marker; **Add Eye card** and **Compare eyes** actions.
- **E2 (built):** CTLE from a trace — apply a measured transfer function from a Touchstone S21 or CSV response trace via overlap-save FFT convolution, with complex phase (when Touchstone S-matrix is present), cepstral minimum-phase, or zero-phase reconstruction, plus auto/dB/linear scaling.
- **E3 (built):** DFE — manual taps (1–8 post-cursor taps in mV) plus Auto from the measured pulse response (cancels h+1, h+2 … via least-squares / isolated pulse fallback, supporting NRZ and PAM4), and the USB 3.2 Gen 2 one-tap reference DFE (`d1` from 0 to 50 mV, manual or auto-fit, USB 3.2 Specification Rev. 1.1, §6.8.2.2.2, Equation 15).
- **E4 (built):** Auto-optimise — sweep CTLE steps (peaking or USB 3.2 Gen 2 presets) and FFE presets with sample capping (32,768 samples by default), progress readout, and cancellation, applying the setting with the largest eye height.

Remaining presets include PCIe 3.0+ (public mask values needed), DisplayPort (public source needed), and additional USB and SATA masks as their geometry is sourced.

## 10. Decisions (formerly open questions)

- **Mask presets:** only presets whose geometry comes from a public, citable source ship (see section 9 for the list and sources). Anything else is entered with New mask…, Custom… or Import mask….
- **Markers in an Eye pane:** not added. Hovering the Eye pane already reads time, level and density ("N passes here"), which is what a marker would have shown.
- **Receiver presets (PLL):** Standard (bit rate ÷ 1667), USB 3.2 Gen 1 / Gen 2 golden PLLs, or Custom (Simple or Standard tracking, with damping and peaking for Standard tracking). Other standards' PLLs are added only with a public source.
- **Long captures:** eye builds for 200 k samples or more run in an inline worker, with a main-thread fallback (section 8).
