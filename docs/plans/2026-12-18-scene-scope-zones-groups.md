---
status: done
created: 2026-12-18
branch: feat/scene-scope-zones
tier: strict
---

# Sound scene bubble: scope, photo viewpoint, zones and sound groups

## Context
The Simple-mode composer (`frontend/src/components/simple/ScenePromptComposer.tsx`) sends a prompt, a few option
chips and an optional reference image. The LLM pipeline (`backend/services/llm_service.py`: model analysis →
scenarist → foley + speech → generate → orchestrate) always sees the **whole model**, and the image is only a loose
"reference image": nothing tells the LLM where in the model it was taken. The space typology is hidden in the "+"
menu; re-analysis only happens when a *different* typology is typed.

Pieces that already exist and are reused:
- Pick objects / draw area: `SurfaceGridEditor.tsx` (grid listener) with `ObjectPickerBar`,
  `useObjectSelectionPhase`, `AreaDrawingBanner`, `useAreaDrawingStore` (keyed by card index).
- The expert text card's `drawnArea` only places unlinked sounds at random **after** the LLM call
  (`analysisStore.ts`, `generatePositionsInArea`); it never reaches a prompt.
- A listener (`frontend/src/types/receiver.ts` `ReceiverData`) stores position, yaw/pitch/roll and `focalLength`:
  a full camera pose.
- Background beds are a category of their own (`_is_background_entry`, global, never scheduled, levels clamped).
- Scenes already run concurrently (`sceneWorkflowStore.ts`, one `SceneRun` per scene).
- The DAW (`DAWDock.tsx`) is a flat track list sorted by `soundGroup`. **`soundGroup` already means the sound's
  category** (`background | sound_event | speech`): the new groups use a different name (`sceneGroupId`).

User decisions (2026-12-18, in the design session):
1. Composer layout **option A**: one "Where" chip (Whole model / Pick objects… / Draw area…) in the chip row, and a
   second row of context chips (typology, image, scope) that show an × on hover.
2. Focus objects **guide, they do not limit**: the scenarist centres activity *around* them; other objects stay usable.
   Foley does not get the focus list. A drawn area is a **hard** boundary (post-check clamps into it).
3. A **pre-check** filters what each agent sees (zone objects + a ring of neighbours + openings + one summary line).
4. Image → **"link to listener as point of view"**, chosen from the listener list, inside the image chip's menu (option A).
5. Multiple zones become **one scene with one group per zone** on one timeline, plus a pinned **Shared** group.
   Groups are a general feature of sound scenes (manual groups too).
6. **No Director agent.** Zone runs are parallel and independent; the shared group holds only background beds.
7. **One orchestration per group**, not one for the scene.
8. The **timeline (DAW) is synced** with the scene panel's groups: same order, collapse, hover, mute/solo.

## Design

### 1. Composer (option A)
- Chip row: `+ Speech · language · duration · atmosphere · Where ▾ · +`. "Where" shows `Whole model`, `N objects` or
  `Area · 38 m²`; its menu starts the pick / draw phase in the viewer (same banners as the grid listener).
- Context row (only when non-empty): typology chip, image chip, scope chip. Each shows an × on hover and on keyboard
  focus (`:focus-within`); on touch (`@media (hover: none)`) the × is always visible.
- **Typology ×** turns the chip into a dashed "Re-analyze on send" chip with ↺ undo. Sends
  `reanalyze: true, spaceTypology: ''` (the LLM re-infers the typology). Today `reanalyze` is only set for a typed,
  different typology: `submit()` and `reanalysisContext` must accept an empty typology.
- **Image chip menu**: Enlarge · Point of view ▸ (None / each listener, with "view saved" / "no view" hint; a listener
  without a saved orientation offers "Set view", which enters its first-person view) · Replace · Remove. The chip shows
  the linked listener's name.
- Area drawing before the scene card exists: draw under a **draft key** in `useAreaDrawingStore`, move it to the new
  scene card's index on submit, drop it on cancel.
- `SceneWorkflowOptions` (`frontend/src/types/sceneWorkflow.ts`) gains
  `scope: { objectIds: string[]; area: DrawnArea | null }` and `image.viewpointListenerId: string | null`.
  `frontend/src/lib/auth/guestDraft.ts` carries the new fields through sign-up.

### 2. Scope in the LLM pipeline
New stateless util `backend/utils/scene_scope.py` (numpy, no service imports), constants in `config/constants.py`:
- **Pre-check** `scope_objects(objects, area, focus_ids, ring_m) -> ScopedObjects`: objects inside the area (footprint
  test), plus every object within `SCENE_SCOPE_RING_M` (2 m) of it, plus every door/window (by analysis name), plus one
  summary line for the rest ("also: kitchen to the east"). Without an area the full list is kept.
- **Visible objects** `objects_in_view(objects, pose, focal_length_mm) -> list[id]`: frustum vs bounding boxes, from the
  linked listener's position, yaw/pitch and focal length (fallback: the viewer's default FPS focal length).
- **Post-check** `clamp_to_area(position, area)`: positions outside the polygon move to the nearest inside point
  (same math as `frontend/src/lib/three/polygon-utils.ts`). Applies to zone groups only, never to the Shared group.

Prompt changes (`llm_service.py`):
| Agent | Input | Rule |
| --- | --- | --- |
| Scenarist (`_build_scenarist_prompts`, `_scenarist_furniture_context`) | scoped objects, focus ids, area extents, viewpoint text | "Centre the activity around and near the FOCUS objects; other objects may still be used." "Place every action inside the AREA." Image note becomes "taken from listener X at [x,y,z] looking at θ; visible: G3, G7…". Zone runs add "this zone has ~N of the M people" and the other zones' titles. |
| Foley (`_build_foley_prompts`) | scoped objects only, **no** focus list | Zone runs: "no background beds: the Shared group provides them". |
| Orchestrate (`_build_orchestrate_prompts`) | one group's entries | Unchanged rules; called once per group. |
| Shared beds (new, small) | prompt, typology, atmosphere, people | Lists 1–3 background beds with levels; no scenario, no orchestration (bed timing is forced by code). |

Model analysis is **not** re-run for a scope change: the analysis stays whole-model and reusable.

### 3. Sound groups (general feature)
- Types: `SceneGroup { id; name; kind: 'shared' | 'zone' | 'custom'; zone?: { area; objectIds; peopleShare } }` on the
  scene card (`AnalysisBaseConfig` scene cards), and `sceneGroupId?: string` on `SoundGenerationConfig`.
  Unset `sceneGroupId` = Shared group, so every existing scene loads as one Shared group (no migration).
- Persistence (Strict): `frontend/src/utils/soundscape-serializer.ts`, `backend/routers/project_scene.py` schema
  (`backend/models/schemas.py`), scene transfer (`backend/services/scene_transfer_core.py`), share filter
  (`backend/services/share_filter.py`: groups are read-only data, zone areas are fine to expose; no space id).
- **Mute / solo per group**: new `mutedGroups` / `soloedGroups` in `audioControlsStore`, resolved **only** in
  `computeMuteSolo` (`frontend/src/lib/audio/utils/mute-solo.ts`): a track is silent when its own state, its group's
  mute, or a solo elsewhere says so. Same scope rule (active scene only).
- UI state (Hard Rule 6): group collapse is UI state → `uiStore` persisted (keyed by scene id + group id); hover
  is session-only (`hoveredSceneGroupId`, like `hoveredSoundCardIndex`).
- Group volume: one fader per group header, an offset in dB applied on top of track volumes (playback and export).

### 4. Timeline sync (DAW ↔ scene panel)
Both UIs read one selector, `sceneGroupRows(sceneId)` (new, `frontend/src/lib/audio/utils/scene-groups.ts`): ordered
groups (Shared first, then zones in analysis order, then custom), each with its sound configs sorted as today
(category order `GROUP_ORDER`, then card index).
- **DAW** (`DAWDock.tsx`): a group header row before each group's tracks: chevron, colour swatch, name, count, M/S,
  fader. A collapsed group keeps one **summary lane** with every clip drawn thin (read-only). Ruler, selection,
  marquee and connection lines skip header rows. A scene with only the Shared group shows **no** header (today's look).
- **Scene panel** (`SceneWorkflowDetail.tsx` sound list, and the expert sound cards of the scene): the same headers.
- **Synced**: collapse, mute/solo, hover (also highlights the zone outline and its sound spheres in 3D), and
  drag-to-move (drop a track head / sound card on a group header sets `sceneGroupId`; one undo entry).
- Menus: track menu gains "Move to group ▸" and "New group from selection" (`daw-menus.ts`, `buildTrackMenuBody`).

### 5. Zones
- Analysis prompt (`_build_analyze_3dmodel_prompts`) adds a `ZONES:` block: `title | typology | groups | people share`.
  The parser keeps zones only when there are 2 or more. Zone outlines are built **in code** from the bounding boxes of
  the zone's groups (2D convex hull of footprints, with a z-range per storey), never by the LLM. Max
  `SCENE_ZONES_MAX` (6).
- New workflow step `zones` in `SceneWorkflowStep`, between `analyze` and `scenario`; it pauses only with 2+ zones and
  only when the scene was started without a drawn area or picked objects (an explicit scope wins).
- Zones step UI: labels floating over each zone in 3D (title editable in place, click to include/skip) plus the
  checklist in the bubble with people per zone; buttons "Create scene with N zones" / "One scene for all".
- Run: one parent scene; per kept zone a group whose pipeline is today's scene pipeline with
  `scope = { area: zone outline, objectIds: zone objects }` (scenarist → foley/speech → generate → orchestrate), all in
  parallel, plus the Shared beds call. Each zone run is a `SceneRun` tagged with its `sceneGroupId`; the parent's
  progress is the aggregate. In-flight recovery (`useJobRecovery`) must restore each zone run.

## Phases (each its own PR, in this order)
1. **Composer chips** (Flexible/Standard): typology and image chips with hover ×, re-analyze on empty typology, "Where"
   chip with pick/draw (draft area key), listener link in the image chip. Tests: `sceneWorkflow.test.ts`
   (re-analyze with empty typology), `guestDraft.test.ts` (new fields).
2. **Scope in prompts** (Standard): `scene_scope.py` util + tests (pre-check ring/openings, frustum, clamp), scenarist /
   foley prompt changes, viewpoint text. Tests in `backend/tests/test_scene_scope.py` and prompt-builder tests.
3. **Sound groups + timeline sync** (Strict): types, serializer, schema, transfer, share filter, `computeMuteSolo`,
   `sceneGroupRows`, DAW headers and summary lane, scene panel headers, drag-to-move, menus. Failing tests first:
   serializer round-trip with groups, old scene loads as Shared, mute/solo resolution with group mute/solo.
4. **Zones** (Strict, pipeline): analysis `ZONES` parsing + outlines, `zones` step, parallel zone runs, shared beds call,
   per-group orchestration, recovery. Tests: parser, outline builder, workflow step skipping (1 zone / explicit scope).

## Implementation steps (Fable plan, 2026-12-18) and decisions on its risks
Shapes fixed for all phases: `ZoneOutline { polygon: [x, y][] (world XY, Z-up); z_min; z_max }` (never `DrawnArea`,
which is card-index coupled and plane-local), `SceneGroup { id; name; kind; zone?: { area: ZoneOutline; objectIds;
peopleShare } }`, `SoundGenerationConfig.sceneGroupId` (unset = Shared), group state keyed
`sceneGroupKey(sceneId, groupId) = "<sceneId>::<groupId>"`. Backend request: `ScenaristStreamRequest.scope:
SceneScopeRequest { focus_ids; area; viewpoint { listener_name; position; forward; focal_length_mm }; zone }`. The
scope is saved in the scenario file, so foley and speech read it from there (no new request field).

- [x] 2.1 `backend/utils/scene_scope.py` (pre-check per member id, frustum, clamp) · 2.2 compaction keeps focus ids
- [x] 2.3 scenarist / foley / speech prompts, `_clamp_entry_positions` area clamp, router passes `scope`
- [x] 2.4 frontend `areaToOutline`, `listenerForward` (camera convention: x = −sin yaw) · 2.5 scope on the scene card,
      in the scenarist body, serializer, transfer strip, regenerate signature
- [x] 3.1 types + `scene-groups.ts` selector/mutations · 3.2 serializer · 3.3 schemas, transfer, share filter
- [x] 3.4 `computeMuteSolo` 4th argument (groups) + one group-volume helper at the 4 volume sites · 3.5 uiStore
- [x] 3.6 DAW display rows (headers, summary lane, `rowTop`), `entryIdMap` keyed by orchestrate id · 3.7 headers in
      `SoundGenerationSection`/`CardSection` (one list for Simple and expert) · 3.8 menus, drag-to-move · 3.9 3D hover
- [x] 4.1 `backend/utils/scene_zones.py` (parse `ZONE:` lines, seed + nearest assignment outlines) · 4.2 prompt, stream
      event, result, serializer · 4.3 per-zone slots `zoneRuns` on the scenario card · 4.4 zone context, foley without
      global beds, `POST /api/shared-beds` · 4.5 `zones` step (`awaiting`), parallel slots, parallel orchestrations ·
      4.6 recovery, member start counted once · 4.7 Zones step UI

Decisions on the Fable risks (main session, user delegated them: "do everything by yourself"):
- R1 zone outlines: seed + nearest-assignment rule (analysis groups are by type, not by place).
- R2 area vs object-linked sounds: linked entries keep their links (the pre-check ring of doors, windows and
  neighbours within 2 m is allowed on purpose); only entries with a guessed position are clamped.
- R7 credits: zones are a members' feature (free accounts never analyze the model), so no credit question remains.
- R8 beds: zone foley drops global beds only; located beds (a fridge hum in the kitchen) stay in their zone.
- R12 storeys: one zone per room per storey, no merge UI. A single-zone scene with a drawn area has no groups.

## Open questions
- None blocking (credits, storeys and single-zone beds are decided above). Revisit R8 if located beds feel wrong live.

## Validation (2026-12-18, PR gramaziokohler/soundisblue#133)
- Frontend: tsc 0 errors; vitest full suite 165 files / 1354 tests passed; knip exit 0; check_css_tokens 0;
  gen_code_map --check up to date.
- Backend: ruff clean on every touched file; pytest on the touched files (scene scope, zones, spatial prompts,
  entity grouping, space scoping, transfer, share filter, project scene, access policy) all passed; vulture exit 0;
  check_api_surface OK (133 routes).
- Fable pre-publish review of the whole branch: 8 findings (all in the zone / group paths), all fixed with tests
  that failed first (commits f00558e4, e4bcbfaa). Single-scene path, persistence, share filter, path safety and
  access policy reviewed clean.
- Not checked: live behaviour in the running app (drawn-area axes, listener forward, 3D labels, DAW drag).
- Follow-up (fixed on `fix/analysis-file-copies`): the save and the transfer listed foley ids as scenario files
  that never exist. Foley and speech results live on the card and `/api/orchestrate` now takes them inline only.
