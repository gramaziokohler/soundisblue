# Model format: mesh blobs, manifest, ids

The format of the app's own model store. Three writers must agree on it: the file import
(`backend/services/model_import/`), the project-file import and the Rhino plugin. The browser, the share view and the
simulations read it. A change of an id rule or of the namespace gives every stored object a new id, and sounds,
materials and receivers lose their object: never change them without a plan.

Constants are in `backend/config/constants.py` (`MODEL_*`), schemas in `backend/models/schemas.py` (`ModelManifest`
and the classes around it), paths in `backend/services/paths.py`.

## Mesh blob (`SBM1`)

One blob per mesh, little-endian, written by `backend/utils/model_mesh.py`:

| Bytes | Content |
| --- | --- |
| 4 | `SBM1` |
| 4 + 4 | `uint32` number of vertices nV, `uint32` number of triangles nT |
| 24 × nV | `float64` x, y, z per vertex, in metres, Z up |
| 12 × nT | `uint32` three vertex indices per triangle, counter-clockwise seen from outside |

`hash = sha256(blob)`, the first 32 hexadecimal characters, lowercase. The hash is the file name
(`model/meshes/<first 2 characters>/<hash>.bin`), so equal meshes are stored once and an object changed exactly when
its hash changed.

Rules for the content, in this order:

1. Quad (a, b, c, d) → triangles (a, b, c), (c, d, a). A larger polygon is a fan from its first vertex.
2. Block transforms are baked: `x' = x·m00 + y·m01 + z·m02 + m03`, evaluated left to right in `float64`, and so on.
   Nested transforms are multiplied first, outermost on the left. When the determinant of the 3×3 part is negative, the
   three indices of every triangle are reversed.
3. Triangles with a coordinate that is not finite, and triangles whose area is exactly zero, are dropped. Vertices that
   no triangle uses are dropped. The order of the rest is kept.
4. Y up → Z up: `(x, y, z) → (x, −z, y)`. Then every coordinate is multiplied by the unit scale. −0.0 is written as 0.0.
5. No welding. Exception: a `.stl` repeats each vertex for each triangle, so exactly equal vertices are merged, each at
   the place of its first appearance.

Rhino meshes: the render meshes of a Brep's faces are joined in face order. Vertices come from the double-precision
list when the mesh has one, else from the single-precision list, widened to `float64`.

Two writers that differ in the last bit of a coordinate produce different hashes. This costs one download of the
object and breaks nothing: the id decides what an object is, the hash only whether it changed.

## Manifest

`model/revisions/<n>.json`, the full content of one revision:

```json
{"format": 1, "project_id": "…", "revision": 7, "parent_revision": 6, "created_at": "…",
 "source": {"kind": "upload", "file_name": "hall.3dm", "format": "3dm", "units": "mm", "scale_to_m": 0.001, "up_axis": "z"},
 "layers": [{"id": "…", "name": "Walls", "path": "Acoustics/Walls", "parent": "…", "visible": true}],
 "objects": [{"id": "…", "name": "…", "layer": "<layer id>", "mesh": "<hash>", "n_vertices": 8, "n_triangles": 12,
              "bbox": [0, 0, 0, 1, 1, 1], "source_type": "Brep", "visible": true}],
 "warnings": [{"code": "no_render_mesh", "object_id": "…", "name": "…", "layer": "<layer id>", "source_type": "Brep"}],
 "stats": {"n_objects": 600, "n_triangles": 307200, "n_skipped": 3}}
```

- `source.units` is one of `um mm cm dm m km in ft yd mi`; `units`, `scale_to_m` and `up_axis` say how the file was
  read. The blobs are always in metres and Z up.
- `name` is empty for an unnamed Rhino object. `source_type` is the Rhino type (`Brep`, `Extrusion`, `Mesh`), and
  `Mesh` for the other formats.
- `n_skipped` counts the objects that are in the file but not in the model.

### Render materials

Optional, so a manifest with them is still `format` 1: code that does not know them ignores them, and a manifest
without them reads as "no materials".

```json
"materials": [{"id": "…", "name": "Glass", "color": "#aaccdd", "opacity": 0.35, "roughness": 0.1, "metalness": 0.0,
               "emissive": "#000000"}],
"objects": [{"id": "…", "material": "<material id>"}]
```

- `material` absent or `null`: the object has no render material and the viewer draws it in its own grey. There is
  no fallback to a display colour.
- Colours are lowercase `#rrggbb`; `opacity`, `roughness`, `metalness` are in 0..1, rounded to 3 decimals, opacity at
  least `MODEL_MATERIAL_MIN_OPACITY` (0.1). All seven fields are always written. At most `MODEL_MAX_MATERIALS` per
  revision; ids are unique and every `material` names one of them.
- Only materials that an object of the revision uses are listed. Never a texture or a file path: the share view gets
  the manifest as it is.
- Fewer materials, fewer batches (`services/model_import/material_merge.py`): materials with the same values become
  one, whatever their names. Past `MODEL_MAX_MATERIALS`, similar ones merge too, in the steps of
  `MODEL_MATERIAL_MERGE_STEPS` (colour channels in steps of 2 up to 64, the other values in steps of 0.02 up to 0.5),
  finest first, stopping at the first step that fits. A merged group keeps the id, name and values of the material its
  objects use most (the first one on a tie). Only when even the coarsest step does not fit do the most used materials
  stay and the other objects get `materials_limited`.
- `.3dm`: the id is the Rhino material's GUID, lowercase. An object's material comes from the object, its layer
  (`RenderMaterialIndex`) or, for "by parent", the nearest block instance around it (a top-level object falls back
  to its layer). A physically based material gives base colour, roughness, metallic, opacity and emission. Another
  gives the diffuse colour, opacity = 1 − transparency, roughness = 1 − shine / max shine, metalness 0 and the
  emission colour. The other formats write no materials yet.
- A change of material values only is not a geometry change: the diff lists the object as `restyled`, not
  `changed`, and simulation results stay valid. A new material id or name with the same values is no change.
- The Rhino plugin and the project file (`.sibproj`) carry both fields unchanged.

### Layers and visibility

- `layers` is the whole layer table, parents included, also layers without objects. `path` joins the names with `/`.
- Layer `visible` is false when the layer **or a layer above it** is off. The app starts such a layer hidden.
- Object `visible` is false only when the block instance the object comes from, or an instance around it, sits on a
  hidden layer. The app hides an object when its own `visible` or that of its layer is false.
- Objects on hidden layers are in the model and count towards the limits. Objects in Rhino's hidden object mode, and
  objects on a layout page, are left out without a warning.
- A block member is on its own layer, not on that of the instance.

| Format | Layers | Object name |
| --- | --- | --- |
| .3dm | the Rhino layer table | object name |
| .obj | one per `g` group name, else `Model` | `o` name, else the group name, else `Object` |
| .glb | name of the top-level node above the mesh node, else `Model` | node name, else mesh name, else `Object` |
| .stl, .ply | `Model` | `Model` |

## Ids

An object's manifest id is its only id: the viewer node, the Object Explorer row, the saved scene (material and
scattering keys, sound links, hidden objects, simulation regions) and the simulation request all use it unchanged, with
no suffix, case folding or second id.

Every derived id is `uuid5(NS, key)` with

```
NS = 8d8e0f05-4be8-54b4-93ff-690841510427
```

written as a lowercase UUID with hyphens. `key` is encoded as UTF-8. The rules are in
`backend/services/model_import/stable_ids.py`.

| What | Id |
| --- | --- |
| Rhino object, Rhino layer | its own GUID, lowercase |
| Member of a Rhino block | `key` = the GUIDs from the outside in, joined with `/`: top-level instance, each nested instance, member. Lowercase, no braces |
| Object of a .stl or .ply file | `key` = `stl` or `ply` |
| Layer of another format | `key` = `["layer","<path>"]` |
| Object of a .obj or .glb file | see below; `key` = `["object","<layer path>","<name>"]`, from the second one on `["object","<layer path>","<name>",<n>]` |

The keys in brackets are compact JSON (no spaces, characters outside ASCII written as they are). Only the server
derives them; the plugin needs the first two rows.

Example: instance `11111111-1111-1111-1111-111111111111` with member `22222222-2222-2222-2222-222222222222` gives
`b1a7e4e4-cd51-5c70-a865-5d2bef453646`.

### Objects without their own id (.obj, .glb)

The new objects are compared with those of the revision they replace. An object takes over the id of a previous one,
tried in this order:

1. same layer path and name, and the same mesh hash;
2. same layer path and name, and the same, else the nearest, bounding box centre (several objects can share a
   name);
3. the same mesh hash under another name or layer: it was renamed or moved to another layer.

An object that continues none gets the id of its key with the lowest number n ≥ 1 that gives an id used neither in
this revision nor in the previous one. An edited, renamed or moved object therefore keeps its id; one that was both
renamed and edited in the same export gets a new one.

## Units, axes and options

- .3dm: the file's unit system. A file without a length unit is refused until a unit is set.
- .glb: metres, Y up.
- .obj, .stl, .ply: no units. A model whose largest extent is above 200 is taken as millimetres, else as metres. Z up.
- A project can force both (`projects.import_units`, `projects.import_up_axis`); this wins over all of the above.

## What the import skips

| Code | Meaning | In the model |
| --- | --- | --- |
| `no_render_mesh` | Brep or Extrusion without a stored render mesh | no |
| `partial_render_mesh` | Brep of which some faces have no render mesh | the meshed faces |
| `not_meshable` | SubD or single surface: `rhino3dm` cannot read a mesh for it | no |
| `missing_block` | block definition or member that is not in the file (linked), or a block that contains itself | no |
| `empty_mesh` | no triangle with an area | no |
| `invalid_vertices` | some coordinates were not finite | the valid triangles, if any |
| `materials_limited` | more than `MODEL_MAX_MATERIALS` render materials even after merging similar ones; the object's material is not kept | yes, without a material |

The text for the user, with the remedy, is `MODEL_IMPORT_REMEDIES` in the constants; the import job returns it per
group. There is no fallback that meshes a surface on the server. Curves, points and annotations are ignored without a
warning. A file without a single usable object is refused.

A `.glb` with Draco, meshopt, GPU instancing, normalised integer positions, sparse accessors or triangle fans is
refused: the parser would return wrong vertices or drop faces. Its points and lines are ignored. A binary `.ply` that
mixes triangles and other polygons cannot be read. Limits: 500 MB per file, 5,000,000 triangles, 50,000 objects, 1,000,000 visited block members.
