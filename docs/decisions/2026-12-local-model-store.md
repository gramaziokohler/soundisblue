# Own geometry store, Speckle as a rendering library only

Decided 2026-12-14 by the user; written 2026-12-15 (plan `docs/plans/2026-12-14-local-models.md`).

## Context

Until now the app kept no geometry. The user uploaded a model to a Speckle server, the viewer and the acoustic
pipeline fetched it from there, and a saved scene held only a pointer (`project_id`, `version_id`, a token). That
cost more than it gave:

- Speckle 2026.9 ingestion stores a file as a bundle-only version that neither the pinned viewer nor the acoustic
  pipeline can read. The backend had to re-materialise every upload into a classic version and the browser had to
  poll for it. Each Speckle release could break this.
- Geometry, ids and versions belonged to a third party. A scene could not be rebuilt from our backups, and a
  simulation could not name the exact geometry it ran on, only a Speckle version id.
- Object ids carried suffixes and remaps (`#n`, applicationId copies, display-mesh hosts) because Speckle's tree
  differs from what the app needs: one object, one id.
- Sharing, workspaces, invites, tokens and presence existed to coordinate users around a Speckle project. The app
  is used by one person per private space; only read-only share links cross spaces.
- A share link needed a read token that every visitor could read.

## Decision

The app stores geometry itself and uses `@speckle/viewer` only to draw it.

- **Format.** Content-addressed mesh blobs (`SBM1`: float64 positions in metres, Z up, uint32 triangles) plus one
  JSON manifest per revision (layers, objects, warnings). `docs/reference/model-format.md` fixes the format and the
  id rules. An object's id is its Rhino GUID, or a derived `uuid5` for formats without ids, and is its only id.
- **Revisions and versions.** Every geometry change is one `ModelStore.commit`. The 10 newest versions of a project
  are kept; a version on which a saved simulation ran keeps its manifest so results still open.
- **Import on the server.** A CPU job reads .3dm (`rhino3dm`), .obj, .stl, .glb and .ply (`trimesh`), because
  simulations, share links and any later writer need the same ids and hashes, computed once. Objects without a
  cached render mesh are skipped and listed; there is no geometric fallback.
- **Viewer.** A custom loader (`frontend/src/lib/model/`) feeds the viewer one subtree per bucket, and a new
  revision swaps only the changed buckets in the open viewer, with the camera untouched. The viewer is pinned to an
  exact version.
- **Spaces.** One private space per user (`users.space_id`, random); no workspaces, invites or roles. Share links
  are served by our backend (`/api/public/share/{id}/…`), without a token.
- **Limits.** 10 GiB of model geometry per user, a free-disk guard on the server, a project file
  (`.sibproj`) for export and import.
- **Database.** `app.db` changes additively: new tables and one column. The old tables stay, so a rollback to the
  previous code finds them. `data/soundscapes/` and `data/study/` are not touched.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Keep the Speckle server and work around bundles | Keeps the third-party dependency, tokens, re-materialisation and id suffixes; geometry still not in our backups. |
| Parse model files in the browser (wasm) and upload the result | Ids and hashes would be computed by an untrusted client, and the server would have to trust and re-check them. Simulations need the geometry on the server anyway. |
| Store geometry as one file per revision, or in SQLite | No deduplication between versions, no cheap diff by hash, no browser cache key; SQLite would grow the database that backups copy. |
| Mesh Breps on the server when a file has no render mesh | Would need a mesher whose output differs from Rhino's, so ids stay stable but triangles do not. Chosen instead: skip, list, and tell the user to save the file shaded. |
| Support IFC in the first version | Out of scope; the reader interface (`services/model_import/`) allows it later. |
| Start a new `app.db` | Would lose users' materials, directivities, voices and preferences and orphan `data/directivities/`; rollback would also fail. |
| Replace the viewer with our own Three.js scene | The viewer's picking, filtering, batching and selection are used throughout the app; the custom loader keeps them. |

## Consequences

- Object ids are Rhino GUIDs: an object that is copied and deleted in Rhino is a new object in the app and loses its
  material, linked sound and hidden state. The id rules and the namespace never change without a plan.
- A `.3dm` saved without render meshes is refused, and Breps without a mesh are skipped; the remedy is stated to the
  user.
- The server now stores users' geometry: disk planning (10 GiB per user, `MODEL_DISK_MIN_FREE_GB`), backups of
  `data/projects/`, and `rhino3dm` and `trimesh` as dependencies.
- Existing scenes are archived under `data/soundscapes/` and are not converted: everyone starts with empty projects.
- Old Speckle scenes, workspaces and invites are gone from the app. Past study data stays on disk; its code lives in
  the tag `pre-local-models-2026-12`.
- The viewer licence (Apache-2.0) is acknowledged in `README.md`.
- A changed bucket exists twice in graphics memory during a swap; its peak is still to be measured on a
  large model (plan step S5.3).
