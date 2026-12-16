---
status: active
created: 2026-12-16
branch: feat/preflight-seed-fix
tier: strict
---

# Geometry check: push too-close sounds and receivers into the air

## Context
The simulation card's **Geometry check** flags a source or receiver that is too close to a surface, but the
user then has to drag it away by guesswork and re-check. Three checks fire:

| Code (origin) | Seeds | Threshold |
| --- | --- | --- |
| `seed_on_surface` (CA `geometry/report.py:190`) | sources + receivers | `PREFLIGHT_SURFACE_ERROR_DISTANCE_M` 0.05 m (error) |
| `receiver_near_surface` (CA `report.py:198`, ray tracing only) | receivers | `PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS` 0.5 m (warning) |
| `pffdtd_seed_clearance` (`simulation_preflight_service.py:189`) | sources + receivers | `PFFDTD_SEED_CLEARANCE_CELLS` × grid h (error) |

Outcome: each such issue carries a computed **fix**: the seed pushed to the air side by the minimum distance
(threshold + 1 cm). The issue list offers **Preview** (a ghost sphere and an arrow in 3D) and **Apply** (plus "Apply all").
Applying moves the sound spheres and receivers. A sound **linked to an object** stays glued to its surface: the
fix is stored as a **simulation offset** on the sound. While the sound is selected or hovered, a ghost and a dashed leader show
the simulated position, and the link toolbar offers Reset. So that an offset sound still plays its IR,
`SIMULATION_POSITION_MATCH_THRESHOLD` goes from 0.5 m to **1 m**, for both grouping and IR lookup.

User decisions (2026-12-16): sounds and receivers; margin threshold + 1 cm; 1 m for both grouping and IR
match; linked offset shown as a ghost only while selected/hovered.

Tier: **Strict** (`simulation_preflight_service.py`, serializer, persisted stores); plan reviewed on Fable against
the code. Branch `feat/preflight-seed-fix` in its own worktree. Size Large → copy this plan to
`docs/plans/2026-12-16-preflight-seed-fix.md` (`status: active`).

## Design

### Backend: compute the fix (preflight job only)
- **New util `backend/utils/seed_clearance.py`** (stateless numpy):
  `push_to_air(vertices, faces, normals, two_sided, point, clearance, target) -> PushResult | None`.
  - Vectorised closest point on every triangle (Ericson region test). CA's `point_triangle_distances`
    (`compas_acoustics/geometry/raycast.py:197`) computes the closest point but returns only distances, so the util re-implements it,
    prefiltered to faces whose AABB lies within `target` of the point.
  - Air direction per violating face (distance < target):
    - **One-sided** face: always `-normal`. The final normals point away from the air (confirmed:
      `orientation.py:3,223`, `prepare.py:341-342`). The push is `target - d` when the seed is on the air side and
      `target + d` when it is behind the face, so it is pushed through to the air side.
    - **Two-sided** face: `(p - c)/d`. When `d ≈ 0`, use the normal side with more free space.
  - Iterate up to `PREFLIGHT_FIX_MAX_ITERATIONS` times: move by the sum of the per-face pushes (this handles corners), then
    recompute. Accept only if the final min distance is ≥ `clearance` and the segment old → new crosses no face
    except those the seed started behind (CA `segment_crossings`, margin 0). Otherwise return `None` (the gap is too narrow).
- **Attach after conversion, in the preflight job only.** `analyze` also runs in the run workers
  (`hybrid_job.py:135`, `pffdtd_job.py:357`, `pyroomacoustics_worker.py:390`), and an attribute set on CA's
  `GeometryIssue` is lost through `asdict`. So:
  - `SimulationPreflightService.analyze` exposes `pffdtd_seed_clearance_m` on `PreflightAnalysis`
    (`_pffdtd_checks` returns it).
  - New `attach_seed_fixes(mesh, ctx, analysis)` in the service, called only from
    `services/simulation_preflight_worker.py` (after `:128`, before `build_preflight_payload`), sets
    `PreflightIssue.fix` on `analysis.issues`.
  - **Seed mapping** works per seed index (`ctx.seeds` is aligned with `analysis.seed_surface_distance`). An issue belongs to
    a seed when its code is one of the three, its `position` equals the seed's, and its title starts with
    `_label(meta) + " "`. Two seeds can share a position: directional `~d` sources, or a source on a receiver.
  - The fix uses the seed's largest triggered threshold, with `target = threshold + PREFLIGHT_FIX_MARGIN_M`.
    Without a fix, append "No automatic fix: not enough room between surfaces." to the issue's `detail`.
  - **Grid-listener points** (`receiver_kind == grid`, `simulationRequest.ts:141-148`) get no fix: they are not in
    `receiversStore`, and skipping them bounds the cost.
- **`models/schemas.py`**:
  - New `PreflightSeedFix {seed_id, seed_kind, from_position, to_position, moved_m, clearance_m}`.
  - `PreflightIssue.fix: PreflightSeedFix | None = None` (`~1549`).
  - The payload dumps issues with `model_dump()`, so `utils/preflight_payload.py` does not change.
- **`config/constants.py`**: `PREFLIGHT_FIX_MARGIN_M = 0.01`, `PREFLIGHT_FIX_MAX_ITERATIONS = 8`.

### Frontend: preview and apply
- **Types** `types/simulationPreflight.ts`: `PreflightSeedFix`, `PreflightIssue.fix?: PreflightSeedFix | null`.
- **Preflight store** `store/simulationPreflightStore.ts`:
  - Keep the checked request's `soundToPosKey` (`request.sourceSoundToPosKey`) on the entry.
  - Add `fixPreviewIssueId` and `previewFix(id | null)`.
- **Apply logic** `lib/acoustics/apply-seed-fix.ts` (pure planner plus a thin writer, unit tested):
  - `planSeedFixes(fixes, soundToPosKey, sounds, receivers)` returns the moves:
    - A **receiver** gets its new position.
    - For a **source**, `seed_id` is a posKey: every sound mapped to it moves by the same delta (`to - from`).
      An **unlinked** sound gets a new position. A **linked** sound (`config.entities[]` / `event.entity_index`) gets
      `simulation_offset += delta` on that event.
  - Writes go **through the stores only**. The sphere, the manager maps and the orchestrator follow on their own in
    `updateSoundSpheres` (`sound-sphere-manager.ts:357-390`); this is the same path as `handleResetPositions`
    (`AcousticsSection.tsx:1966-1999`).
    - Sounds: `useSoundscapeStore.getState().updateSoundPosition(soundId, pos)`.
    - Receivers: `useReceiversStore.getState().updateReceiverPosition(id, pos)`.
    - Offsets: the new `updateSoundSimulationOffset`, matched by card (`soundMatchesCard`, as at
      `soundscapeStore.ts:4231`).
  - **Undo**: all writes run synchronously in the click handler. One click is one interaction session, which
    commits one grouped undo step across stores (`undoRedoRegistry.ts:9-18`). The partializes already cover
    `soundConfigs`/`generatedSounds`/`soundscapeData` and `receivers`.
  - Apply is disabled with "Re-check first" when the entry is stale. After an apply, the existing `outdated` badge prompts the re-check.
- **UI** `PreflightIssueList.tsx` and `SimulationPreflightPanel.tsx`:
  - An issue with a fix shows "Move 4 cm into the air", a **Preview** toggle (it frames the camera on from/to) and **Apply**.
  - The panel header gets **Apply all fixes (n)** when n > 1.
  - An issue without a fix keeps its text.
- **3D preview** `lib/three/seed-fix-preview.ts` (new): a ghost sphere at `to` and an arrow `from → to`, with colours from
  CSS tokens (`getCssColorHex`).
  - It reuses the line helpers of `simulation-mesh-preview.ts` / `acoustic-paths-overlay.ts`.
  - It is driven from `components/scene/hooks/useSpeckleSimulationPreflight.ts`, whether or not "Show simulation
    mesh in 3D" is on.

### Linked sounds: simulation offset
- **Data**: `simulation_offset?: [x, y, z]` on the **event** (authoritative: reconcile positions events per
  `entity_index`, `reconcile-entity-links.ts:129`, so a multi-object card has several positions).
  - Frontend types `SoundscapeSoundEvent` and `SoundEvent`.
  - Backend `SoundscapeSoundEvent` in `models/schemas.py:449`: it ignores unknown keys, so without this the field is
    dropped on save.
  - Serializer: the event writer (`soundscape-serializer.ts` ~`:372-391`) and the restore (~`:741`). An old file without the field means no offset.
  - The share view needs no change (`share_filter.py:159` passes events through).
- **One helper for the simulated position**: `simulatedSoundPosition(sound)` / `soundsAtSimulatedPosition(sounds)`
  in `utils/positionKey.ts` (`position + simulation_offset`). Use it at every grouping and drift site so
  keys never diverge from the request:
  - `simulationRequest.ts:123`
  - `AcousticsSection.tsx:1781` (saved `simulationPositions`) and its drift check `:1810`
  - `useJobRecovery.ts:120`
  - `SimulationSummaryBar.tsx:84`
  - `directionalSources.ts:32`
  - `useSpeckleSimulationMismatch.ts:87-104` (otherwise an offset over 0.2 m paints the sphere red)
- **Lifecycle**:
  - The new store action clears the offset when the link changes: `handleDetachSoundFromEntity`
    (`soundscapeStore.ts:4116`, shared by Unlink, reconcile and scene-edit move) and re-linking. Reconcile
    re-centring a moved object also clears it, so the next check proposes a fix again.
  - User **Unlink** in the toolbar handler (`SoundLinkToolbar` `onUnlink`) folds the offset into the position first, so the sphere moves to the
    simulated spot and the simulation does not change.
- **Ghost while selected** `lib/three/simulation-offset-ghost.ts` (new): a hollow sphere at the simulated position and a
  dashed leader from the dome. It shows for the selected or hovered linked sound with an offset. For it, the link toolbar
  (`components/scene/SoundLinkToolbar.tsx`) shows "Simulated +4 cm off the surface · Reset".

### 1 m position match
- Set `SIMULATION_POSITION_MATCH_THRESHOLD = 1.0` (`utils/constants.ts:2399`), with the comment: sounds within one 1 m cell are simulated
  once, and a sound plays the IR of a simulated source up to 1 m away. Consumers: `positionKey.ts` default precision,
  `AudioOrchestrator.ts:1695-1722`, `grid-heatmap.ts:180,188`, `useSpeckleSimulationMismatch.ts:104`,
  `AcousticsSection.tsx:1801`, `ImpulseResponseUpload.tsx:774`, `pffdtd-free.ts:138`. The backend passes keys through verbatim.
- **Old saves**: they resolve through `ownKey` / the nearest-source fallback. Add a distance check to the `gridKey` shortcut
  (`AudioOrchestrator.ts:1705`); without it, a new 1 m key can hit an old row about 1.3 m away.
- Tests: `positionKey.test.ts:28-31` (`pos_1.00_2.50_0.50`) and `grid-heatmap.test.ts` (check). Rules and docs that state
  0.5 m: `acoustic-results.mdc`, `sound-rendering.mdc`, `frontend-ux.mdc`, then `sync_claude_rules.py`.

## Steps
1. [ ] Create the branch and worktree `feat/preflight-seed-fix`; copy the plan to `docs/plans/`.
2. [ ] **Backend fix** (failing tests first). Files: `utils/seed_clearance.py`, `services/simulation_preflight_service.py`,
   `services/simulation_preflight_worker.py`, `models/schemas.py` (PreflightSeedFix and the event `simulation_offset`),
   `config/constants.py`. Tests: new `tests/test_seed_clearance.py`, plus cases in `tests/test_simulation_preflight.py` /
   `tests/test_pffdtd_preflight.py` (reuse `_box`/`_Scene`/`_analyze`, `tests/test_simulation_mesh.py:31-63`):
   - A seed 2 cm off a wall gets a fix to 6 cm, and the re-analysis is clean.
   - A seed in a corner is pushed off both walls.
   - A seed behind a one-sided wall is pushed through to the air side.
   - A seed in a 6 cm gap gets no fix, and the detail says why.
   - A receiver with ray tracing is pushed to 0.51 m.
   - A PFFDTD seed is pushed to 3 h + 1 cm.
   - A source and a receiver at the same position each get their own fix.
   - A grid point gets no fix.

   Runs in parallel with step 3.
3. [ ] **1 m threshold**: the constant, the `gridKey` distance check, the tests and the rules above. Runs in parallel with step 2.
4. [ ] **Frontend preview and apply** (after step 2's schema): the types, the preflight store, `lib/acoustics/apply-seed-fix.ts`
   and its `.test.ts`, `PreflightIssueList.tsx`, `SimulationPreflightPanel.tsx`, `lib/three/seed-fix-preview.ts` and
   `useSpeckleSimulationPreflight.ts`.
5. [ ] **Linked offset** (after step 4's planner):
   - The event types, the store setter and the clearing in the link actions.
   - The serializer, with a round-trip test.
   - The `simulatedSoundPosition` helper at the sites listed above (with a test in `simulationRequest.test.ts`).
   - Unlink folding, `lib/three/simulation-offset-ghost.ts` and `SoundLinkToolbar.tsx`.
6. [ ] **Docs**:
   - `acoustic-sim.mdc` § Geometry Preflight (fixes), then `sync_claude_rules.py`.
   - `persistence.mdc`: a note on the event `simulation_offset`.
   - A glossary row "seed fix", only if you say yes.
7. [ ] Verify, run `/code-review` (Strict tier), push a draft PR and turn on Auto-fix.

## Verification
- **Backend** (`backend/`):
  - `$PY -m ruff check` on the changed files.
  - `$PY -m pytest tests/test_seed_clearance.py tests/test_simulation_preflight.py tests/test_pffdtd_preflight.py -q`.
  - vulture and `scripts/check_api_surface.py`.
- **Frontend** (`frontend/`):
  - `tsc --noEmit`.
  - `vitest run` on the `apply-seed-fix`, `simulationRequest`, `positionKey`, serializer, `pffdtd-free` and grid-heatmap tests.
  - `knip --no-progress`.
- **Docs**: `check_doc_paths.py`, `gen_code_map.py --check` (after `git add`), `sync_claude_rules.py --check`.
- **Live checklist for you**:
  1. Put a sound 2 cm from a wall and run Check geometry. Preview shows the ghost and the arrow; Apply moves the sphere; Re-check is clean.
  2. Do the same with a sound linked to a wall. The sphere stays on the dome; selecting it shows the ghost and "+6 cm", and Reset clears it.
  3. Put a receiver near a wall with ray tracing on.
  4. Ctrl/Cmd+Z undoes an Apply in one step.
  5. Save and reload: the offset is still there, the sphere is not red, and the linked sound still plays its IR.

## Risks
- **Grouping**: moving one sound of a posKey group moves the whole group by the same delta. Regrouping at 1 m may
  change which sound represents a group; the next check flags it if needed.
- **1 m cells**: dense scenes get fewer distinct simulated sources. This is intended, but new runs differ from old ones
  for sounds 0.5–1 m apart.
- **Narrow rooms**: a `receiver_near_surface` fix is impossible in a room narrower than about 1 m, and is reported as "no automatic fix".

## Log
- 2026-12-16: plan approved (scope, margin, 1 m, ghost-while-selected chosen by the user); Fable review folded in.
