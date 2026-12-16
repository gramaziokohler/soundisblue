---
status: active
date: 2026-12-14
branch: feat/local-models (step PRs target this branch; one final PR into master)
baseline: measured 2026-12-14 at 3f69398 on the dev PC: tsc 0 errors; vitest 80 files / 572 tests passed; pytest 498 passed, 3 skipped (506 s)
recovery-tag: pre-local-models-2026-12 (on master, created in S0.1)
---

# Local models: own geometry store, Speckle as a rendering library only

## 1. Outcome and scope

The user uploads a model file on Home. A backend worker converts it to the app's own mesh store; the browser renders
it with `@speckle/viewer` through a custom loader. Uploading again to the same project swaps only the changed objects
in the open viewer and keeps the camera. Every user has one private space; nothing is shared except public read-only
share links, whose geometry our backend serves. A project autosaves, and can be exported and imported as one file. A
Rhino plugin later pushes per-object deltas through the same revision path.

Out of scope: IFC, a converter for existing scenes, renaming `speckle*` viewer files and symbols (the viewer still is
the Speckle viewer), meshing Breps on the server, multi-user editing, splitting `page.tsx`.

**Decisions made by the user (2026-12-14):** hosted with login; one hidden private space per user; autosave on the
server plus a project file; upload first, plugin last; share links stay; existing scenes are archived and everyone
starts empty; formats .3dm, .obj, .stl, .glb, .ply; study logging code is removed and past study data is not touched;
production switches once, at the end; the 10 newest versions of each model are kept, with a
version menu like today's; model storage is limited to 10 GB per user, all versions of all models together, and the app
offers to delete old versions or models when an upload would exceed it.

**Decisions made by the user after the parser spike (2026-12-14, `docs/reports/2026-12-14-local-models-parser-spike.md`):**
objects on hidden Rhino layers are imported and their layers start hidden in the app (manifest layer field
`visible`, default true; the object explorer starts those layers hidden; they count towards the limits); the "no
geometric fallback" rule stays, so Extrusions and SubD without a cached mesh are skipped and listed, grouped by layer
and type.

**Results of the viewer spike (S0.2, go; `docs/reports/2026-12-14-local-models-viewer-spike.md`), binding for S2.1
and S2.3:** the chunking rule counts objects too, `K = clamp(ceil(n_triangles / 150_000 + n_objects / 1_800), 1, 16)`
(replaces the rule in §2.8); `apply-model-revision.ts` carries the report's five fixes: forced `applyVisibility` then
re-select, `PendingSubtrees` to keep a loading bucket invisible, `incrementWorldTreeVersion()` as the last call, the
world box rebuilt from the live batches, and the selection read from `SelectionExtension`.

**Block instance on a hidden layer (default, set 2026-12-14):** a block member keeps its own layer, but when the
instance (or an enclosing instance) sits on a hidden layer the expanded object is written with `visible: false` and
starts hidden in the app, as Rhino hides it. Manifest objects therefore also carry `visible` (default true).

**Progress and findings (2026-12-14):** merged into `feat/local-models`: S0.1–S0.3, S1.1–S1.5, S2.1–S2.9, S4.1, S4.2
and S3.1–S3.3 (tip `054be3f`; `master` merged in at `2a2e84d`). Merged since (2026-12-15): S3.4 (`cbeff71`, one object id
from manifest to simulation) and S5.1 (`e67dcca`, `model_id` is `project_id` everywhere). In progress: S5.2 (this
document pass), S5.3, S5.4. Phase 6 (Rhino plugin) lives on `feat/rhino-live-sync` and is not part of the merge of
`feat/local-models` into `master`. Findings that change later steps:
- The in-place update swaps all changed buckets together, not one by one (§2.9 step 4), so a failed bucket leaves the
  old revision on screen. Changed buckets exist twice in graphics memory meanwhile: measure the peak of a full
  re-upload in S5.3.
- A `.3dm` without cached render meshes is refused with the remedy message (user, 2026-12-14). `.obj` and `.stl` have
  their own reader; `trimesh` reads `.glb` and `.ply` only.
- Object ids are Rhino GUIDs: an object that is copied and deleted in Rhino is a new object in the app and loses its
  material, linked sound and hidden state (seen between two saves of one real model).
- §6 step 3 also needs an nginx entry for the `/project-files` static mount.
- The project file (`docs/reference/project-file.md`) replaces space and project ids by placeholders and travels
  listed file types only; `project_archive_reader.py` uses two private names of Python's `zipfile` module
  (`_EndRecData`, `_ECD_SIZE`): recheck on a Python upgrade.
- Known limits to decide before the switch: an import job killed during the model commit leaves a project listed
  without its model; files open while their project is deleted stay on disk on Windows with no project row.
- Simulations (S2.6): every run, check and preview route takes `project_id` + `model_revision` (404 foreign or
  unknown, 410 geometry deleted, before anything is queued). `services/model_use.py: open_model_store` wires the two
  lookups: in use = a queued or running job names the revision; simulated = a saved card or a finished-run record.
  If Redis does not answer, commits, deletions and the storage list are refused. An empty layer name means the whole
  model. A run queued while an upload retires its version fails with a message. The storage list scans all jobs once
  per project: measure in S5.3.
- Scene (S2.5): `POST …/scene/audio` has no size cap (the tunnel caps a request at 100 MB): choose a value in S5.3.
  UX choices to confirm with the user before the switch: the save-conflict dialog cannot be dismissed, a Home upload
  takes the stage's work into the new project without asking, links to model objects are matched by id only.
- Versions (S2.7): a deleted version keeps its manifest only if a simulation ran on it. Not tried in the app: the
  version UI on the 228 MB model, the run refusal while a version loads. The S4.2 project menu was never opened in a
  browser.
- Share (S2.8): visitors read media only through `/api/public/share/{sid}/audio|ir/<file>`; `share_filter.py` empties
  every text that holds the space id or a private mount, and a new per-listener field of a simulation must be pruned
  there too. Gate editing with `useCanEdit()`, never with `selectHasProject` (true in the share view). To decide with
  the user: the visitor's manifest holds the source file name, all layer names and hidden objects; an old or revoked
  link shows a toast and an empty stage. Left for S3.x: `model_shares` table without reader, `ensureSpeckleModelReady`
  and `prepareModelLatestVersion` without caller, owner routes the share page still tries (blocked in the client).
- Storage (S2.9): added `DELETE /api/uploads/{upload_id}` (409 while its import runs) and `n_simulations` per version
  in `GET /api/storage` (saved cards only; null when the scene is unreadable). The latest version of every project
  cannot be deleted from the dialog. `needs_space` after conversion is covered by tests only: there is no runtime
  override of `MODEL_STORAGE_LIMIT_BYTES`; try it in S5.3. One `GET /api/storage`: 14 ms with 10 small projects and 19
  jobs, 76 ms with 519 jobs. To decide with the user: cancelling a Home upload after its import started leaves an
  empty project; a cancelled import keeps its files until the 24 h cleanup.
- Deletions (S3.1–S3.3): `request.state.session_id` is the user's random `space_id`; the cookie only names an
  anonymous user; a failed identity lookup answers 503. `speckle.mdc` covers the viewer only, `workspaces.mdc` and
  `bug-reports.mdc` follow the code. Kept: `SPECKLE_SERVER_URL` (backup script), tables `model_shares` and the
  workspace tables (additive-only schema), `data/study/` in backups.
- Security: a request-built path goes through `utils/safe_path.file_in` (four routes fixed, hotfixed on `master` as
  `2c7929a` on 2026-12-15). Open for S5.3: `GET /api/jobs/{id}` and `/cancel` do not check the owner (`JobView`
  carries the owner's space id: about five lines in `routers/jobs.py`).
- §6 additions: drain queued simulations before the switch (Redis set is now `sim:spaces`; temp files and job lists
  under old workspace ids are not found any more); `/soundscapes` is no longer served; production's `.env.local` can
  drop `SPECKLE_TOKEN`, `SPECKLE_SHARE_TOKEN`, `SPECKLE_PROJECT_NAME` and the eight `STUDY_*` variables (check first
  that `STUDY_DIR` was the default, or backups miss it); Redis keys `config:speckle_token`, `speckle:legacy_version:*`.
- Rule suggestions collected for S5.2: `cpu_runner` import pitfall in tests; `corepack pnpm` fails on the dev PC;
  `run-app` skill and `.claude/devflow.json` health URL → `/api/healthz`, side ports :8100/:3100 with Redis DB 1 for a
  worktree check; key listeners registered once with the callback in a ref (`ui-conventions.mdc`); request paths
  through `file_in` (`global.mdc`); AGENTS.md hard rules 1, 3, 6, 8, 10 and the tier table name removed code.

**Verified by reading** is cited as `path:line`. **Assumed** items are listed in §7 with the check that retires them.

## 2. Target architecture

### 2.1 Identity and scoping

- `users` gains `space_id` (uuid4 hex, unguessable; `sha256(email)` would be guessable, and `/static` and the data
  mount have no identity check, `backend/middleware/session.py:53`).
- `request.state.session_id` keeps its name (about 40 files use it) and becomes the user's `space_id`. No sessions,
  workspaces or members tables: Cloudflare JWT email → user → space; the anonymous dev cookie maps to
  `anon+<token>@local` as today (`session.py:139`).
- The load-test identity mapping stays (`services/access_service.py`).

### 2.2 SQLite (`backend/data/app.db`, additive only)

| Table | Columns |
| --- | --- |
| `users` | + `space_id TEXT UNIQUE` (backfilled on first request) |
| `projects` | `project_id PK`, `space_id`, `name`, `save_revision INT`, `model_revision INT NULL`, `import_units TEXT NULL`, `import_up_axis TEXT NULL`, `model_bytes INT` (unique blobs + kept source file), `created_at`, `updated_at` |
| `project_revisions` | `project_id`, `revision`, `parent_revision`, `version` (number shown to the user), `session_id NULL` (live Rhino session), `geometry_deleted INT`, `source_kind` (`upload`/`plugin`/`import`/`restore`), `file_name`, `n_objects`, `n_triangles`, `created_at`, PK (`project_id`,`revision`) |
| `project_shares` | `share_id PK`, `project_id`, `created_at`, `revoked_at` |
| `plugin_tokens` (phase 6) | `token_hash PK`, `user_hash`, `label`, `created_at`, `last_used_at`, `revoked_at` |

Kept unchanged: `user_preferences`, `custom_voices`, `user_materials`, `user_directivities`, `bug_reports` (all keyed
by `user_hash`, `metadata_store.py:162-232`). Removed from `_SCHEMA` and code, never dropped from the production file:
`sessions`, `workspaces`, `workspace_members`, `invites`, `model_workspace`, `model_workspaces`, `model_shares`,
`blobs`, `blob_refs` (the two blob tables have no caller outside `metadata_store.py`). Reason for additive: a rollback
to master finds its tables intact.

### 2.3 Files on disk

```
backend/data/projects/<space_id>/<project_id>/
  soundscape.json  audio/  ir_files/  analysis/  directivities/  *_results.json  grids   (sub-layout unchanged)
  model/revisions/<n>.json          manifest of revision n
  model/meshes/<hh>/<hash>.bin      content-addressed mesh blobs (immutable)
  model/source/latest.<ext>         last uploaded file (re-import with other units/axis)
backend/temp/uploads/<space_id>/<upload_id>/{meta.json,part-00000…}
backend/temp/exports/<space_id>/<export_id>.sibproj
```

`backend/data/soundscapes/` is never read or written by the new code: it is the untouched backup. The static mount
moves from `/soundscapes` to `/project-files` (`backend/main.py:282`).

**Project id:** 16 lowercase hex chars. **URL:** `/?project=<project_id>` (replaces `?model_id=` and `?home=`). A
project may have no model (today's "Homepage project"): the sandbox room is shown, and the first upload attaches a
model in place.

### 2.4 Mesh blob and manifest

Blob `SBM1`, little-endian: `'SBM1'`, `uint32 nV`, `uint32 nT`, `float64[nV*3]` positions in metres Z-up,
`uint32[nT*3]` triangles. `hash = sha256(bytes)[:32]`. Float64 keeps parity with the old pipeline for models far from
the origin.

Content-addressing is chosen because it gives the revision diff (compare hashes per object id), deduplication across
revisions, a browser cache key, and files the hardlink backup stores once.

Manifest `model/revisions/<n>.json`:

```json
{"format":1,"project_id":"…","revision":7,"parent_revision":6,"created_at":"…",
 "source":{"kind":"upload","file_name":"hall.3dm","format":"3dm","units":"mm","scale_to_m":0.001,"up_axis":"z"},
 "layers":[{"id":"…","name":"Walls","path":"Acoustics/Walls","parent":"…"}],
 "objects":[{"id":"<guid>","name":"…","layer":"<layer id>","mesh":"<hash>","n_vertices":8,"n_triangles":12,
             "bbox":[0,0,0,1,1,1],"source_type":"Brep"}],
 "warnings":[{"code":"no_render_mesh","object_id":"…","name":"…","layer":"…","source_type":"Brep"}],
 "stats":{"n_objects":600,"n_triangles":307200,"n_skipped":3}}
```

**Commit** (`ModelStore.commit`): write blobs, write `<n>.json`, then one SQLite `BEGIN IMMEDIATE` transaction that
checks the head, inserts `project_revisions` and updates `projects.model_revision`. SQLite serialises the API process
and the worker processes (workers already open the store, `services/directivity_import_worker.py:63`). After commit:
publish the event (§2.7).

**Retention and storage limit:** §2.12 and §2.13, applied inside the same commit transaction.

### 2.5 API surface

| Added | Purpose |
| --- | --- |
| `GET/POST /api/projects`, `PATCH/DELETE /api/projects/{pid}` | list, create, rename and import options, delete |
| `GET/PUT /api/projects/{pid}/scene` | load / save scene; `base_revision` vs `projects.save_revision` → 409 |
| `POST /api/projects/{pid}/scene/audio`, `/scene/image`, `/scene/send-scenes`, `GET …/stats` | moved from `/api/speckle/soundscape/*` |
| `POST /api/uploads` `{kind:'model'\|'project', file_name, size, project_id?}` → `{upload_id, chunk_bytes}` | chunked upload start |
| `PUT /api/uploads/{upload_id}/parts/{n}` (raw body ≤ 16 MiB), `POST /api/uploads/{upload_id}/complete` → `{job_id, position, total, project_id}` | under the 100 MB tunnel cap; resumable per part |
| `GET /api/projects/{pid}/model?revision=` | manifest (default head) |
| `POST /api/projects/{pid}/model/meshes` `{hashes}` | framed binary: per blob `16-byte hash, uint32 length, bytes` |
| `GET /api/projects/{pid}/model/versions`, `POST …/model/versions/{v}/restore`, `DELETE …/model/versions/{v}` | version menu (§2.12) |
| `GET /api/storage`, `POST /api/storage/free` `{versions, project_ids, dry_run}` | usage per project and version; delete a selection, or preview the bytes it frees (§2.13) |
| `POST /api/projects/{pid}/model/impact`, `POST …/model/reimport` | impact report, re-import of `source/latest` with forced units / up axis |
| `GET /api/projects/{pid}/events` | SSE push channel |
| `POST /api/projects/{pid}/export` → job, `GET /api/projects/exports/{export_id}` | project file |
| `GET/POST/DELETE /api/projects/{pid}/share`, `POST …/share/regenerate` | share link |
| `GET /api/public/share/{sid}/model`, `POST /api/public/share/{sid}/model/meshes` | share-view geometry, hashes allow-listed to the shared manifest |
| `/api/plugin/*` (phase 6, §5) | Rhino plugin |

Changed: `/api/{pyroomacoustics,pffdtd,hybrid}/run-simulation-speckle` → `/run-simulation`,
`/api/simulation/preflight-speckle` → `/preflight`, `/api/pffdtd/voxel-preview`: form fields `project_id` +
`model_revision` replace `speckle_project_id` + `speckle_version_id` (`routers/pyroomacoustics.py:258-259`). Job
variant `pyroomacoustics_speckle` → `pyroomacoustics_model` (`workers/cpu_runner.py:48`,
`services/finished_simulations.py:37`, `config/constants.py:1487`). `/api/tokens` loses its Speckle fields. `/api/me`
loses `workspace_id`.

Removed: all `/api/speckle/*`, `/api/upload`, `/api/upload/prepare`, `/api/upload/finalize`, `/api/workspaces*`,
`/api/study/*`.

### 2.6 Geometry source behind the simulation seam

`backend/services/simulation_geometry_loader.py` gets `load_simulation_geometry(space_id, project_id, model_revision,
layer_name, object_ids_filter, object_materials, object_scattering, progress) -> SimulationGeometryInputs` (same
dataclass). It calls `ModelStore.read_geometry(...)`, which returns the same dict as
`SpeckleService.get_model_geometry` (`vertices, faces, object_ids, object_names, object_application_ids,
object_face_ranges` inclusive, `object_layers`, `units: 'm'`). The five callers change only their arguments.
`ModelVersionImpactService` (duck-typed, `model_version_impact_service.py:136`) receives the model store instead of
the Speckle service.

### 2.7 Push channel

Redis pub/sub channel `project-events:<project_id>` (pub/sub is already used, `services/job_store.py:262`); the API
relays it as SSE with `X-Accel-Buffering: no` (pattern at `routers/generation.py:349-352`). Events: `model.revision
{revision, source_kind, n_added, n_changed, n_removed}`, `plugin.session {active, doc_name}`, a comment heartbeat
every 15 s. On connect the server first sends the current head, so a reconnect or refresh always converges. SSE rather
than WebSocket: one direction, and it works through nginx and the tunnel as the existing stream does.

### 2.8 Frontend loader and chunking

New folder `frontend/src/lib/model/`:

| File | Content |
| --- | --- |
| `model-types.ts` | `ModelManifest`, `ModelObject`, `ModelLayer`, `ModelDiff` |
| `model-diff.ts` | pure `diffManifests(a, b)` → added / removed / changed (mesh hash) / renamed / relayered |
| `mesh-cache.ts` | `hash → {positions, indices}` pristine typed arrays; batched fetch (≤ 64 MB per request); hands out fresh copies because the converter consumes its input |
| `chunking.ts` | `chunkCount(manifest)`, `bucketOf(id, k)` |
| `LocalModelLoader.ts` | extends the exported `Loader` (`@speckle/viewer` `dist/index.d.ts:91`); one subtree per bucket, objects as `Objects.Geometry.Mesh` nodes with `id = applicationId = object id`, then `buildRenderTree(new SpeckleGeometryConverter())` |
| `model-tree.ts` | manifest → `ExplorerNode` tree (interface at `hooks/useSpeckleTree.ts:18`): root → layers → objects |
| `apply-model-revision.ts` | the in-place update |

**Chunking rule:** `K = clamp(ceil(n_triangles / 150_000), 1, 16)`, fixed for the viewer session; `bucket =
fnv1a(object id) mod K`. Resource id `sib:<project_id>:c<k>:r<revision>`. Reason: a `loadObject` call costs about
80 ms whatever its size, so K is capped (worst case 1.3 s added to the first load), while a swap reloads one bucket
(≤ about 190k triangles) instead of the model. Constants live in `utils/constants.ts` (`MODEL_CHUNK`) and are
confirmed by the spike.

Measured on 2026-12-14 in a throwaway page with the real 2.26.9 bundle (headless Edge, Intel Arc, 600 objects × 512
triangles), outside the app:

| Objects per subtree | First load | Median swap of one object |
| --- | --- | --- |
| 1 | 50.3 s | 78 ms |
| 25 | 2.05 s | 79 ms |
| 600 (whole model) | 0.22 s | 160 ms |

The camera did not move, and `setUserObjectColors` and `isolateObjects` accepted our own GUIDs after a swap. Do not
use `SpeckleOfflineLoader`: in this version it ignores the data it is given.

The WorldTree stays flat and is used only for rendering, bounds and picking. The layer hierarchy comes from the
manifest: the files that read `worldTree` (27 files mention it on 2026-12-14) keep the `ExplorerNode` shape but
receive `modelStore.tree`. `#n` suffixes, `displayValue` hosts, `artifact-root` and applicationId remapping are
deleted because an object is exactly one leaf with one stable id.

New `store/modelStore.ts` replaces `modelVersionStore.ts` and `uiStore.globalSpeckleData`: `project`, `manifest`,
`tree`, `loadedRevision`, `headRevision`, `updateStatus`, `warnings`, `pluginSession`, plus the review state that
exists today (banner, review, impacts, link reconciliation, re-run queue) and `viewedRevision` (an older version
opened for the session, today's `pinnedVersionId`).

### 2.9 In-place update sequence (`applyModelRevision(viewer, next)`)

1. One update at a time; later heads coalesce to the newest.
2. `diff = diffManifests(current, next)`. Names or layers only → go to 5.
3. Fetch the missing blobs (added and changed hashes).
4. For each bucket that holds an added, changed or removed id: `await viewer.loadObject(newLoader, false)`, then
   `await viewer.unloadObject(oldResource)`; an emptied bucket is only unloaded.
5. `modelStore`: `manifest`, `tree`, `loadedRevision`; `setAllModelGeometryIds`; `incrementWorldTreeVersion()`.
6. Drop removed ids from the selection and from the user hidden / isolated sets; `useAcousticLayerIsolation`
   recomputes the acoustic ids from the new tree; run the existing `refreshEntityLinksAndPositions`
   (`app/page.tsx:935`: a moved object carries its sound, a deleted one releases it) and fill `linkReconciliation`.
7. Reapply viewer state, since new render views start with default materials: forced `speckleStore.applyVisibility()`
   (reset filters → one hide/isolate call → colours), current render style, dark-mode hook, hover outline reset,
   re-select surviving ids.
8. Outdated simulations: a card whose `simulated_revision` differs from `loadedRevision` and whose acoustic objects
   intersect the diff shows "model changed since this run"; the existing banner → review panel → re-run queue opens on
   the impact report.
9. The camera is never touched.

Triggers: the SSE `model.revision` event (also for the uploading tab), the head sent on connect, and choosing a version
in the menu. While an older version is open, a new head is not applied: the banner offers "Load vN". Viewer disposal
remains only for opening another project and WebGL crash recovery.

### 2.10 Project file

`<name>.sibproj` = ZIP: `project.json {format:1, app_version, exported_at, name, model_revision}` + the project folder
with only the head manifest and its blobs. Export: flush the autosave, a CPU-light job zips to `temp/exports`,
download by `FileResponse`. Import: chunked upload with `kind:'project'` → job validates (zip-slip, size caps, format,
hashes) → new `project_id`, new `save_revision` 1, model revision 1 with `source_kind: import`; its geometry counts towards the
storage limit (§2.13). Simulations in the file
that ran on an older revision are imported as outdated. Custom materials travel inside `soundscape.json`; library
directivities in `directivities/` (already copied at save, `routers/soundscape.py:593`).

### 2.11 Share view

`project_shares` resolves `share_id → project`. `filter_soundscape` no longer sets `auth_token`
(`services/share_service.py:215`); the 503 for a missing token goes. The visitor loads the head manifest and blobs
from the two public model routes; no SSE. Share payloads never contain `space_id`.

### 2.12 Versions

A **version** is what the user sees (v1, v2…); a **revision** is the internal counter behind every push. An upload, a
project import or a restore creates one version. A live Rhino session creates one version however many revisions it
pushes, otherwise a few minutes of editing would push out all ten.

- **Kept:** the `MODEL_VERSIONS_KEEP = 10` newest versions of each project. The commit that creates the 11th removes the
  oldest. Within a live session only the newest revision is kept.
- **Removed version:** its blobs go unless another kept version uses them. If a saved simulation ran on it, the small
  manifest stays with `geometry_deleted = 1`: results still open, and the "outdated" check still works by comparing
  object hashes. The review panel then lists which objects changed without measuring by how much.
- A revision named by a queued or running job is not removed until a later commit finds that job finished.
- The latest version cannot be deleted on its own; delete the project instead.
- **UI, kept from today** (`components/scene/model-version/*`): the pill with the version tag and "older" warning; the
  menu with number, date, file name, "latest" and simulation-count tags, and "Upload new version…"; the banner with
  "Review changes" and "Go back to vN"; the review panel. Author names and "Open in Speckle" go.
- **UI, changed:** choosing a version runs §2.9 (camera kept) instead of rebuilding the viewer. As today, opening an
  older version lasts for the session and a refresh returns to the latest. New on each older row: "Make this the
  latest" (a new version with the same blobs, so it uses no extra model storage) and "Delete". The upload row names the
  version it will remove when ten exist.

### 2.13 Storage limit

- **Limit:** `MODEL_STORAGE_LIMIT_BYTES = 10 * 1024**3` per space. It counts every kept mesh blob (once per project,
  however many versions share it) and the kept source file, over all projects. Audio, impulse responses and simulation
  results are not counted.
- **Check:** at upload start (refused at once when the space is already full) and in the commit transaction, with the
  real converted size and after the 11th version is discounted. `BEGIN IMMEDIATE` stops two uploads from passing the
  check together. A refused commit changes nothing, so the open model and its versions stay as they were.
- **Over the limit:** the import job ends as `needs_space {needed_bytes, used_bytes, limit_bytes}` and keeps the
  converted result in `temp/uploads/` (24 h, janitor). `StorageDialog.tsx` lists projects and their versions, largest
  first, with the space each one frees, its simulation count, and the total of the current selection (`dry_run`,
  because versions share blobs and sizes do not simply add up). "Delete and continue" deletes the selection after a
  confirmation that names it and says it cannot be undone, then calls `complete` again: no second upload. "Cancel"
  discards the upload.
- Nothing is deleted automatically to make room; only the 11th-version rule removes geometry by itself.
- The same dialog opens from Home ("Storage: 6.2 of 10 GB") and shows a warning from 90 %.
- **Server disk:** uploads are refused with a clear message when the data disk has less than `MODEL_DISK_MIN_FREE_GB =
  20` left, because per-user limits do not protect a shared disk.

## 3. Parsing

**Where:** a backend CPU-light job (`variant: model_import`, `QUEUE_CPU_LIGHT`), not browser wasm. Reason: the
simulation workers, the share view and the plugin all need the same stored geometry and the same ids, so ids and
hashes must be computed once on the server; a browser parse would have to be uploaded and trusted.

**Libraries** (backend env is Python 3.11.11, numpy 1.26.4, checked on the dev PC): `rhino3dm==9.2.0` (no
dependencies, cp311 win_amd64 wheel downloaded from PyPI on 2026-12-14) and `trimesh==5.2.5` (only dependency
`numpy>=1.21`). Neither is installed yet. Removed: `specklepy[bundle]`, `gql` (imported only at
`services/speckle_service.py:48`, `speckle_version_service.py:18`).

| | .3dm | .obj | .stl / .ply | .glb |
| --- | --- | --- | --- | --- |
| Reader | rhino3dm | trimesh | trimesh | trimesh |
| Units | `Settings.ModelUnitSystem` → metres | none: metres; largest extent > 200 → millimetres (today's threshold, `constants.py:1340`) | as obj | metres |
| Up axis | Z | Z as-is | Z as-is | Y → Z: `(x,y,z) → (x,−z,y)` |
| Layers | layer table, nested paths, id = layer GUID | `g` group = layer, else one layer "Model" | one layer | top-level node = layer, else "Model" |
| Object id | Rhino object GUID | derived (below) | `uuid5(NS, format)`: one object | derived from node path |
| Blocks | expanded recursively, transform baked; id `uuid5(NS, instanceGuid/memberGuid…)`; layer = the member's layer | – | – | each node is one object |
| No mesh | Brep / Extrusion / SubD without a cached render mesh is skipped and listed in `warnings` | – | PLY without faces → error | Draco-compressed → error naming the cause |

Common rules:
- Units and up axis can be forced per project (`import_units`, `import_up_axis`; UI "Import options" →
  `model/reimport`). This covers OBJ in centimetres and Y-up OBJ.
- Quads and n-gons are fan-triangulated, degenerate triangles dropped, no welding. Curves, points and annotations are
  ignored. Objects in Rhino's hidden mode are skipped. Objects on a hidden layer are imported, and the layer is
  written with `visible: false` so the app starts it hidden.
- **Corrections from the parser spike (S0.3), binding for S1.3:** SubD and bare surfaces are always skipped with a
  warning (remedy for SubD: convert to a mesh in Rhino); a Brep with only some face meshes imports those faces with
  `partial_render_mesh`; OBJ is loaded with `split_objects`, `split_groups`, `group_material=False` after replacing
  `o` / `g` names with tokens; a GLB that uses Draco or meshopt is refused from its JSON header, and GLB ids key on
  the names in the glTF JSON; a mirrored block or node flips the triangle winding; STL welds exactly equal vertices;
  `.3dm` meshes with double-precision vertices are read with `Point3dAt`.
- **Missing meshes: no geometric fallback.** The import succeeds with what has meshes; the UI lists the skipped
  objects with the remedy ("set a viewport to Shaded and save, not Save Small"). Zero usable objects fails the job
  with the same message. The plugin removes the problem, because RhinoCommon can mesh.
- **Derived ids** (`model_import/stable_ids.py`, formats without ids): key = (layer path, name). Unique key →
  `uuid5(NS, key)`. Duplicate keys → matched to the previous revision's objects of the same key by mesh hash, then
  nearest bbox centre; the rest get `uuid5(NS, key + ordinal)`. Finally an unmatched old and an unmatched new object
  with the same mesh hash keep the old id (rename or layer move).
- Limits (constants): file 500 MB, part 16 MiB, 5,000,000 triangles, 50,000 objects; above → the job fails with the
  figure.
- `NS` and the id rules are written in `docs/reference/model-format.md` (new file), because the plugin must produce the same ids.

## 4. Removal inventory

| Area | Removed |
| --- | --- |
| Backend files | `services/speckle_service.py`, `speckle_version_service.py`, `runtime_config.py`, `presence.py`, `study_*.py` (7 files), `utils/study_sanitize.py`, `utils/request_context.py` (used only by the session middleware and study logging), `routers/speckle.py`, `upload.py`, `workspaces.py`, `study.py`, `scripts/model_invite_links.py`, `export_study_logs.py`, `smoke_study_log.py` |
| Backend edits | `main.py` (routers, `study_log_store`), `middleware/session.py`, `routers/auth.py` (`/api/workspaces`), `routers/tokens.py`, `routers/soundscape.py` → `routers/projects.py` + `routers/project_scene.py` (role checks, `_resolve_owning_workspace`, `home-projects` go), `routers/share.py`, `services/scene_transfer_service.py` (`resolve_send_target_workspace`), `services/job_store.py` and `io_jobs.py` (study hooks), `utils/geometry.py` (`#n` handling), `utils/file_operations.py` (`list_home_projects`, `HOME_PROJECT_PREFIX`), `scripts/list_users.py`, `scripts/transfer_scenes.py`, `scripts/backup_data.py` |
| Constants / schemas | `SPECKLE_*`, `INVITE_*`, `STUDY_*`, role constants, session cookie constants no longer read; `Speckle*`, `Study*`, workspace and invite schemas; `SoundscapeData.project_id/version_id/auth_token` (`schemas.py:859-861`) → `model_revision`; `simulated_version_id` → `simulated_revision` |
| Env / Redis | `SPECKLE_TOKEN`, `SPECKLE_SHARE_TOKEN`, `SPECKLE_PROJECT_NAME`, `STUDY_LOGGING_ENABLED`, `STUDY_FEATURE_*`, `STUDY_DIR`, `INVITE_*`; keys `config:speckle_token`, `speckle:legacy_version:*` |
| Frontend files | `store/workspaceStore.ts`, `studyStore.ts`, `modelVersionStore.ts` (→ `modelStore.ts`), `lib/study/*`, `hooks/useStudyLogging.ts`, `useMomentCapture.ts`, `useWorkspaceModelEntries.ts`, `useModelVersionSession.ts`, `utils/workspaceNotifications.ts`, `speckleLatestVersion.ts`, `speckle-assignment-ids.ts`, `components/layout/CollaborationPanel.tsx`, `ui/WorkspaceJoinDialog.tsx`, `ui/MomentPanel.tsx`, `scene/DesignIntentPrompt.tsx`, `scene/SpeckleModelModal.tsx`, `SpeckleModelBrowser.tsx` (→ `ProjectBrowser.tsx`), `HomeProjectModal.tsx`, `types/study.ts`, `types/speckle-models.ts` |
| Frontend edits | `services/api.ts` (about 35 methods, lines 544-847 and 2245-2360), `app/page.tsx` (invite flow 708-765, appId map 119-134 and 890-934, version upload 2527-2552, read-only checks), `useJobRecovery.ts` (shared-viewer branches, "Load latest"), `AdvancedSettingsSection.tsx` (Speckle token, workspaces), `SceneBottomBar.tsx`, `ShareSettingsSection.tsx`, `SendScenesModal.tsx`, `constants.ts` (`SPECKLE_PINNED_VERSION_URL`, `SPECKLE_VIEWER_RETRY`, ingestion polling, `MODEL_FILE_EXTENSIONS:1138`, `UPLOAD_ACCEPT:1281`), `lib/speckle/model-load-progress.ts` |
| Dependencies | `specklepy[bundle]`, `gql`; `@speckle/viewer` pinned exactly (`package.json` has `^2.26.9`) |
| Tests | `test_speckle_legacy_stamp.py`, `test_transfer_scenes_cross_workspace.py`; adapt `test_share_filter.py`, `test_backup_data.py`, `test_finished_simulations.py`, `test_sim_scheduler.py`, `test_loadtest_identity.py`; frontend `modelVersionStore.test.ts`, `useSpeckleTree.test.ts`, `savedObjectVisibility.test.ts`, `geometryReconciliationUndo.test.ts` |
| Allowlists | `backend/vulture_allowlist.py` lines 67-124 and 286-327 (workspace, study, speckle names); `EXTERNAL_CALLERS` in `scripts/check_api_surface.py:40-52` |

**Kept, with the caller that needs it:** user materials, directivities, custom voices, preferences, bug reports,
client diagnostics (independent of workspaces); `sim_scheduler` fairness, now per space;
`/api/pyroomacoustics/run-simulation-geometry` (`scripts/loadtest/scenarios.py:128`); `scripts/loadtest` (adapt
bootstrap GETs, drop the presence loop, new save route, `cleanup_db.py`); `scene_transfer_core.py` and Send scenes
(between own projects); `/api/jobs` and `/api/jobs/{id}/meta` (own-job recovery); the sandbox room;
`ModelVersionImpactService` and the review panel; `docs/reference/speckle/` (viewer reference); `next.config.ts:27`
`transpilePackages`.

## 5. Phases and steps

Rules for every step: a branch `feat/lm-<step>` with a draft PR into `feat/local-models`; gates from AGENTS.md § Gates
for what changed; Strict steps add a failing test first, the area suite and `/code-review`. Only one open step edits
`page.tsx`, `constants.py`, `schemas.py`, `main.py` or `services/api.ts` at a time. "∥" marks steps with disjoint
files.

### Phase 0: groundwork and the two unknowns

| Step | Goal, files | Tier | Tests, acceptance |
| --- | --- | --- | --- |
| S0.1 | Tag master; `pr-checks.yml`: `branches: [master, feat/local-models]`; record the baseline; commit this plan | Strict (CI) | a step PR shows all four jobs |
| S0.2 ∥ | **Viewer spike in the real app.** `lib/model/{LocalModelLoader,chunking,mesh-cache}.ts` and a dev-only branch in `useSpeckleViewerInit.ts` (`?spike=1`) that loads a JSON fixture and swaps a bucket on a key press | Flexible | a report in `docs/reports/`: the three view modes and every render style after load and after swap; colours, hide, isolate by GUID through `applyVisibility`; hover outline, selection, box select, drag handler, bounding box, area drawing; camera unchanged; the overlap frame between load and unload; renderer memory after 50 swaps; timings for K = 1, 4, 16 on the test model; go / no-go |
| S0.3 ∥ | **Parser spike.** Install `rhino3dm`, `trimesh` in the dev env; `backend/services/model_import/` prototypes; the user's real .3dm files (§6) | Standard | report: render meshes from Brep / Extrusion / SubD, block expansion, layer paths, units, GUIDs equal across two saves, time and memory on a file ≥ 100 MB, `pip check` clean, import inside a spawned CPU job |

No-go fallback for S0.2 (decided now): dispose and reload the viewer with camera save / restore. It keeps the camera
but swaps everything; phases 1 and 3-6 are unaffected.

### Phase 1: backend model store and upload (the app still runs on Speckle)

| Step | Goal, files | Depends | Tier | Tests |
| --- | --- | --- | --- | --- |
| S1.1 | Tables, `users.space_id`, `services/paths.py` (`project_dir`, `model_dir`), constants (`MODEL_*`, job type `model_import`), schemas | S0 | Strict | `test_metadata_projects.py`: migration on a copy of an old-shape db, additive only |
| S1.2 ∥ | `utils/model_mesh.py` (SBM1), `services/model_store.py` (blobs, manifest, commit, diff, versions, storage accounting, `read_geometry`) | S1.1 | Strict | `test_model_store.py`: round trip, concurrent commit from two processes, the 11th version removes the oldest but not blobs still in use, a simulated version keeps its manifest, a version used by a running job survives, a live session counts as one version, two commits cannot pass the limit together, a refused commit changes nothing, `read_geometry` equals a hand-built dict |
| S1.3 ∥ | `services/model_import/{rhino3dm_reader,trimesh_reader,normalize,stable_ids}.py`, `services/model_import_worker.py`, `workers/cpu_runner.py` variant; fixtures in `backend/tests/fixtures/models/` | S1.1, S0.3 | Strict (workers) | `test_model_import_*.py`: one per format rule in §3, id stability over a re-export, warnings for mesh-less Breps, limits |
| S1.4 | `services/upload_sessions.py`, `services/project_events.py`, `routers/projects.py` (projects, uploads, model, versions, events), `routers/storage.py` | S1.2, S1.3 | Standard | `test_projects_api.py`: chunked upload out of order and resumed, client file names never used as paths, foreign space → 404, SSE first event is the head, `needs_space` then free then `complete` succeeds without a new upload, `dry_run` bytes equal the bytes really freed |
| S1.5 | `load_simulation_geometry` beside the old function; `ModelVersionImpactService` on the store | S1.2 | Strict | `test_simulation_geometry_source.py`: same `SimulationGeometryInputs` as the Speckle path for one fixture; impact report between two revisions |

Acceptance: with curl, upload a .3dm in parts, the job finishes, the manifest and blobs exist, a second upload yields
revision 2 whose diff lists only the edited object.

### Phase 2: frontend and simulations on local models (cut-over on the branch)

| Step | Goal, files | Depends | Tier | Tests |
| --- | --- | --- | --- | --- |
| S2.1 | Productionise `lib/model/*` (+ `model-types`, `model-diff`, `model-tree`) | S0.2 | Standard | vitest: diff, bucket stability, tree from manifest, cache hands out copies |
| S2.2 | `services/api.ts` project client + chunked upload with progress; `store/modelStore.ts`; `hooks/useProjectEvents.ts` | S1.4, S2.1 | Standard | vitest: upload part retry, store transitions, event coalescing |
| S2.3 ∥ | `useSpeckleViewerInit.ts` (lines 361-456 replaced by the manifest load), `SpeckleScene.tsx`, `lib/model/apply-model-revision.ts` | S2.2 | Standard | vitest for the update sequence with a fake viewer (order of load, unload, reapply) |
| S2.4 ∥ | Tree readers on `modelStore.tree`: `useSpeckleTree.ts`, `lib/speckle/world-tree-index.ts`, `speckle-entity-utils.ts`, `speckle-selection-actions.ts`, `useAcousticLayerIsolation.ts`, `ObjectExplorer.tsx`, `useSpeckleSurfaceMaterials.ts`, `SpeckleSurfaceMaterialsSection.tsx`, `useAutoHideUnassignedObjects.ts`, `utils/face-count.ts` | S2.2 | Standard | rewrite `useSpeckleTree.test.ts`; "Acoustics" layer detection from a manifest |
| S2.5 | Persistence: `routers/project_scene.py` (save / load on `projects/<space>/<pid>`), `schemas.py`, `soundscape-serializer.ts`, `page.tsx` bootstrap (`?project=`), Home upload creates a project, project browser | S2.3, S2.4 | Strict | serializer tests; `test_project_scene.py` (409, audio and IR copy); refresh restores project and model |
| S2.6 ∥ | Simulations: five routes and jobs take `project_id` + `model_revision`; `utils/simulationRequest.ts`, `run*Simulation.ts`; delete `load_speckle_simulation_geometry` callers | S2.5, S1.5 | Strict | existing pipeline tests on the new loader; full backend suite |
| S2.7 ∥ | Version UI (§2.12): `components/scene/model-version/*` on versions, open / make latest / delete, re-upload in place, warnings panel, import options | S2.5 | Standard | port `modelVersionStore.test.ts`: open an older version, new head while viewing it, restore; review actions test |
| S2.9 | Storage UI (§2.13): `components/scene/StorageDialog.tsx`, usage line on Home, 90 % warning | S2.7 | Standard | vitest: selection total comes from `dry_run`, "Delete and continue" resumes the same upload |
| S2.8 ∥ | Share: `project_shares`, `share_service.py`, `routers/share.py`, public model routes, share bootstrap in `page.tsx` after S2.7 | S2.5 | Strict | `test_share_filter.py` without token; public mesh route refuses a hash outside the manifest |

Acceptance on the dev PC: upload each of the five formats on Home; refresh; assign materials; run a geometric and a
hybrid simulation; edit one object in Rhino, upload again: only its bucket reloads, camera and colours stay, the
simulation card is flagged; open v1 from the menu and return to the latest with the camera unmoved; make v1 the latest;
upload until an 11th version removes the oldest; with the limit set to a few MB, hit it, free space and finish the same
upload; open the share link in a private window with the network panel showing no request to a
Speckle host.

### Phase 3: deletions (each step is one PR with a backend and a frontend implementer)

| Step | Removes | Tier |
| --- | --- | --- |
| S3.1 | Speckle server: backend files, routes, constants, schemas, requirements; frontend leftovers (`SpeckleModelModal`, `speckleLatestVersion.ts`, `types/speckle-models.ts`, token UI, ingestion constants) | Strict |
| S3.2 | Workspaces: router, presence, store methods, middleware to `space_id`, role checks, invite scripts; frontend store, panels, invite flow, read-only and "Load latest" paths in `useJobRecovery.ts`; loadtest scripts | Strict (middleware, persistence) |
| S3.3 | Study logging: backend services, router, hooks in `job_store.py` / `io_jobs.py`; frontend `lib/study`, hooks, panels, and the 15 files outside `lib/study` that import study code | Strict (job store) |
| S3.4 | Id simplification: applicationId remap, `#n` handling (`utils/geometry.py`), `entity.applicationId` in saves, `buildAppIdMap` | Standard |

Order S3.1 → S3.2 → S3.3 → S3.4 (shared files). Gates include knip, vulture and the API-surface check at exit 0,
`pnpm build`, and the full pytest suite. Acceptance: a search for `specklepy`, `SPECKLE_TOKEN`, `workspace_members`
and `logStudyEvent` over `backend` and `frontend/src` returns nothing; the phase 2 acceptance run still passes.

### Phase 4: project file

| Step | Goal, files | Tier | Tests |
| --- | --- | --- | --- |
| S4.1 | `services/project_archive.py`, job variants `project_export` / `project_import`, routes | Strict | `test_project_archive.py`: round trip equals the source folder, zip-slip and oversize refused, tampered hash refused |
| S4.2 ∥ | Project menu: Export, Import on Home, rename, delete | Flexible | type gate |

Acceptance: export a project with sounds, materials and results, delete it, import the file: the scene plays and the
results show without a re-run.

### Phase 5: hardening, rename, documents

- S5.1 Mechanical rename `model_id` → `project_id` (54 frontend and 36 backend files mention it, counted 2026-12-14);
  tsc and the full suites are the gate. Strict.
- S5.2 Rules and documents (§8); each edit asks the user through the hook.
- S5.3 Load test against the dev PC; a 300 MB .3dm end to end; 50 consecutive in-place updates.
- S5.4 `scripts/backup_data.py` and its test: `projects/` joins the snapshot, `soundscapes/` stays in it as the
  archive, and the three study paths stay as literal entries so past study data keeps being snapshotted.
- S5.5 Final PR into master: all gates, `/code-review`, `/security-review` of the upload and public routes.

### Phase 6: Rhino plugin with live sync (less detail; protocol fixed now)

- **Location:** `rhino-plugin/` in this repo (net7.0, Rhino 8, Yak), built by its own workflow `rhino-plugin.yml`;
  template: the Grasshopper project and `yak_publish.yml` in the compas_acoustics clone (read only).
- **Pairing and auth:** in the app, "Connect Rhino" creates a single-use 8-character code (Redis, 10 minutes). In
  Rhino, `SoundIsBlueConnect` posts `POST /api/plugin/pair {code, device_name}` and receives a device token, stored
  hashed in `plugin_tokens` and DPAPI-protected in Rhino's settings. Every call sends `Authorization: Bearer`; the
  middleware maps it to the user's space for `/api/plugin/*` only. That path gets a Cloudflare Access bypass, like
  `api/public`. Pair attempts are rate-limited (`services/rate_limiter.py`); devices are listed and revoked in
  Advanced settings.
- **Protocol:** `GET /api/plugin/projects`; `POST /api/plugin/projects`; `GET …/model/head` → `{revision, objects:
  {id: hash}}`; `POST …/model/blobs/missing {hashes}`; `PUT …/model/blobs` (framed batch ≤ 32 MB, same framing as the
  download); `POST …/model/revisions {base_revision, layers, upserts, deletes, full}` → `201 {revision}` or
  `409 {revision}`, or `507 needs_space`: the plugin then pauses, says so in Rhino, and the browser opens the storage
  dialog. A session's pushes form one version (§2.12). The server builds the manifest from parent + delta and calls the same `ModelStore.commit`; the
  browser receives `model.revision` and runs §2.9. A file upload is the same call with `full: true`.
- **Plugin loop:** `AddRhinoObject`, `DeleteRhinoObject`, `ReplaceRhinoObject`, `UndeleteRhinoObject`,
  `ModifyObjectAttributes`, `LayerTableEvent` add GUIDs to a dirty set; on `RhinoApp.Idle`, 500 ms after the last
  change, mesh the dirty objects, hash, push. Updates arrive when an edit finishes, not during a drag.
- **Conflict rules:** one head per project. The plugin must name the head (`base_revision`); on 409 it fetches the
  head map and pushes a full reconcile from the live document, so Rhino wins while connected. A browser upload always
  replaces the head and never gets a 409. One live plugin session per project (Redis key with a 30 s heartbeat); a
  second Rhino gets `409 session_active` unless it takes over. While a session is live the browser shows "Live from
  Rhino" and asks before an upload.
- **Fit with phase 1:** ids are Rhino GUIDs and the block-instance rule is shared, so a project started from a .3dm
  continues under the plugin with the same ids; metres and Z-up are fixed in the blob format.

**Prototype cut (user, 2026-12-15):** the user needs a working prototype of local import plus live sync, shown on the
dev PC (Rhino 8 and the app on one machine, `localhost`). Phase 6 therefore runs before S5.3 and S5.5, on the branch
`feat/rhino-live-sync`, cut from `feat/local-models` and merging it in whenever it moves; `feat/local-models` stays
the branch that goes to `master` without the plugin. Verified on the dev PC: Rhino 8 and .NET SDK 9.0.300 installed.

| Step | Content | Depends on |
| --- | --- | --- |
| P6.1 | Backend `/api/plugin/*`: pairing code, device token (`plugin_tokens`), bearer auth for that prefix only, the model routes of the protocol above, delta push → `ModelStore.commit`, live-session heartbeat | — |
| P6.2 | Browser: "Connect Rhino" dialog with the code, device list and revoke, "Live from Rhino" notice, ask before an upload while a session is live | P6.1 |
| P6.3 | `rhino-plugin/` (C#, net7.0, Rhino 8): connect command, change tracking, meshing, SBM1 hashing identical to the import, push on idle, 409 reconcile; render materials (`materials`, `material`) as the import resolves them (`docs/plans/2026-12-16-rhino-render-materials.md`) | protocol of P6.1 |
| P6.4 | End to end on the dev PC: edit in Rhino, see it in the browser; 50 consecutive updates with the graphics memory peak (moved here from S5.3) | P6.2, P6.3 |

Left out of the prototype, required before production: Yak package and `rhino-plugin.yml`, the Cloudflare Access
bypass for `api/plugin`, pairing rate limits, take-over of a live session by a second Rhino. S5.1 (rename) still runs
on `feat/local-models` after S3.4; plugin code uses `project_id` from the start. S5.2 and S5.4 may run beside it.

## 6. Production switch

| # | Action | Who |
| --- | --- | --- |
| 1 | `soundisblue backup now`; check the snapshot and the offsite mirror; copy `app.db` beside it | user (Administrator shell) |
| 2 | Approve installing `rhino3dm` and `trimesh` in the `soundisblue` env (the supervisor installs them from the changed `requirements.txt`) | user |
| 3 | Check outside the repo: nginx `client_max_body_size` ≥ 32m on `/api/uploads`, no `X-Frame-Options` on `/share` | agent reads, user edits |
| 4 | Check the server's disk: free space against 10 GB × number of users, plus the backups, which keep deleted versions until their snapshots expire. Then merge the final PR ("publish"); the supervisor deploys | agent reads, user's word |
| 5 | Watch `supervisor.log` for `NOT restarting services`, `frontend-build.log`, then `soundisblue status` | agent |
| 6 | Smoke test on soundisblue.com: upload, refresh, simulation, share link in a private window | user and agent |
| 6a | Reopen the old share links (user, 2026-12-15): the Speckle data of every live link was exported before the switch (`scripts/export_shared_scenes.py` on branch `chore/share-export-speckle`, output in `backend/data/share_export/`). After the deploy: `python scripts/import_shared_scene.py --all --dry-run`, then without `--dry-run`; each old scene becomes a project of its link's maker and the old `/share/<id>` opens it. A share whose model has block instances is skipped (the export does not place their copies): the owner uploads the real .3dm into a project, then `--share <id> --project <project id> --dry-run` and again without `--dry-run` relinks the scene to it by GUID. Must run before step 7 | agent, user's word |
| 6b | Add `ADMIN_EMAILS=<email>` to `.env.local` and restart the api service, or nobody can change the API keys from the app | user |
| 7 | After a soak the user chooses: remove `SPECKLE_TOKEN`, `SPECKLE_SHARE_TOKEN`, `SPECKLE_PROJECT_NAME`, `STUDY_*` from `.env.local`; delete the Redis keys; revoke both tokens in the Speckle account | agent edits; revocation is the user's |
| 8 | Phase 6 only: Cloudflare Access bypass application for `api/plugin`; Yak publishing credentials | user |

- **Database:** `init_db` adds the tables and the column; nothing is dropped. **Data:** the new folder
  `data/projects/` starts empty; `data/soundscapes/` and `data/study/` are not touched. After the switch, past study
  data is exported with `export_study_logs.py` from the recovery tag, because the script leaves the code.
- **Cloudflare Access:** login unchanged; bypass paths unchanged (`share`, `api/public`, `_next`, `assets`).
- **Rollback (before step 7):** revert the merge commit on master. The old code finds its tables, folder and tokens as
  they were. Projects created meanwhile stay in `data/projects/`, invisible to the old app.
- **Other user-only items:** supply two real .3dm files for S0.3 and the fixtures (one saved shaded with Breps and a
  block, one saved small), and the source file of test model `d6aae1de14`; approve each rules-file edit.

## 7. Risks

| Risk (assumption) | Check that retires it |
| --- | --- |
| Swapped batches ignore render styles, dark mode or filter colours | S0.2 matrix |
| Old and new copy flicker during the overlap | S0.2 visual check; else unload first for changed buckets |
| Viewer leaks memory on repeated load / unload | S0.2 (50 swaps), S5.3 |
| rhino3dm does not expose cached meshes for SubD, or block transforms (API recalled from memory, not checked) | S0.3 on the real files |
| trimesh loses the OBJ `o` / `g` distinction | S0.3; else a text pre-scan of `o` / `g` lines |
| A reader of `worldTree` outside the S2.4 list | after S2.4 a search for `worldTree` shows only rendering, bounds and picking files |
| Reading 10k blobs per simulation is slow on Windows | S1.2 timing; else a per-revision `.npz` under `temp/` |
| SSE cut by nginx or the tunnel | step 6 smoke test: leave a tab open 10 minutes, upload from another |
| The 100 MB cap also hits a later route | all bodies ≤ 64 MB by construction; S5.3 with a 300 MB file |
| Additive migration breaks the old code after a rollback | S1.1 test runs the old `MetadataStore` against the migrated copy |
| 10 GB per user exceeds the server's disk | §6 step 4 before the switch; the free-disk guard (§2.13) after it |
| Deduplication makes a version's size misleading (deleting one frees little) | the dialog shows bytes freed, not version size; S1.4 `dry_run` test |
| Public mesh route leaks another project's geometry | S2.8 test and `/security-review` |
| The squash of a very large PR hides a regression | step PRs each run CI; S5.5 full gates |
| master moves while this branch lives for long | merge master into the branch at every phase boundary |

## 8. Rules and documents to update (S5.2)

- **AGENTS.md:** project description; "Test data" paragraph; tier table (add `model_store.py`, `model_import/`,
  `routers/projects.py`, `project_scene.py`, `lib/model/`); "Where things live". Hard rules: **1** (drop workspaces,
  membership, invites, blob refs; add projects and revisions), **3** (workspace → the user's space, `session_id` =
  `space_id`), **6** (path `data/projects/<space>/<project_id>/soundscape.json`, `?project=`), **8** (replace: model
  geometry is ours; ids are stable and the id rules in the model-format reference never change without a plan; every
  geometry change is a revision committed by `ModelStore.commit`), **10** (only `/api/public/*`; never expose
  `space_id`; no token).
- **`.cursor/rules`:** `speckle.mdc` → `viewer.mdc` (keep the colour, per-object geometry, render-style and
  FilteringExtension sections; delete the server sections; add the custom loader and swap rules); new
  `model-geometry.mdc` (format, import rules, revisions, update sequence, events, plugin protocol); `persistence.mdc`;
  `share-view.mdc`; `workspaces.mdc` → `identity.mdc` (space id, load-test identity, plugin tokens);
  `study-and-bug-reports.mdc` → `bug-reports.mdc`; `object-explorer.mdc`; `acoustic-sim.mdc`; `task-queue.mdc`; small
  wording in `acoustic-results`, `acoustic-engines`, `acoustic-pffdtd`, `zustand-stores`, `chrome-devtools`,
  `ui-conventions`, `daw-timeline`, `sound-rendering`, `global`. Then `scripts/sync_claude_rules.py`.
- **Others:** `ARCHITECTURE.md` (diagram, flows, state table); `docs/agents/GLOSSARY.md` (remove re-materialize,
  workspace / session, study logging; change viewer, version impact, save / load; add project, model store, model
  import, in-place update, version, storage limit, project events, project file); `docs/agents/MAP.md` regenerated; `deploy/PRODUCTION.md`
  (share links, study section, backups) and `deploy/README.md`; `README.md` (Apache-2.0 notice for
  `@speckle/viewer`); `docs/onboarding.md`; `scripts/loadtest/README.md`; `.claude/devflow.json` backend health URL
  (`/api/speckle/models` → `/api/healthz`); the `run-app` and `debug-ui-visual-bug` skills; `.env.example`; an ADR in
  `docs/decisions/`.

## 9. Defaults to confirm

Work proceeds on the recommended answer unless the user says otherwise.

1. **Does the plugin (phase 6) come before or after the production switch?** "Last phase" and "one switch at the end"
   can be read both ways. Recommended: switch after phase 5, plugin afterwards on its own branch. Its server part is
   additive, and it can only be tested end to end against the real Cloudflare bypass.
2. **May the new app keep using `app.db` in place, with additive changes only and a copy taken first?** Recommended:
   yes. Users keep their materials, directivities, custom voices and preferences at no cost, and rollback still works.
   The alternative, a fresh database file, loses those libraries and orphans `data/directivities/`.
