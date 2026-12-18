# Architecture

## What the system is

Sound is blue is a web app for designing the soundscape of an
architectural space. The user uploads a model file (.3dm, .obj, .stl,
.glb, .ply) into a project; the app stores its own copy of the geometry
and the browser shows it with the `@speckle/viewer` rendering library.
The user builds sound scenes (generated sounds, speech, catalog sounds)
and places sounds and listeners in the model. A FastAPI backend
generates audio (text-to-audio models, Gemini agents that write the
scenes) and simulates room acoustics: geometric rays
(`compas_acoustics`; `pyroomacoustics` is the legacy engine), a GPU
wave solver (PFFDTD), or a hybrid of both. The browser auralises the
impulse responses in real time (ambisonic convolution, binaural
decoding, Web Audio). A saved project can be shared as a read-only link.

Who may use what depends on the login mode (`AUTH_MODE`). In `clerk` mode anyone can sign up (login by Clerk) and
gets a free account: a few scene generations in the app's virtual room, no model import and no simulations. A full
(member) account has everything. Behind Cloudflare Access (`cloudflare` mode) every account is a member.

## System diagram

```
Browser (Next.js 15)
  editor  /?project=<id>         public share view  /share/<id>
  - API calls, model meshes      - /api/public/* only (scene,
  - project events (SSE)           model, meshes, audio, IRs)
  - viewer: @speckle/viewer,     public pages  /login  /signup
    fed by our own loader          /docs  /terms  /privacy
  account  /account              admin  /admin
        |                                |
        v HTTPS                          v
====================================================================
Cloudflare Access: verifies the identity JWT. Until the switch to
AUTH_MODE=clerk it guards the whole site (bypassed for the public
pages above, /api/public, _next and assets). After it, Access
guards only /admin and /api/admin.
====================================================================
        |
        v
FastAPI API  (backend/main.py)
  session middleware: identity -> the user's space id
    cloudflare mode: Access JWT; clerk mode: our login cookie
  access table (config/access_policy.py): free or member
  routers -> services -> utils
  io jobs (in-process asyncio): LLM agents, TTS ----> Gemini API
  sound effects (members) --------------------------> ElevenLabs
  login (clerk mode): token check, user, webhooks --> Clerk
     |                    |                    |
     | enqueue / poll     | SQL                | files
     v                    v                    v
  Redis job store     SQLite app.db      backend/data/  durable
  queues: gpu, sa3    users, identities, backend/temp/  transient
  (+ a :free queue    login sessions,    (model blobs and manifests
  each), cpu,         projects, shares,  live under data/projects)
  simulation, pffdtd  credits, reports
  pub/sub: project events
     |
     | lease
     v
  resident workers
  python -m workers.worker_main --role <role>
    gpu     TangoFlux text-to-audio
    sa3     Stable Audio 3, isolated env soundisblue-sa3
    cpu     geometric simulations, geometry preflight,
            model import and project export / import,
            sound-event detection, loops
    pffdtd  wave and hybrid simulations; calls the isolated
            env soundisblue-pffdtd (CUDA engine)
```

## Key data flows

**Generate a sound**
- A card calls `POST /api/generate-sounds`
  (`backend/routers/sounds.py`), which enqueues a job and returns
  `{job_id, position, total}`.
- A gpu or sa3 worker writes WAVs under `backend/temp/` and streams
  partial results; the client polls `GET /api/jobs/{id}`.
- Scene agents and TTS run as io jobs in the API process.

**Simulate and auralise**
- The Acoustics card posts to `/api/pyroomacoustics/run-simulation`,
  `/api/pffdtd/run-simulation` or `/api/hybrid/run-simulation`, naming
  `project_id` and the `model_revision` on screen.
- The job reads that revision from the model store
  (`load_simulation_geometry`), prepares the mesh in
  `SimulationMeshService`, and writes a results JSON and IRs.
- The browser convolves each sound with its IR (`AudioOrchestrator`)
  and crossfades when the simulation or listener changes.

**Levels and listener metrics**
- Every sound has one level, `level_dba`: dB(A) at 1 m (a global room tone: dB(A) in the room). A file is calibrated to
  -20 LUFS, then `POST /api/sounds/level-profiles` measures its level profile (A correction, octave spectrum), which the
  scene saves with the sound.
- The foley agent gives each source a `levelDbA` from a reference ladder of sources
  (`LEVEL_REFERENCE_LADDER_DBA`); speech level comes from its delivery style (ISO 9921) plus a Lombard raise computed
  in the browser; code writes `OrchestrateEntry.spl` as `"62 dB(A)"`.
- Playback gain = `(level_dba - 98) - base_dbfs - a_correction_db`
  (`lib/audio/utils/calibrated-level.ts`), then the master, the scene listening gain and the limiter.
- Each simulated pair returns `speech_transfer` (noise-free MTF and band gains re 1 m); each grid saves `speech.bin`.
- `lib/acoustics/speech-metrics.ts` turns these and the scene's faders, mute, solo and timeline into SPL (LAeq of all
  audible sounds) and STI per talker at each listener, live, with no new simulation.
- Formulas and constants: `docs/reference/levels-and-speech-metrics.md`. Decisions:
  `docs/decisions/2026-12-dba-at-1m-replaces-dbfs.md`, `docs/decisions/2026-12-own-room-acoustics-analyser.md`.

**Save, autosave, reload**
- `page.tsx` autosaves 3 s after a change to
  `PUT /api/projects/{project_id}/scene` (a stale `base_revision` gets
  409).
- The backend writes `soundscape.json` and copies audio, IRs and
  results from `backend/temp/` into the project folder under
  `backend/data/projects/`.
- `?project=<id>` loads it with
  `GET /api/projects/{project_id}/scene`, then the model.

**Recover jobs after a refresh**
- Each started job id is recorded in the browser
  (`frontend/src/lib/job-tracker.ts`).
- Once the saved scene is restored, `useJobRecovery` re-attaches to
  running jobs, imports finished ones and reconciles finished
  simulations from `GET /api/finished-simulations`.

**Upload a model**
- The browser sends the file in parts (`POST /api/uploads`,
  `PUT …/parts/{n}`, `POST …/complete`); `complete` enqueues a
  `model_import` job for a cpu worker.
- The worker reads the file (`backend/services/model_import/`), writes
  mesh blobs, and commits a new revision through `ModelStore.commit`:
  `data/projects/<space>/<project>/model/` plus rows in `app.db`
  (`docs/reference/model-format.md`). If the space is over its storage
  limit the job ends as `needs_space` and the app offers to free space.
- The commit publishes `model.revision` on Redis; every browser with
  the project open receives it from
  `GET /api/projects/{project_id}/events` (server-sent events).

**Show and update a model**
- The browser reads the manifest (`GET …/model`) and the meshes it does
  not have (`POST …/model/meshes`), and loads them into the viewer with
  its own loader (`frontend/src/lib/model/`).
- A new revision swaps only the changed buckets in the open viewer
  (`applyModelRevision`); the camera does not move. Older versions can
  be opened from the version menu; the 10 newest are kept.

**Sign in (clerk mode)**
- The browser signs in with Clerk, then `POST /api/auth/session` exchanges the Clerk token (valid 60 s) for our own
  cookie `soundisblue_auth` (12 h; only its hash is stored in `auth_sessions`). Every later request carries only that
  cookie. A request without a valid one answers 401; the API never makes an anonymous user in this mode.
- The Clerk user id names the account (`user_identities`), not the email. Clerk webhooks
  (`POST /api/webhooks/clerk`) end sessions and mark deleted users.

**Generate a scene on a free account**
- `POST /api/scenarist` reserves one credit (3 by default) in a transaction; the scenario spends it, a failure refunds
  it. Foley, speech, orchestrate, sounds and TTS must name that generation and stay under per-generation caps
  (`services/generation_credits.py`). Free GPU jobs wait in `<queue>:free`, behind the members' jobs.

**Delete an account**
- `DELETE /api/me` (a login at most 10 minutes old) or Clerk's `user.deleted` marks the account `deleting`, ends its
  sessions, and removes in the background its jobs, share links, folders, database rows and Redis keys, then the Clerk
  user (`services/account_deletion_service.py`). It resumes after an interruption.

**Open a share link**
- `/share/<id>` calls `GET /api/public/share/{id}`: the saved scene
  filtered by `share_filter.filter_soundscape`. The project's latest
  model comes from `/api/public/share/{id}/model` and `…/model/meshes`.
- Audio and IRs come only from `/api/public/share/{id}/audio|ir/<file>`;
  the frontend refuses every other backend call.

## Where state lives

| State | Where | Lifetime |
| --- | --- | --- |
| Users, projects, model revisions, shares, bug reports | SQLite `backend/data/app.db` | durable |
| Plans, credits (`generations`), daily counters, share reports | SQLite `backend/data/app.db` | durable |
| Login sessions (`auth_sessions`, hashed) | SQLite `backend/data/app.db` | 12 h |
| Saved scene, its audio, IRs, results | `backend/data/projects/<space_id>/<project_id>/` | durable |
| Model geometry: manifests, mesh blobs, last source file | `…/<project_id>/model/` | durable (10 versions kept) |
| Anechoic sample recordings (composer's single source mode) | `backend/data/anechoic_sounds/`, copied from the compas_acoustics package at startup | rebuilt from the package |
| Generated sounds, simulation results, uploads in progress | `backend/temp/` | swept after 24 h |
| Jobs, queues, project events, ephemeral caches | Redis | not a database |
| UI state (panels, wizard step, theme) | browser `localStorage` | per browser |
| In-flight job ids | `localStorage` `soundisblue-inflight-jobs` | 24 h |
| Camera | never persisted: each load frames the model | - |

A user's private space is the unit of ownership.
`middleware/session.py` names the user (in `clerk` mode from our login
cookie, in `cloudflare` mode from the Access email, in `dev` from
`AUTH_DEV_BYPASS` or an anonymous cookie), maps it to a random space id
(`users.space_id`), and every saved file lives under it. `/static` and
`/project-files` serve a file only to its own space. Nothing is shared
except read-only share links.

## Invariants

These restate the hard rules of [`AGENTS.md`](AGENTS.md).

- Metadata lives in SQLite, geometry and media on disk; Redis is a job
  store, not a database.
- Never block the request thread: heavy work goes through
  `services/job_store.py` `enqueue()` to a worker, LLM and TTS run as
  asyncio tasks (`services/io_jobs.py`), and the request returns
  `{job_id, position, total}`.
- Every file write is scoped to the user's space:
  `request.state.session_id` is the space id.
- Refresh survival is three separate problems: domain state (backend),
  UI state (`localStorage`), in-flight jobs.
- Geometry changes only through `ModelStore.commit`, and object ids
  follow `docs/reference/model-format.md`.
- The share view is read-only and anonymous: it calls only
  `/api/public/*`.
- Every route has a level in `config/access_policy.py` (public, signed
  in, scene, member, admin), read by one dependency on the whole app. A
  free account never reaches a members-only route.
- One source of truth per layer: `backend/config/constants.py`,
  `backend/models/schemas.py`, `frontend/src/utils/constants.ts`,
  `frontend/src/app/globals.css`.
- Backend layers are routers -> services -> utils; routers only
  validate, dispatch and return.

## Where to look next

- [`docs/agents/GLOSSARY.md`](docs/agents/GLOSSARY.md): term to file
  and symbol.
- [`docs/agents/MAP.md`](docs/agents/MAP.md): generated per-file map.
- `.cursor/rules/*.mdc`: domain rules, loaded by path.
- [`AGENTS.md`](AGENTS.md): machines, gates, git flow, hard rules.
- [`deploy/README.md`](deploy/README.md) and
  [`deploy/PRODUCTION.md`](deploy/PRODUCTION.md): running and
  deploying.
