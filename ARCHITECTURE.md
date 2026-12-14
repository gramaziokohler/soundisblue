# Architecture

## What the system is

Sound is blue is a web app for designing the soundscape of an
architectural space. The user opens a 3D model hosted on Speckle,
builds sound scenes (generated sounds, speech, library sounds) and
places sounds and listeners in the model. A FastAPI backend generates
audio (text-to-audio models, Gemini agents that write the scenes) and
simulates room acoustics: geometric rays (`compas_acoustics`;
`pyroomacoustics` is the legacy engine), a GPU wave solver (PFFDTD),
or a hybrid of both. The browser auralises the impulse responses in
real time (ambisonic convolution, binaural decoding, Web Audio). A
saved scene can be shared as a read-only link.

## System diagram

```
Browser (Next.js 15)
  editor  /?model_id=<id>        public share view  /share/<id>
  - API calls                    - /api/public/* only
  - ElevenLabs, direct           - Speckle, read-only token
  - Speckle, direct
        |                                |
        v HTTPS                          v
====================================================================
Cloudflare Access (production only): verifies the identity JWT.
Bypassed for /share, /api/public, _next and assets.
====================================================================
        |
        v
FastAPI API  (backend/main.py)
  session middleware: identity -> workspace id
  routers -> services -> utils
  io jobs (in-process asyncio): LLM agents, TTS ----> Gemini API
  sound library search -----------------------------> BBC library
     |                    |                    |
     | enqueue / poll     | SQL                | files
     v                    v                    v
  Redis job store     SQLite app.db      backend/data/  durable
  queues: gpu, sa3,   users, workspaces  backend/temp/  transient
  cpu, simulation,    shares, reports
  pffdtd
     |
     | lease
     v
  resident workers
  python -m workers.worker_main --role <role>
    gpu     TangoFlux text-to-audio
    sa3     Stable Audio 3, isolated env soundisblue-sa3
    cpu     geometric simulations, geometry preflight,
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
- The Acoustics card posts to `/api/pyroomacoustics/`, `/api/pffdtd/`
  or `/api/hybrid/run-simulation`.
- The job reads the model revision on screen from the model store,
  prepares the mesh in
  `SimulationMeshService`, and writes a results JSON and IRs.
- The browser convolves each sound with its IR (`AudioOrchestrator`)
  and crossfades when the simulation or listener changes.

**Save, autosave, reload**
- `page.tsx` autosaves 3 s after a change to
  `POST /api/speckle/soundscape/save` (owner only; a stale
  `base_revision` gets 409).
- The backend writes `soundscape.json` and copies audio, IRs and
  results from `backend/temp/` into `backend/data/`.
- `?model_id=` loads it with `GET /api/speckle/soundscape/{model_id}`.

**Recover jobs after a refresh**
- Each started job id is recorded in the browser
  (`frontend/src/lib/job-tracker.ts`).
- Once the saved scene is restored, `useJobRecovery` re-attaches to
  running jobs, imports finished ones and reconciles finished
  simulations from `GET /api/finished-simulations`.

**Load a Speckle model**
- `POST /api/upload/prepare` returns an upload URL; the browser sends
  the file straight to Speckle, then calls `/api/upload/finalize`
  and polls `GET /api/speckle/ingestion/{id}`.
- Speckle stores the upload as a bundle-only version that the viewer
  and the acoustic pipeline cannot read. The backend re-materialises
  it as a classic version and returns only that version id.
- The viewer loads geometry from Speckle directly.

**Open a share link**
- `/share/<id>` calls `GET /api/public/share/{id}`: the saved scene
  filtered by `share_service.filter_soundscape`. The project's latest
  model comes from `/api/public/share/{id}/model` and `…/model/meshes`.
- Audio and IRs come only from `/api/public/share/{id}/audio|ir/<file>`;
  the frontend refuses every other backend call.

## Where state lives

| State | Where | Lifetime |
| --- | --- | --- |
| Users, sessions, workspaces, shares, bug reports | SQLite `backend/data/app.db` | durable |
| Saved scene, its audio, IRs, results | `backend/data/projects/<space_id>/<project_id>/` | durable |
| Generated sounds, simulation results | `backend/temp/` | swept after 24 h |
| Jobs, queues, ephemeral caches | Redis | not a database |
| UI state (panels, wizard step, theme) | browser `localStorage` | per browser |
| In-flight job ids | `localStorage` `soundisblue-inflight-jobs` | 24 h |
| Camera | never persisted: each load frames the model | - |

A workspace is the unit of ownership. `middleware/session.py` derives
it from the Cloudflare Access email (in dev, from `AUTH_DEV_BYPASS` or
an anonymous cookie) and every saved file lives under it.

## Invariants

These restate the hard rules of [`AGENTS.md`](AGENTS.md).

- Metadata lives in SQLite, media on disk; Redis is a job store, not
  a database.
- Never block the request thread: heavy work goes through
  `services/job_store.py` `enqueue()` to a worker, LLM and TTS run as
  asyncio tasks (`services/io_jobs.py`), and the request returns
  `{job_id, position, total}`.
- Every file write is scoped to a workspace: `request.state.session_id`
  is the workspace id.
- Refresh survival is three separate problems: domain state (backend),
  UI state (`localStorage`), in-flight jobs.
- The share view is read-only and anonymous: it calls only
  `/api/public/*` and Speckle.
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
