# Local models: share view checked against master (2026-12-15)

Question: does `/share/<id>` on `feat/local-models` (tip `e67dcca`) still offer everything a visitor had on `master`
(`2c7929a`)? Condition set by the user for merging the branch.

**Answer: yes for every link made on this branch. No regression found, so no code was changed.** The share view
renders the model, plays the sounds, auralizes at a listener with the simulated impulse response, shows the
results, and stays inside `/api/public/*`. No answer carries the owner's space id. Regenerate, revoke and
project deletion each kill the link. Links made on `master` (table `model_shares`, Speckle geometry) do not open:
see § 4.

## 1. Inventory: master ("before") vs branch ("now")

Line numbers: master from `git show origin/master:<path>`, branch from the working tree at `e67dcca`.
Status: **same** = same visitor experience; **changed** = works, by other means; **missing** = the visitor lost it.

| # | What the visitor sees or does | Master | Branch | Status |
| --- | --- | --- | --- | --- |
| 1 | Page entry: share store entered during first render, then `Home` | `app/share/[shareId]/page.tsx:17-21` | same file `:17-21` | same |
| 2 | Bootstrap: one public payload, then scene restore; player opens idle | `app/page.tsx:412-438` (`loadSharedSoundscape` → `applySavedSpeckleModel`) | `app/page.tsx:197-220` → `lib/project/open-shared-project.ts:14-25` | same |
| 3 | Geometry source | Speckle server with `SPECKLE_SHARE_TOKEN` (`share_service.py:215`, `useSpeckleViewerInit.ts:423-434`) | `GET …/model` + `POST …/model/meshes` (`api.ts:2091`, `:2103`; `routers/share.py:85-96`), head revision only | changed |
| 4 | Model load retry / progress | 15 Speckle retries ~30 s (`utils/constants.ts:1178-1179`) | `lib/model/follow-model-revisions.ts:31-74`: progress on first load; refused meshes → re-read the newer head | changed |
| 5 | "Sharing is not configured" (503 when no share token) | `routers/share.py:28-34` | gone: no token needed | changed |
| 6 | Object Explorer (read-only), picking only while it is open, hint line | `speckle-share-view-picking.ts:28-34`, `ObjectExplorerPanel.tsx:382-390` | same files (`ObjectExplorerPanel.tsx:390`) | same |
| 7 | No zoom-to-object, no model context menu, no drag/transform | `speckle-event-bridge.ts:402, 867, 1091`, `speckle-drag-handler.ts:401` | same lines | same |
| 8 | Scene bubbles: click turns a shared scene on and plays it | `components/simple/SimpleSoundscapes.tsx:296-305` | same component (`:97`, `:200` gates) | same |
| 9 | Sound spheres, play/pause/stop, time, Timeline; loop at end | `SceneBottomBar.tsx:386-396`, `SpeckleScene.tsx:951` | `SceneBottomBar.tsx` (diff touches owner-only controls), `SpeckleScene.tsx:826` | same |
| 10 | DAW read-only (no drag, trim, snap, download, delete) | `DAWDock.tsx:980-1056`, `DAWBarControls.tsx:93,120` | `DAWDock.tsx:107`, `DAWBarControls.tsx:85` | same |
| 11 | Audio files | `/api/public/share/<id>/audio/<file>`, allow-listed (`share_service.py:290-297`) | same route (`routers/share.py:106-109`, `share_service.py:135-146`) | same |
| 12 | Listeners: only shared ones; click = listen (first-person) | `share_service.py:175-183`, `ListenerBubbles.tsx:197-239` | `share_filter.py`, `ListenerBubbles.tsx:113`, `receiver-manager.ts:146-149` | same |
| 13 | Auralization with the simulated IR (ambisonic IR mode, binaural decode) | `/ir/<file>` (`routers/share.py:62-64`) | `/ir/<file>` (`routers/share.py:110-113`); IRs pruned to shared listeners (`share_filter.py:173-191`) | same |
| 14 | Directivity stripped (sources omni for visitors) | `share_service.py:151` | `share_filter.py` | same |
| 15 | Simulation bubbles: shared runs only, click to turn on | `AcousticsSection.tsx:2696-2734` | `AcousticsSection.tsx:263, 2651` | same |
| 16 | Results JSON (metrics, RT meter with per-band chart) | `/results/<run>` (`routers/share.py:75-82`), `RtMeterButton` ungated | `/results/<run>` (`routers/share.py:124-130`, `api.ts:100`), pruned to shared listeners and grid points | same |
| 17 | Grid heatmaps | `getGridHeatmap` calls a non-public route (`api.ts:1843`): blocked, visitor sees none | same, non-public route (`api.ts:1326`), blocked; `useGridHeatmapDocs.ts:16-36` returns none | same (absent on both) |
| 18 | Grid-point paths / point IRs | non-public (`api.ts:1857`), off for visitors (`useGridPointIR.ts:93-100`) | non-public (`api.ts:1340`), off (`useGridPointIR.ts:113`) | same (absent on both) |
| 19 | PFFDTD field / SPL planes | non-public (`api.ts:2156`) | non-public (`api.ts:1639`) | same (absent on both) |
| 20 | Material colouring in Acoustics mode + absorption legend | `/materials` (`routers/share.py:67-72`), `SceneViewModeToolbar.tsx:70` | `/materials` (`routers/share.py:116-121`, `api.ts:994`); assignment keys are manifest object ids | same |
| 21 | Custom materials: only those a shared simulation uses | `share_service.py:216-222` | `share_filter.py:210-216` | same |
| 22 | Camera: Reset view (also clears selection, FPS, grid point), orbit/pan/zoom help | `SceneBottomBar.tsx:412-420`, `page.tsx:3603-3610` | `page.tsx:1797-1804`, `:2278` | same |
| 23 | Theme: follows the OS (Settings, with its theme toggle, hidden) | `app/layout.tsx:60` | same; the Settings dialog is mounted but `display: none` | same |
| 24 | View modes Sounds / Default / Acoustics | `SceneViewModeToolbar.tsx:3-7` | same | same |
| 25 | Narrow screens: no share-specific layout; bubble column stops above the info panel | `useBubbleColumnSpace.ts:53-56` | `useBubbleColumnSpace.ts:54-56` | same |
| 26 | UI forced to Simple mode | `page.tsx:4264` | `page.tsx:2414` | same |
| 27 | Hidden: Settings, Load/Open model, model pill, perf meter, shortcuts, home composer, storage/projects modals, refresh, save | `SceneBottomBar.tsx:47-53, 437, 470`, `page.tsx:4129` | `SceneBottomBar.tsx:132` gates, `page.tsx:2150, 2158, 2289` | same |
| 28 | Off: autosave, job recovery, undo/redo, Delete key, prefs sync, listener-orientation autosave, emergency toasts | `page.tsx:619,642`, `useJobRecovery.ts:244,294,795`, `useUndoRedo.ts:26`, `useGlobalShortcuts.ts:129` | `useJobRecovery.ts:243,293,790`, `useUndoRedo.ts:26`, `useGlobalShortcuts.ts:123`, `useProjectEvents.ts:40` | same |
| 29 | Any non-public backend call throws `SHARE_VIEW.BLOCKED_REQUEST` | `api.ts:106-109` | `api.ts:116-119`, plus the project events stream (`api.ts:2157`) | same |
| 30 | Share config: scenes/simulations/listeners/links chosen by the owner; others become stubs | `share_service.py:121-142, 225-238` | `share_filter.py:107-233`; `open-shared-project.ts:17` | same |
| 31 | Tour (coach marks), "Use headphones!!" hint, bottom-left scene info | `useShareTutorial.ts:166-180`, `SceneBottomBar.tsx:173-180`, `ShareSceneInfo.tsx:73-92` | `useShareTutorial.ts:120-180`, `SceneBottomBar.tsx:159-166`, `ShareSceneInfo.tsx:39` | same |
| 32 | Embedding: CSP `frame-ancestors` on `/share/*` | `next.config.ts:8-23` | unchanged file | same |
| 33 | Crash diagnostics with `share_id` to the public route | `crash-reporter.ts:33,46` | `crash-reporter.ts:32-46`, `api.ts:432` | same |
| 34 | Dead link (unknown / revoked / regenerated): warning toast with the backend text, empty stage | `page.tsx:434-437`; 404 "This share link does not exist or was revoked." | `page.tsx:214-216`; same text; also for a deleted project | same |
| 35 | Public answers not cacheable | no `Cache-Control` | `no-store` on every 200 (`routers/share.py:27-38`); error answers carry none | changed |
| 36 | The owner's space id in a payload | `auth_token`, workspace paths possible in IR `url` | `url` emptied, `without_private_text` (`share_filter.py`) | changed |
| 37 | Old links made on `master` | — | 404, same toast as a dead link (§ 4) | missing (by design) |

Nothing a visitor could see or do on `master` is missing on the branch, apart from row 37.

## 2. Live check (side ports)

Setup: backend `uvicorn main:app --port 8100` with `REDIS_URL=redis://127.0.0.1:6379/1` and
`FRONTEND_ORIGIN=http://localhost:3100`; frontend `next dev --turbopack --port 3100` with
`NEXT_PUBLIC_API_BASE_URL=http://localhost:8100`; one CPU worker (`--role cpu --slots 2`, Redis DB 1). All in this
worktree, its own empty `backend/data/`. All three processes were stopped at the end; :8000 / :3000 were not touched.

Owner steps (browser pane, `localhost:3100`):
1. Uploaded `room6m.stl`, built from the test fixture `stl_box(6.0)` (`backend/tests/fixtures/models/builders.py`): 1
   object, 12 triangles, bbox ±3 m. Project `090c767e44fbad81`.
2. Detailed mode → Sounds → Add a sound → Upload custom audio: a 3 s 440 Hz tone. Then one listener.
3. Ray-tracing simulation, material "Reverb Chamber" on the room. The first run was refused (400): sound and listener
   had both been placed at (6.06, 6.06, 6.07), outside the room and on top of each other. That is an owner-side
   placement issue, not part of this check. After moving them to (1.5, 1.5, 0) / (−1.5, −1.5, 0) the run completed:
   1 IR, T30 10.59 s.
4. Settings → Share: scene, simulation and listener ticked → Create share link → `/share/TYwKmc2jXYoHGdLCDXmtmQ`.

Grid heatmap: not produced. Neither branch lets a visitor read one (rows 17–18), so it would test nothing.

### 2.1 Cookie-less API probe (Python `urllib`, no cookie jar)

Owner space id `c597b47085e14dbc95ff9a5d5d43391c` searched in every body.

| Request | Status | Bytes | `Cache-Control` | Space id in body |
| --- | --- | --- | --- | --- |
| `GET /api/public/share/<id>` | 200 | 6 761 | no-store | no |
| `GET …/model` (1 object, 1 mesh) | 200 | 689 | no-store | no |
| `POST …/model/meshes` (the 1 hash) | 200 | 368 | no-store | no |
| `GET …/materials` | 200 | 25 683 | no-store | no |
| `GET …/audio/calibrated_…-18dBFS.wav` | 200 | 529 280 | no-store | no |
| `GET …/ir/Source_x1.50_…_mono_ced446aff3014bc0.wav` | 200 | 2 304 080 (`audio/wav`) | — | no |
| `GET …/results/3650be48-…` | 200 | 3 947 | no-store | no |
| `GET …/audio/..%2Fsoundscape.json` | 404 | 22 | none | no |
| `GET …/ir/does_not_exist.wav` | 404 | 27 | none | no |

Payload: `project = {project_id, name, model_revision}`, 1 sound config, 1 event, 1 receiver, 1 simulation. The
material key in the shared simulation (`a3cfed35-…`) equals the manifest object id.

### 2.2 Browser visit (`/share/TYwKmc2jXYoHGdLCDXmtmQ`, 1280×800)

The pane shares cookies with the owner tab. The server ignores them on `/api/public`
(`middleware/session.py:47,70` skips identity for that prefix), and § 2.1 shows the cookie-less answers.

| Check | Observed |
| --- | --- |
| Network on load | only `/share/<id>`, `/_next/static/*`, `/assets/Headphones.obj`, and `/api/public/share/<id>` + `/audio`, `/materials`, `/model`, `/model/meshes` (and its CORS preflight): all 200 |
| Console | no `[share] blocked non-public request` warning, no error |
| Geometry | the box renders; Object Explorer lists `room6m.stl`, "All 1 objects assigned" = manifest's 1 object |
| Scene | click the scene bubble → sphere and play bar appear; play → time runs (0:02 / 1:00), pause icon |
| Simulation | turn on → surfaces take the material colour, legend shown, RT meter "RT 10.59 s", per-band chart opens; `/results/<run>` and `/ir/<file>` 200 |
| Auralization | click the listener → first-person view; console: "Source-Receiver IR mapping set {sourceCount 1, receiverCount 1}", "Switched to ambisonic_ir", "Receiver mode activated" |
| Hidden | Settings dialog mounted but `display: none`; no Open, model pill, refresh, perf meter or shortcuts in the bar |
| Refresh | same requests, all 200, model renders again |
| 375×812 (mobile preset) | model, bubbles, legend and help render; the bottom bar is wider than the screen and clipped on the right. Master has no share-specific narrow layout either (row 25) |

### 2.3 Link lifecycle

| Step | Old id | New id | Browser on the dead id |
| --- | --- | --- | --- |
| New link (`TYwKmc…` → `__llUX…`) | 404 on `/`, `/model`, `/materials` | 200 on all three; page loads, model renders | one 404, then a warning toast, then empty stage |
| Stop sharing (`__llUX…`) | 404 on `/` and on its `/ir/<file>` | — | — |
| Re-share (`0zItDE…`), then delete the project (owner `DELETE /api/projects/<id>`, 200) | 404 on `/`, `/model`, `/audio/<file>` | — | — |

After deletion `projects` and `project_shares` are empty and the project folder is gone.

What a dead link shows: the backend text "This share link does not exist or was revoked." as a yellow warning toast
(top right). It disappears after about 10 s and leaves an empty stage: ground grid, empty Soundscapes / Acoustics /
Listeners columns, bottom bar with Tour and the headphones hint. In `next dev` the console error also shows Next's
"1 issue" badge, which production builds do not show. Master behaves the same (row 34).

## 3. Tests

| Command (folder) | Result |
| --- | --- |
| `python -m pytest tests -q -k share` (`backend/`) | 29 passed, 1059 deselected (37.6 s) |
| `vitest run src/services/api.share.test.ts src/lib/project/open-shared-project.test.ts src/lib/model/follow-model-revisions.test.ts src/hooks/useProjectEvents.test.ts src/utils/sceneAudioUrls.test.ts` (`frontend/`) | 5 files, 27 tests passed |

## 4. Links made on master

**What a visitor sees now.** Checked live: I inserted a `model_shares` row (`legacyMasterLink0000001`, workspace
`c597b…`, model `d6aae1de14`) in the side database and opened it. `GET /api/public/share/<id>` answers 404
`{"detail":"This share link does not exist or was revoked."}`, and so do `/model`, `/audio/x.wav` and
`/results/abc`. The page shows exactly the dead-link state of § 2.3: the warning toast with that text for about
10 s, then an empty stage with no lasting message. `resolve_share` reads only `project_shares`; nothing reads
`model_shares`.

**What is still on disk.** File names only, from the dev PC's `backend/data/soundscapes/<workspace>/<model_id>/`
(test model `d6aae1de14`): `soundscape.json`, 32 × `simulation_<uuid>_results.json`, 2 × `pffdtd_<uuid>_results.json`,
and folders `audio/`, `ir_files/`, `grid_heatmaps/`, `analysis/`. The table `model_shares` still holds the old ids
(`share_id → workspace_id, model_id`). The geometry exists only on the Speckle server.

**What reopening them would take (estimate, not built):**
1. Geometry: for each `(workspace_id, model_id)` in `model_shares`, download the Speckle model once (while the
   server and a token still exist) and import it as a project revision through the normal model import. Without this
   step nothing can be shown: there is no local geometry.
2. Scene: copy `soundscape.json` and the `audio/`, `ir_files/`, results JSON (and `grid_heatmaps/`) into the new
   project folder. Rename `model_id` → `project_id` as S5.1 does. Remap `speckle_material_assignments`,
   `speckle_geometry_object_ids` and the acoustic selection from Speckle object ids to manifest object ids. That needs
   a Speckle-id → manifest-id map from the import; without it colouring and re-simulation lose their materials.
3. Link: insert a `project_shares` row that keeps the old `share_id` for the new project (and the space that owns
   the workspace), so the old URL resolves unchanged.

Rough size: a one-off script plus a Speckle export step. About a day per environment, most of it in step 2's id
remap and in checking a few real scenes. It only works while Speckle is still reachable.

## 5. Not checked

- A real old scene (Speckle ids, PFFDTD results, grid heatmaps) opened through a branch link: no such scene exists
  as a project yet.
- Hybrid / PFFDTD results for visitors: only a geometric (CPU) run was made.
- Audibility: playback and IR convolution were checked from the UI state, network and console, not by listening.
- The audio engine logged "Receiver position locked at (7.80, 7.79, 7.80)" for the listener at (−1.5, −1.5, 0). I did
  not compare it with the owner's view; it is in the audio engine, not in share code.
- Touch gestures and a real phone; dark OS theme.
- Production (Cloudflare bypass paths): unchanged files, not exercised.

Rule suggestion: `.cursor/rules/share-view.mdc` — still describes the Speckle era: `SPECKLE_SHARE_TOKEN` / 503,
`model_shares` ("one live link per workspace and model"), `share_service.filter_soundscape`, "Only `/api/public/*`
and Speckle". On this branch: `project_shares` (one link per project), `share_filter.filter_soundscape` /
`without_private_text`, geometry from `/api/public/share/{id}/model(/meshes)`, `no-store` on public answers. Verified
by reading `backend/routers/share.py`, `backend/services/share_service.py` and `share_filter.py` at `e67dcca`.

## Validation

Fresh runs for this report, 2026-12-15, worktree `claude/lm-share-check-afe192` at `e67dcca`:
- Backend: `C:/Users/tbouizargan/.local/share/mamba/envs/soundisblue/python.exe -m pytest tests -q -k share` (`backend/`) → `29 passed, 1059 deselected in 37.61s`.
- Frontend: the vitest command in § 3 → `Test Files 5 passed (5)`, `Tests 27 passed (27)`.
- Live check: § 2, commands and ids as listed; side processes stopped (`:8100` and `:3100` answer nothing afterwards).
