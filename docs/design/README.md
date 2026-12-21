# Mergen Scope design

How the app looks and behaves, one small module per area. Start with [principles](principles.md): where a module disagrees with it, the principles win.

## Modules

| Area | Modules |
|---|---|
| Rules | [Principles](principles.md) |
| Look | [Colour](look/colour.md) · [Colour values](colour-values.md) · [Type, size and spacing](look/type-and-size.md) · [Controls](look/controls.md) · [Messages and motion](look/messages-and-motion.md) |
| Shell | [Top bar](shell/toolbar.md) · [Left panel](shell/left-panel.md) · [Analysis panel](shell/analysis-panel.md) · [Footer, settings and help](shell/footer-and-settings.md) · [Keyboard and mouse](shell/keyboard-and-mouse.md) |
| Panes | [Layout](panes/layout.md) · [Chart](panes/chart.md) · [Smith](panes/smith.md) · [Polar](panes/polar.md) · [Table and Results](panes/table-and-results.md) · [Eye](panes/eye.md) |
| Features | [Markers and lines](features/markers-and-lines.md) · [Touchstone](features/touchstone.md) · [Analysis tools](features/analysis-tools.md) · [Eye diagram](features/eye-diagram.md) · [Equalizer](features/equalizer.md) · [Export](features/export.md) · [Devices](features/devices.md) |
| Flows | [Opening files](flows/opening-files.md) · [Import wizard](flows/import-wizard.md) · [Workspaces, history and demos](flows/workspaces-and-history.md) |

To read it all as one page, open [design.html](design.html) in a browser. It is generated: after editing any module, run `node scripts/build-design-docs.mjs` (a unit test fails if you forget).

Planned work is in the [roadmap](../plan.md). The user guide is [separate](../guide/README.md).

Plans: [Plugin system](plugin-system.md) (plugins, the planned app API, live traces, roadmap).

## What belongs in a module

- **Rules and contracts:** what must stay true, and why.
- **Behaviour you cannot guess** from using or reading the code.
- Where the code and tests are.

Not here: every control, label and pixel size (the code is the reference), roadmap items, build history, or dated decision logs.

## Keeping it true

- A change that alters a rule or behaviour edits its module **in the same commit**.
- Rewrite the sentence; do not append "newer, overrides above".
- One fact lives in one module; others link to it.
- A new area gets a new module and a row in the table.
- Keep a module to about one screen. If it outgrows that, split it.
