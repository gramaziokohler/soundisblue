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
| Request path | Cloudflare Access → tunnel → nginx :80 → `/api/*` FastAPI :8000, `/` Next :3000 |
| Logs | `C:\soundisblue\logs\`: `supervisor.log`, `<Service>.out.log` / `.err.log`, `frontend-build.log`, `pip-install.log`, `pyroomacoustics-build.log`, `pffdtd-build.log`, `pffdtd-setup.log`, `health-state.json`, `*.stamp` / `*.failed` |
| App config | repo-root `.env.local` only (`CF_ACCESS_*`, API keys); untracked, so a pull never touches it. `.env.example` is the tracked template without values; production has no `.env` |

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
- **Administrators:** `ADMIN_EMAILS` in `.env.local` (comma-separated Cloudflare Access emails,
  case-insensitive) names who may change the server's Google / OpenAI / Anthropic keys from Settings.
  Unset or empty: nobody can from the app (403; edit the keys in `.env.local` and restart `api`).
  After changing it, `soundisblue restart api`.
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

   Path applications take precedence over the root one, so everything else stays behind Access.
   Do **not** bypass `/project-files` or `/static`: the share page never uses them, and
   their addresses hold private ids. (The old `/soundscapes` mount is no longer served.)
2. Embedding: `SHARE_FRAME_ANCESTORS` (frontend env, default `*`) sets
   `Content-Security-Policy: frame-ancestors` on `/share/*`. Make sure nginx does not add
   `X-Frame-Options` on that path.

Share viewers hear sources omnidirectionally, because directivity balloons are behind the
authenticated API.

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
- **Outside the repo (nginx, `C:\soundisblue\`).** The reverse proxy must accept request bodies of at least one part
  on `/api/uploads` (`client_max_body_size`), must not buffer `GET /api/projects/<id>/events` (server-sent events;
  the API sends `X-Accel-Buffering: no`), and must route the `/project-files` mount of the API like `/static`.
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
deleted in the app stays in older snapshots until they expire.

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
