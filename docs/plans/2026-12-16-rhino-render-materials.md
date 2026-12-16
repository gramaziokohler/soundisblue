---
status: active
created: 2026-12-16
branch: feat/rhino-render-materials
tier: strict
---
# Rhino render materials

## Goal
A Rhino `.3dm` upload keeps each object's render material: colour, opacity and, where present, roughness,
metalness and emission. The app stores it in the model manifest and the viewer shows it in the Default view with the
Rendered style. No textures. No change to object ids, mesh hashes or the manifest format number.

## Done when
- [ ] A `.3dm` with a material by object, by layer, by parent (block) and a PBR material imports with the right
      material on every object; an object without a render material has none.
- [ ] The manifest has a `materials` table and an optional `material` on each object; `format` stays 1; a manifest
      written before this change still loads, and the code before this change loads a new manifest.
- [ ] Default view + Rendered style shows the Rhino colours; glass is see-through.
- [ ] Ghosted, Arctic and Wireframe look as today. Sounds view looks as today. Acoustics view shows acoustic
      colours only: an object without an acoustic material is neutral, not Rhino-coloured.
- [ ] A re-upload that changes materials only updates the colours in place, without a full reload, and does not mark
      simulation results as outdated.
- [ ] A project file (`.sibproj`) export and import keeps the materials.
- [ ] `docs/reference/model-format.md` describes the new fields and tells the Rhino plugin to send them.
- [ ] Gates: ruff + pytest on touched backend files, vulture + `scripts/check_api_surface.py`, full backend suite;
      `tsc --noEmit`, vitest on touched files, knip; `scripts/check_doc_paths.py`, `scripts/gen_code_map.py --check`;
      `/code-review` before publish.
- [ ] Live check done by the user (see the last step).

## Design

### Data
Manifest (`ModelManifest`, and the same two fields on `ConvertedModel`):

    "materials": [ { "id": "<rhino material guid>", "name": "Glass", "color": "#aaccdd", "opacity": 0.35,
                     "roughness": 0.1, "metalness": 0.0, "emissive": "#000000" } ],
    "objects":   [ { ..., "material": "<id>" } ]        // absent or null: no render material

- `materials` defaults to `[]`, `material` to `None`. Both optional, so format 1 stays and a rollback is safe
  (Pydantic ignores unknown fields). Known cost: old code that rewrites a manifest (project-file export after a
  rollback) drops the materials. Accepted.
- New schema `ModelMaterial`: `id`, `name`, `color` and `emissive` as `#rrggbb`, `opacity`, `roughness`, `metalness`
  in 0..1, rounded to 3 decimals so equal materials compare equal. All five values are always written, never null.
- Material id: the Rhino material GUID (`Material.Id`), lower case. Only materials that an imported object uses are
  written. The form `color:<rrggbb>` is reserved for a later display-colour fallback; nothing writes it now.
- `check_content` (`services/model_content.py`): material ids unique, every `object.material` is in the table, at
  most `MODEL_MAX_MATERIALS` entries (new constant in `config/constants.py`).
- Limits in constants, not in code: `MODEL_MAX_MATERIALS`, `MODEL_MATERIAL_MIN_OPACITY` (0.1: a fully transparent
  object could not be seen or picked).
- Never in the manifest: texture or file paths. The share view receives the manifest as it is.

### Flow
1. Reader (`rhino3dm_reader.py`). Resolve the material index per emitted object:
   - `MaterialFromObject`: `attributes.MaterialIndex`.
   - `MaterialFromLayer`: the layer's `RenderMaterialIndex`.
   - `MaterialFromParent`: the resolved index of the nearest block instance up the `path`; a top-level object
     falls back to its layer. `_emit` and `_emit_members` pass the instance's resolved index down, next to
     `visible`.
   - Index -1 or not in `File3dm.Materials`: no material.
   Materials are resolved per emitted object, not per cached member mesh: `_member_meshes` stays geometry only.
2. Conversion of one Rhino material, once per index (cached):
   - `IsPhysicallyBased`: `BaseColor`, `Roughness`, `Metallic`, `Opacity`, `Emission`. `Alpha` is ignored.
   - Legacy: `DiffuseColor`; opacity = 1 − `Transparency`; roughness = 1 − `Shine` / `Material.MaxShine`
     (255), clamped to 0..1; metalness = 0; emissive = `EmissionColor`. `Reflectivity` is ignored.
   - Opacity is clamped to `MODEL_MATERIAL_MIN_OPACITY`..1.
3. `ImportResult` gets `materials` and `add(..., material=None)`; `ImportedObject.material`.
   `converted.py::_convert_object` copies it; `ConvertedModel` and `ModelStore.commit` carry the table into the
   manifest. `.obj`, `.stl`, `.glb`, `.ply` write no materials.
4. Diffs. New category `restyled` in `diff_manifests` (backend) and `diffManifests` (frontend), same rule in
   both: an object in both revisions whose resolved material values (colour, opacity, roughness, metalness,
   emissive) differ, including set to unset. A new material name or a new material id with equal values is not a
   change. `bucketsToReload` adds `restyled`: the material is baked into the batches at load.
5. Loader (`LocalModelLoader.ts::toSpeckleMesh`). `LoadableObject` gains the resolved material. When set, raw gets
   `renderMaterial: {id, diffuse, emissive, opacity, roughness, metalness}` with colours as `0xRRGGBB` numbers and
   all four hash inputs set (@speckle/viewer 2.26.9 reads `raw.renderMaterial` on the node or an ancestor and
   splits batches by `color/opacity/roughness/metalness`; verified in its bundle 2026-12-16). When unset, no
   `renderMaterial`: the viewer default, as today.
6. Views.
   - Default view: Rendered shows the materials; the other styles override base materials already.
   - Acoustics: objects without an acoustic assignment that have an imported material get one neutral colour
     group in the `setUserObjectColors` call (`useSpeckleSurfaceMaterials.ts::getColorGroups` only lists assigned
     objects today). Neutral colour: a constant equal to the viewer's default grey.
   - Sounds: must look as today. Its dark material already replaces the base materials; check that it also
     covers transparent batches (glass), and extend it if not.

### Decisions
1. **Table + reference.** Rejected: inline per object. It repeats the same seven values on up to 50,000 objects
   and makes "same material" a value comparison everywhere.
2. **No fallback to the display colour.** An object without a render material has no `material` and renders in
   the viewer's default grey. This matches Rhino's Rendered mode (default material) and keeps today's look for
   every existing model. Rejected: object or layer colour as fallback. Rhino's default layer colour is black and
   layer colours are picked for line work (pure red, cyan), so many models would turn black or garish on the next
   upload. It can come later as an opt-in (follow-up).
3. **PBR first, legacy mapped** as in Flow 2. Rejected: legacy fields only. A PBR material's `DiffuseColor` is
   often not its base colour.
4. **No user switch.** Rendered style shows the model appearance; Arctic is the neutral look. Rejected: a "model
   appearance" toggle. One more control for something the style menu already does.
5. **Diff category `restyled`.** It counts for: bucket reload in the in-place update. It does not count for:
   project event `n_changed` (documented as mesh only, and no client reads the counts),
   `model_version_impact_service` (no acoustic effect, results stay valid), the version menu.
   Rejected: reuse `changed`. It would mark results as outdated after a colour change.

### Alternatives rejected
- Bump the manifest format to 2: breaks a rollback on production, where master deploys on merge.
- Vertex colours in the mesh blob: changes mesh hashes, so every object would count as changed.
- Restyle live batches without a reload: the viewer splits batches by material, so a colour change moves objects
  between batches. Reloading the bucket is the existing, tested path.
- Textures: SBM1 has no UVs. Out of scope.

### Out of scope (follow-ups)
- Rhino plugin (`feat/rhino-live-sync`): must send `materials` and `material` with the same rules. Only the
  format doc note is in this plan.
- `.obj` (`mtl` Kd) and `.glb` (pbrMetallicRoughness) feeding the same fields.
- Opt-in display colours (`color:<rrggbb>` ids).
- Suggest acoustic materials from Rhino material names (`docs/plans/2026-12-15-ca-material-library.md`).

## Steps
Backend commands run from `backend/` with `$PY` = `C:/Users/tbouizargan/.local/share/mamba/envs/soundisblue/python.exe`;
frontend commands from `frontend/`. Each behaviour change starts with a failing test. Commit bodies:
Problem / Solution / Validation.

1. [x] **Fix the manifest shape.** Files: `backend/models/schemas.py` (`ModelMaterial`, `ModelObject.material`,
   `ModelManifest.materials`, `ConvertedModel.materials`), `backend/config/constants.py`,
   `backend/services/model_content.py` (`check_content`), `backend/services/model_store.py` (`commit` takes
   `materials`), `frontend/src/lib/model/model-types.ts`, `frontend/src/lib/model/manifest-test-fixtures.ts`.
   Check: new tests in `tests/test_model_store.py`: a manifest without the fields loads; an unknown `material`
   reference, a duplicate id and too many materials are refused; a manifest with the fields validates under a copy
   of the old schema (extra fields ignored). `"$PY" -m ruff check <files>`, `"$PY" -m pytest tests/test_model_store.py -q`,
   `node node_modules/typescript/bin/tsc --noEmit`. Parallel: no, steps 2 to 5 depend on it.
2. [x] **Reader.** First check, before any code: in a scratch Python session build a file with a layer material
   and read it back. Does `Materials.FindFromAttributes` resolve the layer case? How are `PhysicallyBased.BaseColor`
   and `Emission` typed (floats 0..1 or 0..255)? What does `Shine` hold for a default material? Write the answers in
   the Log; if `FindFromAttributes` handles the layer case, use it for the non-block cases.
   Files: `backend/tests/fixtures/models/builders.py` (a `.3dm` builder with: layer material, object material,
   block member from parent, nested block from parent, PBR material, glass, none),
   `backend/services/model_import/rhino3dm_reader.py`, `backend/services/model_import/normalize.py`,
   `backend/services/model_import/converted.py`.
   Check: `tests/test_model_import_rhino.py` covers each builder case, the legacy mapping, the opacity clamp, and
   that ids and mesh hashes equal those of the same file without materials. `tests/test_model_import_worker.py`:
   the committed manifest has the table, and a saved `converted.json` without `materials` still loads.
   ruff + both pytest files. Parallel: yes, with steps 4 and 5.
3. [x] **Backend diff and consumers.** Files: `backend/services/model_versions.py` (`ModelDiff.restyled`,
   `diff_manifests`), tests in `tests/test_model_store.py`. No code change expected in
   `services/project_events.py` and `services/model_version_impact_service.py`: add one test each that a
   material-only revision reports `n_changed == 0` and leaves every object unchanged in the impact. Also
   `tests/test_project_archive.py`: a round trip keeps `materials` and `material`.
   Check: ruff, the touched pytest files, `"$PY" -m vulture` as in AGENTS.md, `"$PY" ../scripts/check_api_surface.py`.
   Parallel: yes, with steps 2, 4 and 5.
4. [x] **Frontend diff and in-place update.** Files: `frontend/src/lib/model/model-diff.ts`, `model-diff.test.ts`,
   `model-types.ts` (`ModelDiff.restyled`), `apply-model-revision.ts`, `apply-model-revision.test.ts`.
   Check: tests first: restyled on a value change, on set to unset, not on a name-only or id-only change; the
   same cases as the backend test; `bucketsToReload` includes restyled buckets; a material-only revision reloads
   exactly those buckets. `./node_modules/.bin/vitest run src/lib/model/model-diff.test.ts src/lib/model/apply-model-revision.test.ts`,
   tsc. Parallel: yes, with steps 2, 3 and 5.
5. [x] **Loader.** Files: `frontend/src/lib/model/LocalModelLoader.ts` (and its callers that build
   `LoadableObject`: `tree-source.ts`, `apply-model-revision.ts`), a small pure helper for `#rrggbb` to number and
   manifest material to `renderMaterial` with its own test file, `fake-viewer.ts` if the tests need it.
   Check: unit test: an object with a material gets `renderMaterial` with all fields set and numeric colours; an
   object without one gets no `renderMaterial`. vitest on the touched files, tsc, `./node_modules/.bin/knip --no-progress`.
   Parallel: yes, with steps 2, 3 and 4.
6. [x] **View modes.** First check: how `useSpeckleDarkMode.ts` applies its dark material, and whether a
   transparent batch gets it; how unassigned objects look in Acoustics once they carry a render material.
   Files: `frontend/src/hooks/useSpeckleSurfaceMaterials.ts` (neutral group), `frontend/src/utils/constants.ts`
   (neutral colour), `frontend/src/components/scene/hooks/useSpeckleDarkMode.ts` only if the check fails.
   Check: unit test for the colour groups (an unassigned object with an imported material is in the neutral
   group; one without is in no group, as today). vitest, tsc, knip. Parallel: no, after step 5.
7. [x] **Docs.** Files: `docs/reference/model-format.md` (manifest section: both fields, the id rule, the
   mapping, "no texture paths", the note for the Rhino plugin and the project file), `docs/plans/2026-12-14-local-models.md`
   (one line in phase 6 pointing here). `.cursor/rules/model-geometry.mdc` and `viewer.mdc` only if a rule changes
   (likely one line each: materials are in the manifest; Acoustics neutralises imported colours), then
   `scripts/sync_claude_rules.py`. Check: `scripts/check_doc_paths.py`, `scripts/gen_code_map.py --check`.
   Parallel: yes, with step 6.
8. [ ] **Measure.** Upload the test model and one file with many materials. Note batch count and frame time in
   Default + Rendered against master. If draw calls grow too much, lower `MODEL_MAX_MATERIALS`. Past the cap the import keeps the
   materials in order of first use (warning code `materials_limited`). Parallel: no.
9. [ ] **Publish gates.** Full backend suite (`"$PY" -m pytest -q`), full vitest, tsc, knip, vulture, API surface,
   doc checks, `/code-review`. Parallel: no.
10. [ ] **Live check (user).** Upload a `.3dm` with a layer material, an object material, a block whose members
    are "by parent", and a glass material.
    - Default view + Rendered: each object has its Rhino colour, glass is see-through, an object without a
      material is grey. Selection and hover still work on glass.
    - Ghosted, Arctic, Wireframe: as before.
    - Acoustics view: only assigned acoustic materials are coloured. Sounds view: as before.
    - Change two material colours in Rhino, save, upload again: colours update in place, the camera and the
      selection stay, results are not marked outdated.
    - Export the project file, import it as a new project: same colours.

## Risks / open questions
- `FindFromAttributes` and the layer case, and the type of PBR colours in rhino3dm 9.2.0: not verified. First
  check of step 2.
- Draw calls: the viewer makes one batch per material per bucket. A file with hundreds of materials can be
  slower. Step 8 measures; the cap is the remedy.
- Transparent objects: picking, hover outline, section planes and the Sounds dark material on transparent
  batches are not verified. Steps 6 and 10.
- In Acoustics, a neutral colour group on a glass object may stay transparent or turn opaque, depending on the
  filter material the viewer picks. Either is acceptable; note which one in the Log.
- Legacy `Shine` to roughness is a guess at Rhino's look, not its own conversion. Adjust after the live check.
- A material shared by a block definition and resolved "by parent" gives different materials to copies of one
  member. This is correct, and the reason materials are not cached with the member mesh.
- After a rollback, a project-file export written by the old code has no materials. Accepted.
- Open: should a later display-colour option be per project or per upload? Not needed now.

## Log
- 2026-12-16: plan written (drafted on Fable). Verified that day: rhino3dm 9.2.0 material API
  (`File3dm.Materials`, `ObjectAttributes.MaterialSource`/`MaterialIndex`, `Layer.RenderMaterialIndex`,
  `Material.IsPhysicallyBased`/`PhysicallyBased`); @speckle/viewer 2.26.9 reads `raw.renderMaterial` and batches by
  its values; manifest `format` is pinned to 1 and Pydantic ignores extra fields. Code read: `ModelStore.commit`,
  `check_content`, `converted.py`, both diffs, `LocalModelLoader.ts`, `useSpeckleSurfaceMaterials.ts`,
  `useSpeckleDarkMode.ts`.
- 2026-12-16: steps 1 to 7 done on `feat/rhino-render-materials`. rhino3dm 9.2.0, checked with a scratch file:
  `Materials.FindFromAttributes` resolves by object and by layer but returns a default material (index -1) for "by
  parent", so the reader resolves all three by hand; `Materials.FindIndex` gives None for -1 and past the end.
  `PhysicallyBased.BaseColor`/`Emission` are `Color4f` floats 0..1 (float32: 0.2 reads 0.20000000298);
  `DiffuseColor`/`EmissionColor` are (r, g, b, a) tuples 0..255. A default material has `Shine` 0 and
  `Material.MaxShine` is 255, so it maps to roughness 1. Every value survives Write/Read. In the builder,
  `Materials.Add` returns 0, not the new index. The Sounds view needed no change: its dark material is opaque and
  replaces every mesh batch, transparent ones included. Added beyond the plan: past `MODEL_MAX_MATERIALS` an object
  keeps the grey with a `materials_limited` warning (the commit would otherwise refuse the whole upload), and a
  material value that is not finite falls back to its default. Acoustics neutral grey = the viewer's null material
  (0x7f7f7f), token `--color-scene-default-surface`.
