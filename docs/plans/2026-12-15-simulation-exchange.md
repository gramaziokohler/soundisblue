---
status: active
date: 2026-12-15
branch: feat/simulation-import (app, from origin/master); feat/simulation-export (compas_acoustics, from upstream/main)
---

# Simulation export (compas_acoustics) and import (Sound is blue), no Rhino plugin

## Context

Today the prototype (`feat/gh-simulation-push` in the app, `feat/soundisblue-push` in CA) pushes a Grasshopper
simulation through the Sound is blue Rhino plugin, which provides the pairing token, the document link and a bridge
found by reflection. Every CA user would therefore have to install and pair our plugin.

Option A replaces the push with a file:
- CA writes a finished simulation as an **open, documented bundle**: JSON plus standard float WAVs, readable by any
  software, with a Python reader for round trips.
- Sound is blue imports that bundle into a project (drop it on the page, or use an Import button).

There is no plugin, no pairing and no CA → app code dependency, and it works through Cloudflare Access unchanged.

Decisions:
- **Branches:**
  - CA: `feat/simulation-export` from `upstream/main` (your choice; follows the ca-workflow).
  - App: `feat/simulation-import` from `origin/master`.
  - The prototype branches stay as reference and are not merged.
- **Container:** a folder, plus by default a `.zip` of the same layout. The app imports the `.zip`.
- **Formats:** WAV + JSON only; SOFA later.
- **Tier:** app side is **Strict** (`workers/`, an upload job, persistence of the imported card); CA side is Strict.
  That means a failing test before code, the full area suites, and `/code-review` before publish.

## The bundle format (v1): the contract both sides follow

```
<name>/                       (or <name>.zip with the same entries at its root)
  simulation.json
  irs/<source>__<receiver>.wav    float32 WAV, written by ImpulseResponse.to_wav
  irs/<source>__<receiver>.json   CA's existing IR sidecar (ImpulseResponse.metadata)
```

`simulation.json`:
```json
{
  "format": "compas_acoustics.simulation", "version": 1,
  "generator": {"name": "compas_acoustics", "version": "…"}, "name": "…", "created": "ISO-8601",
  "length_unit": "m", "up_axis": "z",
  "method": "mono | ambisonics | binaural", "settings": {}, "sampling_rate": 48000,
  "frequency_bands": [125, 250, 500, 1000, 2000, 4000, 8000],
  "materials": [{"name": "…", "absorption": [7], "scattering": [7 or []], "transmission": [7 or []]}],
  "objects":   [{"id": "…", "name": "…", "group": null, "role": "boundary", "material": "…", "external_id": null}],
  "sources":   [{"id": "…", "name": "…", "position": [0, 0, 0], "direction": [1, 0, 0]}],
  "receivers": [{"id": "…", "name": "…", "position": [0, 0, 0], "direction": [1, 0, 0], "up": [0, 0, 1]}],
  "responses": [{"source_id": "…", "receiver_id": "…", "file": "irs/….wav", "channels": 4, "sample_rate": 48000,
                 "samples": 96000, "format": "mono | binaural | ambisonic", "ambisonic_order": 1,
                 "channel_order": "acn", "normalization": "sn3d | n3d", "gain_to_raw": 0.031}]
}
```
(Contract update during Part 1: `format` uses CA's `ImpulseResponse.format` values, `ambisonic` not `ambisonics`.
WAVs are peak-normalized: multiply the samples by `gain_to_raw` for the simulated level. `settings` is the IR
`generation` dict, so it includes `method`.)

- `external_id` is the id of the object in the authoring tool. From Grasshopper it is the Rhino object id, set when
  the geometry was referenced from Rhino.
- A JSON Schema (`simulation.schema.json`) ships in CA and is the reference.
- Unknown fields are ignored and `version` gates breaking changes.
- `responses` may be empty: the settings are exported but nothing was simulated.

## Part 1: compas_acoustics (`feat/simulation-export` from `upstream/main`)

Follow the `devflow:ca-workflow` skill and use the `compas-acoustics-bouiz` interpreter.

1. **Python core: `src/compas_acoustics/exchange.py` (new)**
   - `export_simulation(path, scene, responses, name=None, method=None, settings=None, external_ids=None, zip=True)`
     writes the layout above.
   - It reuses `ImpulseResponse.to_wav` and `metadata` (`ir.py:207`, `:165`) and the material data
     (`materials.py` `AcousticMaterial.__data__`), with bands from `defaults.py`.
   - `read_simulation(path)` reads a folder or zip back: a dict, plus `ImpulseResponse.from_wav` (`ir.py:235`) for
     each response.
   - `simulation.schema.json` sits next to the module.
   - Check first how GH scenes carry units. If they are not in metres, convert on export and keep `length_unit: "m"`.
2. **Worker API:** add `export_simulation(scene, responses, path, …)` in `worker/api.py`, next to `simulate`
   (`:125`), so Grasshopper calls the Python writer. No WAV or JSON code in C#.
3. **Grasshopper component `CA_Export_Simulation` (subcategory `Util`)**
   - Inputs: `scene`, `irs` (the existing Simulate output; no change to the Simulate components), `folder`,
     `name`, `zip` (default true), and a Write button or bool, edge-triggered as in the prototype's `Solve`.
   - Outputs: `path` and `status`.
   - Rhino ids come from geometry references, captured where acoustic objects are made (`ModelComponents.cs`; the
     prototype's `RhinoReferences.Remember`), and are passed as `external_ids`.
   - New spec folder `Specs/CA_Export_Simulation/` (metadata.json, icon.png), plus rows in `SpecCoverageTests.cs`,
     `AllComponentsTests.cs` and `docs/grasshopper/python_equivalents.json`.
4. **Docs:** a format page in CA docs (layout, fields, example, how to read it with Python or any JSON+WAV tool).
5. **Tests first:**
   - `tests/test_exchange.py`: a round trip with mono and FOA IRs, a materials-only (no responses) export, schema
     validation, and zip vs folder.
   - Then the full CA check suite and `dotnet test src/compas_acoustics_ghcsharp/CompasAcoustics.sln`.
6. **Upstream value statement** for the PR: "missing capability: simulation results leave Grasshopper/Python in an
   open format". Push only to the fork; open the upstream PR only on your go-ahead.

## Part 2: Sound is blue (`feat/simulation-import` from `origin/master`)

Master already has the pieces this needs: chunked uploads (`routers/projects.py` `/api/uploads…`,
`services/upload_sessions.py`), project folders (`services/paths.py` `project_dir`, `PROJECT_IR_SUBDIR`,
`PROJECT_FILES_URL_PREFIX`), and `.3dm` imports whose object ids are the Rhino `ObjectId`
(`services/model_import/rhino3dm_reader.py:102,186`). So `external_id` matches a `.3dm`-imported model without the
plugin.

1. **Constants and schemas**
   - `backend/config/constants.py`: `SIMULATION_BUNDLE_EXTENSIONS = (".zip",)`, `SIMULATION_BUNDLE_MAX_BYTES`, entry
     and pair limits, `SIMULATION_BUNDLE_FORMAT`, the supported versions, and `JOB_TYPE_SIMULATION_IMPORT` routed to
     `QUEUE_CPU_LIGHT` (next to `JOB_TYPE_PROJECT_IMPORT`, `:1582`).
   - `backend/models/schemas.py`:
     - `SimulationBundle`, ported from the prototype's `PluginSimulationManifest` with base64 dropped.
     - `SimulationImportResult`: bundle summary, per-pair `SoundscapeIRMetadata`, `warnings`.
     - `UploadStartRequest.kind` gains `"simulation"`, which requires `project_id` (validator next to
       `_project_file_makes_a_new_project`).
2. **Upload kind:** in `services/upload_sessions.py`:
   - `_ACCEPTED["simulation"]`.
   - `_prepare` checks that the project exists for `simulation` as it does for `model`.
   - `_import_job` dispatches to the new job type.
3. **Job: `backend/services/simulation_import.py` (new) and its worker handler**
   - It runs where `project_archive_worker` runs.
   - Open the zip safely: no absolute or `..` paths, entry count and size caps, and only `simulation.json` and
     `irs/*` are read.
   - Validate `simulation.json` against `SimulationBundle`.
   - For each response: check the WAV with `soundfile` (channels and rate match the manifest), copy it into the
     project IR folder under a safe generated name, and compute metrics with `pair_metrics`
     (`services/compas_acoustics_engine.py:488`, generation info from the sidecar).
   - Build the IR descriptors with the prototype's `accept` logic (`plugin_simulations.py:138`, `_CHANNELS_TO_FORMAT`,
     `_safe`).
   - The job result is a `SimulationImportResult`.
4. **Frontend logic (Standard tier, vitest)**
   - `types/simulationBundle.ts`, ported from the prototype's `types/pushedSimulation.ts` and re-exported from
     `types/index.ts`.
   - `lib/acoustics/simulation-import-merge.ts`, ported from the prototype's pure `pushed-simulation-merge.ts`
     (`pushedCardFields`, `pushedAssignments`, `pushedListeners`, `pushedSoundCards`, `pushedMaterialInput`, …).
     - Positions are converted from metres to the model's units.
     - Material keys match `external_id` **case-preserved** against the model's object ids (the prototype
       lowercased them).
     - When there is no id match, fall back to a unique object name (and layer, when the bundle has a group).
       Unmatched objects become import warnings, not silent drops.
   - `hooks/useSimulationImport.ts`:
     - Upload with the existing chunked-upload client that model import uses (kind `simulation`), then poll
       `/api/jobs`.
     - Apply the result inside `runWithoutUndo` (`store/undoRedoRegistry.ts`): add materials, listeners and sound
       cards without audio, then add a geometric card in `acousticsSimulationStore` with `state: 'completed'`, the
       mapping and `importedIRIds`, as `useJobRecovery.ts:733-766` does after a run.
     - Register the job with in-flight recovery so a refresh resumes it.
5. **UI (Flexible tier)**
   - An "Import simulation (.zip)" entry where the simulation card is added (next to the import-IRs card), using
     `components/ui/FileDropRow.tsx` in a `ModalShell` dialog modelled on `DirectivityImportDialog.tsx`.
   - A `.zip` dropped on the page is routed there from `fileUploadStore.handleDrop`.
   - Import warnings are shown in the dialog.
   - `useCanEdit()` gates both entries (share view stays read-only).
6. **Gates and docs**
   - `scripts/check_api_surface.py`: no new route, the upload routes already have callers.
   - A glossary row "simulation import" → `simulation_import.py`.
   - Plan copy `docs/plans/2026-12-15-simulation-exchange.md` (status active).
   - `upload.mdc`/`persistence.mdc` pitfalls only if found.

The app reads only JSON + WAV, so it needs **no CA pin change**.

## Order and parallel work

Once the format section above is fixed, Part 1 and Part 2 are independent:
- The app is developed against a hand-made fixture bundle in `backend/tests/fixtures/`, written once with
  `export_simulation` from CA, or by hand.
- Each part can run in its own session.
- The end-to-end check needs both.

## Verification

- **CA:**
  - `pytest tests/test_exchange.py`, the ca-workflow suite (`invoke lint`, `check`, `format`, `test`, `testdocs`,
    `testcodeblocks`, `docs`) and `dotnet test`.
  - A Grasshopper smoke test: Simulate (mono and FOA) → Export → read back with `read_simulation`.
- **App:**
  - `pytest tests/test_simulation_import.py`, written failing first: valid bundle, zip-slip, oversize, WAV/manifest
    mismatch, missing project, metrics present, empty `responses`.
  - The upload-sessions tests.
  - The full backend suite before publish (Strict).
  - vitest for the merge module: id match, case, name fallback, unit conversion.
  - `tsc`, `knip`, `ruff`, `vulture`, `check_api_surface.py`, and the doc checks.
- **End to end (you, in the running app):**
  - Import the test scene's `.3dm` into a project, export a simulation of the same file from Grasshopper, and drop
    the zip.
  - Expect a completed geometric card with IRs and metrics, listeners and sound cards at the right places
    (this confirms the frame and units), and materials on the referenced objects.
- `/code-review` on each branch before publish.

## Implementation notes (app, `feat/simulation-import`, 2026-12-15)

- **Frame and units:** the model store and every scene position are metres, Z up, so "metres to the model's units" is
  the identity. The job converts any `length_unit` / `up_axis` of the bundle to metres, Z up
  (`services/simulation_import.py` `_in_metres`, the model import's Y-up rule), and the browser uses positions as
  they come.
- **Level:** the app has no IR level field: a run's WAV holds its level in its samples (raw x `CA_TO_APP_LEVEL_SCALE`,
  float32). The import does the same: WAV x `gain_to_raw` (else the sidecar's `normalization.factor`, never both),
  then x `CA_TO_APP_LEVEL_SCALE` when `scale` is `package` (sidecar `generation`, else the manifest's `settings`);
  metrics use that generation like a run (`pair_metrics(..., fs=)`). With neither factor the WAV is taken as it is
  and the result carries a warning. Level differences between pairs survive. N3D is converted to SN3D; only ACN
  order is read. IRs are trimmed like a run's.
- **No ratio test against zip bombs:** a silent response (a pair with no sound path) compresses better than any bomb.
  No entry is unpacked beyond its announced size, and all entries together stay below
  `SIMULATION_BUNDLE_MAX_UNPACKED_BYTES`.
- **A zipped bundle folder** (`<name>/simulation.json`, as Explorer or Finder zip a folder) is read too.
- **Drop:** master has no `fileUploadStore.handleDrop`. `SimulationImportHost` (mounted in `page.tsx`) takes a `.zip`
  dropped on a project page outside every other drop zone; the add-simulation menus get an "Import simulation (.zip)"
  entry (`CardTypeOption.onSelect`).
- **Ids:** every import makes its own card (`simimport_<upload id>`), listeners and sound cards (prefixed with the
  first 8 characters of the upload id); a source that already has a sound within 0.5 m gets no new sound card.
  Applying the same result twice (live, then job recovery) changes nothing.
- **Glossary row "simulation import"**: waiting for the user's OK (AGENTS.md).
- **Scene-only export** (`method` null, `settings` {}, `responses` []): imported as a card that is not completed
  ("before-simulation") with the default settings of a new card, plus listeners, sound cards and materials.
- Read from `simulation.json` beyond the base fields: `responses[].gain_to_raw`. Other extra fields (`samples`,
  `name`, `direction`, `up`, `category`, `description`) are ignored.
