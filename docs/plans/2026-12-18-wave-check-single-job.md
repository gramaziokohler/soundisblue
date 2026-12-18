---
status: active
created: 2026-12-18
branch: feat/wave-check-single-job
tier: strict
---

# Wave-based card: one Check job, one progress bar, voxelisation last

## Context

On the wave-based card (`config.type === 'pffdtd'`), pressing Check starts two separate cpu-light jobs:
the geometry check (`/api/simulation/preflight`, variant `pyroomacoustics_preflight`) and the voxel
preview (`/api/pffdtd/voxel-preview`, variant `pffdtd_voxel_preview`).
- Both call the same mesh preparation (`SimulationMeshService.prepare`), so the mesh is prepared twice.
- The results disagree in places. For example, the geometry check measures seed clearance to the
  triangles, while the preview measures it to the voxel boundary nodes.
- The geometry check still reports checks that mean nothing for a wave run: ray-walk leak fractions,
  topology, and a blocked direct path.
- Start waits only for the geometry check. The voxel errors never block the run.
- The UI shows two panels, each with its own progress bar and its own signature (the voxel signature
  ignores `precision`).

Goal: the wave-based card runs **one job**, shown as **one progress bar** with the same UI as the
ray-tracing check. The job prepares the mesh once, runs only the checks that matter for a wave run, and
voxelises last. The mesh results appear as soon as they are ready, and the grid results are added when
voxelisation ends. Each fact has a single source: when the grid has measured something, the grid answers
it. Start waits for the whole job, and voxel errors block the run.

The hybrid card and the during-run "Preview voxels" are unchanged: both keep `/api/pffdtd/voxel-preview`.

Tier: **Strict** (`simulation_preflight_*`, `pffdtd_*`, the workers). Branch `feat/wave-check-single-job`
in its own worktree. Write a plan copy in `docs/plans/2026-12-18-wave-check-single-job.md`, write the
failing tests first, run `/code-review` before publishing, and use a Problem/Solution/Validation commit
body.

## Which checks a wave run keeps

The set lives in `config/constants.py` as `PREFLIGHT_WAVE_*` code sets, applied in
`simulation_preflight_service.analyze` when `engine == pffdtd`.

| Keep (from the mesh, shown early) | Replaced by the grid (shown at the end) | Dropped for wave |
| --- | --- | --- |
| `seed_outside`, `seed_inside_object`, `unassigned_material`, `skipped_faces`, `model_units`, `flipped_faces` / `orientation_conflict` / `two_sided_surfaces` (they decide the absorbing side), `pffdtd_grid` / `pffdtd_grid_too_large`, `pffdtd_directional_*`, `pffdtd_oblique_walls`, `pffdtd_band_limited` | `sound_leak`, `leaking_hole`, `seed_leaky` → `pffdtd_leak`; `no_acoustic_path` → `pffdtd_receiver_unreachable`; `seed_on_surface` and the triangle `pffdtd_seed_clearance` → the grid's `pffdtd_seed_clearance` / `pffdtd_seed_on_boundary`; plus `pffdtd_material_lost`, `pffdtd_voxel_asymmetric`, `pffdtd_seed_outside_grid` | `open_edges`, `non_manifold`, `closed_not_welded` (topology does not matter on a grid), `direct_path_blocked` (waves diffract), `ism_cost`, `receiver_near_surface` (already off) |

Coherence rules:
- **Fallback for leaks.** When the grid skipped its leak check (`leak_check.done == false`: above
  `PFFDTD_PREVIEW_MAX_LABEL_NODES`, or the voxel step failed), the ray-walk `sound_leak`, `leaking_hole`
  and `no_acoustic_path` are kept. Each one gets a note that the grid did not check it.
- **Seed fixes.** The "move it" fix (`push_to_air`, margin = clearance) is still computed from the mesh.
  It is attached to the grid's clearance or on-boundary issue for the same seed, so the Apply-fix buttons
  keep working.
- **One code, one issue.** One `pffdtd_seed_clearance` per seed, measured on the grid.

## Backend

1. **`services/simulation_preflight_worker.py`, `run_simulation_preflight`, branch `engine == pffdtd`.**
   The rest of the worker is unchanged for the other engines. The steps:
   - Load the geometry (0–15).
   - Prepare the mesh once with `prepare_pffdtd_mesh` (`services/pffdtd_job.py:251`) (15–35).
   - Run `analyze` with the wave filter, then `attach_seed_fixes` (35–45).
   - Write the payload file with the mesh issues, then publish a progress `partial`:
     `{"stage": "mesh_checked", "summary": {...}}`.
   - Stop before voxelising when the mesh issues include `pffdtd_grid_too_large`, `seed_outside` or
     `pffdtd_directional_*` errors, or when `pffdtd_available()` reports the engine missing (that case
     adds an info line).
   - Otherwise voxelise (45–98) through a new shared helper (step 2), with `warm_seed` set as today so
     the run that follows hits the voxel cache.
   - Merge the grid problems into the issues (step 3), then rewrite the payload. The result adds
     `voxel_preview_id` (= the preflight id) and the merged `n_errors`, `n_warnings` and `n_infos`.
2. **`services/pffdtd_preview_job.py`.** Extract the body of `run_voxel_preview_from_geometry`, from
   `build_scene` to writing `pffdtd_preview_<id>.json/.bin`, into `voxelise_prepared_mesh(mesh, ...)`.
   It takes an already prepared mesh and a progress range. Both the old preview route (hybrid, during a
   run) and the new branch call it.
   - Add an optional `progress_range=(lo, hi)` to `run_pipeline_job` / `_run_pipeline`
     (`pffdtd_job.py:136`), so the pipeline's 0–100 maps onto 45–98 and keeps the stage text.
3. **`services/simulation_preflight_service.py`.** Add `merge_grid_problems(issues, preview)`. It turns
   each voxel problem into a `PreflightIssue` (severity, code, title, detail, position(s), radius), drops
   the mesh codes the grid replaces (applying the fallback above), and moves seed fixes onto the grid
   issues.
4. **Timeout and queue.** Check the timeout of the `pyroomacoustics_preflight` variant in
   `constants.py`. Voxelising a large grid can take minutes, so raise it for wave checks (e.g. reuse the
   preview's timeout). Check that the CPU child can start the pffdtd subprocess for this variant; the
   preview variant already does this from the same runner (`workers/cpu_runner.py:56`).
5. **No new route.** Leave `routers/simulation_preflight.py` as is. The voxel files are served by the
   existing GETs `routers/pffdtd.py:371/376` under `voxel_preview_id`. Check that those GETs resolve
   files written by the preflight job (same folder, `PFFDTD_PREVIEW_DIR`, scoped by space).

## Frontend

1. **`store/simulationPreflightStore.ts` `runPreflight` polling.**
   - Read `partial` from the status (`getSimulationPreflightStatus` in `services/api.ts:1325`; add
     `partial` to its type).
   - On the first `stage === 'mesh_checked'`, fetch the payload once and store it with the new entry
     flag `phase: 'voxelising'`. The issues are shown while the bar keeps running.
   - On `done`, refetch the payload, which now holds the merged issues. When the result has
     `voxel_preview_id`, call a new `pffdtdVisualsStore.adoptVoxelPreview(configId, previewId, signature)`.
     It fetches the payload and points through the existing API methods (`api.ts:1733/1747`) and sets
     the entry `done`, with the existing `autoShow` / overlay behaviour.
2. **`components/layout/sidebar/acoustics/SimulationCheckPanel.tsx`.**
   - One `ProgressBar` (label "Wave check"), driven by the job's progress and stage text. It covers
     loading, preparing, checking, then "Voxelising the grid…", with the same Cancel.
   - Under it, once the mesh is checked, the issues list (`PreflightIssueList`) and a muted row "Grid
     checks pending…" until done.
   - When done, the issues are listed once, merged and sorted by severity. The grid line (h, nodes, GPU
     memory, runtime per source), the material legend and a "Show voxels / Hide voxels" toggle sit in the
     same collapsible "Details" section.
   - These pieces come from `PffdtdVoxelPreviewPanel.tsx`: extract its grid summary, legend and toggle
     into a small `PffdtdVoxelDetails` component, and keep the panel for the hybrid card.
3. **`components/layout/sidebar/AcousticsSection.tsx`.**
   - For `pffdtd`, `runPreflightForCard` no longer calls `ensureVoxelPreview`, and the separate
     `voxelPreview` prop is dropped.
   - `checking` already covers the whole job, so Start waits for voxelisation.
   - `checkAndDispatch`'s `n_errors > 0` now includes the grid errors.
   - The voxel signature for wave cards becomes the preflight signature, which fixes the `precision`
     mismatch.
4. **Run-time grid problems.** `PffdtdRunProblems` is unchanged; the run still reports what it sees.

## Tests (failing first)

- `backend/tests/test_pffdtd_preflight.py`:
  - A wave preflight on an open shoebox returns `pffdtd_leak` and no `sound_leak`.
  - A wall-hugging listener gets one grid `pffdtd_seed_clearance`, with a fix.
  - With `leak_check.done == false`, the ray-walk leak is kept.
  - `prepare` is called once (spy).
  - A partial `mesh_checked` is written before the voxel step.
  - Mark the tests `skipif` without the pffdtd env, as `test_pffdtd_voxel_preview.py` does.
- `backend/tests/test_simulation_preflight.py`: the wave filter drops topology and `direct_path_blocked`
  for `pffdtd` only.
- `frontend/src/store/pffdtdVisualsStore.test.ts`: `adoptVoxelPreview` sets the entry and `autoShow`.
- A new `simulationPreflightStore` test: partial → payload fetched once, `phase: 'voxelising'` → done.

## Verification

- Gates: `tsc --noEmit`; `vitest run --changed`; `knip`; `ruff check` on the touched `.py` files;
  `pytest` on the two preflight test files and `test_pffdtd_voxel_preview.py` (dev PC, with the pffdtd
  env); vulture and `check_api_surface.py` (no route removed).
- Manual, only if you ask: on a wave card, Check shows one bar, the mesh issues appear mid-way, then the
  grid results and "Show voxels". Start stays disabled until the end. A following run logs a
  voxel-cache hit.
- Before publishing: `/code-review`, then PR with Auto-fix. The merge to `master` waits for your OK.
