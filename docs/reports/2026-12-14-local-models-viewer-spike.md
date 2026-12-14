---
status: done
date: 2026-12-14
plan: docs/plans/2026-12-14-local-models.md (step S0.2)
---

# Local models: viewer spike in the real app

## Verdict: GO

`@speckle/viewer` 2.26.9 can render our own meshes through a custom loader, and can replace one bucket in the open
viewer. After a swap the picture is the same as before it in all three view modes and all four render styles, the
camera does not move, and no frame shows the old and the new copy together. The fallback (dispose and reload) is
not needed. This also holds for 20 000 and 40 000 objects, the size of real .3dm files (parser spike S0.3).

**The chunking rule changes.** It must count objects as well as triangles:
`K = clamp(ceil(triangles / 150 000 + objects / 1 800), 1, 16)`. Reasons under "Many objects".

The go depends on five things that `loadObject` + `unloadObject` do not do by themselves. All five are in the spike
and must be carried into `apply-model-revision.ts`:

| # | Without it | What the spike does |
| --- | --- | --- |
| 1 | Hide, isolate, colours and selection are lost on the new copy | `applyVisibility({ force: true })`, then re-select |
| 2 | A bucket with several batches shows both copies for 4 to 8 frames, the new one unfiltered | `PendingSubtrees`, a viewer extension, keeps the new subtree invisible until the old one is unloaded |
| 3 | In Sounds the whole model turns light for about 220 ms | `useSpeckleDarkMode` repaints when `worldTreeVersion` changes, so `incrementWorldTreeVersion()` must be the last call |
| 4 | The model bounds keep their old size (viewer bug, below) | The world box is rebuilt from the live batches |
| 5 | An object the user already deselected is highlighted again | The selection is read from `SelectionExtension`, not from `speckleStore.selectedObjectIds` |

## What was built

- `frontend/src/lib/model/`: `LocalModelLoader.ts`, `chunking.ts`, `mesh-cache.ts`, `pending-subtrees.ts` (meant to
  stay), and `viewer-spike.ts`, `viewer-spike-flag.ts` (dev only, to delete when S2 loads real models).
- `?spike=1` in a development build loads a JSON fixture; `u` swaps the next bucket and lifts one object by 0.5 m.
  `fixture=` and `k=` choose the model and the bucket count. Without the parameter nothing is loaded from the spike.
- Two small additions to existing code, with no effect today: an optional `force` on `applyVisibility`, and the
  repaint in `useSpeckleDarkMode` (the tree version only changes at load, when Sounds is off).

## Measurements

Dev server, in-app Chromium 156, Intel Arc Pro (D3D11), 1024 × 768 at 1.5 pixel ratio. Fixtures are generated:

| Fixture | Objects | Triangles | K from the rule |
| --- | --- | --- | --- |
| usual | 360 | 18 000 | 1 |
| stress | 600 | 307 200 | 3 |
| large | 2 400 | 1 228 800 | 10 |
| many20k | 20 000 | 1 440 000 | 16 |
| many40k | 40 000 | 2 000 000 | 16 |
| many40k-light | 40 000 | 720 000 | 16 |

### First load and swap

Milliseconds. First load is one run; a swap is load + unload, median of 12 (min to max).

| Fixture | K | First load | Swap | Batches in the bucket |
| --- | --- | --- | --- | --- |
| usual | 1 | 100 | 92 (74 to 97) | 1 |
| usual | 4 | 344 | 86 (70 to 88) | 1 |
| usual | 16 | 1 251 | 83 (69 to 86) | 1 |
| stress | 1 | 193 | 161 (152 to 177) | 1 |
| stress | 4 | 404 | 105 (99 to 111) | 1 |
| stress | 16 | 1 305 | 89 (74 to 92) | 1 |
| large | 1 | 653 | 504 (469 to 609) | 3 |
| large | 4 | 730 | 190 (177 to 233) | 1 |
| large | 16 | 1 931 | 116 (111 to 122) | 1 |

Re-applying the state takes under 1 ms (median 0.2 to 0.7 ms). An earlier run of the same nine cases gave the same
picture (first load 96 to 1 597 ms, swap 85 to 484 ms).

A bucket costs about 80 ms before it holds anything, so more buckets hardly speed up a swap of a small model and cost
80 ms each at load. This confirms the limits of 1 and 16 for small models.

### Many objects

Real .3dm files expand to 18 000 to 38 000 objects once blocks are resolved. Same method; one run per case (many20k at
K = 16 ran twice, the table shows the second), a swap is the median of 5. First load starts when the fixture is parsed, so download and parsing are not included.

| Fixture | K | First load (ms) | Swap (ms) | Swap with half hidden and all coloured (ms) | Batches |
| --- | --- | --- | --- | --- | --- |
| many20k | 1 | 1 405 | 1 105 | 1 954 | 21 |
| many20k | 4 | 1 346 | 276 | 562 | 20 |
| many20k | 16 | 1 969 | 128 | 313 | 32 |
| many40k | 1 | 2 064 | 1 897 | 3 343 | 41 |
| many40k | 4 | 2 057 | 506 | 1 239 | 40 |
| many40k | 16 | 2 737 | 144 | 506 | 48 |
| many40k-light | 1 | 1 629 | 1 298 | 2 794 | 40 |
| many40k-light | 4 | 1 601 | 376 | 1 181 | 40 |
| many40k-light | 16 | 2 163 | 132 | 467 | 48 |

**Why the rule changes.** A fit over all 18 cases in this report gives, for the bucket being reloaded: 77 ms, plus
24 ms per 1 000 objects, plus 293 ms per million triangles (within 21 % of every case). So 150 000 triangles cost as
much as about 1 800 objects. The triangle-only rule sees half of that: it gives 40 000 light objects K = 5, which the
fit puts at about 310 ms per swap, against 132 ms measured at K = 16. The price of K = 16 is 0.5 to 0.8 s more on the
first load. The small fixtures keep their K, and `large` goes from 9 to 10.

Files in the S0.3 range always reach K = 16. The largest (38 000 objects, 4.5 million triangles) would swap in about
220 ms by the same fit; that case was not measured, and neither was a limit above 16.

**Renderer memory.** Geometries, batches and tree nodes were the same before and after 5 swaps in every case. The
texture leak grows with the bucket: 64 bytes per reloaded object, so about 2.5 MB per swap at 40 000 objects and
K = 1, and 160 KB at K = 16. The JS heap read between 410 MB and 1.5 GB, with no pattern by K; garbage collection could
not be forced and the page also holds the parsed fixture, so these values say little.

**Hide, isolate, colour** through `speckleStore`, time the page is blocked (ms, range over the K values and, for 40 000,
both fixtures). Hidden and ghosted objects were counted after each step and matched exactly.

| Action | 20 000 objects | 40 000 objects |
| --- | --- | --- |
| Hide 1 object | 4 to 6 | 5 to 15 |
| Isolate 1 object | 24 to 30 | 41 to 71 |
| Colour 1 object | 1 | 1 |
| Show all, un-isolate | 0 to 2 | 0 to 5 |
| Hide half, first time | 354 to 482 | 670 to 789 |
| Hide half, again | 15 to 18 | 22 to 33 |
| Isolate half | 16 to 19 | 27 to 49 |
| Colour all in 10 groups | 316 to 365 | 626 to 672 |
| Hide half with all coloured | 116 to 141 | 217 to 307 |

Working on single objects stays responsive. Colouring the whole model, and the first large hide, block the page for
0.3 to 0.5 s at 20 000 objects and 0.6 to 0.8 s at 40 000; K makes no difference. Why only the first large hide is slow was not
investigated. Opening the model also blocks the page once for 0.3 to 0.4 s after the geometry is loaded.

### Picture after a swap

One bucket is reloaded with identical geometry, with one object hidden, one coloured and one selected inside it. The
canvas is compared before and after, scaled to 400 × 300 (120 000 px); a pixel counts when a channel moves by more
than 12 of 255. "Bare" is the swap without re-applying state.

| View | Style | Bare | stress, K = 4 | large, K = 1 (3 batches) |
| --- | --- | --- | --- | --- |
| Default | Rendered | 633 | 0 | 4 |
| Default | Ghosted | 625 | 0 | 10 |
| Default | Arctic | 743 | 0 | 19 |
| Default | Wireframe | 661 | 0 | 0 |
| Default, isolate | Rendered | 54 425 | 0 (second swap) | 0 (shadow hidden) |
| Sounds | Rendered (fixed by the app) | 47 | 0 | 0 |
| Acoustics | Rendered | 5 057 | 0 | 3 |
| Acoustics | Ghosted | 4 975 | 0 | 8 |
| Acoustics | Arctic | 5 291 | 0 | 15 |
| Acoustics | Wireframe | 5 151 | 0 | 0 |

- "Bare" is measured on stress. Hidden, isolated, coloured and selected ids were the same before and after every swap.
- **Isolate:** the first swap changes the ground shadow (56 114 px on stress). Isolating alone leaves the shadow of the
  full model; loading or unloading a subtree makes the viewer redraw it for what is visible. The objects themselves
  are unchanged: 0 px on the next swap, and 0 px with the shadow hidden.
- **large, K = 1:** 3 to 19 scattered pixels differ. They also differ with the shadow hidden, and a plain redraw
  without a swap gives 0. The cause was not found. It did not occur with one batch per bucket.
- **Right after a swap** ambient occlusion restarts and settles over the next frames: 2 014 px in Rendered, 30 841 px
  in Arctic. Any pipeline reset does the same (1 987 and 31 048 px), so in Arctic a swap is visible as a short fade.

### Overlap of the old and the new copy

| Case | Frames with both copies | Largest difference in those frames |
| --- | --- | --- |
| One batch per bucket | 0 | none |
| Three batches, plain load then unload | 4 to 8 | 576 px (the hidden object and the unfiltered colours show) |
| Three batches, with `PendingSubtrees` | 0 | 0 px in every frame before the unload |

Several batches per bucket will be common: the viewer makes one batch per render material, per 500 000 vertices, and
per object limit of the GPU (1 015 objects here). The loader does not send materials yet.

### 50 swaps (stress, K = 4)

| | Before | After 50 |
| --- | --- | --- |
| Geometries / batches / shader programs / tree nodes | 7 / 4 / 17 / 604 | 7 / 4 / 17 / 604 |
| Textures | 42 | 142 |
| JS heap, no forced collection | 156 MB | 213 MB (peak 318 MB at swap 20) |

- Two textures leak per swap, both inside the viewer: the batch's transform texture (64 bytes per object, about 9 KB
  here) and a colour ramp (4 bytes). The ramp already leaks today on every recolour. Too small to block the plan.
- Memory is released: of 8 replaced batches, 0 batches and 0 geometries were still alive after forcing allocations.
  3 of 8 sampled render views (emptied shells) were; what holds them was not found.

### Interactions after a swap

Real mouse and keyboard input, stress, K = 4.

| Interaction | Result |
| --- | --- |
| Camera | Position, rotation, near and far planes identical after every measured swap |
| Hover outline | Follows the swapped object; cleared by a swap until the pointer moves |
| Click selection | Selects by our GUID; the app shows the object's name |
| Box select | 7 objects, all our GUIDs, and still selected after swapping every bucket |
| Drag handler | Listener and gizmo unchanged by a swap; dragging moves the listener (Y 55.46 to 55.86, same without a swap) |
| Bounding box | Shoebox drawn and unchanged by a swap; bounds follow a lifted object (2.01 to 2.51 m) once fix 4 is in |
| Area drawing | A polygon started before swapping every bucket is finished and saved after it (4 points) |

## Viewer facts for the next steps

- **Bounds bug.** `World.reduceWorld(batch.bounds)` searches by identity, but `bounds` is a new box on every read. The
  search fails and the viewer removes the last box, which is the one just loaded. The app reads this box for the
  Shoebox size and the edge depth bias.
- **Faces.** The converter shortens count-prefixed `faces` in place, which typed arrays do not allow. A chunk flagged
  `processed: true` is read as plain triangle indices, so `Uint32Array` blobs can be used directly.
- **Ids** must not contain `~` or `#`: the tree reads them as instance and duplicate markers.
- **Tree roots.** The Object Explorer lists one root per bucket until it reads the manifest tree (S2).
- **From reading the code, not measured:** effects that depend on `worldTree` do not run again after a swap, because
  the tree object is the same. `useAcousticLayerIsolation` is one; it needs the new manifest tree as its input.

## Not verified

- With 20 000 and 40 000 objects: the pixel comparison, the GPU time per frame, picking, and the Object Explorer list
  while it is open.
- The real test model `d6aae1de14` and real user files: the spike has no backend, so "usual" stands in for them. Its
  object count comes from the ids in that saved scene; 50 triangles per object is an assumption.
- Swaps that add or remove objects, or empty a bucket. Only moved and unchanged objects were swapped.
- Objects with render materials, and Sounds with sound lights (no sounds were in the scene).
- Frame timing on a visible window. The app window was not on screen, so animation frames came from a 16 ms timer.
- macOS, other GPUs, a production build, and the share view.

## Seen on the way, not caused by swaps

Dragging a listener and releasing within 200 ms selects the object under the pointer. The viewer treats any press
shorter than `MIN_CLICK_TIMING` as a click, even when the pointer moved. Reproduced without a swap.

## Validation appendix

Run on 2026-12-14, branch `feat/lm-s0-2`, in `frontend/`:

| Check | Result |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit` | 0 errors |
| `./node_modules/.bin/knip --no-progress` | exit 0, no new entry in `knip.json` |
| `./node_modules/.bin/vitest run` | 82 files, 580 passed (8 new: chunking 5, mesh cache 3) |
| `http://localhost:3100/` without `?spike=1` | Home page as usual; no spike module or fixture requested |

How to repeat the browser part: `node scripts/gen-model-spike-fixtures.mjs`, start the dev server, open
`/?spike=1&fixture=stress&k=4`. `window.__viewerSpike` exposes the viewer, the stores and
`swapBucket(bucket, { change, reapply, hold })`; `reapply: false` and `hold: false` show the bare behaviour. The probes
counted drawn frames by wrapping `SpeckleRenderer.render` and read the canvas back after each one. They are not in the
repository.

The final code was used for everything in the tables, with three exceptions: the Shoebox was drawn before fixes 2
and 4 were added, area drawing was run before fix 2, and the Sounds flash was measured before fix 3. Every measurement set K in the URL, so the new chunking rule does not affect them.
