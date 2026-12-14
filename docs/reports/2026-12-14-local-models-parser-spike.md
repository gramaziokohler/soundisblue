# Local models S0.3: parser spike

Plan: `docs/plans/2026-12-14-local-models.md` (branch `feat/local-models`), sections 3 and 7. Date: 2026-12-14, dev PC.

## Result

**Go.** `rhino3dm==9.2.0` and `trimesh==5.2.5` can produce the per-object shape of plan §2.4. Three assumptions are
wrong and need a change in §3: SubD has no cached mesh in `rhino3dm`; `trimesh` needs non-default options and a
pre-scan to keep OBJ `o` / `g`; `trimesh` does not fail on a Draco GLB, it returns zero vertices.

Prototype: `backend/services/model_import/` (`normalize.py`, `rhino3dm_reader.py`, `trimesh_reader.py`,
`__init__.read_model`), tests in `backend/tests/test_model_import_spike.py` and, against real files,
`backend/tests/test_model_import_samples.py` (skipped unless `MODEL_SAMPLES_DIRS` points at them). Nothing in the
app calls it yet.

## Evidence base

The user supplied real files after the first pass (see [Supplied files](#supplied-files)). Also used:

- synthetic files built with `rhino3dm` and `trimesh`;
- 17 Rhino-written `.3dm` files already on this PC, read only, labelled here by size and counts only (no file, layer
  or object names). Ten of them, R1 to R10, were run through the reader. Nobody has checked their content against
  Rhino, so "imports without error" does not mean "looks right".

## Plan assumption → verdict

| Assumption | Verdict | Evidence |
| --- | --- | --- |
| Cached render meshes of Brep | **Confirmed** | `BrepFace.GetMesh(MeshType.Any)`; 40,000+ Breps in the real files have all face meshes; a few have only some |
| Cached render meshes of Extrusion | **Confirmed**, sometimes absent | `Extrusion.GetMesh`; `Any`, `Default` and `Render` agree. All cached in the supplied files; R7 has 6,686 skipped after block expansion |
| Cached render meshes of SubD | **Wrong** | `rhino3dm.SubD` has no mesh accessor at all. No real file checked contains a SubD |
| Block definitions and transforms | **Confirmed** | `InstanceDefinitions.FindId`, `GetObjectIds`, `InstanceReferenceGeometry.ParentIdefId` / `Xform`. Nested (33 in R8) and mirrored (1,890 in R10) instances occur; no missing member in any file |
| Nested layer paths and layer GUIDs | **Confirmed** | `Layer.FullPath` (`A::B`), `Id`, `ParentLayerId` |
| `Settings.ModelUnitSystem` | **Confirmed** | Millimetres and metres read back correctly |
| Object GUIDs equal across two saves | **Confirmed**, including Rhino | Two different saves of one room (`…_updated.3dm`, `…_benchmark.3dm`): all 185 objects of the first are in the second, same type and bounding box |
| `trimesh` keeps OBJ `o` / `g` apart | **Wrong by default** | Default load merges everything into one mesh. With `split_objects`, `split_groups`, `group_material=False` it splits, but joins the two names as `o_g`, ambiguous when names contain `_`. Fixed by replacing names with tokens first |
| GLB node paths | **Confirmed**, with a caveat | `scene.graph.transforms.parents`; names are not always the file's names (below) |
| Y-up → Z-up `(x, −z, y)` | **Confirmed** | Test: glTF height ends up on Z |
| Draco GLB gives a clear error | **Wrong** without our own check | `trimesh` logs a warning and returns all-zero vertices. The reader now reads the GLB JSON header and refuses |
| Face-less PLY gives a clear error | **Confirmed** with our check | `trimesh` returns a `PointCloud`; the reader raises "no faces" |
| File without render meshes gives a clear error | **Confirmed** | `shoebox.3dm`: 6 Breps, none meshed; refused with the Shaded / Save Small message |
| A shaded file with Breps and blocks imports | **Confirmed** (not checked by eye) | `HIL.3dm`: 5,424 Breps, 7,961 block references, 20,904 objects out, 1 warning |
| Rhino's OBJ export keeps layers as `g` | **Confirmed**, no `o` lines | Three `# Rhino` exports: `g <layer>` only, Z up. All objects of a layer arrive as one object |
| `pip check` clean | **Wrong** before and after | Three conflicts (`gradio`, `tetgen`) existed before the install; the two new packages add none |
| Import works in a spawned CPU job | **Confirmed** | `multiprocessing` spawn (test) and `workers._subprocess_common.run_subprocess_job` with a stand-in job store (no Redis) |

## Supplied files

Read only, from the user's own drive; not copied into the repository.

| File | Size | Units | Layers (depth) | Hidden layers: own flag / incl. parent | Objects by type, `cached` = has a render mesh | Objects after block expansion | Triangles | Time | Peak |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `HIL.3dm` | 228 MB | m | 59 (2) | 2 / 24 | 5,424 Brep cached, 1,662 Extrusion cached, 758 Mesh, 7,961 block references, 55 point / curve / light | 20,904 | 3,972,038 | 17.7 s | 0.8 GB |
| `shoebox.3dm` | 91 kB | mm | 1 (1) | 0 / 0 | 6 Brep **none** | 0 (refused) | 0 | - | - |
| `20250519_3D_RaumHILD24-1_simplified_2.3dm` | 22 MB | m | 21 (3) | 0 / 0 | 115 Mesh, 11 curves | 115 | 599,581 | 1.4 s | 0.2 GB |
| `20250519_3D_RaumHILD24-1_updated.3dm` | 22 MB | m | 22 (3) | 0 / 0 | 63 Brep cached, 19 Extrusion cached, 103 Mesh | 185 | 598,301 | 1.5 s | 0.2 GB |
| `20250519_3D_RaumHILD24-1_benchmark.3dm` | 22 MB | m | 29 (3) | 8 / 19 | 63 Brep cached, 21 Extrusion cached, 103 Mesh, 5 points | 187 | 598,325 | 1.2 s | 0.2 GB |

Objects on hidden layers, of the top-level surface and block objects: `HIL.3dm` 167 of 14,930 (1 %), benchmark file
**118 of 187 (63 %)**, all others none.

- `_simplified.3dm`, `_simplified_2.3dm` and `_simplified_4.3dm` are byte-identical (same SHA-256), so they are copies
  and say nothing about re-saving.
- From `_simplified_2` to `_updated` (an edited model): 88 of 126 GUIDs survive, 66 of them with an unchanged bounding
  box. Edited objects can keep their id, and objects that were rebuilt get a new one.
- `shoebox.3dm` behaves as a "Save Small" file would. The file does not say how it was saved, so it may also be a
  model that was never shown shaded. Both get the same error.
- None of the files contains a SubD.
- The room's `.stl` and `.obj` exports import with the same extent (13.72 × 9.73 × 4.14 m, Z up, one object each).
  STL keeps 3 vertices per triangle (`_simple.stl`: 36 for 12).

## Time and memory

Spawned process, `read_model` only (no hashing, no blob writing). Peak is the working set of the child.

| File | Size | Time | Peak | Objects | Triangles |
| --- | --- | --- | --- | --- | --- |
| R8 `.3dm` (real) | 347 MB | 17.7 s | 1.0 GB | 37,906 | 4.5 M |
| R10 `.3dm` (real) | 420 MB | 11.4 s | 0.9 GB | 20,294 | 3.5 M |
| R7 `.3dm` (real) | 234 MB | 8.7 s | 0.6 GB | 18,191 | 2.0 M |
| R6 `.3dm` (real) | 131 MB | 3.1 s | 0.8 GB | 249 | 0.7 M |
| synthetic `.obj` | 131 MB | 21.6 s | 1.1 GB | 600 | 4.0 M |
| synthetic binary `.stl` | 202 MB | 3.4 s | 2.3 GB | 1 | 4.0 M |
| synthetic binary `.ply` | 78 MB | 2.3 s | 1.5 GB | 1 | 4.0 M |
| synthetic `.3dm` | 54 MB | 3.7 s | 0.3 GB | 600 | 4.0 M |
| synthetic `.glb` | 25 MB | 2.4 s | 0.4 GB | 600 | 4.0 M |

An OBJ at the 500 MB limit would need about 4 GB and 80 s if both grow linearly (extrapolated, not measured).

## Corrections needed in the plan

§3, table and common rules:

1. **SubD** is always skipped and listed in `warnings`. The only mesh `rhino3dm` can make from it is the control
   net (`Mesh.CreateFromSubDControlNet`), which is the geometric fallback §3 forbids. The remedy text "set a viewport
   to Shaded" is wrong for SubD: the user has to convert it to a mesh in Rhino.
2. **Bare surfaces** (`PlaneSurface` and other non-Brep surfaces) have no mesh accessor either: skipped with a warning.
3. **Partly meshed Breps** exist and §3 has no rule. The prototype imports the meshed faces and adds
   `partial_render_mesh`.
4. **OBJ** row: load with the three options above after tokenising `o` / `g`. `trimesh` joins every block with the
   same (`g`, `o`) pair, so duplicate keys cannot occur for OBJ.
5. **GLB** row: check `extensionsUsed` for Draco and meshopt before loading. Unnamed nodes get their node index as
   name and duplicate names get `_1`, `_2`, so derived ids depend on node order. S1.3 should key on the names in the
   glTF JSON and let the duplicate-key matching do its work. A node with no parent is put on layer "Model".
6. **Mirrored blocks and nodes** (negative determinant) must flip the triangle winding.
7. **STL** stores three vertices per triangle and §3 says "no welding": 84 bytes per triangle in a blob against about
   24 elsewhere (339 MB for 4 M triangles). Recommended: weld exactly equal vertices for STL, which loses nothing.
8. **Vertex precision** in `.3dm`: `Vertices[i]` and `ToFloatArray` are float32; meshes with
   `UseDoublePrecisionVertices` (up to 658 per file) must be read with `Point3dAt`.
9. **Layers in the manifest** need id and parent. `ImportedObject` only carries the path; S1.3 adds the layer table.

## Decisions for the user: decided

The user decided both on 2026-12-14; the plan (§1 and §3) records them, with the nine corrections above as binding
for S1.3.

- **Hidden layers: imported, and started hidden.** `ImportResult.layers` now carries each `.3dm` layer's path and
  `visible` (false when the layer or a parent is off); S1.3 maps it to `ModelLayer.visible`. Objects in Rhino's hidden
  object mode stay skipped. Share of top-level surface and block objects on hidden layers (parents counted):
  benchmark file 118 of 187 (63 %), R10 5,516 of 15,739 (35 %), R5 469 of 17,210, `HIL.3dm` 167 of 14,930.
- **Missing meshes: no geometric fallback, no server-side mesher.** Extrusions and SubD without a cached mesh are
  skipped and listed. A file like R7 loses thousands of objects, so the warning list should group by layer or type.

One gap for S1.3: a block member takes its own layer (§3), so a block *instance* placed on a hidden layer, whose
members sit on visible layers, would show in the app although Rhino hides it. The prototype does not handle this.

## For other steps

- **S0.2 / S2.1:** real files expand to 18,000 to 38,000 objects. The viewer timings in §2.8 used 600.
- **S1.2:** R8 is close to the limits (4.5 M of 5 M triangles, 38 k of 50 k objects; 170 MB of blobs).
- **S1.3, literals to move to `config/constants.py`:** `ID_NAMESPACE` (provisional value), `DEFAULT_LAYER`,
  `LAYER_SEPARATOR`, `MM_EXTENT_THRESHOLD` (reuse the existing threshold), `MM_TO_M`, `_UNIT_TO_M`,
  `_MAX_BLOCK_DEPTH`, `_UNSUPPORTED_GLB`, the default OBJ name `"Object"`, the file-type list in `read_model`.
- **S1.3, not done here:** `stable_ids.py`, forced units and up axis, size / triangle / object limits, progress.

## Still open

| Question | Why open |
| --- | --- |
| Is a file saved with "Save Small" refused the same way? | `shoebox.3dm` is mesh-less, but how it was saved is unknown |
| What does a real SubD file contain? | No SubD in any file checked |
| Does Rhino's OBJ export write `o` lines with other export options? | The three exports seen have `g` only |
| How does Rhino's GLB export map layers to nodes? | No GLB export was supplied |
| Do the results match what Rhino shows (placement of blocks, mirrored parts)? | Needs a visual check once a loader exists (S0.2 / S2) |

## Validation

Scratch scripts (`probe_*.py`, `survey_3dm.py`, `measure.py`, `make_big.py`, `runner_check.py`) stayed in the session
scratchpad and are not in the repository. `$PY` is the `soundisblue` interpreter; `<file>` stands for a local path.

### Gates

Run on 2026-12-14 after `git add`; `backend/` or the repository root as in AGENTS.md § Gates.

```text
$ $PY -m ruff check services/model_import tests/test_model_import_spike.py      All checks passed!
$ $PY -m vulture . vulture_allowlist.py --exclude "*/pffdtd_backend/*,*/temp/*,*/data/*" --min-confidence 80      exit 0, no output
$ $PY -m pytest tests/test_model_import_spike.py -q -p no:cacheprovider          8 passed in 3.81s
$ $PY scripts/check_doc_paths.py                                                 doc paths OK
$ $PY scripts/gen_code_map.py                                                    regenerated; --check exit 0
$ $PY scripts/check_api_surface.py                                               API surface OK (no route added)
```

The full backend suite was not run: no existing code changed.

### Install

```text
$ $PY -m pip check                      (before)
gradio 6.28.0 has requirement huggingface-hub<2.0,>=1.16.0, but you have huggingface-hub 0.24.6.
gradio 6.28.0 has requirement starlette<2.0,>=1.0.1, but you have starlette 0.48.0.
tetgen 0.6.7 has requirement numpy<3,>=2, but you have numpy 1.26.4.
$ $PY -m pip install rhino3dm==9.2.0    -> Successfully installed rhino3dm-9.2.0
$ $PY -m pip install trimesh==5.2.5     -> Successfully installed trimesh-5.2.5
$ diff <freeze before> <freeze after>
> rhino3dm==9.2.0
> trimesh==5.2.5
$ $PY -m pip check                      (after: the same three lines)
```

### Library probes

```text
$ $PY probe_synth.py
layers [('Acoustics', '7b2816bb', '00000000'), ('Acoustics::Walls', '7e1cc119', '7b2816bb')]
GUIDs equal across two saves: True 4
Vertices[0]: Point3f Point3dAt: Point3d
mesh-less Brep face meshes: [None]

$ $PY probe_trimesh.py
OBJ default:                      node='ChairA' faces=4        (two objects, two groups in the file)
OBJ split_object=True (ignored, wrong keyword): same
Draco-declared GLB:               values are placeholder zeros; extents [0. 0. 0.]
Face-less PLY:                    PointCloud faces=0
split_objects + split_groups + group_material=False: 'ChairB_Wood', 'ChairA_Metal', 'ChairA_Wood'

$ $PY probe_glb.py                (same result on two loads)
merge_primitives=True: ['3', '5', 'Floor/Chair', 'Floor/Chair_1', 'Twin']

$ $PY runner_check.py <backend>
run_subprocess_job -> complete {'objects': 2}
OBJ without o/g, negative indices: Object Model [[0, 1, 2]]
double-precision mesh: Point3dAt x = 2600000.123456 | ToFloatArray x = 2600000.0
```

### Real files

```text
$ $PY measure.py <backend> R1=<file> ... R10=<file>
R1 [27.1 MB]: 1.6s peak=218MB objects=303 triangles=684094 warnings={'partial_render_mesh:Brep': 2}
R2 [27.1 MB]: 1.6s peak=218MB objects=302 triangles=682312 warnings={'partial_render_mesh:Brep': 2}
R3 [6.1 MB]: 0.8s peak=102MB objects=750 triangles=36637 warnings={}
R4 [42.9 MB]: 2.6s peak=275MB objects=1610 triangles=913141 warnings={}
R5 [91.5 MB]: 4.4s peak=308MB objects=17235 triangles=136468 warnings={}
R6 [130.8 MB]: 3.1s peak=762MB objects=249 triangles=693387 warnings={}
R7 [233.5 MB]: 8.7s peak=585MB objects=18191 triangles=1971468 warnings={'no_render_mesh:Extrusion': 6686, 'no_render_mesh:PlaneSurface': 2}
R8 [346.8 MB]: 17.7s peak=1043MB objects=37906 triangles=4515626 warnings={'partial_render_mesh:Brep': 2}
R9 [64.5 MB]: 2.2s peak=236MB objects=3532 triangles=285518 warnings={}
R10 [420.3 MB]: 11.4s peak=902MB objects=20294 triangles=3549379 warnings={'partial_render_mesh:Brep': 6, 'no_render_mesh:PlaneSurface': 1}

$ $PY real_3dm.py R1=<file> ... R10=<file>   (excerpt)
R4: nested_refs_in_defs=28 missing_members=0 mirrored_instances=2 meshes=1073 double_precision=648
R8: nested_refs_in_defs=33 missing_members=0 mirrored_instances=1886 meshes=63841 double_precision=658
R10: nested_refs_in_defs=5 missing_members=0 mirrored_instances=1890 meshes=59578 double_precision=0
GUIDs R1 vs R2: 356 / 356 objects, 352 shared (352 same type)
GUIDs R5 vs R8: 17528 / 32913 objects, 17465 shared (17465 same type)

$ $PY hidden_layers.py ...
R5: 469 of 17210 top-level surface/block objects sit on an invisible layer   (rerun: parents counted)
R10: 5516 of 15739 top-level surface/block objects sit on an invisible layer
```

### Synthetic files

```text
$ $PY make_big.py big && $PY measure.py <backend> 3dm=... obj=... stl=... ply=... glb=...
3dm [53.8 MB]: 3.7s peak=302MB objects=600 triangles=4036800 blob_bytes=98568000
obj [130.5 MB]: 21.6s peak=1103MB objects=600 triangles=4036800 blob_bytes=98568000 units=mm
stl [201.8 MB]: 3.4s peak=2287MB objects=1 triangles=4036800 blob_bytes=339091200 units=mm
ply [77.5 MB]: 2.3s peak=1489MB objects=1 triangles=4036800 blob_bytes=98568000 units=mm
glb [25.4 MB]: 2.4s peak=388MB objects=600 triangles=4036800 blob_bytes=98568000 units=m
```

### Supplied files

```text
$ $PY supplied.py large=<HIL.3dm> shoebox=<shoebox.3dm> s2=... s=... s4=... upd=... bench=...
large sha=20970a6c434a units=Meters layers=59 depth=2 hidden_layers=2 hidden_incl_parent=24 idefs=169
shoebox sha=0330e52a80fe units=Millimeters layers=1 ... types={'Brep:none': 6}
s2 sha=6cc8bacc130e   s sha=6cc8bacc130e   s4 sha=6cc8bacc130e
upd sha=9839a37ebab8   bench sha=34356beb249c
GUIDs s2 vs upd: 126 / 185, shared 88 (same type 88, same bbox 66/88)
GUIDs upd vs bench: 185 / 192, shared 185 (same type 185, same bbox 185/185)

$ $PY measure.py <backend> large=<HIL.3dm> shoebox=<shoebox.3dm> ...
large [227.6 MB]: 17.7s peak=770MB objects=20904 triangles=3972038 warnings={'partial_render_mesh:Brep': 1}
shoebox [0.1 MB]: ERROR ModelImportError: No usable meshes. In Rhino, set a viewport to Shaded and save (not Save Small), then upload again.
s2 [22.2 MB]: 1.4s peak=173MB objects=115 triangles=599581
upd [22.3 MB]: 1.5s peak=175MB objects=185 triangles=598301
bench [22.2 MB]: 1.2s peak=175MB objects=187 triangles=598325

$ $PY -m pytest tests/test_model_import_samples.py -q -rs                          3 skipped
$ MODEL_SAMPLES_DIRS=<folders> $PY -m pytest tests/test_model_import_samples.py -q   3 passed in 14.27s
```

### After merging `feat/local-models` (S1.1) and adding layer visibility

```text
$ $PY -m pytest tests/test_model_import_spike.py tests/test_model_import_samples.py tests/test_metadata_projects.py tests/test_project_paths.py -q
75 passed, 3 skipped
$ MODEL_SAMPLES_DIRS=<folders> $PY -m pytest tests/test_model_import_samples.py -q      3 passed
ruff, vulture, check_doc_paths, gen_code_map --check, check_api_surface, check_css_tokens: all exit 0
```
