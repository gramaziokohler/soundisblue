# Production host (always-on Windows server)

This is the **always-on server** behind `soundisblue.com`. It does **not** run the app in manual
terminals. Every process is an nssm Windows service, kept alive and auto-deployed by a PowerShell
supervisor. For local development (manual terminals, `pnpm dev`, `uvicorn --reload`), see
[`README.md`](README.md) instead.

The operational scripts live **outside this repo**, in `C:\soundisblue\`. Their full CLI reference is
`C:\soundisblue\README.md`. This file covers what you need to know from the repo side.

## Layout

| Piece | Where |
| --- | --- |
| Scripts | `C:\soundisblue\soundisblue.ps1` (CLI `soundisblue`, short alias `sib`), `soundisblue-lib.ps1`, `soundisblue-supervisor.ps1`, `soundisblue-install.ps1` |
| Config | `C:\soundisblue\config.psd1`: paths, service names, ports, intervals, `EnableAutoDeploy`, `Pffdtd*` / `Cuda*` |
| Backend Python env | `PythonExe` = `…\miniconda3\envs\soundisblue\python.exe` |
| Stable Audio 3 env | `Sa3PythonExe` = `…\miniconda3\envs\soundisblue-sa3\python.exe`. `soundisblue deps` never touches it: its worker packages (`redis python-dotenv scipy librosa`, deploy/README.md §0.1) come from `Install-SibSa3Env` in `soundisblue-lib.ps1`. A new SA3 worker dependency is installed by hand (ask first, see AGENTS.md) and added to that function. |
| PFFDTD env | `PffdtdPythonExe` = `…\miniconda3\envs\soundisblue-pffdtd\python.exe` (from `backend/pffdtd_backend/environment.yml`). The worker runs in the backend env (`--role pffdtd`) and calls this interpreter. The services get `PFFDTD_PYTHON` from `config.psd1` through nssm, so it is **not** set in `.env`. `soundisblue deps` never touches this env. |
| PFFDTD engine | `backend/pffdtd_backend/c_cuda/bin/*.exe`, built for `PffdtdCudaArch` = `sm_75` (RTX 2080 Ti) with `nvcc` from the `soundisblue-cuda` conda env (`cuda-nvcc` 13.3, the driver's max CUDA). There is no system CUDA toolkit, so no installer can touch the display driver. VS 2026 Build Tools provide `cl.exe`. |
| Services | `SoundIsBlueApi`, `SoundIsBlueWorkerGpu`, `SoundIsBlueWorkerCpu`, `SoundIsBlueWorkerSa3`, `SoundIsBlueWorkerPffdtd`, `SoundIsBlueFrontend` (`next start`), `SoundIsBlueNginx` (:80), `SoundIsBlueCloudflared`, `Memurai` |
| Supervisor | Scheduled task `SoundIsBlueSupervisor` (SYSTEM, at boot) → `soundisblue-supervisor.ps1` |
| Request path | Cloudflare (Access on the whole site until the accounts switch, afterwards only on `/admin` and `/api/admin`) → tunnel → nginx :80 → `/api/*` FastAPI :8000, `/` Next :3000 |
| Logs | `C:\soundisblue\logs\`: `supervisor.log`, `<Service>.out.log` / `.err.log`, `frontend-build.log`, `pip-install.log`, `pyroomacoustics-build.log`, `pffdtd-build.log`, `pffdtd-setup.log`, `health-state.json`, `*.stamp` / `*.failed` |
| App config | repo-root `.env.local` only (`CF_ACCESS_*`, `AUTH_MODE`, `CLERK_*`, API keys); untracked, so a pull never touches it. `.env.example` is the tracked template without values; production has no `.env` |

## How a deploy happens

Nothing is deployed by hand. Every `DeployPollSeconds`, the supervisor:

1. Runs `git fetch`. If `origin/master` moved, it runs `git pull`.
2. **Checks frontend deps by content.** It hashes `frontend/package.json` + `pnpm-lock.yaml` and
   compares the result with `logs\frontend-deps.sha256`. If they differ, it stops the frontend, runs
   `corepack pnpm@<PnpmVersion> install --frozen-lockfile` with the user's pnpm store
   (`PnpmStoreDir`; SYSTEM's own store would make pnpm purge `node_modules`), restores the
   lockfile pnpm rewrites (`git checkout -- frontend/pnpm-lock.yaml`), and writes the stamp only on
   success; the change then counts as a frontend change. On failure it writes
   `logs\frontend-deps.failed`, starts the old frontend again, skips the build and restarts nothing;
   it retries only when the hash changes or on `soundisblue deps`. Log: `logs\frontend-install.log`.
   A new npm dependency therefore needs no manual step. `PnpmVersion` (10.34.9) matches the pnpm that
   built production's `node_modules` (`node_modules\.modules.yaml`); settings in `config.psd1`
   (`CorepackCmd`, `PnpmVersion`, `PnpmStoreDir`, `CorepackHome`). The frontend is down from the stop
   to the restart (about 90 s).
   Then it runs `npm run build` if `frontend/` changed. A failed build is not caught: the frontend is
   restarted anyway, so check `frontend-build.log` after a deploy that changed the frontend.
3. **Checks Python deps by content.** It filters `requirements.txt` by dropping the
   the requirements file, hashes the result, and compares it with
   `logs\requirements.sha256`. If they differ, it runs
   `uv pip install --index-strategy unsafe-best-match -r` on the filtered file (`Install-SibPythonDeps`
   in `C:\soundisblue\soundisblue-lib.ps1`, not in git) and writes the stamp only on success. The
   strategy flag is required: without it uv only reads the first index that lists a package, and the
   PyTorch index in `requirements.txt` lists setuptools and requests, though not at the pinned
   versions, so every resolve fails. The check runs every cycle, so a manual `git pull` or a missed
   cycle is caught too. If the install fails, **services are not restarted**, and
   `logs\requirements.failed.sha256` stops further attempts until `requirements.txt` changes or
   `soundisblue deps` runs.
4. **Keeps PFFDTD in sync.** It updates the `soundisblue-pffdtd` env when `environment.yml` changed, and
   rebuilds the CUDA engine when the `c_cuda/` sources, the arch or the CUDA version changed. Both
   checks compare content hashes in `logs\pffdtd-*.stamp`.
5. Restarts the API, the frontend and nginx if the frontend changed, then the workers (GPU, CPU,
   SA3, PFFDTD).

Step 4 moves loaded `.exe` files aside before building (Windows allows renaming them, not
overwriting them). If a build fails, the old files are put back. A failure is recorded in
`logs\*.failed`, and that input is not retried every cycle: it retries on a new commit or on
`soundisblue pffdtd-build`. `supervisor.log` says which.

## Rules on this host

- **Never run `uvicorn` or workers by hand.** The services already bind the ports. Use
  `soundisblue restart <api|gpu|cpu|sa3|pffdtd|frontend|nginx|all>`.
- **Never `pip install -r requirements.txt` by hand.** Use `soundisblue deps`, which applies the
  exclusions and writes the stamp.
- **Room acoustics dependencies:** `soundisblue deps` installs both `compas_acoustics` (no extras;
  it always brings pyFDN and `compas_pb`) non-editably and its compatible
  `pyroomacoustics>=0.10.1` dependency into the `soundisblue` environment. Neither package
  is excluded from the requirements file. `compas_pb` needs protobuf >= 6.31, so TensorFlow is
  pinned to 2.20 (2.18/2.19 cap protobuf below 6). The first `soundisblue deps` after the 2.18 -> 2.20
  bump must start from an env without 2.18: run
  `python -m pip uninstall -y tensorflow tensorflow_intel tf_keras` in `soundisblue` first
  (2.18's Windows files belong to `tensorflow_intel`, which pip would otherwise leave behind).
  To fall back to the legacy engine, set `ACOUSTICS_ENGINE=pyroomacoustics` in `.env.local` and restart
  `api` and `cpu`.
- **Administrators:** `ADMIN_EMAILS` in `.env.local` (comma-separated, case-insensitive) names who may change the
  server's Google / OpenAI / Anthropic / ElevenLabs keys from Settings and who may open `/admin`. In `cloudflare`
  mode the emails are Cloudflare Access emails. In `clerk` mode they are verified account emails, and while Access
  is configured the request also needs a valid Access login (§ Accounts (Clerk)).
  Unset or empty: nobody can from the app (403; edit the keys in `.env.local` and restart `api`).
  A key typed in Settings lasts until the API restarts; only `.env.local` keeps it.
  After changing `ADMIN_EMAILS`, `soundisblue restart api`.
- **PFFDTD:** provisioned with `soundisblue pffdtd-setup` (CUDA compiler env, `soundisblue-pffdtd` env,
  engine, worker service; idempotent). To force an engine rebuild, run `soundisblue pffdtd-build`. For a
  different GPU, change `PffdtdCudaArch` in `config.psd1`; the next cycle rebuilds.
- **Edits to `C:\soundisblue\*.ps1` / `config.psd1`:** the supervisor reloads them on its next loop
  (it compares file timestamps). If in doubt, run `soundisblue restart supervisor`. `soundisblue restart all`
  restarts only the services, **not** the supervisor loop.
- **Reading `*.err.log`:** the logs are appended across restarts. Check the timestamp before you
  conclude an error is current. `soundisblue status` and `soundisblue logs api -f` show the live state.

## Troubleshooting

- **A merge is on `master` but not live:** look for `NOT restarting services` in `supervisor.log`.
  A failed deps install blocks every restart, for all later merges too (4-6 December 2026: five PRs
  were pulled and built but never served). Fix the install, then run `soundisblue deps`. That does
  not restart anything by itself: run `soundisblue restart <svc>` from an Administrator PowerShell
  for the API, the frontend and the workers, or wait for the next commit on `master`.
- **`soundisblue restart <svc>` does nothing from an agent session or a normal shell:** the command
  needs Administrator rights and relaunches itself elevated, which opens a Windows elevation (UAC)
  prompt on the desktop of the logged-in user. An agent cannot answer that prompt, and when it is
  cancelled or times out nothing restarts: every service keeps running its old process, with no
  error in the logs (seen 6 December 2026). Run the restart from an Administrator PowerShell, or ask
  the user to. `soundisblue deps` and `soundisblue status` need no elevation.
- **`ModuleNotFoundError` after a deploy:** the deps step didn't run or failed. Check
  `supervisor.log` for `Installing Python deps` / `pip install FAILED`, then `pip-install.log`. Fix
  it, then run `soundisblue deps` followed by `soundisblue restart api`.
- **A new requirement isn't installed but the supervisor logs nothing about deps:** the supervisor
  is running old code. Run `soundisblue restart supervisor`.
- **A room-acoustics package is missing or stale:** run `soundisblue deps`, then
  `soundisblue restart api`, `soundisblue restart cpu` and `soundisblue restart pffdtd` (the pffdtd worker runs
  the hybrid jobs, which import compas_acoustics).
- **Updating compas_acoustics:** `requirements.txt` pins one commit of the fork's
  `engine-integration` branch, not the branch. Pushing a new commit there changes nothing in
  production; bumping the pin on `master` does: the file's hash changes, so the auto-deploy
  reinstalls CA in the same cycle as the app code that needs it, then restarts the services.
  Run `soundisblue deps` and the three restarts above only to repair an install.
- **Copying or cloning a production env:** packages that the supervisor installed (it runs as SYSTEM)
  can be readable by SYSTEM only, not even by an elevated Administrator. `conda create --clone` then skips
  them without an error (2026-12-04: tensorflow, compas_acoustics, netCDF4 and others). Compare file counts
  after a clone, and fill the gaps from an elevated shell with
  `robocopy <old>\Lib\site-packages <new>\Lib\site-packages /E /B /XC /XN /XO /COPY:DAT`.
- **`soundisblue-pffdtd env setup FAILED` with a conda Terms of Service message in `pffdtd-setup.log`:**
  SYSTEM has not accepted the `repo.anaconda.com` channel ToS, so `conda env update` fails whenever
  `environment.yml` changes. If only comments or `name:` changed, check the env
  (`python -c "import numpy, scipy, h5py, numba, resampy"`) and write the file's SHA-256 to
  `logs\pffdtd-env.stamp`, then delete `logs\pffdtd-env.failed`. Otherwise update the env by hand.
- **Frontend build fails with `Cannot find module …\node_modules\next\dist\bin\next` after the clone
  folder moved:** pnpm's `node_modules` links are absolute paths to the old folder. Delete
  `logs\frontend-deps.sha256`: the supervisor's next cycle reinstalls the frontend deps from the same store,
  rebuilds and restarts the frontend (or run `soundisblue deps` elevated, while the supervisor is
  disabled). `soundisblue build` exits 0 even when the build fails: check `logs\frontend-build.log`.
- Everything else (tunnel, Access, nginx, SA3): see `C:\soundisblue\README.md` § Troubleshooting.

## Public share links

`/share/<share_id>` is a read-only, embeddable player that works without a login. It shows a project's
latest model, which the backend serves itself: no token is involved. Links made before projects answer 404.
To enable it:

1. In Cloudflare Zero Trust → Access, add **self-hosted applications** on `soundisblue.com` for
   these paths, each with a **Bypass / Everyone** policy:
   - `share` (the page)
   - `api/public` (the filtered soundscape, its audio and IRs, the model's manifest and meshes)
   - `_next` (JS/CSS bundles)
   - `assets` (`frontend/public/assets/`: audio worklets, the listener model, the app icon).
     Any `frontend/public` file the player loads must live under `assets/`, so this one
     bypass keeps covering it. `/favicon.ico` stays behind Access; a share viewer just gets no
     tab icon.
   - `docs` (the documentation pages, public since the accounts work; while Access guards the
     site they need this bypass too).

   Path applications take precedence over the root one, so everything else stays behind Access.
   Do **not** bypass `/project-files` or `/static`: the share page never uses them, and
   their addresses hold private ids, and both now serve a file only to the space it belongs to.
   (The old `/soundscapes` mount is no longer served.)
2. Embedding: `SHARE_FRAME_ANCESTORS` (frontend env, default `*`) sets
   `Content-Security-Policy: frame-ancestors` on `/share/*`. Make sure nginx does not add
   `X-Frame-Options` on that path.

Share viewers hear sources omnidirectionally, because directivity balloons are behind the
authenticated API.

The share page offers "Make your own" (a link to sign-up) and "Report". A report is
`POST /api/public/share/<id>/report`: no login, at most 5 per address and 200 in all per hour, nothing about the
visitor stored. An administrator handles reports in `/admin` (§ Accounts (Clerk)). Once Access leaves the rest of the
site (same section), these bypass applications are no longer needed.

## Accounts (Clerk)

Anyone can sign up and use a free plan. Login is Clerk; sessions, plans and limits are in our API. Why:
[`docs/decisions/2026-12-public-accounts.md`](../docs/decisions/2026-12-public-accounts.md). Plan:
[`docs/plans/2026-12-16-public-accounts.md`](../docs/plans/2026-12-16-public-accounts.md).

**Merging the accounts branch into `master` does not open the site.** The API keeps the Cloudflare Access login until
`AUTH_MODE=clerk` is set in `.env.local` and the API is restarted. Until then every account is a member and no limit
applies. What does change at the merge: the app is at `/` (there is no landing page; the old `/app` and `/app?project=…` links
redirect to `/`), media files answer only to their owner, and the ElevenLabs key is read on the server (below).

| `AUTH_MODE` | Who names the user | Chosen when |
| --- | --- | --- |
| `cloudflare` | The Access JWT. Without a valid one the request is an anonymous member unless `CF_ACCESS_REQUIRE=true` (then 401). | Unset, and `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` are set |
| `clerk` | Our cookie `soundisblue_auth`, made from a Clerk login. No cookie: 401, never an anonymous user. | `AUTH_MODE=clerk` |
| `dev` | The dev bypass or an anonymous cookie. The API refuses to start in this mode while Access is configured. Left unset (no `AUTH_MODE`, no Access), it answers this computer only: another device, another host name than `localhost` / `127.0.0.1` / `[::1]`, or a request through Cloudflare gets 403 `not_local`. The interactive API docs (`/docs`, `/redoc`, `/openapi.json`) exist in this mode only. | Unset and no Access settings (this computer only), or `AUTH_MODE=dev` (LAN tests) |

**`/` is open to signed-out visitors, as a Home preview.** In clerk mode a visitor without a Clerk session who opens
`https://soundisblue.com/` sees the real Home stage (the rotating room and the scene composer) instead of the login. It
is read-only in effect: the API still answers 401 `signed_out` to every route but `/api/public/*`, `/api/healthz`,
`/api/auth/*` and the Clerk webhook, and no route was made public for it. The page makes no server call of its own (no
`/api/me`, preferences, storage, or session exchange) and registers no session renewer, so a 401 never sends it to the
login. Anything that needs the server (send in the composer, uploading a model, opening or saving a project, the
project list, storage, bug reports, simulations, saving settings keys) opens the "Create a free account" prompt, and a
"Sign up" button sits in the bottom bar. What the visitor typed in the composer is kept in `sessionStorage` and is back
after sign-up. A project address (`/?project=…`), `/account` and `/admin` still go to the login. Cloudflare and dev
modes are unchanged.

### Environment variables

Put every value in `.env.local` (untracked), never in `.env`, in git or in a chat. Only names are listed here.

| Variable | What it is | Where to find it |
| --- | --- | --- |
| `AUTH_MODE` | `cloudflare`, `clerk` or `dev` (table above). Any other value: the API does not start. | You choose |
| `CLERK_PUBLISHABLE_KEY` | The `pk_…` key. Public by design: the browser reads it at run time from `GET /api/public/auth-config`, so switching modes needs no frontend rebuild. | Clerk dashboard, API keys page, production instance |
| `CLERK_SECRET_KEY` | The `sk_…` key. The API uses it to ask Clerk for a login's session and user and to delete a user. Secret. | Same page |
| `CLERK_ISSUER` | The instance's Frontend API URL: `https://…`, no path. It must equal the `iss` of Clerk's tokens exactly. | Same page (Frontend API URL). In production it is a `clerk.` host of your domain |
| `CLERK_AUTHORIZED_PARTIES` | The exact origins of the site, comma separated, such as the address people type (`https://` + host, no path, no trailing slash). A token must name one of them, and so must the `Origin` of every request that changes something. A second host name that reaches the site (such as `www.`) must be listed too. | Not from Clerk: you decide |
| `CLERK_WEBHOOK_SECRET` | The `whsec_…` signing secret of the webhook endpoint. | Clerk dashboard, Webhooks, the endpoint, Signing secret |
| `ADMIN_EMAILS` | Comma-separated emails of administrators (case-insensitive). In clerk mode it is the verified email of the account. | You decide |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | Keep both set in clerk mode: with both set, an administrator also needs a valid Access login (below). | Zero Trust, Access, the application of `/admin`, Audience tag |
| `ELEVENLABS_API_KEY` | Replaces `NEXT_PUBLIC_ELEVENLABS_API_KEY`, which is no longer read: a `NEXT_PUBLIC_` variable is built into the page, so every visitor could read it. Treat a key that was ever in it as exposed and rotate it at ElevenLabs. The server now makes the sound effects (`POST /api/elevenlabs/sound-effects`, members only). | ElevenLabs account |
| `RESEND_API_KEY` | The `re_…` key of the Resend account, with "Sending access" only. Secret. Unset: the API sends no email and says so once at start (see [Email (Resend)](#email-resend)). | Resend dashboard, API Keys |
| `EMAIL_FROM` | The sender of every email. Default `Sound is blue <noreply@soundisblue.com>`; its domain must be the verified one. | You decide |
| `SITE_URL` | The address the links in the emails point at, no trailing slash. Default `https://soundisblue.com`. | You decide |
| `COOKIE_SECURE` | Leave unset (true): the login cookie is `Secure`, so it works over HTTPS and on `localhost` only. | |

### Email (Resend)

Two plain-text emails go out through Resend (`https://api.resend.com/emails`): to every address of `ADMIN_EMAILS` when
a free account sends a new or changed access request (Reply-To is the person; at most one per person per 24 hours),
and to a user whose account becomes a full account. Sending runs in the background and never fails a request. Setup:

1. Create an account at https://resend.com.
2. Add the domain `soundisblue.com` in Resend (Domains).
3. Add the DNS records Resend lists (SPF, DKIM, MX for bounces) in Cloudflare DNS, each set to **DNS only** (grey
   cloud, not proxied).
4. Wait until Resend shows the domain as **Verified**.
5. Create an API key with **Sending access** only and put it in `.env.local` as `RESEND_API_KEY`.
6. From an Administrator PowerShell: `soundisblue restart api`. The log (`C:\soundisblue\logs\`) no longer has the line
   "RESEND_API_KEY is not set".

The privacy page names Resend as the service that receives these addresses. A failed send leaves one warning line
("An email could not be sent: …") with the error kind or HTTP status, never the key or the text.

The API checks these at start. In clerk mode a missing or malformed Clerk setting stops it and the message names the
setting (never its value); see [Startup errors and refusals](#startup-errors-and-refusals).

Limits of the free plan (defaults from `backend/config/constants.py`). A change needs `soundisblue restart api`; the
last row also needs `soundisblue restart gpu` and `soundisblue restart sa3`, because the workers read it.

| Variable | Default | What it limits |
| --- | --- | --- |
| `FREE_GENERATIONS` | 3 | Scene generations per free account, in total (an administrator can add more per user) |
| `FREE_GENERATIONS_PER_DAY_ALL` | 100 | Free generations per UTC day, all free accounts together |
| `FREE_GENERATIONS_PER_NETWORK_PER_DAY` | 6 | Free generations per UTC day from one network (below), all free accounts of it together; a refunded one is given back. Beyond: 429 `network_limit` |
| `FREE_SIGNUPS_PER_NETWORK_PER_DAY` | 3 | New free accounts per UTC day from one network. Beyond: 429 `network_signup_limit`, no account is made |
| `FREE_LIMIT_EXEMPT_NETWORKS` | `129.132.0.0/16,82.130.64.0/18,2001:67c:10ec::/48` | Comma-separated CIDRs that neither of the two network caps applies to (ETH Zurich). **Confirm these ranges** with ETH's network office before relying on them: one campus address is shared by hundreds of students |
| `MEMBER_EMAIL_DOMAINS` | `ethz.ch` | Comma-separated domains whose verified emails (and their subdomains, such as `student.ethz.ch`) are full accounts (see Sign-up rules) |
| `MEMBER_EMAIL_EXCLUDED_DOMAINS` | `lists.ethz.ch` | Domains (and their subdomains) that are never full accounts by the rule above: mailing-list hosts, whose addresses anyone reading the list could verify |
| `NETWORK_HASH_SECRET` | made once, kept in `app.db` | Secret of the keyed hash that names a network in the counters. Set a long random text in `.env.local`: without it the secret sits in the database that holds the counters |
| `FREE_STARTS_PER_DAY` | 10 | Generation starts per free account per day; a refunded start counts |
| `FREE_STEP_RUNS` | 3 | Runs of foley, of speech and of orchestrate, each, per generation |
| `FREE_CLIPS_PER_GENERATION`, `FREE_SPEECH_LINES_PER_GENERATION` | 60, 60 | Sound clips and speech lines per generation |
| `FREE_STEP_STARTS_PER_DAY` | 60 | Starts of those three steps per free account per day; never given back |
| `FREE_AUDIO_TOOLS_PER_DAY` | 200 | Calibrate, post-process, reprocess, loop analysis, export, scene audio and image uploads, and impulse response imports, together |
| `FREE_PROJECTS_MAX` | 20 | Projects per free account |
| `FREE_PROMPT_MAX_CHARS`, `FREE_TTS_LINE_MAX_CHARS`, `FREE_AGENT_INPUT_MAX_CHARS` | 2000, 1000, 500000 | Text sent to the models |
| `FREE_REFERENCE_IMAGES_MAX` | 3 | Reference images per request |
| `FREE_CLIP_MAX_DURATION_S`, `FREE_SEED_COPIES_MAX`, `FREE_REFERENCE_IMAGE_MAX_BYTES` | the general maxima | Clip length, copies per prompt, image size |
| `FREE_QUEUE_MAX_WAIT_S` | 900 | After this wait a free GPU job goes before the members' queue (once between two members' jobs) |
| `FREE_MEDIA_MAX_BYTES`, `MEDIA_STORAGE_LIMIT_BYTES` | 1 GiB, 50 GiB | Media of one space (projects, generated sounds, impulse responses), free and member. Beyond: 403 `storage_limit`; a save keeps the scene but not its new sounds, and the app says so once |

Limits for everyone (same file; `soundisblue restart api` after a change):

| Variable | Default | What it limits |
| --- | --- | --- |
| `BODY_LIMIT_DEFAULT_BYTES`, `BODY_LIMIT_PUBLIC_BYTES` | 12 MB, 1 MB | Request body of a JSON route, and of `/api/public/*`. Other routes are listed in `backend/config/body_limits.py` with the reason (largest: directivity files 400 MB, audio uploads 90 MB, agent requests with 3 images 76 MB). 413 `too_large` |
| `SCENE_SAVE_MAX_BODY_BYTES`, `SCENE_SAVE_WAIT_S` | 16 MB, 5 s | Body of a scene save (the largest real one is 1.3 MB). One save per user at a time: a second one waits, then 429 `rate_limited`, and the app tries again quietly |
| `JSON_STRUCTURE_MAX_SCENE`, `JSON_STRUCTURE_MAX_DEFAULT`, `JSON_DEPTH_MAX` | 1,000,000, 400,000, 64 | `[`, `{` and `,` of a JSON body (scene save, other routes) and its nesting, counted before it is parsed (parsing costs memory per value). 413 `too_large` |
| `JSON_PARSE_BUDGET_BYTES` | 128 MB | JSON bodies being handled at once in the API; beyond, requests wait their turn, user after user (never refused for it) |
| `JSON_BODIES_ARRIVING_PER_USER`, `JSON_BODY_TIMEOUT_S` | 8, 120 s | Request bodies of one user (or address) arriving at once, and how long one may take to arrive. 408 `timeout` |
| `SOUND_SEED_COPIES_MAX`, `SOUND_CLIPS_PER_REQUEST_MAX`, `SOUND_TEXT_MAX_CHARS` | 10, 1000, 4000 | Copies of one generated sound, clips of one request, length of a prompt, for members too. 400 |
| `AUDIO_DECODE_MAX_SECONDS`, `AUDIO_DECODE_MAX_CHANNELS`, `AUDIO_DECODE_MAX_SAMPLE_RATE`, `AUDIO_DECODE_MAX_SAMPLES` | 20 min, 64, 384 kHz, 60 million | An uploaded or named sound or IR the server decodes (a small FLAC can expand to gigabytes). 413 `too_large` |
| `AUDIO_DECODE_MAX_PARALLEL`, `AUDIO_DECODE_QUEUE_PER_USER` | 2, 4 | Decodes at once in the API process, one per user; the others wait, users in turn. A user with 4 waiting: 429 `rate_limited` |
| `REPROCESS_SOUNDS_MAX` | 50 | Different sounds of one reprocess request (the app sends more in parts); each is one audio-tool use of a free account |
| `PROJECT_EVENTS_STREAMS_PER_USER`, `PROJECT_EVENTS_STREAMS_TOTAL`, `PROJECT_EVENTS_STREAMS_FREE_TOTAL` | 6, 400, 200 | Open project tabs (event streams) per user, in all, and of all free accounts together. Past a limit the stream answers with one `busy` event (`server_busy` or `too_many_tabs`), the app shows a notice and asks again by itself after 30 s or 60 s (`PROJECT_EVENTS_RETRY_MS`). All streams share one Redis connection. 400 streams take 800 of nginx's 1024 connections (below) |
| `BUG_REPORTS_PER_MINUTE`, `BUG_REPORTS_PER_DAY`, `BUG_REPORTS_OPEN_PER_ADDRESS` | 3, 10, 5 | Bug reports per sender (anonymous ones too, without storing who), and anonymous reports still open per address. No limit over all senders. 429; 503 when the disk is down to its reserve |
| `AUTH_EXCHANGE_RATE_PER_CLIENT`, `AUTH_EXCHANGE_RATE_PER_SUBJECT`, `AUTH_EXCHANGE_FAILED_PER_CLIENT` | 300, 20, 60 | Sign-ins per minute per address (a class behind one network), per Clerk user, and failed sign-ins per address; no limit over all addresses. An IPv6 address counts as its /64 in every per-address limit |
| `AUTH_SESSION_RECHECK_S` | 900 | How often a login session is checked with Clerk again (behind a request); a session Clerk ended is removed |

Free accounts have no model or `.sibproj` import, no simulation engines (ray tracing, wave, hybrid, preflight) or
directivity tools, no scene-edit chat, custom voices, single prompts outside a scene or ElevenLabs; they run the default
models. In Acoustics they keep Resonance (runs in the browser, calls no route) and the import of impulse responses
(upload, list, play, delete their own): that upload counts as one use of the daily audio tools and stops at
`FREE_MEDIA_MAX_BYTES` like every other upload; the other simulation types show greyed out with a lock. The table that
decides it is `backend/config/access_policy.py`.

### Sign-up rules

Three rules apply when a person signs up (the first exchange of a Clerk login that has no account yet); none of them
touches an account that exists:

- **Throwaway email domains.** A new account whose verified email is at a domain of `backend/config/disposable_email_domains.txt`,
  or at a subdomain of one, is refused with 403 `email_not_allowed` and no account is made. The file is the CC0 list
  `disposable_email_blocklist.conf` of [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains)
  (its header names the source, licence and date). To refresh it, download the raw file from the `main` branch of that
  repository, keep the header comment, replace the domains below it, and publish like any change; `master` deploys it
  and `soundisblue restart api` loads it.
- **Network caps.** A network is the client address as the API derives it (an IPv4 address, an IPv6 /64). Per UTC day a
  network may create `FREE_SIGNUPS_PER_NETWORK_PER_DAY` free accounts and start `FREE_GENERATIONS_PER_NETWORK_PER_DAY`
  scenes for all its free accounts together; members, and `FREE_LIMIT_EXEMPT_NETWORKS`, are never limited. The counters
  are rows of `daily_usage` named `net:<HMAC>` of the day and the address under `NETWORK_HASH_SECRET`: no address is
  stored, a new day has new names, and counters of earlier days are deleted. A change of the secret only restarts the
  day's counts. Some people share an address (a campus, a company, mobile carriers), so raise the caps or exempt a
  network when a group reports 429 `network_signup_limit` or `network_limit`.
- **Member domains.** An account whose verified primary email is at a `MEMBER_EMAIL_DOMAINS` domain (or a subdomain;
  `ethz.ch.evil.com` and `notethz.ch` are not) is created a member and is not counted against the network. A free,
  active account of such an address becomes a member at its next sign-in (its access request is cleared, and the change
  is in `admin_log` as `system:member-email-domain`). A member is never lowered, and a blocked account stays as it is.
  An account whose plan an administrator (or this rule) ever set is never raised again: setting an ETH account to free
  on `/admin` sticks.

### Preparation, in this order

1. **Create the Clerk application.** Work in the development instance first (its keys start `pk_test_` and
   `sk_test_`); create the production instance when the flow works. The dashboard names in this section come from
   Clerk's documentation as known when this was written; they were not checked against the live dashboard.
2. **Sign-in methods:** Google and email code. Require a verified email: the API refuses a login whose primary email
   Clerk has not verified (403 `email_unverified`). The production instance needs your own Google OAuth client (Google
   Cloud console, APIs & Services, Credentials, OAuth client ID of type web application, with the redirect URI Clerk
   shows); paste its id and secret into Clerk.
3. **DNS.** Clerk's production instance lists CNAME records for its frontend API, its account pages and its email.
   Add each in Cloudflare DNS as **DNS only** (grey cloud, not proxied). Copy the names from Clerk's page.
4. **Webhook.** In Clerk, Webhooks, add an endpoint `https://soundisblue.com/api/webhooks/clerk` and subscribe to
   exactly the events the code handles: `user.updated`, `user.deleted`, `session.revoked`, `session.ended`,
   `session.removed`. Any other event is acknowledged with 204 and ignored. Copy the signing secret into
   `CLERK_WEBHOOK_SECRET`. The endpoint answers 404 until clerk mode is on, and Access must let it through (next step).
5. **Cloudflare Access.** See the next subsection.
6. **Terms and privacy.** `/terms` and `/privacy` name the operator, the contact address and the minimum age from
   `LEGAL` in `frontend/src/utils/constants.ts`; they state the backup retention (up to 12 months), that Clerk stores
   login data in the US, and that Stable Audio is used under the Stability AI Community License for non-commercial
   research. Once someone responsible for the operator has read both, remove their "Draft" notice.
7. **Offsite backup.** Accounts live in `app.db`. Set `BackupOffsiteDir` as described in [Data backups](#data-backups).
8. **Licences.** Confirm whether your use of Stability AI models needs registration.

### Cloudflare Access around the switch

Access decides who reaches the origin, and the two modes need different rules.

**Before the switch** Access guards the whole site. Add Bypass / Everyone applications for the share paths (§ Public
share links) and, for accounts, for:

| Path | What it is |
| --- | --- |
| `docs` | The documentation pages |
| `login`, `signup` | Sign-in and sign-up pages |
| `terms`, `privacy` | Legal pages |
| `api/webhooks/clerk` | Clerk's events (404 until clerk mode; then checked by signature) |

**`/` is the app itself, not a public page: no Bypass application may cover `/`** (a path of `/` or a wildcard that matches it
would open the app, and the API behind it, without an Access login). Check in a private window that `/` still asks for an
Access login after you add any rule. Set `CF_ACCESS_REQUIRE=true` in `.env.local` before adding bypass rules, so that a request to
`/api/*` without an Access login gets 401 instead of an anonymous member account. The API log line `[auth] …
CF_ACCESS_REQUIRE=True` confirms it.

**After the switch** the API is the gate, so Access comes off the rest of the site:

1. Switch to clerk mode first (below), then remove the Access application that covers the whole site. In the other
   order, visitors without an Access login would reach an API in `cloudflare` mode, which (unless
   `CF_ACCESS_REQUIRE=true`) gives them an anonymous member account.
2. Keep one Access application, **Allow** for the administrators' emails only, on the paths `admin` and `api/admin`.
   The bypass applications become redundant; they can stay.

How the administrator check combines (`services/access_service.py` `is_admin`): in clerk mode the account's verified
email must be in `ADMIN_EMAILS`, **and**, when `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are both set, the request
must carry an Access JWT (`Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie) that verifies against the
team's keys with audience `CF_ACCESS_AUD` and whose email is also in `ADMIN_EMAILS`. The two emails may differ. The
JWT audience is that of the Access application that issued it, and `CF_ACCESS_AUD` holds one value. **Make `admin` and
`api/admin` paths of one application and put its Audience tag in `CF_ACCESS_AUD`.** If they were two applications, or
the tag were another application's, no administrator would pass: every `/api/admin` call answers 404 and `POST /api/tokens`
answers 403. `CF_ACCESS_REQUIRE` has no effect in clerk mode. Load tests through Access service tokens
(`scripts/loadtest/`) work only in `cloudflare` mode.

Changing API keys from Settings follows the same rule. `/api/tokens` is not behind Access after the switch, so an
administrator needs the Access cookie in the browser: open `/admin` once first (assumption: the browser sends
`CF_Authorization` to every path of the host; not tested). A key typed in Settings lives in the API process until the
next restart; put it in `.env.local` to keep it.

### Before the merge

1. Add `ELEVENLABS_API_KEY` to `.env.local` (the old `NEXT_PUBLIC_ELEVENLABS_API_KEY` is no longer read).
2. Look at the largest saved scenes. A save may be 16 MB as the browser sends it, about 50 MB as the indented file on disk.
   If one is close to that, set `SCENE_SAVE_MAX_BODY_BYTES` higher in `.env.local` first, or its owner cannot save:

   ```
   Get-ChildItem backend\data\projects -Recurse -Filter soundscape.json | Sort-Object Length -Descending | Select-Object -First 5 @{n='MB';e={[math]::Round($_.Length/1MB,1)}}
   ```

### The switch

1. The merge is deployed: `soundisblue status` shows every service running and `frontend-build.log` has no error.
2. `.env.local` holds the five `CLERK_*` values, `ADMIN_EMAILS` and the unchanged `CF_ACCESS_*`. Add `AUTH_MODE=clerk`.
3. In Clerk, start with sign-ups limited: its waitlist or invite-only restriction (Restrictions in the dashboard;
   wording not checked). Only people you invite can then create an account.
4. From an **Administrator** PowerShell:

   ```
   soundisblue restart api
   soundisblue status
   ```

   From an agent session the restart only opens an elevation prompt on the screen: ask the user to run it
   (§ Troubleshooting).
5. Check the start: `SoundIsBlueApi.err.log` in `C:\soundisblue\logs\` must show
   `[auth] AUTH_MODE=clerk; identity mode: Clerk login sessions`. If it shows an error instead, see the table below.
6. Check from outside:

   ```
   curl.exe -s https://soundisblue.com/api/public/auth-config
   ```

   It answers `"auth_mode":"clerk"` and a `pk_…` key.
7. Remove the Access application of the whole site (previous subsection). Then
   `curl.exe -s -o NUL -w "%{http_code}" https://soundisblue.com/api/me` answers `401`, and `/admin` asks for an Access login.
8. Run the checklist below with a test account. When it passes, set Clerk sign-up to public.

### Live test checklist

With a Clerk account that is not an administrator, in a private window unless stated:

- [ ] **Sign up** with Google, then with an email code. The app opens at `/` at once, with a small notice at the bottom ("By using Sound is blue you accept the Terms of use and the Privacy notice", with OK); it does not come back on the next load.
- [ ] **Signed-out visitor.** In a private window (no Clerk session) open `https://soundisblue.com/`: Home shows with the room
  rotating and the composer, with no redirect to `/login` and no 401 in the browser's network tab (only
  `/api/public/*`, `/api/auth/logout` and the Clerk calls). Type a prompt and press send: the "Create a free account"
  prompt opens and nothing starts. Choose Sign up, create the account: back on `/`, the prompt text is still in the
  composer. `/?project=<id>` and `/account` still go to the login.
- [ ] **Three generations, then refusal.** Make three scenes. The fourth is refused with the text "You have used all the
  scene generations of your free account" (`no_credits`), and earlier work still plays and saves. The composer shows
  how many are left.
- [ ] **Locked import.** Model import and the simulation engines show a lock with a line of explanation; in the
  Acoustics "add" menu, Resonance and "Import impulse responses" are usable and ray tracing, wave and hybrid are greyed
  out with a lock. A direct `POST /api/uploads` or `POST /api/pyroomacoustics/run-simulation` answers 403
  `members_only`; importing a `.wav` impulse response (`POST /api/impulse-responses/upload`) works.
- [ ] **Request a full account.** As a free account with generations left, press "Request a full account" on `/account`
  and on a locked control (for example a greyed simulation type in the Acoustics "add" menu): the dialog opens, sending
  it makes the administrator get the email, and the button then reads "Request sent: we will reply by email" (also after
  a reload, from `access_requested` in `GET /api/me`).
- [ ] **Share link.** Share a project and open `https://soundisblue.com/share/<id>` in a window that is not signed in:
  the scene plays, and "Make your own" and "Report" show.
- [ ] **Second person on the same browser.** Sign out, sign in as another account. It sees none of the first account's
  projects, panels or running jobs. Copy an audio address of the first account (browser network tab) into the second
  account's window: it answers 404.
- [ ] **Revoke.** In Clerk, revoke the test user's session. The next request in the app answers 401 `signed_out`.
- [ ] **Delete account.** On `/account`, type the email and delete. A login older than 10 minutes is refused with
  `login_not_fresh`: sign in again and repeat. Afterwards the user is gone from Clerk, the folder
  `backend/data/projects/<space id>/` no longer exists, the share link answers 404, and the same email can sign up
  again once the deletion is complete.
- [ ] **Admin page.** As an administrator with an Access login, `/admin` shows the figures, the users and the
  reports. As anyone else, `/admin` shows "not found" and `/api/admin/overview` answers 404.
- [ ] **Webhook delivery.** In Clerk, Webhooks, the endpoint, send a test `user.updated`: the delivery shows 204.
  A 400 means a wrong signing secret (or a clock more than 5 minutes off); 404 means the API is not in clerk mode.

### Rollback

1. **Put Access back on the whole site first** (an Allow policy for the people who may use the app). Then set
   `AUTH_MODE=cloudflare` (or delete the line: Access settings are set, so that is the default) and run
   `soundisblue restart api` from an Administrator PowerShell. In that order because the `cloudflare` mode gives a
   request without an Access login an anonymous member account.
2. Check `[auth] AUTH_MODE=cloudflare` in `SoundIsBlueApi.err.log` and that the site asks for an Access login.

What happens to accounts and data:

- Nothing is converted or deleted. The schema is additive, and `plan`, `status`, credits and counters stay in `app.db`.
- Accounts made with Clerk keep their projects. In `cloudflare` mode a person is found by email, whatever their
  `user_hash`, and every account is a member, so people who pass Access get full access and no limits apply. Blocked
  accounts and accounts being deleted are still refused.
- Our login cookies stop working; their rows expire after 12 hours. Switching back to `clerk` later needs a new login.
- Clerk's webhooks answer 404 while the mode is `cloudflare`. A user deleted at Clerk in the meantime is not marked
  here: when you return to clerk mode, open the endpoint's failed deliveries in Clerk and replay them.
- Reverting the code (a revert commit on `master`) is not the same: the code before the accounts looks users up by the
  hash of the email only, so an account created through Clerk, whose hash is random, is not found and its owner gets an
  error under Access. Switch the mode back and keep the code.

### Daily operation

- **Give a person a full account.** `/admin`, Users, change the plan to `member`. People who pressed "Request a full account" are
  listed first, with their message. The change applies from their next request.
- **Give a person more generations.** Same screen, "extra generations" (0 to 1000), added to `FREE_GENERATIONS`.
- **Block or unblock.** Same screen, status `blocked` or `active`. A blocked account is refused with 403 `blocked`, its
  jobs are cancelled (queued ones at once, running ones are told to stop), its open project tabs lose their event
  stream within a second, and its share links stop working until it is unblocked. You cannot block or demote your own
  account.
- **Reports of shared projects.** `/admin`, Reports (open ones first). Closing a report can also revoke the link for
  good: that project can no longer be shared (403 `share_blocked`). Reports store no identity of the visitor.
- **Everything an administrator changes** is written to the `admin_log` table of `app.db` (who, what, which account) and
  to the API log, with plans, statuses and numbers, never an email.
- **Delete a person.** Their own `/account` page does it. Deleting the user in Clerk does the same through the
  `user.deleted` event: the account is refused at once, and its jobs, share links, folders, Gemini voices, Redis keys and
  database rows are removed in the background, then the Clerk user. If a stage fails the account stays `deleting` and is
  retried at every API start and hourly; its email cannot sign up again until then. Look for `Deleting account` in the
  API log. Backups keep the data until their retention ends. When the account was blocked or had used free
  generations, the SHA-256 of its email stays for 12 months (`ACCOUNT_TOMBSTONE_RETENTION_DAYS`): signing up again
  with that email starts blocked, or with the generations already used.
- **Change a limit.** Edit the variable (table above) in `.env.local`, `soundisblue restart api`.
- **Where to read what happened.** `C:\soundisblue\logs\SoundIsBlueApi.err.log`; the files are appended across
  restarts, so check the time of a line.

### Startup errors and refusals

The API stops at start, naming the setting but never its value:

| Message starts with | Meaning | Fix |
| --- | --- | --- |
| `AUTH_MODE has an unknown value` | A typo | Use `cloudflare`, `clerk` or `dev` |
| `AUTH_MODE=clerk cannot start: CLERK_… is not set` | A Clerk setting is missing | Add it to `.env.local` (the file the API loads is in the `[env]` lines of the log) |
| `CLERK_ISSUER must be an https URL` | Wrong shape | Use the Frontend API URL, without a path |
| `CLERK_AUTHORIZED_PARTIES must list exact origins` | A path, a trailing slash or a missing scheme | `https://soundisblue.com` |
| `CLERK_WEBHOOK_SECRET is not a Svix signing secret` | Not a `whsec_…` value | Copy it again from the endpoint |
| `AUTH_MODE=dev while CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are set` | Dev mode would let anyone change the API keys | Use `cloudflare` or remove the line |

A start in another `AUTH_MODE` than the last one ends every login session (`[auth] the login mode changed` in the log):
people sign in again.

Refusals a person can meet (JSON `{"detail": text, "code": …}`):

| Code (HTTP) | Meaning | What to do |
| --- | --- | --- |
| `signed_out` (401) | No valid session: expired after 12 hours, signed out, revoked at Clerk, or the exchange failed | The page signs in again by itself. A loop usually means `CLERK_ISSUER` or `CLERK_AUTHORIZED_PARTIES` is wrong |
| `bad_origin` (403) | A request that changes something came from an origin not in `CLERK_AUTHORIZED_PARTIES` | Add the exact origin the person used |
| `blocked`, `deleting` (403) | An administrator blocked the account, or its deletion is under way | `/admin`, or wait for the deletion |
| `rate_limited` (429) | More than 300 changes in 60 s for a user; sign-ins past 300 a minute for one address, 20 for one Clerk user, or 60 failed ones for one address; more than 3 bug reports a minute or 10 a day, or 5 open anonymous ones from one address; too many share reports; a second scene save of a user that waited 5 s for the first (the app retries by itself); more than 4 sounds of a user waiting to be decoded | Wait a minute (an hour for share reports, a day for bug reports) |
| `too_large` (413) | A request body above its route's limit (`backend/config/body_limits.py`), a JSON body with too many items or nested too deeply, or a sound or IR above the decode limits | The text says the limit; use a shorter file |
| `storage_limit` (403) | The space holds all the media its plan allows | Delete projects, or change the plan |
| `not_local` (403) | `AUTH_MODE` is unset without Access: the API answers this computer only | Set `AUTH_MODE` (`clerk` in production) |
| `upstream_error` (503, webhook) | Clerk did not answer while a `user.updated` event was applied | Nothing: Svix delivers it again |
| `email_unverified` (403) | Clerk holds no verified primary email for the user | Require email verification in Clerk |
| `email_in_use` (409) | The verified email belongs to an account already tied to another Clerk user | Decide by hand which login is the person's |
| `login_unavailable` (503) | Clerk's Backend API did not answer as expected, or `CLERK_SECRET_KEY` is wrong | Check Clerk's status and the key |
| `identity_unavailable` (503) | The database lookup of the user failed | `SoundIsBlueApi.err.log` |
| `members_only` (403) | A free account called a members-only feature | Change the plan if it should have it |
| `no_credits` (403), `generation_limit` (403) | All generations used, or one generation used all its runs, clips or lines | Grant extra generations |
| `generation_running` (409) | A free account starts a second scene while one runs | Wait |
| `daily_limit` (429) | A daily cap was reached, by the person or by all free accounts | Wait for the next UTC day, or raise the limit |
| `network_signup_limit` (429), `network_limit` (429) | One network made `FREE_SIGNUPS_PER_NETWORK_PER_DAY` new accounts, or its free accounts started `FREE_GENERATIONS_PER_NETWORK_PER_DAY` scenes, today | Wait for the next UTC day, give the person a full account, or exempt the network |
| `email_not_allowed` (403) | A new account's email is at a throwaway domain | The person signs up with a permanent address; the list is in Sign-up rules |
| `project_limit` (403) | `FREE_PROJECTS_MAX` reached | Raise it or delete projects |
| `bad_signature` (400, webhook) | Wrong `CLERK_WEBHOOK_SECRET`, or a clock more than 5 minutes off | Copy the secret again; check the host's time |

## Models, uploads and storage

- **Python packages.** Reading model files needs `rhino3dm` and `trimesh` (pinned in `requirements.txt`). The
  supervisor installs them when the file's hash changes; per the rule on this host, ask the user before
  installing into the `soundisblue` env by hand. `specklepy` and `gql` are no longer used.
- **Where it lives.** Models are stored under `backend/data/projects/<space id>/<project id>/model/` and in
  `app.db`. An upload is converted by a cpu worker (`queue:cpu-light`): without a running `SoundIsBlueWorkerCpu`
  an import stays queued.
- **Limits.** Per user: 10 GiB of model geometry (`MODEL_STORAGE_LIMIT_BYTES`), the 10 newest versions of each
  project. Uploads are refused while the data disk has less than `MODEL_DISK_MIN_FREE_GB` (20 GB) free: check the
  disk against the number of users before a deploy that adds users. A file is at most 500 MB, sent in parts of at
  most 16 MiB.
- **Outside the repo (nginx, `C:\soundisblue\`).** The API refuses every body above its route's limit itself, with a
  JSON 413 the app can show (`backend/config/body_limits.py`). Set nginx's `client_max_body_size` to the tunnel's own
  cap, `100m`, for the whole API: lower, people get nginx's HTML 413 instead of the text (audio uploads take 90 MB,
  agent requests with images 76 MB, model parts 16 MiB); higher changes nothing, the tunnel refuses first. Every open
  project tab holds an event stream through nginx (two nginx connections each, browser side and upstream), and nginx
  for Windows serves at most 1024 connections per worker (`worker_processes 1; worker_connections 1024;`; only one
  worker works, so more of either changes nothing). The defaults fit it: `PROJECT_EVENTS_STREAMS_TOTAL` 400 (800
  connections, about 200 left for ordinary requests) and `PROJECT_EVENTS_STREAMS_FREE_TOTAL` 200. Do not raise them
  without raising what nginx carries. A refused stream is not an error: the API answers it with 200 and one `busy`
  event, so the browser can read why and ask again later.
  The API must run without `--reload`/`--workers` (uvicorn then uses the Proactor event loop, which has no 512-socket
  `select()` limit). nginx must not buffer
  `GET /api/projects/<id>/events` (server-sent events; the API sends `X-Accel-Buffering: no`), and must route the
  `/project-files` mount of the API like `/static`.
  `deploy/` does not hold these files: read them, and ask the user to change them.
- **Not read any more.** The code ignores `SPECKLE_TOKEN`, `SPECKLE_SHARE_TOKEN`, `SPECKLE_PROJECT_NAME` and the
  `STUDY_*` variables, and the Redis keys `config:speckle_token` and `speckle:legacy_version:*`. They can be removed
  from `.env.local` and Redis at the user's word (check first that `STUDY_DIR` was the default).

## Research study data (archived)

The study logging code is gone, and `/api/study/*` no longer exists. `backend/data/study/` (`study_log.db`,
`audio/`, `moments/`) still holds the recorded participant data: never delete, move or read it. To export it, check
out the tag `pre-local-models-2026-12` and run `python scripts/export_study_logs.py` from there (see that
version of this file for the options).

## Data backups

`backend/scripts/backup_data.py` snapshots every user's work: `data/projects/` (per project: the scene,
audio, IRs, analysis, results, the model's revision manifests and content-addressed mesh blobs, and the
kept source file), `app.db` (users, projects and their revisions), `data/soundscapes/` (scenes of the old
system, kept as an archive), `data/directivities/`, `data/bug_reports/` and `data/study/` (past study data).
Not included: `temp/` (loading a project restores its IRs from `ir_files/`), the ML weights in `data/models`
and `data/tfhub_modules` (downloadable), and the load-test folders `loadtest-*`. Geometry is no longer on a
Speckle server, so a project that is not in the snapshot cannot be rebuilt. Model blobs are immutable files,
so the hardlinks below store each one once. Each snapshot's `models.json` lists the projects (space, name,
model revision, blob count, size) and, for the archive, the Speckle server, project and version each old
scene was built on.

**Schedule.** The `SoundIsBlueBackup` task (SYSTEM) runs `soundisblue backup run` every night at
`BackupTime` (02:00). It snapshots only when one is due:

| Change since the last snapshot | Snapshot? |
| --- | --- |
| none | no |
| any `soundscape.json`, `*_results.json`, directivity `.npz`, model revision manifest or `app.db` row (login sessions excepted) | yes, whatever the size |
| `BackupMinChangeMB` (50 MB) or more of audio / IRs / mesh blobs / source files / study data | yes |
| smaller bulk changes | not yet: they add up until one of the rules above fires, or until the last snapshot is `BackupMaxAgeDays` (7) old |

Each snapshot is a full tree in `BackupDir\snapshots\<yyyymmdd-hhmmss>\`, but unchanged files are
NTFS hardlinks to the previous snapshot, so a snapshot costs only the changed bytes. SQLite files
are copied with the online backup API, so they are consistent while the API runs. Retention keeps
the newest snapshot of each of the last 14 days, 8 weeks and 12 months. Snapshot files are
read-only: never edit them in place, since every hardlinked snapshot would change.

**Offsite.** `BackupDir` is on `C:`, like the data, so it does not survive a disk failure. Set
`BackupOffsiteDir` (for example a Google Drive folder on `G:`) and rerun `soundisblue backup-setup`: the
`SoundIsBlueBackupOffsite` task then mirrors the latest snapshot there at `BackupOffsiteTime` as the
logged-on user (SYSTEM cannot see the Drive mount), plus a zip of the small state files per
snapshot in `history/`. `study/` (participant data) is left out unless
`BackupOffsiteIncludeStudy = $true`. Snapshots contain `app.db` (user emails), every user's scenes and the
Speckle tokens stored in the archived `soundscape.json` files, so keep the offsite folder private. A version
deleted in the app stays in older snapshots until they expire, and so does a deleted account (§ Accounts (Clerk)).

```
soundisblue backup-setup                    # once, elevated: registers the task(s)
soundisblue backup                          # last run, snapshot count, schedule (also in `soundisblue status`)
soundisblue backup now                      # snapshot now, whatever the rules say
soundisblue backup list
soundisblue backup restore <snapshot>       # whole snapshot to a folder; to put it back: soundisblue stop,
                                       # copy over backend\data\, soundisblue start
soundisblue backup restore latest --project <project_id> [--space <space_id>]  # one project's folder to BackupDir\restores\
soundisblue backup restore latest --workspace <ws> --model <model>              # one archived scene to BackupDir\restores\
soundisblue backup restore latest --workspace <ws> --model <model> --in-place   # live folder moved aside first
```

A project is its folder plus its rows in `app.db` (`projects`, `project_revisions`), so `--project`
never restores in place: it copies the folder out for inspection. To put projects back, restore the whole
snapshot (folder and `app.db` together).

Logs: `BackupDir\backup.log` and `last-run.json`. A failed run is written to `supervisor.log` and the
Windows event log (source `SoundIsBlueSupervisor`).
