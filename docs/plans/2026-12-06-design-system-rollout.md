---
status: active
date: 2026-12-06
---

# Design system rollout

Source of truth: the design system artifact "Sound is blue"
(<https://claude.ai/artifact/SsqP6rWAq2PpFcry8aEucf>), sections *Decisions* and *From design system to code*.
This file was written from that artifact on 2026-12-06; if the two differ, the artifact wins.

Each step is one pull request, smallest and safest first. Tier: Flexible (styling) unless a step says otherwise.

## Settled decisions the steps implement

- One blue (`--color-primary`), never tinted; `--color-info` and the dark light-blue `#8fa1ff` are retired.
- One yellow, `--color-accent`: the pointer (suggested slider values, the listener, highlights, callouts).
  `--color-warning` and `--color-receiver` take its value. In dark, emphasis text is the yellow.
- Surfaces over the viewer are frosted; the blue is frosted by alpha only (`--blue-glass-*`).
- Two nesting levels at most: card, then control.
- Sizes: controls 24 px, the card action 28 px, chips, tags and icon buttons 20 px. Type in whole pixels,
  9 to 13. Blocks 4 px apart.
- Errors: red border and tinted notice, no bar on the left edge.
- Dark cards: `--color-surface` `#16171a`, `--color-text-3` `#85888f`.

## Steps

| # | Step | Scope | Status |
| --- | --- | --- | --- |
| 1 | Tokens | `globals.css`: accent, glass, radius and height tokens; dark fixes; retire info and the light blue; warning and receiver point at the accent. `ui-conventions.mdc` to the 4 px rhythm. | done (branch `ui/design-tokens`) |
| 2 | Card | Frosted blue instead of the mix, no error bar, settings directly on blue, the icon-button set (reduce, close, stop) and the run-progress button. | done (branch `ui/ds-card`) |
| 3 | Controls | One height per kind; the yellow half-disc on sliders; whole-pixel type; `:focus-visible` ring on range sliders and native checkboxes. | done (branch `ui/ds-controls`) |
| 4 | Hover family | One component for labels, shortcut tips and help cards. | done (branch `ui/ds-hover`) |
| 5 | Simulation widgets | MaterialList and BandEditor, ColorScale with the scale setting, the result charts, the reverberation meter. The crossover band keeps its place and takes the rising-sun marker. | done (branch `ui/ds-sim-widgets`) |
| 6 | Identity | Final sphere artwork, favicon set, hover levitation. The wordmark keeps its current colour until the open decision (LogoLab) is settled. | done (branch `ui/ds-identity`) |
| 7 | Docs | The doc site, one content entry per simulation type and parameter, loops, and the help cards reading from it. | done (branch `ui/ds-docs`); loops and posters still to record |
| 8 | Review round 1 | The user's notes after running the stack: yellow highlights on blue cards in light theme, reduced vs muted look, compact shoebox card, one hover family everywhere, ray-tracing settings order, simulated values in the reverberation meter, compare simulations in the band chart. | done (branch `ui/ds-polish`) |

## Step 1 notes (what replaced the info blue)

| Use | Before | After |
| --- | --- | --- |
| Info text (badge, notice tag, toast, notification mark, "isolated" chip) | `--color-info` | `--color-blue-text` on `--color-blue-tint`, border `--color-primary` |
| Info fills and marks (severity dots, notice bar, 3D issue markers, bounding-box wireframe, auralization toggle) | `--color-info` | `--color-primary` |
| Categories that need a hue of their own (double-sided surfaces, uploaded sounds on the timeline) | `--color-info` | `--color-material-start` |
| Reflection-order cycle of the acoustic paths | six colours | five (info dropped) |

Tokens added for later steps carry `/* keep: rollout step N */` in `globals.css` so the unused-token check
passes; remove the comment when the step that uses the token lands.
