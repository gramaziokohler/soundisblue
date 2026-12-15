# Rhino plugin protocol: pairing, live session, revision push

The contract between the Rhino plugin (`rhino-plugin/`) and the backend routes under `/api/plugin/` (`backend/routers/plugin.py`).
Plan: phase 6 of `docs/plans/2026-12-14-local-models.md`. Blob and manifest format, ids and the meshing rules:
`docs/reference/model-format.md`; the plugin must produce byte-identical blobs for the same mesh.

Prototype scope: the dev PC only, Rhino 8 and the app on one machine. Base URL `http://localhost:8000` (the backend
itself, not the Next.js port). Points this document fixes that the plan leaves open are marked *(decided in P6.1)*.

## Changes

- 2026-12-15: first version (P6.1).
- 2026-12-15: `model.revision` of a push carries `in_place` (P6.2).
- 2026-12-15: § Push a revision: the error order follows the implementation (`missing_blobs` before layer checks);
  the `model.revision` event of a push always has its counts.
- 2026-12-15: § Live session: `doc_name` may be left out (or null) in a renewal: the name stays as it was.
- 2026-12-15: notes from P6.3, no change to the API: § Devices (no self-revoke), § Push a revision (warnings in
  deltas; the plugin meshes what the import skips).

## Conventions

- JSON bodies are UTF-8, `Content-Type: application/json`. The blob batch is `application/octet-stream`.
- Ids: object and layer ids are lowercase UUIDs with hyphens (`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`):
  a Rhino object's or layer's own GUID, or the derived id of a block member (`model-format.md` § Ids). Project ids:
  16 lowercase hex characters. Mesh hashes: 32 lowercase hex characters. Session ids: 32 lowercase hex characters
  (`uuid4().hex`, made by the plugin). *(decided in P6.1)*
- Texts (object name, layer name and path, `source_type`, `doc_name`): at most 1,000 characters; `device_name`
  1 to 100 characters after trimming. *(decided in P6.1)*
- **Errors** *(decided in P6.1)*: every refusal this API makes itself has the body

  ```json
  {"code": "stale_base", "detail": "<text for the user, English>", "...": "fields of that code"}
  ```

  The plugin switches on `code` and may show `detail`. The one exception is a body that fails validation: FastAPI's own
  `422 {"detail": [ {...}, ... ]}` without `code`, which is a bug in the plugin; log it and stop syncing.

| Status | `code` | When | Extra fields |
| --- | --- | --- | --- |
| 400 | `invalid_code` | pairing code unknown, used or expired (one text for all three) | — |
| 400 | `invalid_blob` | a blob of the batch is malformed, not SBM1, or not named by its hash | `hash` (as framed) |
| 400 | `invalid_batch` | the batch framing is cut short or a frame is empty | — |
| 401 | `unauthorized` | no, unknown or revoked device token | — |
| 403 | `owner_only` | a device token on a route for the signed-in user (codes, devices) | — |
| 404 | `not_found` | unknown project, or one of another user (never 403) | — |
| 409 | `stale_base` | `base_revision` is not the head | `revision` (the head; `null` = no model) |
| 409 | `missing_blobs` | the revision names hashes the project does not hold | `hashes` |
| 409 | `session_active` | another device holds the project's live session | `device_name`, `doc_name` |
| 409 | `no_session` | the push names a session that is not the project's live one (expired, ended) | — |
| 413 | `batch_too_large` | the blob batch is above 32 MiB (`Content-Length` or counted) | `limit_bytes` |
| 413 | `model_too_large` | the resulting model has more than 50,000 objects or 5,000,000 triangles | `n_objects`, `n_triangles`, `max_objects`, `max_triangles` |
| 422 | `invalid_model` | the delta does not make a valid model (object on an unknown layer, an id twice, upsert and delete of one id, deletes with `full`, no layers for a first push) | — |
| 503 | `busy` | database locked by other writers, or Redis unreachable | — |
| 507 | `needs_space` | the commit (or the batch) would exceed the user's model storage | `needed_bytes`, `used_bytes`, `limit_bytes` |

`503`: retry the same call after 2 s, at most 5 times, then pause syncing with the `detail`.

## Pairing and auth

### 1. Code (browser, signed-in user)

`POST /api/plugin/pairing-codes` (no body) → `201`

```json
{"code": "K7MQ2XHD", "expires_in_s": 600}
```

8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no 0/O, 1/I/L) *(decided in P6.1)*, stored in Redis for 10 minutes,
single use. Each call makes a new code; older ones stay valid until used or expired. A device token on this route: `403 owner_only`.

### 2. Pair (Rhino, no identity)

`POST /api/plugin/pair`

```json
{"code": "k7mq-2xhd", "device_name": "Taha's workstation (Rhino 8)"}
```

The server upper-cases the code and removes spaces and hyphens before the lookup *(decided in P6.1)*. → `201`

```json
{"token": "sib_<43 url-safe characters>", "device_id": "3f9a0c1d2e4b5a67", "device_name": "Taha's workstation (Rhino 8)"}
```

The token is shown once: the server keeps only its sha256 (`plugin_tokens.token_hash`). Store it DPAPI-protected in
Rhino's settings. A wrong, used or expired code: `400 invalid_code`, `"This code is not valid. Create a new one in the app."`.
`device_id` = first 16 hex characters of the token's sha256; it names the device in the device list.

### 3. Every later call

`Authorization: Bearer sib_…` on every `/api/plugin/*` call except `pair`. The server maps the token to its user's
private space. A bearer token is honoured under `/api/plugin/` only: on any other path it is ignored. An unknown or
revoked token: `401 unauthorized`, `"This device is not connected. Connect it again from the app."`. The plugin then
stops syncing, forgets the token and asks the user to connect again.

### 4. Devices (browser, signed-in user)

| Method, path | Response |
| --- | --- |
| `GET /api/plugin/devices` | `200 [{"device_id", "device_name", "created_at", "last_used_at"}]`, newest first, revoked ones left out; times ISO 8601 UTC; `last_used_at` is updated at most once a minute *(decided in P6.1)* |
| `DELETE /api/plugin/devices/{device_id}` | `204`; `404 not_found` for an unknown device or one of another user |

A revoked device's next call gets `401`; its live session ends by expiry within 30 s. A device cannot revoke its own
token: the plugin's disconnect command only forgets it locally, and the device stays listed until the user revokes it
in the app.

## Projects

| Method, path | Body | Response |
| --- | --- | --- |
| `GET /api/plugin/projects` | — | `200 [ProjectInfo]`, most recently changed first |
| `POST /api/plugin/projects` | `{"name": "Hall"}` (1–200 chars) | `201 ProjectInfo` |

`ProjectInfo`: `{"project_id": str, "name": str, "save_revision": int, "model_revision": int|null, "import_units": str|null,
"import_up_axis": str|null, "model_bytes": int, "created_at": str, "updated_at": str}`. The browser opens a project at
`http://localhost:3000/?project=<project_id>`.

## Live session *(decided in P6.1)*

One live plugin session per project, kept in Redis (`plugin-session:<project_id>`) for 30 s after its last renewal.

- **Start or renew:** `POST /api/plugin/projects/{project_id}/session`

  ```json
  {"session_id": "<32 hex, made by the plugin>", "doc_name": "hall.3dm"}
  ```

  → `200 {"session_id", "device_name", "doc_name", "started_at", "expires_in_s": 30, "heartbeat_s": 10}`.
  The plugin makes a new `session_id` each time the user starts syncing a document to a project, and calls this route
  every **10 s** while syncing, also when nothing changed. Each push renews the session too. `doc_name` may be left
  out or null in a renewal: the name stays as it was (an empty string sets it to empty).
- Another device's session is live: `409 session_active` with its `device_name` and `doc_name`. Take-over is left out
  of the prototype. The **same device** with another `session_id` (Rhino restarted) replaces its own older session.
- **End:** `DELETE /api/plugin/projects/{project_id}/session/{session_id}` → `204` (also when it had already
  expired). Call it when the user stops syncing or closes the document.
- The browser's project event stream announces both: `event: plugin.session`,
  `data: {"active": true|false, "device_name": str|null, "doc_name": str|null}`. A session that expires without `DELETE`
  is announced as ended within about 5 s of its expiry.
- **Browser** (signed-in user): `GET /api/projects/{project_id}/live-session` →
  `200 {"active": bool, "device_name": str|null, "doc_name": str|null, "started_at": str|null}`.

**Versions** (plan §2.12): `session_id` is the version key. Consecutive revisions with one `session_id` form one
version; the first push of a session, or the first after any other commit (a browser upload, a restore), opens a new
version. Within a version only the newest revision keeps its geometry.

## Model

### Head

`GET /api/plugin/projects/{project_id}/model/head` → `200`

```json
{"revision": 7, "objects": {"<object id>": "<mesh hash>", "...": "..."}}
```

`{"revision": null, "objects": {}}` while the project has no model.

### Which blobs are missing

`POST /api/plugin/projects/{project_id}/model/blobs/missing`

```json
{"hashes": ["<32 hex>", "..."]}
```

1 to 50,000 hashes → `200 {"missing": ["<hash>", ...]}`, in the order asked, duplicates removed. Blobs are stored per
project: a hash another project holds is still missing here.

### Upload blobs

`PUT /api/plugin/projects/{project_id}/model/blobs`, `Content-Type: application/octet-stream`. Body: one frame per blob,
the framing of the browser's download route:

| Bytes | Content |
| --- | --- |
| 16 | the hash as raw bytes (the 32 hex characters decoded) |
| 4 | `uint32` little-endian length of the blob |
| length | the SBM1 blob |

The whole body is at most **32 MiB** (33,554,432 bytes, frame headers included) *(limit decided in P6.1)*: split larger
uploads into several calls. A single blob above that cannot be sent (`413`); the plugin reports that object as skipped.
Every blob is verified (sha256 prefix equals its hash, valid SBM1, finite coordinates, indices in range) before any is
stored: one bad blob refuses the whole batch (`400 invalid_blob` naming it). → `200 {"stored": n_new, "received": n}`.
Sending a blob the project already holds is harmless. A batch that would not fit the user's storage: `507 needs_space`.

Uploaded blobs that no revision names are deleted after **1 hour** (`MODEL_ORPHAN_MIN_AGE_S`): commit within that time,
or the commit answers `409 missing_blobs` and the plugin uploads them again.

### Push a revision

`POST /api/plugin/projects/{project_id}/model/revisions`

```json
{
  "session_id": "<32 hex>",
  "base_revision": 7,
  "full": false,
  "units": "mm",
  "layers": [{"id": "<uuid>", "name": "Walls", "path": "Acoustics/Walls", "parent": "<uuid>|null", "visible": true}],
  "upserts": [{"id": "<uuid>", "name": "", "layer": "<layer uuid>", "mesh": "<hash>", "source_type": "Brep", "visible": true}],
  "deletes": ["<uuid>"],
  "warnings": null
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `session_id` | str, required | the live session (see above); the push renews it. Not live: `409 no_session`, start it again and resend |
| `base_revision` | int ≥ 0, required | the head the plugin built on; `0` = the project has no model yet. Not the head: `409 stale_base` |
| `full` | bool, default `false` | `true`: `upserts` is the whole model and `deletes` must be empty. `false`: a delta on `base_revision` |
| `units` | str or null | the Rhino document's unit (`um mm cm dm m km in ft yd mi`), recorded in the manifest's `source`. Null: the base revision's, else `m`. Blobs are always in metres, Z up |
| `layers` | list or null | the **whole** layer table *(decided in P6.1: no layer deltas)*. Null keeps the base revision's; required when `full` or when there is no model yet |
| `upserts` | list | objects added or replaced, whole entries. In a delta, an id of the base replaces that object in place; a new id is appended |
| `deletes` | list of ids | objects removed; ids not in the base are ignored. An id in both lists: `422 invalid_model` |
| `warnings` | list or null | `ModelWarning` entries (`{code, object_id, name, layer, source_type}`, `model-format.md` § What the import skips) for objects the plugin could not mesh. Null keeps the base's, without those about ids in `upserts` or `deletes` |

Object entries carry no counts and no bounding box: the server reads `n_vertices`, `n_triangles` and `bbox` from the
blob *(decided in P6.1)*, so they cannot disagree with it. `name` is `""` for an unnamed object; `source_type` is the
Rhino type (`Brep`, `Extrusion`, `Mesh`, `SubD`…); `visible` and layer `visible` follow `model-format.md` § Layers and
visibility. Every object's `layer` must be in the resulting layer table.

→ `201 {"revision": 8, "version": 3}`. The server builds the manifest (base + delta, or from nothing when `full`), and
commits it like a file upload (`source.kind = "plugin"`, `source.file_name` = the session's `doc_name`): the same
version retention, storage limit and the browser's `model.revision` event. An empty model (no objects) is accepted.

Errors, roughly in the order they are checked: `401`, `404`, `422` (request shape), `409 session_active` /
`409 no_session`, `409 stale_base`, `409 missing_blobs` (upserts whose blob is not stored), `422` (layers),
`413 model_too_large`, `507 needs_space`, `503 busy`. Nothing is committed on any of them, and the session is renewed
by every call that gets past `no_session`.

The browser's `model.revision` event of a push always carries the counts (`n_added`, `n_changed`, `n_removed`)
against `base_revision`, and `in_place: true` when the push stayed in its base's version (the base was this session's own
revision, now retired): the browser then updates the viewer without announcing a version (P6.2).

**Warnings in deltas.** The plugin (P6.3) sends `warnings` in full pushes only; a delta sends null and keeps the
base's. A delta therefore never adds a warning: an object that becomes unmeshable during a session is reported at the
next full push (a new session or a reconcile).

**Plugin and import differ on what is meshed.** The plugin meshes what the file import skips: Breps and Extrusions
without a stored render mesh, SubD and single surfaces, with the document's render mesh settings. A later `.3dm`
upload of the same file can therefore drop those objects (`no_render_mesh`, `not_meshable`), while the objects both
keep have the same ids and, for the same mesh, the same hash.

## Sequences

### First full push (new project, or start of syncing)

1. Once: pair (§ Pairing). Then `GET /api/plugin/projects`; the user picks a project or names a new one (`POST`).
2. `session_id = new uuid4 hex`; `POST …/session {session_id, doc_name}`. `409 session_active`: tell the user which
   device is live and stop. Start the 10 s heartbeat.
3. Mesh every object (`model-format.md`), encode SBM1, hash.
4. `GET …/model/head` → `revision` (null → `base = 0`).
5. `POST …/model/blobs/missing` with every hash → `missing`.
6. `PUT …/model/blobs` with the missing ones, batches ≤ 32 MiB.
7. `POST …/model/revisions {session_id, base_revision: base, full: true, units, layers, upserts: all, deletes: []}` →
   `201 {revision}`: keep `revision` as the next base, and the `{id: hash}` sent as the plugin's copy of the head.

### Delta push (on idle, 500 ms after the last change)

1. Dirty ids → mesh and hash the ones that still exist; deleted ones go to `deletes`; an object whose hash, name, layer
   or visibility did not change is left out.
2. `blobs/missing` for the new hashes, `PUT blobs` for the missing ones.
3. `POST …/model/revisions {session_id, base_revision: last revision, full: false, layers: <table if it changed, else
   null>, upserts, deletes}` → `201`: base = `revision`.

Pushes of one plugin are strictly one after the other; changes made meanwhile wait for the next push.

### 409 handling

- `stale_base` (someone uploaded or restored in the browser): `GET …/model/head`, then push `full: true` with
  `base_revision` = that head's revision (0 if null), uploading the missing blobs first. Rhino wins while connected.
  A second `stale_base` in a row: repeat at most 3 times, then pause.
- `missing_blobs`: upload the named hashes, resend the same body.
- `no_session`: `POST …/session` with the same `session_id` (the version continues if nothing else was committed),
  resend.
- `session_active`: stop syncing, show `device_name` / `doc_name`.

### 507 needs_space

Pause syncing and say so in Rhino: `"Your model storage is full. Delete old versions or projects in the app, then sync again."`
The browser opens its storage dialog (P6.2). Resume on a user command with a full push.

## Limits (`backend/config/constants.py`, `PLUGIN_*` and `MODEL_*`)

| Limit | Value |
| --- | --- |
| pairing code length, alphabet, lifetime | 8, 31 characters, 600 s |
| blob batch body | 32 MiB |
| objects, triangles per model | 50,000, 5,000,000 (as for an import) |
| hashes per `blobs/missing` call | 50,000 |
| session lifetime after the last renewal, heartbeat | 30 s, 10 s |
| commit window after a blob upload | 1 h |
| versions kept per project, storage per user | 10, 10 GiB |

## Before production

Left out of the prototype on purpose:

- Rate limit on `POST /api/plugin/pair` and on code creation (`services/rate_limiter.py`): today a code is only
  protected by its 31⁸ ≈ 8.5·10¹¹ values and its 10-minute life.
- Cloudflare Access bypass for `/api/plugin/*` (bearer requests carry no Access JWT); with `CF_ACCESS_REQUIRE` the
  owner routes under `/api/plugin/` still need the Access JWT, the bearer routes do not.
- Take-over of a live session by a second device.
- Blobs above 32 MiB (an object of more than about 900,000 triangles): a chunked blob upload.
- Expiry announcements rely on the API process's sweep loop; with several API processes each sweeps, and an end may
  be announced twice (harmless).
- HTTPS: the token travels in clear on `localhost` only.
- A route for a device to revoke its own token (the plugin's disconnect forgets it locally only).
