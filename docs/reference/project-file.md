# Project file (`.sibproj`)

One project as one file, to keep it, move it or pass it on. Written by `backend/services/project_archive.py`, read by
`backend/services/project_archive_reader.py`; the two jobs are in `backend/services/project_archive_worker.py`.
Constants: `PROJECT_ARCHIVE_*` and `PROJECT_SCENE_FOLDERS` in `backend/config/constants.py`.

## Content

A ZIP (entries stored or deflated) with these paths and nothing else:

| Path | Content |
| --- | --- |
| `project.json` | the header, see below |
| `soundscape.json` | the saved scene; missing when the project was never saved |
| `audio/<file>` | sounds (`.wav .mp3 .flac .ogg .opus .m4a .aac .webm .aif .aiff .mp4`) and scene images (`.png .jpg .jpeg .webp`) |
| `ir_files/<file>.wav` | impulse responses |
| `analysis/<file>.json` | analyses and scenarios |
| `directivities/<file>.npz` | library directivities the scene uses |
| `grid_heatmaps/<simulation id>/<file>` | grid results (`.npz`, `.json`, `.bin`) |
| `simulation_*_results.json`, `pffdtd_*_results.json` | simulation results |
| `model/revisions/<n>.json` | manifest of the newest model revision (`docs/reference/model-format.md`); missing without a model |
| `model/meshes/<hh>/<hash>.bin` | exactly the meshes that manifest names |

Older revisions and the uploaded source file (`model/source/`) stay behind. Any other file in the project folder stays
behind as well, and so does a JSON file that cannot be read (a crashed run); the export job lists them in `skipped`. Whoever adds a kind of file to the project folder adds it to
`PROJECT_SCENE_FOLDERS`. Pages, scripts and `.svg` must never be in that list: the project folder is served to the
browser.

```json
{"format": 1, "app_version": "0.1.0", "exported_at": "2026-12-14T16:00:00+00:00", "name": "Hall",
 "model_revision": 7, "import_units": null, "import_up_axis": null}
```

`model_revision` is null without a model, else the `<n>` of the manifest. `import_units` and `import_up_axis` are the
project's import options: without them the next upload to the imported project could be read at another scale.

## Ids and secrets

File URLs in the JSON files hold the space id, which has to stay unguessable. In every JSON file of the scene the
export replaces the space id by `@@sib-space@@` and the project id by `@@sib-project@@`; the import fills in the new
ids, the space id only in fields whose name ends with `url`, so that no file can put it into a visible name. A new field
that stores a file URL must be named accordingly. `auth_token` of `soundscape.json` is emptied. The manifest keeps the old project id, which opens nothing.

Every simulation run gets a new id on import: each run id (a uuid4, as the server gives runs) of a results file name, a
`grid_heatmaps/<id>/` folder or a card's `current_simulation_id` is replaced by a fresh one in every path and every JSON
file (IR file names start with it too). A file can therefore never name a run of another space: the project's runs are
the importer's (`project_archive_reader._new_run_ids`). Ids of another form are kept as they are; no run has one.

`soundscape.json` names the project `project_id`. Files exported before 2026-12-15 name it `model_id`; they stay
`format: 1` and import unchanged, because the scene schema reads `model_id` as `project_id`
(`SoundscapeData._project_id_from_model_id` in `backend/models/schemas.py`). The scene is written with `project_id`
at its next save.

## Scene fields for levels (`soundscape.json`, version 1.1)

The frontend writes `"version": "1.1"` (`SCENE_DOCUMENT_VERSION.CURRENT`); the backend schema `SoundscapeData` still
defaults to `"1.0"` and accepts both. A `1.0` scene has levels in dBFS only. All new fields are optional, so a file
written before them loads, and the format of the `.sibproj` (`format: 1`) does not change. Formulas and meaning:
`docs/reference/levels-and-speech-metrics.md`.

| Field | Where | Meaning |
| --- | --- | --- |
| `level_dba` | each sound config (`sound_configs[]`) | level of the card, dB(A) at 1 m (a global room tone: dB(A) in the room) |
| `level_dba`, `current_level_dba` | each sound event (`sound_events[]`) | level of the sound and the user's fader, dB(A) at 1 m |
| `level_profile` | each sound event | `{ "a_correction_db": number, "octave_db": [7 numbers or null] }` measured on the file |
| `global_settings.listening_gain_db` | scene | listening gain on the master bus, dB; absent = 0 dB (a scene saved before it) |
| `speech_transfer` | each IR in `source_receiver_ir_mapping`, and in the simulation results | `{ "bands": [125..8000], "mtf": [7][14], "gain_db": [7] }`; a band outside a band limit is `null`; no `gain_db` for an uploaded IR |
| `grid_heatmaps/<simulation id>/grid_<grid id>_speech.bin` | saved grid folders | each grid point's noise-free MTF per source, uint8 (`GRID_SPEECH_FORMAT` `sib-grid-speech-1`) |

Legacy fields stay in the schema and are still written, so an older build plays a new scene: `dbfs` (config),
`volume_dbfs` and `current_volume_dbfs` (event), each `level_dba - 98`. Load rule: `level_dba`, else
`volume_dbfs + 98` (`savedLevelDbA` in `frontend/src/utils/soundscape-serializer.ts`).

Migration of a `1.0` scene on load: a background sound config with `global_playback` unset gets `true`, so an old global
bed stays global now that the default is positioned. A sound whose level was converted from dBFS and has no level
profile yet is saved as dBFS only (`level_dba` omitted) until its profile arrives: the profile's A correction then
moves the level once, so the playback gain does not change.

The export keeps all of these as they are: they are numbers and paths inside the existing folders. `speech_transfer`
and `speech.bin` of a run are tied to the run's id, which the import replaces (see Ids and secrets).

## Import

The import always makes a new project: save revision 1, model revision 1 (version 1) with `source_kind: import` and the
file name of the original model. Its meshes count towards the storage limit, as for an upload.

A simulation that ran on the exported head refers to revision 1 afterwards. One that ran on an older revision refers to
−1 (`MODEL_REVISION_NOT_IN_PROJECT`): it is outdated, and what changed since cannot be told, because that revision is
not in the file. No value still means unknown. This is the case for `simulated_revision` (number) and for
`simulated_version_id` (text), until the latter is gone. Results JSON files are not changed, apart from the new run
ids: `model_source.model_revision` in them is the number the revision had in the exported project.

Before anything is written to `backend/data/` the import refuses

- absolute paths, `..`, backslashes, drive letters, control characters, names that Windows reserves or changes, two
  names that differ only in case, links and devices, encrypted entries, other compression methods;
- anything that is not in the table above, a mesh the manifest does not name, a missing manifest or mesh;
- a mesh whose content does not match its hash, a manifest that is invalid or does not fit its meshes, JSON that cannot
  be read, another `format`;
- more than the limits below.

| Limit | Value |
| --- | --- |
| file | 2 GB |
| all entries unpacked | 4 GB |
| entries | 60,000 |
| list of entries in the ZIP | 32 MB |
| one JSON file | 64 MB |
| one path component | 255 characters |
| compression of an entry above 1 MB | 100 : 1 |
| model | 50,000 objects, 5,000,000 triangles, as for an upload |

The export checks the first five too, and stores entries that would compress too well, so that every
exported file can be imported. Both jobs also stop when less than 20 GB would stay free on the server's disk.
