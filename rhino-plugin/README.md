# Sound is blue for Rhino 8 (prototype)

To install the plugin and run the demo, follow [`DEMO.md`](DEMO.md); this page is the developer reference.

A Rhino 8 plugin that keeps a Sound is blue project in step with the open Rhino document: move a wall in Rhino and,
half a second after the move ends, the browser shows it. Plan: phase 6 of `docs/plans/2026-12-14-local-models.md`.
Protocol: `docs/reference/plugin-protocol.md`. Blob format, ids and meshing rules: `docs/reference/model-format.md`.

Prototype scope: the dev PC only, Rhino 8 and the app on one machine (`http://localhost:8000`, browser on
`http://localhost:3000`).

## Layout

| Folder | What |
| --- | --- |
| `src/SoundIsBlue.Sync` | Core library, no Rhino: SBM1 blobs and hashes, the import's mesh rules, block ids, the revision delta and full reconcile, blob batches, the dirty set, debounce, backoff, the HTTP client of `/api/plugin`, the DPAPI token store. net7.0 |
| `src/SoundIsBlue.Rhino` | The plugin (`SoundIsBlue.rhp`): the five commands, document events, reading and meshing the document. net7.0, RhinoCommon |
| `tests/SoundIsBlue.Sync.Tests` | xunit tests of the core library, including an in-memory server that follows `plugin-protocol.md` |
| `tests/make_fixtures.py`, `tests/fixtures/` | SBM1 blobs, hashes and block ids written by the backend's own code; the tests compare the C# output with them byte for byte |
| `tools/SoundIsBlue.LiveCheck` | Plays the plugin against a running backend without Rhino (core library only) |

RhinoCommon comes from NuGet (`RhinoCommon` 8.0.23304.9001, `ExcludeAssets="runtime"`), not from the installed
`RhinoCommon.dll`: the build does not depend on where Rhino is installed, nothing is installed globally, and the first
Rhino 8 release is the floor, so any Rhino 8 loads the plugin. Rhino provides RhinoCommon at run time.

## Build and test

From `rhino-plugin/` (.NET SDK 8 or newer; the dev PC has 9.0.300):

```powershell
dotnet build SoundIsBlue.Rhino.sln -c Release
```

```powershell
dotnet test tests/SoundIsBlue.Sync.Tests
```

The plugin lands in `src/SoundIsBlue.Rhino/bin/Release/net7.0/`: `SoundIsBlue.rhp` and, next to it,
`SoundIsBlue.Sync.dll`, which Rhino loads from the same folder (keep the two together).

After a change to the backend's mesh writer or import rules, regenerate the fixtures and run the tests again:

```powershell
C:\Users\tbouizargan\.local\share\mamba\envs\soundisblue\python.exe tests\make_fixtures.py
```

## Load it in Rhino 8

1. Build (above). Close nothing: the backend and the app keep running.
2. Start Rhino 8 and drag `SoundIsBlue.rhp` from Explorer onto the Rhino window. Or: `PlugInManager` → Install… →
   choose the `.rhp`.
3. Rhino loads it now and at every start (`PlugInManager` lists it as "SoundIsBlue"). After a rebuild, close Rhino
   first: Rhino keeps the loaded `.rhp` open.

## Commands

| Command | What it does |
| --- | --- |
| `SoundIsBlueConnect` | Asks for the server address (default `http://localhost:8000`) and the pairing code the app shows under "Connect Rhino"; pairs and keeps the device token, DPAPI-protected for this Windows user, in the plugin's settings |
| `SoundIsBlueLink` | Lists your projects; choose one by number, or 0 for a new project named after the document. The link is saved in the document (user text), so the reopened file continues the same project. Prints the project's browser address |
| `SoundIsBlueSync` | Starts live sync of this document (first the whole document, then each change 500 ms after the last edit), or stops it when it runs. Also resumes a paused sync |
| `SoundIsBlueStatus` | Connected or not, the linked project, whether sync is on, how many updates went, the last full send's comparison with the app |
| `SoundIsBlueDisconnect` | Stops sync and removes the token from this computer (revoke the device in the app to end it there too) |

Messages appear on the Rhino command line, each starting with `Sound is blue:`.

## Five-minute demo

Backend on `:8000`, app on `:3000`, Rhino 8 with the plugin loaded, a `.3dm` with a few walls open (in Shaded view,
so Rhino has render meshes).

1. In the app (browser), open "Connect Rhino" and read the 8-character code.
2. In Rhino: `SoundIsBlueConnect` → Enter (keeps `http://localhost:8000`) → type the code → "connected".
3. `SoundIsBlueLink` → `0` → Enter (project named after the file). The command line prints
   `http://localhost:3000/?project=…`: open it in the browser.
4. `SoundIsBlueSync` → "sent the whole document (v1 in the app): N objects…". The model appears in the browser.
5. Move a wall with the gumball. When you release it, Rhino says "sent 1 changed, 0 removed (v1 in the app)" and the
   browser moves the wall. Rename it, switch a layer off, delete an object: each sends one update.
6. `SoundIsBlueStatus`, then `SoundIsBlueSync` again to stop.

To see the "same meshes as the import" check: upload the same `.3dm` in the app first, then link that project and start
sync. The first full send says how many objects were "unchanged in the app" (same id, same mesh hash).

## How it works

- Document events (`AddRhinoObject`, `DeleteRhinoObject`, `ReplaceRhinoObject`, `UndeleteRhinoObject`,
  `ModifyObjectAttributes`, `LayerTableEvent`, plus block definition and document property changes) add object GUIDs
  to a dirty set. Rhino's Idle event, and a 200 ms timer that posts to the UI thread, run a cycle 500 ms after the
  last change and never during a command: a drag sends one update when it ends.
- A cycle reads the dirty objects on the UI thread, then meshes, hashes, asks which blobs are missing, uploads them
  in batches of at most 32 MiB and pushes one revision, all on a worker thread. One cycle at a time.
- Ids: an object's id is its Rhino GUID; a block member's is `uuid5(NS, "instance/…/member")`, as the import makes it.
  Block instances are expanded with their transforms baked (nested ones composed), mirrored ones flip the triangle
  winding, members keep their own layer and are hidden when an instance around them sits on a hidden layer. Objects in
  hidden mode and on layouts are left out. Units: the document's, converted to metres exactly as the import does.
- Meshes: the cached render mesh of each Brep face in face order, an Extrusion's render mesh, a Mesh itself; vertices
  in double precision where the mesh has them. Where Rhino has no render mesh (a wireframe document, a new object not
  yet shaded, a SubD or a bare surface), the plugin meshes it with the document's render mesh settings; the file
  import skips such objects.
- Failures: the server unreachable → changes are kept, retried with backoff (1 s doubling to 30 s), said once.
  `stale_base` (an upload or restore in the browser) → the whole document is sent again, Rhino wins. `missing_blobs`
  and `no_session` are repaired and the push resent. `session_active` (another Rhino), `needs_space` (storage full)
  and a refused token pause sync with what to do; `SoundIsBlueSync` resumes.

## Check against a running backend, without Rhino

`tools/SoundIsBlue.LiveCheck` pairs, creates a project, pushes three boxes in millimetres (one a block member), moves,
renames, switches a layer off, deletes, ends the session, then starts a second session whose full reconcile must find
every mesh unchanged:

```powershell
dotnet run --project tools/SoundIsBlue.LiveCheck -- --api http://localhost:8000 --code K7MQ2XHD
```

The code comes from the app's "Connect Rhino" (or `POST /api/plugin/pairing-codes` as the signed-in browser user).
It leaves a project named `LiveCheck <time>`; delete it in the app.

## Known limits of the prototype

- No Yak package and no CI workflow: build it yourself and drag the `.rhp` in.
- One document syncs at a time, and one document per project. No take-over of a project that another Rhino syncs.
- Windows only (DPAPI, Rhino 8 for Windows); not tried on the Mac.
- The plugin's on-demand meshes (objects without a render mesh) differ from what Rhino would store for the same
  object later; a later upload of the saved file then sends those objects once more. Ids keep everything attached.
- A single object above 32 MiB as a blob (about 900,000 triangles) is left out and named on the command line.
- Warnings (objects that could not be meshed) are sent with full pushes only.
