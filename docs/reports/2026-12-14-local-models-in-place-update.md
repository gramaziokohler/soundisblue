---
status: done
date: 2026-12-14
plan: docs/plans/2026-12-14-local-models.md (step S2.3)
---

# Local models: the viewer loads and updates a model in place

## Result

`/?project=<id>` opens a project's model from our own store in the real viewer. A new version uploaded while the page
is open replaces only the buckets that changed. The camera does not move, hidden, coloured and selected objects keep
their state, and no recorded frame showed two versions together. Opening an older version and returning to the latest
uses the same path.

| Model | Objects / triangles | Buckets | First load | Update of one object |
| --- | --- | --- | --- | --- |
| `20250519_3D_RaumHILD24-1_simplified_2.3dm`, 22 MB | 115 / 0.60 M | 5 | 2.0 s | 0.15 s |
| `HIL.3dm`, 228 MB | 20 904 / 3.97 M | 16 | 17.9 s, then 9.0 s when opened again | 0.51 s |

One deviation from plan §2.9 and one finding about Rhino ids need attention; both are explained below.

## What was built

| File (`frontend/src/`) | Role |
| --- | --- |
| `lib/model/apply-model-revision.ts` | `loadFirstRevision`, `publishFirstRevision`, `applyModelRevision` |
| `lib/model/follow-model-revisions.ts` | Runs the store's update cycle for one viewer, one update at a time |
| `lib/model/start-hidden.ts` | Which new objects start hidden, from `visible` on objects and layers |
| `hooks/useProjectFromUrl.ts` | The `?project=` entry and the event stream; the seam S2.5 extends |
| `components/scene/hooks/useSpeckleViewerInit.ts`, `components/scene/SpeckleScene.tsx` | Use the above when a project with a model is open |
| `store/speckleStore.ts` | `reconcileModelObjects`: forgets removed ids and adds start-hidden ones, also in the undo history |
| `store/modelStore.ts` | `detachViewer`: resets the cycle when the viewer goes away in the middle of an update |

The spike code, its fixture script and its public folder are deleted. Home and the Speckle path are unchanged and were
opened once each after the change.

## Deviation from plan §2.9: buckets are swapped together

The plan swaps bucket by bucket: load, unload, next. Here all changed buckets are first loaded invisibly, one after
the other; then every old one is unloaded and the state is re-applied once, in one task. Three requirements of the
step cannot be met bucket by bucket:

- **A failed bucket must leave a consistent state.** Nothing visible has changed until the last bucket is loaded, so
  a failure only discards the new copies.
- **The Sounds view must not flash.** It repaints on `incrementWorldTreeVersion()`, which must be the last call. Bucket
  by bucket, each new copy would stay light until the end of the update.
- **The tree and the picture must agree.** The store changes once, in the same task as the picture.

The price is graphics memory: while an update loads, the changed buckets are there twice. If every object of a large
model changes, that is the whole model twice. This peak was not measured.

## Measurements

Dev server (not a production build), in-app Chromium, 1280 × 800, everything on one machine. One run per value unless
stated. First load runs from the start of the manifest request to the commit in the store. An update runs from the
event's arrival to the commit.

### First load

| Phase | 22 MB file | 228 MB file, first time | 228 MB file, again |
| --- | --- | --- | --- |
| Manifest and meshes | 0.7 s | 13.0 s | 4.7 s |
| Building the buckets | 1.3 s | 4.9 s | 4.4 s |
| Total | 2.0 s | 17.9 s | 9.0 s |

The mesh requests took 12.1 s the first time and 3.7 s the second. The server sends about 130 MB in three answers read
from some 20 900 separate files, so reading cold files is the likely cause; it was not profiled.

Upload and import before that: 4.0 s + 4.2 s for the small file, 35.6 s + 20.7 s for the large one.

### Updates

| Update | Buckets reloaded | Time |
| --- | --- | --- |
| 22 MB file → `20250519_3D_RaumHILD24-1_updated.3dm` (97 added, 22 changed, 27 removed) | 5 of 5 | 0.78 s |
| The same two versions, back and forth | 5 of 5 | 0.70 s, 0.70 s |
| 22 MB file, one object removed | 1 of 5 | 0.15 s |
| 228 MB file, one object removed; 2 241 objects hidden, about 8 400 coloured | 1 of 16 | 0.51 s |
| 228 MB file, back and forth | 1 of 16 | 0.59 to 1.02 s (4 runs) |

With 146 changes spread over 5 buckets every bucket is hit; the one-object variants show that the others stay. They
were written with `rhino3dm` into a temporary folder and deleted afterwards. The longest pause between two frames in
the large update was 0.34 s.

### What every frame showed

Each drawn frame was recorded with its visible buckets, its camera and its number of hidden objects.

| Update | Frames | With two versions | Different cameras |
| --- | --- | --- | --- |
| 22 MB → updated | 965 | 0 | 1 |
| v2 → v1 → v2 | 94 | 0 | 1 |
| 22 MB, one object | 584 | 0 | 1 |
| 228 MB, one object | 3 461 | 0 | 1 |

In the first update, 12 objects were hidden, 48 coloured and 3 selected. The 10 hidden and 2 selected ones that still
exist in the new file kept their state; the removed ones left the lists.

![The 22 MB model before and after the update, same camera](assets/2026-12-14-local-models-in-place-update/update-before-after.jpg)

### Picture

The latest version was compared with itself after a round trip through the previous one, scaled to 400 × 250
(100 000 px). A pixel counts when a channel moves by more than 12 of 255.

| View | First swap | Next swap |
| --- | --- | --- |
| Default: Rendered, Ghosted, Arctic | 0, 0, 0 | not run |
| Default: Wireframe | 362 | 0 |
| Default, isolated | 3 720 | 0 |
| Acoustics, region of 25 objects | 51 | 0 |
| Sounds | 0 | not run |

The differences appear only on the first swap after the visible objects or the style changed, and never again. This
fits the spike's finding: the viewer redraws the ground shadow for the visible objects when a subtree is loaded. In
Sounds, 160 frames were checked and no object was drawn with a light material.

![Ghosted, Arctic, Wireframe and Acoustics](assets/2026-12-14-local-models-in-place-update/styles.jpg)

![The 228 MB model after loading, and with hidden and coloured objects](assets/2026-12-14-local-models-in-place-update/large-model.jpg)

### Far from the origin

S2.1 left open whether `Float64Array` positions render correctly. They do. Neither user file is far from the origin
(228 MB model: up to 207 m), so a generated scene was used: a sphere, a slab and 60 slats 10 mm wide, once at the
origin and once at Swiss national coordinates (2 683 000, 1 247 000, 450 m). Of 256 000 pixels, 0 differ.

![The same scene at the origin and at Swiss national coordinates](assets/2026-12-14-local-models-in-place-update/near-and-far.jpg)

## Why the two saves differ so much: Rhino's ids really changed

The import does not change any id. The raw GUIDs in both files were read with `rhino3dm` and compared with both manifests:

| Check | Result |
| --- | --- |
| Manifest ids that are not a raw GUID of their own file | 0 of 115, 0 of 185 |
| The 97 added ids that occur anywhere in the first file | 0 |
| The 27 removed ids that occur anywhere in the second file | 0 |
| GUIDs in both files (meshes) | 88, all matched by the import |
| Added objects with the same mesh hash as a removed one | 0 |

The second file was edited substantially. Of the 97 new objects, 82 are Breps and Extrusions; the first file has only
meshes and curves. Of the 27 removed meshes, 10 have an added object of the same size and triangle count elsewhere.
These look like objects that were copied and deleted instead of moved; Rhino then gives the copy a new GUID.

For users this means: an object that is copied and deleted in Rhino counts as removed and added, so it loses its
material, its linked sound and its hidden state. An object that is moved keeps them.

## Other behaviour checked in the app

| Case | Result |
| --- | --- |
| 228 MB file with 24 of 59 layers hidden in Rhino | Their 167 objects start hidden |
| Click and hover after three updates | Select and outline the new copy, by our GUID |
| New version while v1 is open | Stays on v1, the store offers the new one |
| Lost graphics context, then "Reload 3D view" | The model loads again |
| Unknown project id | Message, then Home |

After a lost graphics context, what the user had hidden is forgotten; only the file's own hidden layers are hidden
again. The Speckle path does the same today.

## Left for the next steps

| Step | What | Where |
| --- | --- | --- |
| S2.4 | The Object Explorer still lists one "Unknown" group per bucket; automatic detection of the "Acoustics" layer does not work yet | reads `modelStore.tree` |
| S2.5 | Saved scene, panel layout, Home elements hidden while a project is open, autosave | `hooks/useProjectFromUrl.ts`, `setSessionBaseRevision` before the first commit |
| S2.5 | Sounds linked to objects: `refreshEntityLinksAndPositions` runs after each update, through the tree version, but still reports to `modelVersionStore` | `modelStore.setLinkReconciliation` |
| S2.7 | "Model changed since this run" on simulation cards | `onUpdated` of `followModelRevisions` hands over the two revisions, the diff and the buckets |
| S2.7 | Version menu, banner and a retry button; a failed load or update only shows a message now | `viewRevision`, `retryUpdate`, `banner`, `updateError` |

## Not verified

- A linked sound following a moved object, and a simulation card after an update: both need the saved scene (S2.5).
- A failed bucket in the real viewer. It is covered by a unit test with a fake viewer only.
- The graphics-memory peak of a full re-upload, when every bucket is held twice. It is unmeasured and belongs to step
  S5.3.
- What happens when the user hides or selects an object while an update is loading: during that time (up to about 0.6 s
  here) the viewer finds the new, still invisible copy first, so the effect is expected only after the swap.
- macOS, other browsers, other graphics cards and a production build.
- Frame timing: the app window was not on screen, so frames came from a 16 ms timer. Loading times of the first loads
  were taken without it.

## Validation appendix

Run on 2026-12-14, branch `feat/lm-s2-3`.

| Check | Result |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit` (`frontend/`) | 0 errors |
| `./node_modules/.bin/vitest run` (`frontend/`) | 94 files, 718 passed; 17 new in `apply-model-revision.test.ts` and `follow-model-revisions.test.ts` |
| `./node_modules/.bin/knip --no-progress` (`frontend/`) | exit 0 |
| `scripts/check_doc_paths.py`, `check_css_tokens.py`, `gen_code_map.py --check`, `check_api_surface.py` | exit 0 |

How to repeat: start the backend, one `cpu` worker and the frontend, upload a file through `/api/uploads`, open
`/?project=<project_id>`, then upload another file with the same `project_id`. The measuring script wrapped
`SpeckleRenderer.render` and is not in the repository. The test projects were deleted afterwards.
