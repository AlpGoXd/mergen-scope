# Design decisions, 9–10 Nov 2026

This file is the written design source of truth. Newer decisions in the sections above take precedence over the detailed requirements below wherever they overlap.

## Look

- **Buttons.**
  - Neutral = an action.
  - Tinted chip in the group hue = on/off.
  - Slate = the selected option in a choice.
  - **An armed tool fills in its group colour**, not Slate.
  - Solid = the one confirm in a dialog.
- **Sizes.** Settings › Appearance › Size: **Compact · Comfortable (default) · Large**.

  | | Compact | Comfortable | Large |
  |---|---|---|---|
  | Buttons | 24 | 28 | 32 |
  | Small controls | 20 | 22 | 24 |
  | Rows | 26 | 30 | 34 |
  | Bars | 32 | 36 | 40 |
  | Footer | 24 | 26 | 28 |
  | Body text | 12 | 13 | 14 |

  Narrow pane headers drop the scale text first, then the trace count, and never wrap.
- **Text roles.** Seven roles and nothing else. No font sizes typed in components, no bold JetBrains Mono (only weight 400 ships).

  | Role | Size / weight |
  |---|---|
  | Title | 14 / 600 |
  | Section header | 12 / 700 |
  | Card or row title | 12 / 600 |
  | Label | 12 / 400 |
  | Value | 12 / 600, Plex Sans, tabular digits |
  | Caption | 11 / 400, muted |
  | Readout | 11 / 400, Mono |

  Comfortable adds 1 px to each.
- **Lines.**
  - Grid dashed "3 3".
  - Reference lines dashed "6 4".
  - **Traces are never dashed:** sources 1.5 px, created traces 2 px.

## Trace colours

- **Source traces:** 8 hues, used in the order 270 · 0 · 90 · 180 · 315 · 45 · 135 · 225.
  - A new trace takes the first hue not on screen.
  - A trace keeps its colour once it has one.
  - A hue freed by removing a trace is reused first.
  - This is the same for every file type (S2P, S4P, S8P, CSV, DAT).
  - Tone: light L 0.58 / C 0.16, dark L 0.75 / C 0.13, clamped to the sRGB gamut.
- **Created traces (ƒ):** their own palette, the 8 hues between the source hues (22.5°, 67.5° … 337.5°), in the created tone (light L 0.46 / C 0.15, dark L 0.84 / C 0.10, clamped).
  - Order, starting at the parent's hue: one step forward, one step back, then onward forward, skipping created hues already on screen.
  - Example, parent 90°: ƒ1 112.5°, ƒ2 67.5°, ƒ3 157.5°, ƒ4 202.5°…
  - A created trace sits indented under its first source in the Traces list, with ƒ.
  - **In colour-blind mode** created traces use the corresponding Palette A tone of their parent, with hollow symbols.
- **Symbols:** Settings › Colours › **Trace symbols: Off · When colours repeat (default) · Always**.
  - Graph export defaults to Always.
  - When a colour repeats (9th source, 9th created trace), the trace gets a hollow symbol every ~90 px, in this order: ○ □ △ ◇ ▽ + × ☆.
  - The same symbol shows in its row swatch and in exports.
  - **Row swatch with a symbol:** it becomes a 16 × 12 px line sample: the line in the trace colour and width, the symbol centred on it and filled with the row background, never clipped.
- **Sample dots and symbols together:** dots are filled, radius 2, on every sample; symbols are hollow, radius 3.6, every ~90 px. Symbols never hide data: no sample dot is ever removed. With Samples on, each symbol snaps to the real sample nearest its ~90 px position and is drawn hollow with no fill (stroke only), so that sample's dot shows in its centre. With Samples off, symbols stay every ~90 px along the path with the background fill.
- **Colour-blind palette** uses the eight source and created colours listed in [Colours (22 Nov)](#510-colours-22-nov).

## Behaviour

- **Armed tools:** one at a time; arming another releases the first. The armed button fills in its group colour, and the footer's click-state sentence says what the next click does (the armed hint is in the footer only; there is no hint in the top bar). Esc cancels. Right-click on an empty chart also cancels.
- **Selection:** one selected item in the whole left panel (marker, line or trace); selecting one clears the other; one frame style.
- **Toasts:**
  - **Only** for delete, closing a file, Apply to all, moved traces and opened files.
  - **Never** for placing or moving markers and lines, toggles, Undo/Redo, or history housekeeping. A full Undo history drops its oldest step silently.
  - One at a time: a new toast replaces the old one.
- **Rename in place, no popup:**
  - Double-click the trace name, F2 or ⋯ › Rename turns the name into a text field in the row.
  - Enter or blur saves, Esc cancels, an empty name restores the original.
  - One Undo step, no toast. The new name is used everywhere (chart legend, cursor card, markers, analysis, export).
  - ⋯ › "Reset name" for renamed traces.
  - The Analysis card's output name (Math cards) is editable in place the same way, synced with the Traces list. A renamed output keeps its name when settings change; "Reset name" restores the automatic one.
- **Popovers:** pane settings and every other popover or menu render in the shared popover layer above all panes, never behind a neighbouring pane.
- **Defaults with nothing selected:** new Analysis cards, + Marker and trace pickers use the selected trace, else the first visible trace in the target pane.
- **Messages:** a neutral bar with a thin status-colour border and a coloured icon; status colours never fill a bar.

## Lines (shown in panes like traces)

- A line goes **only into the pane you click**: never added automatically to X-linked panes or to new panes.
- More panes come from the row's pane badges ("Show in", the same checklist as traces); panes with another X unit are greyed with the reason. H lines belong to one pane.
- **On the chart:**
  - copies are labelled "V1", or "V1 · 2" when shown in two panes;
  - hovering one lights all copies and the row;
  - dragging any copy moves the line;
  - when the value is outside a pane's range, an edge tag "V1 2.400 GHz ›" appears, and clicking it pans the pane there.
- **Right-click** on a line: Show in ▸ · Edit value… · List crossings · Remove from Pane N · Delete. H lines get Edit value…, List crossings and Delete only.
- **Closing a pane** moves its lines and traces to the nearest compatible pane; they show "Not in a pane" only if there's none.

## Analysis

- **Cards:**
  - a neutral card with a header band in the faint Analysis tint and the target trace's swatch in the header;
  - settings above a hairline, results below;
  - exact CSS in `src/components/analysis/kit/analysis.css`.
- **Math cards:**
  - Adding one creates nothing; "Create trace" makes it, into the source trace's panes, nested under the source.
  - The trace then follows its inputs and settings. There's no Live/Freeze toggle; ⋯ › "Freeze as a copy" makes an independent trace.
  - Removing the card keeps the trace as a frozen trace.
- **Trace math lining-up:**
  - Same X points: computed point by point, nothing shown.
  - Different points: show "Stimulus mismatch" with both point counts and ranges, and require the user to choose **Points** (A's · B's · Both) and **Fill gaps** (Linear · Cubic · Nearest · Previous · Next · Sinc). There's no default; Create trace stays disabled until chosen.
  - Compute only where both traces exist; never extrapolate. Touchstone: fill on the complex data, then convert.
  - Hz vs s, or no overlap: Create trace disabled, with the reason.
- **Trace math units:**
  - dBm+dB=dBm, dB+dB=dB, dBm−dB=dBm, dBm−dBm=dB, dB−dB=dB;
  - V±V=V, V×V=V², V÷V=unitless.
  - Anything else is allowed but shows a warning in the card, and the output has no unit.
  - Implemented only by `src/domain/trace-math-units.ts`; the trace-math tool uses nothing else. `units.ts` stays for parsing and formatting.
- **Measure tools draw outlines, never markers:**
  - hollow shapes in the trace colour, shown while the card is open and its eye is on;
  - Peak table: numbered hollow triangles, row ↔ triangle highlight, "+ Marker" per row, ⋯ › "Add all as markers" (with an Undo toast);
  - Bandwidth: a band plus edge ticks at the level;
  - Ripple, OBW, Channel power: a light band;
  - Crossings: hollow dots.
- **Crossings lists** show only the value that changes (y for a V line, x for an H line or a threshold); the constant goes in the card header.

## Touchstone matrix

- **The matrix only adds.** Pick Plot as, click a cell: a new trace "S11 · dB" goes into the target pane. Another view adds another trace.
- A small number on a cell counts traces made from it; hovering lists them with their panes.
- An exact duplicate in the target pane highlights the existing trace instead of adding one.
- On a Smith target, Plot as is ignored and only Sii cells can be added (the others are greyed with the reason).
- **The Traces list shows and removes traces.** No dots, no "plotted" fill.

## Panes

- **A pane-type registry**, like the analysis registry. Each type declares the data it accepts (with a reason when it can't), its settings and its renderer.
  - Build Chart and **Table** now, Smith next (a separate session).
  - **Polar**, Eye, Constellation and Spectrogram are planned entries, added when a data kind needs them. Polar is not built now.
- dB / linear is a Y-axis setting of a chart, not a pane type.
- **Empty-pane picker (board P9):** six tiles in 3 columns x 2 rows: Chart, Table, Smith / Polar, Spectrogram, Open file…. **Eye is not a tile**: it is an Analysis tool (Analysis › Eye diagram); in the registry it carries `source: 'analysis'` and never shows in the picker or the type popover. Nothing is pre-selected; the tiles are actions: clicking an available tile sets the pane type and shows that type's empty state; dropping a file or trace still picks the type that fits. Tile size follows the pane's content box (pure `pickerStep(w, h)`): L (w ≥ 640, h ≥ 400) icon 24, name, one-line description, heading "What should this pane show?"; M (w ≥ 360, h ≥ 300) icon 22 and name; S (w ≥ 300, h ≥ 150) 34 px buttons, icon 16; I (smaller) icon-only 34 × 30; narrower than 300 px but taller than 300 px: 2 × 3. Unavailable tiles are muted, `aria-disabled`, with a caption ("later", "needs data") and the full reason on hover (Polar "later"; Spectrogram "Needs a spectrum series file"; Smith "later" until its step; Table "later" until the Table step). Open file… has a dashed border and opens the file dialog into this pane. Arrow keys move between tiles.
- **Changing the type:** every pane header starts with a 24 × 22 type icon button (`Pane type: Chart. Change type`) that opens a popover in the shared popover layer: title "Show Pane N as", the five types as S tiles, the current one in Slate, unavailable ones greyed with the reason. Choosing a type that would leave traces unplaced asks inside the popover ("Show Pane 1 as Smith?", naming the traces and where they go; Cancel and the solid "Show as Smith"), with the closing-pane move rule, as one Undo step; the confirm is bound to the workspace revision it was built from. Narrow headers: the type icon never hides; the scale text goes first, then the trace count; Samples, settings and ⋯ stay.
- **Empty state after choosing a type:** centred type icon (28), a name, one sentence and one action. Chart: "Empty chart"; "Drop a file here, or tick traces in the Traces list and use Show in › Pane N."; Open file…. Table (P2): "Empty table"; "Follow another pane's traces and cursor, or add traces of your own."; Follow Pane 1 and Add traces….
- **Samples:** a small text toggle labelled "Samples" (no icon) in the pane header next to the sliders button; pressed = on, filled in the Pane hue, `aria-pressed`, tooltip "Show the measured sample points". The first section of pane settings is Display, with a "Samples" chip that always matches the header button. No item in the pane's ⋯ menu. Narrow pane headers keep this button (they drop the scale text and the trace count first). The minor-grid switch is gone.

## Eye diagram (24 Nov)

Designed, not built. The full guide, with every setting, measurement and state, is [eye-diagram.md](eye-diagram.md); it replaces the Eye section of board P8 where they differ.

- **Analysis tool with an owned pane.** "+ Add analysis › Eye diagram" adds the card and opens an Eye pane for it. The Eye pane is never in the picker or the type popover, its type is locked, it shows exactly one trace and refuses drops. One card, one pane, one trace; two traces means two cards. Eye panes count toward `MAX_PANES`.
- **Closing:** closing the Eye pane keeps the card ("Not shown · Show in a pane"); × on the card removes both, with Undo.
- **Card settings:** Levels (Auto · NRZ · PAM3 · PAM4 · PAM6 · PAM8 · Custom), Bit timing (Auto · Manual: offset and bit length), Clock (Constant · PLL, default PLL at bit rate ÷ 1667), UI shown (1 – 8, default 2), Range, Mask (searchable presets by standard, TX / RX, Custom, Import), Shading. No show/hide eye button on this card.
- **Bit lines:** in Manual the first bit is set by dragging two solid vertical lines in the source pane (Analysis ink, light band, grips, axis tags); later bits show as faint edge ticks. Dragging in Auto switches to Manual.
- **Results are grouped** (Amplitude · Timing · ISI and equalization · Mask · Statistics, plus per-eye groups for PAM-N), each collapsible with a one-line summary. Statistics are always tagged *estimated*.
- **Equalization check:** bits right after a transition vs inside a run, compared at the eye centre: below −0.4 dB Under, above +0.4 dB Over, else Balanced.
- **Eye pane:** intensity shading (Log density by default), X in UI, Y in the trace's unit. The opening is drawn as height and width bars in the trace colour with a halo, never a diamond; crossings as hollow dots; masks dashed "6 4" in Danger ink.
- **Shading:** one setting shown in the card and in pane settings, always equal. Six maps: Trace hue (default) and Grey follow the theme; Viridis, Inferno, Cividis and Scope use a dark plot in both themes. Scope is marked uneven and not colour-blind safe.
- **Created traces** are buttons in the card (Bathtub, Pulse response, TIE, Jitter histogram, Jitter spectrum, Level histogram). One live output of each kind per card: asking again selects the existing trace. Freeze as a copy for snapshots. Each brings its own units and goes to a pane with the same X and Y unit, else a new pane.
- **Chart additions it needs:** "UI" as an X unit and a Log Y scale. New saved state needs a v5 workspace migration and test.

## Still open

- **PDF export:** needs a new library; bring a proposal at the start of Phase 6.

## Additional shared requirements

- Target pane: new items and pane actions target the selected pane; clicking a pane selects it, with a tinted header, an accent top edge and a bold pane name. Disabled actions explain the reason; incompatible drops show their reason before release.
- Prefer Undo; confirm when user-created work would be lost. Toasts appear bottom centre for five seconds, pause on hover, and errors persist until dismissed.
- Menus and panels use 120 ms motion; toast entry uses 150 ms. Charts do not animate; respect reduced motion. Use line icons rather than emoji and semantic OKLCH colours rather than component hex values.
- The footer's Local only promise means files are read in the browser, never uploaded; no cookies, bundled fonts, and no network calls except same-site demo files. Feedback opens a GitHub link and does not itself send workspace data.
- Focus uses a 2 px accent outline and 2 px offset. Disabled controls use 45% opacity and a reason; invalid inputs use Danger tint. Use 4/8/12/16/24 spacing; control/card/input/badge radii are 6/8/5/4 px. Buttons **and selects** use the control radius (6 px); only text inputs use the input radius (5 px). The top bar has its own radii (decided 29 Nov 2026, Text label + Glide; flat tools + 8 px decided 4 Dec 2026): group chips, the other top-bar buttons and the open zone 8 px, controls inside an open zone 6 px; the rest of the app keeps 6 px.
- Inputs use 22/24/26 px, gaps 4/6/8 px and panel padding 8/12/14 px across Compact/Comfortable/Large. The minimum window is 1024 x 640; below 1280 px side panels overlay panes.
- Format numbers from visible span and zoom step, use a real minus and a space before units, and accept engineering prefixes and exponent input.
- The footer remains visible without a file, provides settings and help, and uses context-sensitive pane, trace and cursor hints. Feedback links include version and browser/OS only, never file names or workspace data.
- A Table pane lists pane traces as columns after X and highlights the row nearest the cursor; it replaces the former Data tab.
- Workspace settings belong to panes; browser preferences belong to app settings. Panes support layouts, resizing and compatible trace moves with Undo, without losing traces when a pane is removed.

## Neutral and interface colour tokens

**Neutrals (Slate, h 255)**

| Token | Light | Dark |
|---|---|---|
| `--bg` | 0.985 0.006 | 0.17 0.016 |
| `--panel` | 0.965 0.010 | 0.20 0.016 |
| `--raised` | 0.997 0.003 | 0.24 0.016 |
| `--border` | 0.90 0.010 | 0.31 0.016 |
| `--border-strong` | 0.78 0.010 | 0.42 0.016 |
| `--text-muted` | 0.50 0.010 | 0.72 0.016 |
| `--text` | 0.22 0.015 | 0.93 0.010 |

- Accent (links, focus ring, selection): light `0.50 0.14 255`, dark `0.78 0.113 255`.
- Slate "selected choice": light fill `0.92 0.03 255`, ink `0.32 0.06 255`, line `0.80 0.045 255`; dark fill `0.34 0.045 255`, ink `0.93 0.03 255`, line `0.50 0.06 255`.
- Solid: light `0.50 0.14 255` with white text (hover L 0.45); dark `0.78 0.12 255` with near-black text. Solid danger: light `0.52 0.17 25`, dark `0.72 0.15 25`.
- Secondary: light fill `0.95 0.03 255`, line `0.80 0.06 255`, ink `0.45 0.13 255`; dark fill `0.30 0.05 255`, line `0.45 0.08 255`, ink `0.88 0.07 255`.

**UI hues (tinted chip v2).** Marker 20 · Lines 80 · Search 140 · Export 160 · Pane 200 · Left 230 · Analysis 310 · Data 350 · Danger 25. (35° and 285° are retired.) For hue h ("C1 crisper", 7 Dec 2026; Danger keeps the older status values): light fill `0.905 0.07 h`, line `0.72 0.11 h`, ink `0.42 0.15 h`, zone `0.935 0.045 h`; dark fill `0.33 0.09 h`, line `0.55 0.12 h`, ink `0.88 0.12 h`, zone `0.25 0.055 h`. Group background tint: light `0.968 0.018 h`, dark `0.235 0.028 h`. Clamp chroma to sRGB per hue (some hues get less).

**Status (messages only):** danger 25 · warning 85 · success 150 · info 245, using the same fill / line / ink recipe for icons and borders (see the Messages rule: no fills).


## Additional component requirements

- Top bar (T2, one row): Left, Open, Save, Export, Markers, Search, Lines, Pane and Analysis. The open group's chip is its zone title and its tools follow inline; **open group = rounded tint zone (8 px) with one 1 px hairline around the group chip, which reads as a text label on it (control height, the same as a closed chip; 8 px between wrapped lines); the chip keeps the same box closed and open, the tools inside are small text buttons in the group's ink (no fill or border until hovered; the name is neutral bold), sets of tools split by a wider gap, and glide out to its right; top-bar buttons 8 px, tools in a zone 6 px** (Text label + Glide, decided 29 Nov 2026, replacing the square tint block; flat tools and 8 px zone decided 4 Dec 2026, so no filled pill sits inside the rounded zone). Open groups wrap as whole groups; lines after the first use the full bar width (under the brand and under Analysis), and no group ever runs under Analysis. Markers has one split button "+ Marker ▾" (marker, or a delta from the selected or a named marker; while a delta is armed the face reads "+ Δ from M1"). Search offers peak/min and direction; pane controls offer layouts, add pane and fit. Analysis stands alone at the right end; **Clear workspace…** (danger, undoable, after a separator below "Close all files…") is in the Files ⋯ menu, not in the top bar.
- The footer shows the interaction state, target, trace, cursor and relevant mouse hints; Settings and help remain available in an empty app. The help sheet lists keyboard and mouse commands and the feedback links.
- Left panel order is Files, Traces, Markers, Lines. Files expose matrix, info, replacement and import settings; trace rows provide interpolation and pane membership. The matrix supports S/Y/Z/ABCD, available views, keyboard navigation and port-specific restrictions.
- Chart readouts follow the cursor and flip at edges; tick precision follows zoom, and marker labels avoid overlap. Ref-line and marker selection is shared between the chart and the sidebar.
- Pane layouts include Rows, Columns, 2 x 2 and 1 + side when valid; resizing observes minimums and supports Undo. Default maximum is four panes, with an experimental eight-pane option. A trace retains its identity and markers across compatible panes.
- Smith uses a standalone SVG grid and accepts reflection data; its readout, range, zoom, direction, marker interactions and display settings are per-pane. Unimplemented edge cases and comparison work remain in the deferred ledger.

## Detailed component behavior

The current decisions above supersede any older detail below where they overlap.

- **Top-bar tool groups (T2, look A "tint only", restyled 29 Nov 2026: Text label + Glide; flat tools + 8 px, 4 Dec 2026):** one row; there is no separate strip. Each group is its chip in the top bar, in a fixed order (Markers, Search, Lines, Pane); opening a group only pushes the groups to its right. A closed chip is the neutral chip plus a small chevron (›, "opens to the right"). The group chip keeps **the same box closed and open**: the same height (`--control-height`), padding, text size, border width and chevron size; only its colours change (open: a **text label**, no fill and no visible border, semibold in the group's ink (`--<tone>-group-ink`); its hover shows a faint fill, the zone tint mixed 85% with the ink, so it reads as clickable; under High contrast it is **inverted** like every selected small chip there (decided 7 Dec 2026): text-colour fill, background-colour label, bold, with the fill clipped to the padding box and an inset 1.5 px ring of the zone tint, so the dark pill sits about 3 px inside the chip box and the zone's outline stays visible; the box itself never changes) and the chevron flips from › to ‹. Semibold does not change its width: the label cell also holds a hidden (aria-hidden) semibold copy of the label, so the chip is as wide as its semibold text in both states and never jumps; its accessible name stays "Markers", "Search", "Lines", "Pane", with `aria-expanded` on it. The open group is a **rounded tint zone** that grows **around** the chip: one element per group, radius 8 px (the same as the chips), filled with the group's tint and drawn with **one outline**, a solid 1 px line (`inset 0 0 0 1px`, no border; 1.5 px under High contrast). **Colours ("C1 crisper", decided 5 Dec 2026, app-wide since 7 Dec 2026):** the zone uses the shared tone scale `--<tone>-zone / -line / -ink` (index.css), the same scale every chip, zone and tag in the app uses, so an open group is never louder than an "on" chip elsewhere. Light: fill `0.905 / 0.07`, line `0.72 / 0.11`, ink `0.42 / 0.15`, zone `0.935 / 0.045`, tint `0.968 / 0.018`; dark: fill `0.33 / 0.09`, line `0.55 / 0.12`, ink `0.88 / 0.12`, zone `0.25 / 0.055`, tint `0.235 / 0.028` (lightness / chroma, chroma clamped per hue to sRGB). High contrast uses the tones' high-contrast set (appearance-colours.css). The toolbar-only `--<tone>-group-*` tokens of 5 Dec are gone. exactly `--control-height` tall, the same as a closed chip, so opening a group never changes its height (the 22 px tools leave 3 px above and below; 6 px before the chip and 7 px after the tools, so the outline breathes at both ends), centred in the row (it fits `--top-row-height` in Compact, Comfortable and Large). It is **not** full height. The tools inside stay small (control-sm), 2 px after the chip and 4 px apart inside a set, 10 px between sets, vertically centred (look A below); every control in the zone has 6 px corners, while the chips, the zone and the other top-bar buttons (Left, Open, Save, Export, Analysis) have 8 px (custom properties scoped to the top bar). **Pressing a chip moves nothing**: not the chip itself, nothing to its left; the tools appear only to its right. The 6 px of zone left of the chip are taken out of the 12 px before the group (a negative margin that grows with the padding), so two neighbouring open zones are 6 px apart. A **closed** group is just its chip with the › chevron, with no side padding and a transparent fill and hairline; opening grows the side padding with the tint, never moving the chip. Spacing: 12 px between groups side by side (chip to chip when closed), 8 px between wrapped lines (every line is exactly one row tall), so two zones never touch. Every control in an open group has **one shape**, the app's small button shape (`.ui-btn.is-small`: control-sm height, the 6 px zone-tool radius, 0 7px padding, same text size): plain buttons, the Trace field, the Layout button, the "+ Marker ▾" outer box and Dir. They are **neutral actions** (5 Dec 2026, back on the design review's H1 rule "Neutral = an action"; the earlier ink tools coloured every action in the group hue): no fill and a transparent 1 px border at rest, normal `--text`, so the zone is the only shape; hover lays a darker tint of the zone's colour (the zone tint mixed 84% with the group ink), no border; no shadows. The open group's name is semibold in the group's ink, so name and tools read apart. **Sets split by space, not lines:** a zero-width spacer (`aria-hidden`) where the job changes makes that gap 10 px against 4 px inside a set: Trace | + Marker; Peak, Next peak | Min, Next min | Dir; Edit layout, Grid | Focus, Fit all | Link X; Lines is one set. Under High contrast every tool shows the neutral button border (1.5 px in `--border`), the app's high-contrast button look; tools are not underlined, because underlines mean links in high contrast. The split button's inner parts have no radius or border of their own. "Trace: Auto ▾" is one control (the label sits inside the button face). Dir ("Dir L → R" / "Dir L ← R") is a normal tool button with a text label: the same look as the other tools (neutral text, transparent border, no dashed border, no special colour); a click flips which way Next peak and Next min search. **Armed tools** fill solid in their group colour, as the design review's H1 and X1 rules say (V line, H line, Edit layout, Link X, the armed "+ Marker ▾"; light `oklch(0.50 0.14 h)` with white text, dark `oklch(0.78 0.12 h)` with near-black text; High contrast uses each group's high-contrast armed colour and ink). The solid box is the same box hover already shows, and the text keeps its weight, so nothing moves. The **Focus** toggle is not armed: when on it takes the Slate selected look (`--on-fill / --on-line / --on-ink`), so switched-on and waiting-for-a-click read apart. (The "A2 soft fill", 5 Dec 2026, was dropped the same day: it broke the armed rule and made Focus and armed tools look the same.) **Glide:** the tools sit in a track that grows from 0 to its width (`grid-template-columns` 0fr to 1fr) so the zone widens with them, in **120 ms each way**, the design review's timing for menus and panels: opening `cubic-bezier(0.2,0.7,0.2,1)` with the tools fading in over 100 ms after a 20 ms delay, closing `cubic-bezier(0.4,0,1,1)` with the tools fading out over 90 ms; the zone's tint and hairline fade and the chevron turns in 120 ms too. The tools stay mounted, inert, while a group closes and unmount when the close ends; under reduced-motion there are no transitions and the tools unmount at once. **Wrapping (text flow, decided 5 Dec 2026):** the left block (brand, Left, the file buttons and a 20 px divider) floats left and a hidden, inert copy of Analysis floats right, each one row tall; the real Analysis button sits over that copy, so it stays last in the DOM and the tab order. The groups are inline boxes: they fill the first line between the two blocks, and a whole group that does not fit moves to the next line, never split; lines after the first use the full bar width, under the brand and under Analysis, so in a narrow window nothing runs under Analysis or gets cut off. Every line is exactly one row tall (the group plus (row - control) / 2 above and below, 8 px between lines in every size). A group is never wider than the bar: in a window narrower than one group its tools scroll sideways inside it (focus scrolls a tool into view). Brand, Left, the file buttons and Analysis stay centred on the first line. There is no Clear All in the top bar: **Clear workspace…** is in the Files ⋯ menu. With all four groups open the bar needs about 1785 px for one line. The armed hint is in the footer only.
  - **Markers:** `Trace: Auto ▾` (Auto = the trace nearest the click) · split button **+ Marker ▾** (M-6): one flat face (control-sm, the 6 px zone-tool radius, no fill or border at rest; hover tints the whole button) with the main part, a 1 px divider (the group ink at 25%) and the ▾ part. The main part (accessible name "New Marker", tooltip "Place a marker (N)") arms a normal marker. The ▾ part ("Choose marker type", `aria-haspopup="menu"`) opens the menu and shows the Slate selected fill while it is open. **Armed**, the whole button takes the soft armed fill (as the other armed tools) and keeps its divider; while a **delta** is armed the main label says what the next click places, "+ Δ from M1", and goes back to "+ Marker" when disarmed or the delta is placed. The ▾ menu: **Marker** `N` · separator · a muted "Delta from…" heading · **Selected (M2)** `Shift+N` · one row per normal marker (M1, M2, …). "Marker" arms a normal marker, "Selected (Mx)" a delta from the selected normal marker, an M row a delta from that marker. The key hints are read from the shortcut registry. With no normal marker "Selected" is disabled with "Place a marker first" under it (and no M rows); with a delta or nothing selected it is disabled with "Select a normal marker first". Arrow keys move through the rows, Enter picks, Esc closes and returns focus to ▾. Right-click a marker on the chart or in the list → "Add Δ from M1", "Move to peak", "Delete". **There is no Normal / Delta mode any more.**
  - **Search:** Peak · Next peak · Min · Next min (neutral actions; they move the selected marker, or place one if none) · `Dir L → R` / `Dir L ← R` (a normal tool button with a text label; it flips which way Next walks).
  - **Pane:** `Layout: Rows ▾` (opens numbered previews of the presets that fit the current count; others greyed with the reason) · + Pane · Fit all. Panes can also be dragged by their header onto another pane's edge.

Left to right: the **state sentence** ("Click: select · drag: move"; when armed, "Placing M2 · click a trace · Esc cancels", the only place the armed hint appears) · Target **Pane 1** · Trace **S21 · lna_board_rev3** (16-character short name) · X / Y of the mouse in axis units (mono; on a Smith pane Z and Γ) ……… 3–4 **mouse hints** that change with the pane type and the armed state ("Right-drag X zoom · Scroll Y scale · Ctrl+drag pan · Double-click fit") · **Local only** (shield icon; tooltip "Your files are read in this browser; nothing is uploaded") · **Feedback** (speech-bubble icon + word, quiet) · **Settings** (gear, neutral) · **?**.

**Feedback menu** (opens above the button): "Report a problem ↗" and "Suggest an idea ↗". Each opens `https://github.com/AlpGoXd/mergen-scope/issues/new` in a new tab with a pre-filled `title` and `body` (a short template: what happened / what you expected, or the idea; plus app version, browser and OS from `navigator.userAgent`). Never include file names, data or anything from the workspace. Footer note in the menu: "Needs a GitHub account. Adds the app version, browser and OS; never your files." GitHub only, no email. The app itself sends nothing (privacy rule): it only opens a link. The same two links appear in the "?" sheet footer and in Settings › About.
Small windows: hints hide first, then "Local only", "Feedback" and "Settings" become icons, then the trace name.

**"?" sheet** (opens above the button, or Shift+/; same list in Settings › Keyboard shortcuts):
- Mouse: right-drag X range zoom · scroll Y scale (Smith: zoom both) · Shift+scroll Y offset · Ctrl+scroll X zoom around the cursor · Ctrl+drag or middle-drag pan (X moves the linked group, Y only this pane) · double-click fit all · click a marker tag to select · right-click a marker for its menu.
- Keyboard (13 Nov: one registry, `src/domain/shortcuts.ts`, binds the keys and renders Help; M / S / L / P, [ / ] and F were retired; keys never fire in a text field): Ctrl+O open · Ctrl+S save workspace · Ctrl+Shift+E export… · Ctrl+Shift+C copy target pane as image · Ctrl+Shift+S download target pane as image · Ctrl+, App settings · Shift+/ Help · N new marker · Shift+N Δ from the selected marker · Space fit the target pane · Backspace previous zoom · Esc cancel or close · Delete remove the selected marker or line · ← / → move the selected marker one point · Ctrl+Z undo · Ctrl+Y and Ctrl+Shift+Z redo.
- Footer line: "Mergen Scope · version · About · Feedback on GitHub ↗ · Your files never leave this browser."


- Four sections in this order: **Files → Traces → Markers → Lines**. One scroll for the whole panel; the header of the section you're in sticks to the top. Section header (26 px): ▾ name, count, ⋯ menu with the "all" actions (Files: Close all files… with Undo, then after a separator the danger item Clear workspace… (files, markers, lines and zooms; undoable; disabled with "Nothing to clear") · Traces: Show all / Hide all · Markers: Remove all · Lines: Remove all). Click the header to collapse; remembered as a preference. Only Files has a button: **Open…**. An empty section shows one muted line saying where its items come from.
- No file open: the panel is one drop zone ("Drop files here", formats, Open… and Load demo, "Files are read in this browser; nothing is uploaded").
- **File row (C03):** 26 px; format badge (mono, neutral, 30 px) · name (shortened in the middle, full name and summary on hover) · for network files a **Matrix** toggle (▾ closed neutral, ▴ open in Slate; open state remembered per file, also in workspaces) · ⋯ · ×. Multi-column CSV: **Columns ▾** with a checklist. A single-trace file whose trace was deleted: dashed border and a **Plot** button. ⋯ menu: Info · Replace file… · Edit columns… (CSV only) · Rename · Show all / Hide all (multi-trace files) · Remove file… (danger text). Removing asks first only if the file made more than one trace or has markers. Parsing: 2 px accent bar along the bottom plus a percentage. Error: Danger tint, reason in the tooltip, "Fix…" opens the wizard or Replace file….
- **Matrix (C04):** under the file row. Family `S · Y · Z · ABCD` (ABCD only for 2-port files, otherwise greyed "2-port only"). **Plot as** for S: `dB · Mag · Phase · Re · Im`; Y, Z, ABCD have no dB (Mag default); **More ▾** holds VSWR, Return loss (both Sii only, greyed on Sij) and Group delay. **No Smith in Plot as** (Smith is a pane type). ≤ 8 ports: a labelled grid of tinted cells (label size follows the cell width, 12 → 9 px); > 8 ports: a list picker (row, column, + Plot; plotted parameters as removable chips; indices ≥ 10 written "S12,3") with "Grid…" opening the full grid in a popover. Quick picks for 3+ ports: All Sii · All Sij · Lower ◣ · Clear (danger ink). **The matrix only adds** (10 Nov): pick Plot as, click a cell, and a new trace "S11 · dB" goes into the target pane; another view adds another trace. A small number on a cell counts the traces made from it; hovering lists them with their panes. An exact duplicate in the target pane highlights the existing trace instead of adding one. On a Smith target, Plot as is ignored and only Sii cells can be added (the others are greyed with the reason). Tooltip says what a click will do ("Add S11 · dB to Pane 2 (target)"). Keyboard: arrows move, Enter/Space adds. **The Traces list shows and removes traces**: no dots, no "plotted" fill.
- **Info (C05):** opens under the file row (with the Matrix if both open, Matrix first). Header "Info" with **Table / Raw** switch and Copy. Table: the fields exactly as parsed, no grouping, values formatted with the number rules. Raw: the header text as in the file. Copy puts "key: value" lines on the clipboard. No metadata: "No header fields in this file".
- **Trace row (C02):** a tiny title row (10 px, muted) "Name · Interp · Pane". Row: checkbox (show/hide) · swatch (hollow when hidden; carries the trace's symbol when colours repeat) · name (= the file name, shortened in the middle; double-click to rename) · interpolation chip (`Auto · Exact · Lin · Near · Prev · Next · Cub`, opens a menu with one-line explanations and "Apply to all traces from this file") · **pane badges** (P1, P2 …; click opens a "Show in" checklist of panes; same-unit panes only, others greyed with the reason) · ×. Second line (subtle) only when needed: "S21 · dB" for network traces, the column name for CSV. Created traces nest under their parent with └ and ƒ; their name is the operation ("smoothed · SG 7", "A − B"). Selected: 1.5 px border in the trace colour. Hover shows a drag handle; hidden traces grey out and hide their markers.
- **Marker item (C01):** 28 px line 1: label chip (normal = filled in the trace colour; delta = outlined, with a light tint of its trace hue) · editable X input (mono) · Y value · ×. Line 2: trace name (file · parameter; file shortens first), pane badge(s), "● snap" or "≈ interp". Deltas stay in creation order (no nesting); line 2 says "from **M1 ▾** · at 2.449 00 GHz" (the chip changes the reference; nothing moves). Hovering a delta highlights its reference row and the reverse. If the reference is deleted, the delta becomes a normal marker at its absolute position.
- **Line row (LL-2, board 37-P4c; replaces line linking):** a reference line works like a trace: one line, one row, shown in one or more panes. Row: dashed neutral label (V1, H1) · editable value · pane badges (P1, P2; click opens the same "Show in" checklist as a trace row, panes with another X unit greyed with the reason, Undo on every change) · ×. Line 2: "Shown in P1, P2 · 3 crossings · List…" (List… adds a Threshold crossings card "V1 crossings" in Analysis, grouped by pane; each pane counts its own crossings and the row adds them up; "off view in P1" when a pane shows the unit but not the value). No link icon. A line shown in no pane stays in the list as "not in a pane" ("Pick a pane from the badges to show it"), like an unplaced trace. **Closing a pane** works like it does for traces: the line's copy in that pane is dropped, and if it was the line's only pane the line moves to the nearest compatible pane (same X unit for V lines, same Y unit for H lines; visual order, the previous pane first); only when no compatible pane exists does it become "not in a pane" (decided 10 November, board 37-P4c step 07). **Placing:** a V or H line is created in the clicked pane only, at the cursor (a V line at the cursor's X value, an H line at its Y value). Nothing is ever added automatically: not to panes whose X axis is linked, not to new panes. A line is shown in more panes only when the user ticks them in Show in. **H lines** belong to exactly one pane (Y is never shared); their single badge shows the tooltip "H lines belong to one pane" instead of a menu. **Chart:** a line shown in more than one pane is labelled "V1 · 2" (pane count); hovering or selecting one copy lights every copy in the accent colour, together with its row; dragging any copy or typing the value moves all copies; unticking a pane (or right-click "Remove from Pane 1") removes only that copy; × on the row, Delete or the context menu deletes the line everywhere, with Undo; right-click on a line or its label offers Show in ▸ · Edit value… · List crossings · Remove from Pane N · Delete V1. A pane that shows the line's unit but not its value shows an edge tag on the nearest edge ("V1 2.400 GHz ›"); clicking it pans that pane to the line.

- **Zoom and pan:** as in the "?" sheet. Cartesian: right-drag X range, scroll Y scale, Shift+scroll Y offset, Ctrl+scroll X zoom around the cursor, Ctrl+left-drag or middle-drag pan, double-click / Fit = fit all, Space fits the target pane, Backspace previous zoom (one gesture per step).
- **Chart canvas (P1):** grid and 0 line as in section 3; ticks JetBrains Mono 11 px muted; precision follows the zoom step; unit written once (Y unit above the Y ticks, X unit at the end of the X axis); no axis titles unless a pane holds traces with different units (then Y titles appear). Selected trace +0.5 px. **Cursor card (K-B2):** follows the cursor, flips to the left near the right edge; one row per visible trace (swatch, value, unit, short name) in the same order as the dots; the X value as a tag on the X axis. **Short names (16 characters):** 1 a renamed file wins; 2 drop the extension; 3 drop the start all traces share (only at `_ - .` or space, keep ≥ 4 characters, show a leading "…"); 4 network traces keep their parameter ("amplifier…sweep · S21"), created traces show their operation ("ƒ smoothed"); 5 still too long: cut the middle, keep whole words from both ends.
- **Markers and lines on the chart (P2, M-D):** glyph 10 px in the trace colour with a 1.5 px halo in the chart background (● normal, ▲ peak, ◆ delta). Tags (mono 11): filled for normal, outlined for delta; 4 px above the glyph, flipping below near the top edge; if two tags would overlap the later moves a row. Unselected markers show only their name; the selected marker adds its Y to the tag, gets a solid 2 px ring, and its X becomes a tag on the X axis with one dotted guide. A selected delta shows its Δ ("D3 Δ −37.9 dB", axis "Δ −100.0 kHz") and a dashed L bracket from its reference. Reference lines: tags inside the plot (V along the top, H at the right edge); hollow dots in the trace colour where a line crosses a trace. Selection is shared with the marker list.
- **Smith pane (P5):** own SVG renderer (`SmithChart.tsx`, no library); Recharts stays for Cartesian.
  - Grid: resistance circles 0.2 / 0.5 / 1 / 2 / 5 and reactance arcs ±j0.2…±j5 in `--border`, outer circle and real axis in `--border-strong`. Labels mono 10 muted with a background halo, never rotated: resistance values on the real axis at the left edge of each circle; reactance outside the rim, +j top, −j bottom; 0 and ∞ at the axis ends. Zooming adds lines (0.1, 0.3, 0.7, 1.5, 3) to keep them 40–80 px apart; labels follow to where an arc leaves the view; if two labels overlap the smaller value goes first. Normalised by default ("+j0.5"), Ω optional (× Z0).
  - Grid setting `Z · Y · Z+Y`: Y = the same grid rotated 180°; the trace and markers never move (the point is Γ). Z+Y: Z solid, Y dashed and lighter.
  - Accepts reflection parameters only (Sii of any network file, also Z11 / Y11 converted with the file's Z0). Dragging a transmission parameter or a non-complex trace over a Smith pane dims it with the reason; releasing does nothing. |Γ| > 1 is shown: the view grows, the area outside the unit circle gets a light Warning tint and a dashed edge.
  - Direction (D-A, default): hollow dot at the start, filled dot at the end, each with its frequency, chevrons every 1/5 of the on-screen length toward higher frequency. Settings: Chevrons · Ends · Off.
  - Markers store a frequency, like Cartesian markers; clicking takes the nearest sample in screen pixels. **Readout strip** (30 px at the bottom of the pane): swatch, name, short trace name, then per the Readout setting `Z · Y · |Γ|∠ · VSWR / RL` (defaults follow the grid), plus the equivalent L or C; `‹ 2 / 3 ›` steps through the pane's markers (also Tab / Shift+Tab). Fields drop from the right in a narrow pane. A delta shows Δf and ΔRL plus its own Z. Hover: nearest point with the cursor card (f, Z, |Γ|) and the r-circle and x-arc through it lit in accent.
  - Zoom: scroll zooms both axes around the cursor; Ctrl+drag / middle-drag pans; Space or double-click fits. One transform on the SVG group; strokes use `vector-effect: non-scaling-stroke`. Settings: the Grid section of the popover is replaced by Smith (Grid, Labels, Direction, Readout); "Apply to all Smith panes".
- **Table pane (R8):** a pane type that lists the traces of its pane as columns (X, then each trace with its unit), following the cursor: the row nearest the cursor is highlighted in Slate. It replaces the old Data tab and is the first pane type built after the registry.
- **Layouts (P6):** presets Rows (default) · Columns · 2 × 2 (exactly 4 panes) · 1 + side (main pane plus a stack on the right). Presets that don't fit the count are shown greyed with the reason. Resize by dragging the 8 px gap (divider turns accent, a tag shows "64 % · 36 %", other panes dim slightly; min 160 × 120; double-click = equal sizes; sizes remembered per layout). Drag a pane by its header onto another: "⇄ Swap with Pane 3". Names follow position (P1 is top-left) and P# badges update after a swap. Overlays fade in 120 ms; panes never animate their size.
- **Pane count:** 1–4 by default from one setting (`MAX_PANES`); nothing may assume 4. **Experimental:** App settings › Experimental › "Allow more than 4 panes (up to 8)", off by default, marked "not recommended". Above 4 panes only Rows and Columns are offered.
- **Drops on panes (P6 + D1):** dragging a trace row onto a pane **moves** it ("Move to Pane 2"); the source says "Already in Pane 1"; a pane of another X unit, or a Smith pane for a non-Sii trace, dims with a Warning message and the reason; a "+ New pane" strip appears under the panes while there are fewer than `MAX_PANES`. A new empty pane shows the pane types as large icons (Chart and Table now, Smith when it is built); dropping a file or a trace picks the type that fits, and the first trace sets its unit.
- **One trace in several panes (T-B):** a trace can be shown in up to one copy per pane (so up to the pane count). Same colour, same markers (a marker belongs to the trace and shows in every pane the trace is in). Added from the matrix (to the target pane) or from the trace row's "Show in" checklist. The × on a pane badge removes it from that pane only; the row × deletes the trace.
- **Removing a pane (P6, planPaneRemoval):** one pure function `planPaneRemoval(panes, traces, removedPaneIds) → { moves, unplaced }`, used by remove pane, the layout change and the type switch, with unit tests for every case. A trace is **never** moved into a pane of another X type. A trace that is still in another pane just loses this pane. Empty pane: removed, no dialog. All traces fit another pane: they move to the nearest pane of the same X type (above first, then below), toast "2 traces moved to Pane 1 · Undo". Some don't fit: a dialog lists each trace and where it goes; the rest stay in the trace list **without a pane** (dashed row, "—" badge, "not in a pane, drag onto one"), markers kept but hidden. Nothing is deleted.

- Holds only Analysis, closed by default. Adding an analysis or clicking the Analysis chip opens it; removing the last analysis or clicking the chip closes it. Header: "Analysis" (hue 310) · count · **+ Add analysis**.
- **Add analysis menu (A-1):** search box, Recent, then everything A–Z; the kind as the icon on each row (ƒ = Math, ruler = Measure); filter chips All · Math · Measure. Items that can't run on the target trace are greyed with the reason; open ones show ✓. Views (VSWR, return loss, group delay, phase) are not here; they are in the matrix.
- **Cards (AC-3):** a neutral card (1 px border, radius 6) with a **26 px header band in the faint Analysis tint**: kind icon · title · short source · ⋯ · ×. Body: source line (trace · file · pane), the generated settings form, results (big value in mono). No coloured left stripe. Measure cards: results, eye (show on chart), ⋯ = Create trace (if it has a curve), Copy results, Remove. **Math cards (10 Nov): adding one creates nothing**; the card holds the settings and **Create trace**, which makes the trace in the source trace's panes, nested under the source. The trace then follows its inputs and settings. There is no Live / Freeze toggle: ⋯ › "Freeze as a copy" makes an independent trace; removing the card keeps the trace as a frozen trace. Cards collapse to one row with a summary and can be dragged to reorder.
- **Architecture (R5):** three registries: data kinds, pane types, analysis tools. Each analysis is one module + one registry line with this contract: `kind` (math · measure · view) · `meta` (id, title, one-line description) · `appliesTo(trace)` (ok, or the reason) · `params` (a small schema the form is generated from) · `compute(inputs, params)` (pure, unit-tested, may run in a worker) · `outputs` (numbers · table · overlay · trace). Replace today's switch of hand-written cards and their pastel hex colours with this. Existing tools to port: noise PSD, IP3 / TOI, occupied bandwidth, channel power (gated to density units), peak table, range statistics, 3 dB / 10 dB bandwidth, threshold crossings, ripple / flatness, reciprocity / isolation, 2-port stability (K, mu1, mu2, |delta|), smoothing, A ± B / × / ÷, offset · scale. VSWR, return loss and group delay become views in the matrix.

## Detailed open flows, export and settings

The following requirements supplement the newer decisions above. Where implementation has changed, verify it against the open items in `deferred.md` before treating a requirement as complete.

### 5.6 Opening files (D1)
- Every way in follows one path: drop on a pane · drop elsewhere · Open… (top bar or Files header) · the empty app.
- What is it? A saved workspace → if something is open, ask "Open workspace '…'? It replaces the N open files, their traces, markers and panes. You have unsaved changes." [Cancel] [Save first] (Secondary) [Replace] (solid). Data files dropped together with a workspace are added after it. No merging of workspaces.
- Data file: if the layout is recognised by content with high confidence (R&S header, valid Touchstone option line), read it directly; otherwise the column wizard (C06).
- **Which traces appear:** single trace (.dat, one-column CSV) → its trace · .s1p → S11 dB · .s2p → S21 and S11 dB · 3 ports or more → nothing plotted, the Matrix opens with "Choose what to plot" · CSV → what the wizard marked as Y, or all numeric columns up to 8 when recognised without the wizard.
- **Where they go:** dropped on a pane → that pane; if its X unit doesn't fit, the drop is refused before release with the reason and where it can go. Opened any other way → the target pane if the unit fits, else the first pane with that unit, else a new pane (if under `MAX_PANES`), else the trace list "not in a pane" with the reason in the toast.
- Same file name already open → dialog "lna_board_rev3.s2p is already open. Replace it with the new copy? Traces keep their colour, panes and markers where the parameter still exists." [Cancel] [Open as a second copy] (Secondary, the copy gets " (2)") [Replace] (solid).
- Unsupported file → refused on the drop with a Danger message ("Can't open report.pdf · Mergen Scope opens .sNp, .dat, .csv, .txt and saved workspaces").
- Drop feedback is local: only the pane under the cursor (or a slim banner over the panes) lights up. Remove today's full-window dark overlay.
- After: one toast for the whole drop with Undo; files that fail stay in the list with their error row and are counted ("2 opened · 1 couldn't be read").

### 5.7 Column wizard (C06, W-A)
One screen: settings on the left (delimiter `, ; Tab`, skip rows, domain Frequency / Time with "Detected: … (confidence)", units for X and Y as menus, not ×1000 multipliers), live preview on the right with a role chip (X · Y · —) in every column header. "Will create 2 traces: … · CH1 (V), · CH2 (V)". Several files: "File 1 of 3", "Use these settings for the other 2 files", Skip file. Buttons: Cancel · **Add N traces** (solid). Errors (no numeric column, no X) disable the confirm with the reason as a message. **Edit columns…** opens the same wizard pre-filled with the file's real previous settings (fixes bug 13) and says what will happen to existing traces ("CH2 is no longer a Y column: its trace and 1 marker will be removed").

### 5.8 Export (P7)
- Two quick paths, no dialog: **Copy as image** (Ctrl+Shift+C, clipboard) and **Download image** (Ctrl+Shift+S), both with the last-used options; the toast offers "Options…".
- **Export dialog** (pane ⋯ → Export…, or top bar Export… with What = All panes): What (This pane · All panes · Pick…) · Format (PNG · SVG · PDF · TikZ · CSV) · Size (Screen · Slide · Paper 1-col · Paper 2-col · Custom px with 1× / 2× / 3×) · Theme (Print white · Dark · As app; default Print, with the last choice remembered) · Include (Title, Legend, Marker tags, Marker table, Ref lines, Date) · Title · Legend (Below (default) · Inside · Off) · Names (Full · Short 16) · file name pattern `{file}_{pane}_{date}`. Live preview. Buttons: Cancel · Copy (neutral) · **Save …** (solid). Remembers choices per format.
- The image is rendered again at the target size from the same SVG renderer (sharp at any size), never a screenshot. Never in the image: crosshair, selection rings, cursor card, header buttons, link chip. "All panes" keeps the layout and proportions with one title and one legend.
- **Paper presets (IEEE):** 1 column 88.9 mm (3.5 in), 2 columns 181.9 mm (7.16 in); text 8 pt (9, 10 one click away), serif default (Sans option), lines 0.5 / 0.75 / 1 pt, in mm and pt at final size. Axis titles on, pre-filled from units ("Frequency (GHz)", "Magnitude (dB)"). Print-safe lines: trace symbols default to **Always** in export (○ □ △ ◇ ▽ + × ☆, the same order as on screen), with dashes only here (solid ○, dashed □, dotted △), plus colour at L 0.50. Paper look: white background, black frame, light grey grid, no UI colours or tints, marker tags as plain labels with a leader line. PNG fallback at 600 dpi. PDF with embedded fonts and SVG as vectors.
- **TikZ / PGFPlots:** ready-to-paste figure (axes, grid, legend below, print-safe styles, marker pins, trace colours as named `\definecolor`s); options: wrap (figure + caption · tikzpicture only), width (`\columnwidth` · `\linewidth` · fixed), data (inline · .dat files zipped), points (all · 300 per trace), colours (trace · grayscale). "Copy as LaTeX" in the pane ⋯ menu.
- **Vector PDF:** jsPDF + svg2pdf.js, Paper presets, standard fonts, lazy-loaded. Use Times for paper text and Courier for monospaced text. The app loads the PDF modules from the same site only when saving a PDF.
- **P7 feedback update:** the centred dialog uses per-pane axis titles and legends. Ticks use plain numbers with units and narrow-span offsets in the titles. Paper defaults are 88.9 × 60 mm and 181.9 × 100 mm, with editable height, solid traces with symbols, and one optional figure title. TikZ has preview and code tabs, uses groupplots for Cartesian panes, and decimates only over 2,000 points. Import, confirmation and About use centred modal placement.
- **CSV:** visible X range or full data, all traces in the pane or visible only, include markers. Replaces today's "Export Visible CSV".

### 5.9 App settings (S1)
Footer gear (or Ctrl+,) opens a side sheet over the right panel (120 ms); charts stay visible and update live; Esc or × closes. Title "App settings · all panes, saved in this browser". Sections: **Appearance** (Theme Light · Dark · System; Size Compact · Comfortable · Large (default Comfortable); Neutral tint Slate · Stone · Zinc · Ocean · Moss · Purple · Pink · Ember (default Slate); Contrast Normal · High) · **Colours** (Palette Standard · Colour-blind safe uses Palette A; **Trace symbols** Off · When colours repeat (default) · Always) · **Experimental** ("Allow more than 4 panes (up to 8)", off, not recommended) · Keyboard shortcuts › · About › (version, licence Apache-2.0, GitHub link, the two feedback links) · Reset all to defaults. Ends with a hint that grid, markers, lines and Smith options are per pane (sliders icon). Saved in `localStorage`, never in workspace files.

### 5.10 Colours (22 Nov)

[Colour values](./colour-values.md) records the decided OKLCH values. Appearance offers Slate, Stone, Zinc, Ocean, Moss, Purple, Pink and Ember in two rows of four equal-width controls. The tint supplies the surface, plot, border, text, accent and selection tokens. Toolbar zones and trace colours have their own palettes.

Contrast offers Normal and High. High uses the separate high-contrast table, with text and background colours for small selected controls and the target header, with a 1.5 px text-coloured pane border. It uses 3 px focus rings, underlined links, clear matrix states, 2 px source lines, 2.5 px created lines and a full-strength chart grid. Reset restores Slate, Normal and Standard.

Colour-blind safe uses Palette A in the listed light and dark order. Sources take the next free slot. Created traces use the corresponding created colour of their parent source, have a 2 px line in normal contrast and always have an outline-only symbol from the existing set. The Trace symbols preference still applies to source traces and to all traces in Standard mode.

The Export dialog owns the Print, Dark and As app theme choice. Copy image and Download image use the last choice, defaulting to Print. Existing browser preferences migrate the previous App settings export theme into the dialog once.
