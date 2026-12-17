---
status: done
created: 2026-12-17
branch: ui/simulation-card-steps
tier: standard
---

# Simulation cards: one step flow (Setup → Check → Run → Results)

## Context
The hybrid card has four steps (`HybridSteps.tsx`, `HybridCheckPanel.tsx`) wired through `isHybrid` branches in
`AcousticsSection.tsx`. The ray-tracing and wave-based cards use the older flow: settings in the Card's settings
section with Regenerate, the geometry check inline (`SimulationPreflightPanel`) or only a voxel preview, progress
in the footer. Goal: the three cards share one UI, UX and codebase.

## Decisions (user, 2026-12-17)
1. Run flow as hybrid on all three cards: Setup's button is "Check geometry", the Check step starts the run.
2. Wave-based Check = geometry check (engine `pffdtd`: grid size, GPU memory, runtime, seed clearance) + voxel
   preview, as hybrid's Check.
3. Setup restyled like hybrid's, showing only what each card needs (no GPU info on ray tracing, crossover band on
   hybrid only).

## Design
- `lib/acoustics/simulation-steps.ts` (pure, tested): which step shows, the furthest reached, the clickable steps.
- `SimulationSteps.tsx` (was `HybridSteps.tsx`): `SimulationStepBar`, `SimulationRunStep`, `SimulationRerunPrompt`.
- `SimulationCheckPanel.tsx` (was `HybridCheckPanel.tsx`) for every card; `SimulationPreflightPanel.tsx` deleted.
- `hooks/useSimulationCardSteps.ts`: per-card step and run signature, open-check / run / re-run.
- Card: no settings section / Regenerate for engine simulations, `runProgressInBody`, "Check geometry" on Setup.
- Every run start (Run anyway, outdated notice, re-run queue) goes through the same run handler.
- Setup forms: one shared ray-controls component (ray-tracing card + hybrid rays part), "Simulation settings" label.

## Steps
- [x] 1. Step logic + vitest
- [x] 2. Generalise the step components, delete `SimulationPreflightPanel`
- [x] 3. Wire every engine card through the hook; wave card gets the geometry check
- [x] 4. Ray-tracing Setup restyle, shared ray controls (subagent)
- [x] 5. Wave Setup: voxel preview moves to Check, "Simulation settings" label
- [x] 6. Docs (`acoustic-engines.mdc` Steps section, MAP), gates (tsc, vitest, knip)
