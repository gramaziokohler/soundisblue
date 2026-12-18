# AGENTS.md — Sound is blue

## Project

Acoustic soundscape design tool for architectural spaces. The user uploads a model file (.3dm, .obj, .stl, .glb,
.ply); a worker converts it to the app's own mesh store and the browser shows it with the `@speckle/viewer` library
(rendering only). The model viewer connects AI audio generation (TangoFlux / AudioLDM2), spatial room acoustics
simulation (pyroomacoustics, PFFDTD), LLM-driven workflow orchestration
(Gemini), and ambisonic / binaural spatial audio rendering. Each user has one private space of projects.

## Machines: which computer is this?

Agents work on two Windows machines. Claude Code prints the current one at session start (devflow hook);
otherwise compare `whoami` with this table. Exact interpreter and clone paths per machine live in
`.claude/devflow.json` (`machines.<name>.paths`): use them, never guess a conda/mamba path.

| | Dev PC | Production host |
| --- | --- | --- |
| OS user | `tbouizargan` | `soundisblue` |
| Purpose | development, GPU tests (PFFDTD CUDA engine built) | serves soundisblue.com 24/7; also used for agent development |
| Backend env | `soundisblue` (`~\.local\share\mamba\envs\…`) | `soundisblue` (`…\miniconda3\envs\…`) |
| App processes | started by hand / `run-app` skill | nssm services only: `soundisblue restart <svc>`, never by hand |
| Dependencies | `pip install` in `soundisblue` is fine | ask first; `soundisblue deps`, never `pip install -r` (hook-enforced) |
| App config (keys, tokens) | repo-root `.env` / `.env.local` | `.env.local` only (gitignored): set and read production keys there, never in `.env` |
| CA clone | `C:\Users\tbouizargan\repos\compas_acoustics` | `C:\Users\soundisblue\repos\compas_acoustics` |
| Docs | `deploy/README.md` | `deploy/PRODUCTION.md` (CLI: `C:\soundisblue\README.md`, logs `C:\soundisblue\logs\`) |

`master` on GitHub is what production runs: the supervisor pulls and redeploys it within one poll, whichever
machine pushed it.

**Between the two machines** (requests, questions, reports): message only the Claude session named
`Inter-computer communication` (SendMessage by that name, no `[ref]`), never another session on the other
machine; it answers to the session that asked. (user's rule, 2026-12-03)

On the production host, never tell the user to run `uvicorn`/workers or `pip install -r` by hand.
Use `soundisblue restart <svc>` and `soundisblue deps` instead, because `soundisblue deps` honours
`PipExcludePackages`. `soundisblue restart` needs Administrator rights: from an agent session it only
opens an elevation prompt on the user's screen, so ask the user to run it from an Administrator PowerShell
and check `soundisblue status` afterwards (`deploy/PRODUCTION.md` § Troubleshooting). Local editable builds such as pyroomacoustics must not be overwritten.

**Installing a package into a production env** (`soundisblue`, `soundisblue-sa3`, `soundisblue-pffdtd`,
`soundisblue-cuda` on the production host): ask the user first, naming the package and the env. Once they
agree, do the install yourself (`<env>\python.exe -m pip install <pkg>`, never `pip install -r`),
check that the service's imports still load, record the dependency where that env is set up
(`requirements.txt`, or `deploy/README.md` / `deploy/PRODUCTION.md` for the isolated envs), and
restart the affected service with `soundisblue restart <svc>`.

## Gates and tests (verified on the dev PC, 2026-12-03)

`$PY` = the machine's `python-backend` from `.claude/devflow.json`. Run from the folder shown, with absolute
paths (a `cd frontend` issued from `backend/` lands in `backend/frontend`).

| Changed | Command (folder) | Time | Required |
| --- | --- | --- | --- |
| any `.ts/.tsx` | `node node_modules/typescript/bin/tsc --noEmit` (`frontend/`); unused locals and parameters are errors | ~6 s | always; the devflow Stop hook runs it automatically after a turn that edited TS |
| frontend logic (`lib/`, `store/`, `utils/`, `services/`) | `./node_modules/.bin/vitest run <files or --changed>` (`frontend/`) | full: 58 files / 370 tests, ~12 s | Standard/Strict tier |
| frontend files, exports, dependencies added or removed | `./node_modules/.bin/knip --no-progress` (`frontend/`; config `knip.json`) | ~15 s | must exit 0: unused code is deleted, not left |
| any `.py` | `"$PY" -m ruff check <files>` (`backend/`; `backend/ruff.toml` selects `F,E9`) | <1 s | always; the devflow post-edit hook runs it per file |
| backend logic | `"$PY" -m pytest tests/<file>.py -q` (`backend/`; config `backend/pytest.ini`) | full: 478 passed, ~7 min | Standard/Strict tier: the touched test files locally; the full suite runs in CI only |
| dependencies, `next.config`, build config | `pnpm build` (`frontend/`) | minutes | only then |
| backend functions, routes, constants added or removed | `"$PY" -m vulture . vulture_allowlist.py --exclude "*/pffdtd_backend/*,*/temp/*,*/data/*" --min-confidence 80` (`backend/`) and `"$PY" scripts/check_api_surface.py` (repo root) | ~10 s | must exit 0; a route needs a frontend caller or a named external caller |
| docs, rules, glossary, `globals.css` tokens | `"$PY" scripts/check_doc_paths.py`, `"$PY" scripts/check_css_tokens.py`, `"$PY" scripts/gen_code_map.py --check`, `"$PY" scripts/sync_claude_rules.py --check` (repo root) | <5 s | must exit 0 |
| compas_acoustics | the `devflow:ca-workflow` check suite | — | every CA commit |

CI (`.github/workflows/pr-checks.yml`) reruns every gate above on each PR into `master`: tsc, vitest and knip
(frontend job); ruff, vulture and the API-surface check (backend lint job, which also runs on `frontend/src`
changes because the surface check reads both sides); the backend pytest suite (CPU torch; GPU /
soundisblue-pffdtd tests skip); and the agent-doc checks (code map, rule pointers, doc paths, CSS tokens). Each
job runs only when its area changed; any change to `pr-checks.yml` runs all. The frontend, backend lint and
pytest jobs are required checks (branch protection; a skipped job counts as passed), so a red PR cannot be
merged; the agent-docs job is not required yet. Admins can still push a hotfix directly. Locally an agent runs only the fast gates on what
it changed (type gate, lint, the touched test files); the full suites run in CI, and a red check comes back through
Auto-fix. (user's rule, 2026-12-16)

Pitfalls seen in past runs (each cost a failed command):
- Bare `python` is a system Python 3.9 on the dev PC and has no ruff; `ruff`, `redis-cli` and `pnpm` may not be on
  an agent's PATH. Use `$PY -m ruff`, `C:\Program Files\Memurai\memurai-cli.exe ping`, `node_modules/.bin/*`.
- ESLint is not installed: do not run `pnpm lint`, `eslint` or `next lint`.
- `backend/tests` is a package (`__init__.py`) because a wheel in soundisblue installs a top-level `tests` that
  shadowed it; `tests/conftest.py` forces UTF-8 for child processes like the production workers do. Keep both.
- CS tests run whatever branch the CA clone has checked out (editable install): ImportErrors such as
  `cannot import name … from compas_acoustics` mean the clone is not on `engine-integration`.
- A pytest-xdist hang (execnet) or a `temp/pffdtd_sims/hybrid_mono` FileNotFoundError while another session
  runs tests: rerun that file alone, serially, before suspecting the code.
- `mamba run -n <env> python -c "<multi-line>"` breaks under Windows quoting: write a scratch script and run
  it with the env's `python.exe`.
- `scripts/gen_code_map.py` lists files from `git ls-files`: a new, untracked file is invisible to `--check`, which
  then passes locally and fails in CI. `git add` new files before running it (verified 2026-12-05, PR #42).
- On the production host the `soundisblue` env has no `fakeredis` or `vulture`, and the `soundisblue` user cannot
  load `rhino3dm` (the services, as LocalSystem, can): tests needing them and the vulture gate run in CI or on the
  dev PC only (verified 2026-12-17).
- `corepack pnpm` fails on the dev PC: run `pnpm` itself, or `node_modules/.bin/*` (verified 2026-12-15).
- Keep read-only commands simple so they match the permission allow rules: one command per call, no loops or
  shell variables, and `cd` on its own rather than chained to `git`/`gh`. (user's rule, 2026-12-08)

**Test data:** there is no fixed test scene. Make one in the running dev app: upload any .3dm, .obj, .stl, .glb or
.ply on Home; it becomes a project opened as `http://localhost:3000/?project=<project_id>`, saved under
`backend/data/projects/<space id>/<project_id>/`. Backend tests build tiny model files on the fly
(`backend/tests/fixtures/models/builders.py`); `test_model_import_samples.py` reads real Rhino files from the
folders in the `MODEL_SAMPLES_DIRS` variable and skips without it. Scenes of the old system under
`backend/data/soundscapes/` are an archive that no code reads.

## Run the app

- **Dev PC:** the `run-app` skill (Claude) or `deploy/README.md` (people, Cursor). Order: Redis (Memurai) →
  backend `uvicorn main:app --reload --log-config log_config.json` from `backend/` in `soundisblue` → frontend
  `pnpm dev` in `frontend/` → workers only when jobs are needed: `python -m workers.worker_main --role
  gpu|cpu|pffdtd --slots N --worker-id <id>` in `soundisblue`; `--role sa3` only in the isolated `soundisblue-sa3` env
  (torch 2.7.1 / transformers 5; setup `deploy/README.md` §0.1). PFFDTD calls the `soundisblue-pffdtd` env (§0.2).
  A model upload is converted by a `cpu` worker: without one the import job stays queued.
- **Production host:** never by hand: `soundisblue restart <svc>`, logs in `C:\soundisblue\logs\` (`deploy/PRODUCTION.md`).
- **Ruff:** `backend/ruff.toml` selects hard errors only (`F,E9`) and skips vendored code, so `ruff check` run in
  `backend/` is the gate. Style rules were never applied to this code: do not add `--select` groups or follow import
  sorting suggestions. Never `--fix` whole folders. Installed from `requirements-dev.txt`.

## How agents work here (Claude Code: devflow plugin from the private `bouiz/claude-toolkit`)

**Strictness tiers** — the rules every change follows depend on where it lands:

| Tier | Paths | Before "done" |
| --- | --- | --- |
| Strict | compas_acoustics; `backend/services/*acoustic*`, `*pffdtd*`, `hybrid*`, `simulation*`; `job_store.py`, `io_jobs.py`, `workers/`; the model store (`model_store.py`, `model_import/`, `model_import_worker.py`, `routers/projects.py`, `frontend/src/lib/model/`); persistence (`routers/project_scene.py`, `metadata_store.py`, `soundscape-serializer.ts`, persisted stores); `middleware/`; `deploy/`; share view (`/share`, `api/public`) | plan first; failing test before the fix; full suite in CI; `/code-review` before publish; Problem/Solution/Validation commit body |
| Standard | other `backend/`; `frontend/src/lib`, `store/`, `services/`, `hooks/`, `utils/` | tests for new logic; gates |
| Flexible | `frontend/src/components/**`, styling, copy, layout | type gate + token/`any`/fetch hooks; no tests unless there is logic; iterate fast; no app/browser unless asked |

**Request type → skill** (they also load on their own): bug → `devflow:bugfix`; new feature → `devflow:feature`;
restructure/cleanup → `devflow:refactor`; question → `devflow:investigate`; "commit/push/publish/hotfix" →
`devflow:publish`; report/export → `devflow:report`; clear measurable objective → `devflow:goal` (proposes the
`/goal` line); compas_acoustics → `devflow:ca-workflow`; finishing anything → `devflow:verify`.

**Big tasks use cheaper subagents.** A task touching more than 3 files or 2 areas: the main session plans and
integrates; `devflow:explorer` reads, `devflow:implementer` executes one step each from a self-contained brief,
`devflow:test-runner` runs checks and returns failures only, `devflow:docs-writer` writes documents. Follow
`devflow:delegate`. This instruction is the user's standing request to use subagents for such tasks.

**Models** are named by alias only (`fable`, `opus`, `sonnet`, `haiku`: always the newest of each family). The
routing table lives in `devflow:delegate` and each agent's default in its frontmatter; do not restate them here.
In short: Fable plans Strict-tier work and runs the pre-publish review, Opus is the project's default main
session (`.claude/settings.json` `model`), and a subagent's report is checked against its diff before "done".

**Git** — branch + PR + squash: "commit" commits on a branch (`feat/ fix/ ui/ chore/ docs/ perf/`, never on
`master` except a hotfix); "push" pushes the branch and opens/updates a draft PR,
assigned to `bouiz` (`gh pr create --assignee bouiz`; GitHub refuses `--reviewer` for the PR's own author); "publish" is the squash-merge of the PR
into `master` (the user's **Mark as ready**, below), which **deploys to production**; "hotfix" is the only direct commit to `master`. Titles
`Area: statement`. Pull with rebase. The devflow hook asks before any push/commit/merge on `master` and denies
force-pushes and `--no-verify`. After pushing a fix, the agent turns on Auto-fix for its PR, fixes red checks
itself and never polls CI; `.github/workflows/ready-to-merge.yml` comments once every check is green, which is
the user's cue to merge. (user's rule, 2026-12-04) Every feature or fix the user asks
for goes on a new branch of its own, in its own worktree when other sessions share the checkout (they switch its
branch: seen 2026-12-16). On it the agent works without asking: commits, pushes, opens a draft PR, turns on
Auto-fix, fixes red checks, merges into its own branches. For Strict-tier work it runs `/code-review` right after the
first push, while CI runs. The user merges into `master` by pressing **Mark as ready** on the draft PR:
`.github/workflows/merge-on-ready.yml` then squash-merges it once every required check is green. Agents keep
their PRs as drafts, never mark them ready and never merge into `master` themselves; at the end they tell the
user the PR is ready to be marked. (user's rules, 2026-12-05, 2026-12-16 and 2026-12-18) That wait is for `master` only: an agent may merge into any other
branch (`git merge`, or `gh pr merge` on a PR whose base is not `master`/`main`) without asking; check the base
with `gh pr view <n> --json baseRefName` first. (user's rule, 2026-12-14)

Stacked PRs (one PR based on another's branch) are published bottom-up: point the next PR at `master` first
(`gh pr edit <n> --base master`), push to its branch so CI runs, and merge the one below without
`--delete-branch`, because deleting a base branch closes every PR stacked on it (seen on PR 49, 2026-12-06).
Keep a stacked PR a draft until it targets `master`: `merge-on-ready.yml` merges only on "Mark as ready" of a PR
into `master`, so one marked ready on another base never merges; turn it back into a draft
(`gh pr ready <n> --undo`) and mark it ready again (seen on PR 138, 2026-12-18).
Delete a merged branch only when its commits stay reachable: GitHub keeps them on the merged PR
(`refs/pull/<n>/head`), so check the PR lists them; never delete a branch whose commits exist nowhere else.
(user's rule, 2026-12-06)

**Plans and decisions:** multi-session work keeps a plan in `docs/plans/<date>-<slug>.md` (`status: active`,
listed at session start); decisions with alternatives get an ADR in `docs/decisions/`; reports go to
`docs/reports/` with a fresh Validation appendix. Code map: `docs/agents/MAP.md` (regenerate with
`python scripts/gen_code_map.py`). Human onboarding: `docs/onboarding.md`.

**Finding code:** product terms map to a file and symbol in `docs/agents/GLOSSARY.md` (loaded every session):
look there before grepping. When the user names a product term that is not in the glossary and it took a search
to resolve, end the turn by asking whether to add it (term, other names, file, symbol); add the row only on a yes.

**Dead code is deleted, not parked.** Used means reachable from an entry point (a route page, `main.py`,
`workers/worker_main.py`, a script, a test) or listed in an allowlist with a reason (`frontend/knip.json`,
`backend/vulture_allowlist.py`, `EXTERNAL_CALLERS` in `scripts/check_api_surface.py`). Removed features are
recoverable from git (tags `pre-cleanup-2026-12`, `pre-local-models-2026-12`). `backend/tests/benchmarks/` is research code: do not read
or run it unless the task is about benchmarks.

**Keeping rules current:** an agent may update a rule only for a fact it verified in this session (new local
server or port, a command that works where the documented one fails, a moved path, a recurring pitfall), with the
smallest diff, in the right file (machine paths and ports → `.claude/devflow.json`; commands and pitfalls → § Gates
and tests; domain rules → the matching `.mdc`, then `python scripts/sync_claude_rules.py`). Never without the
user's words: hard rules, tiers, git flow, production, security, deleting a rule, output-style tone. Claude Code
enforces this with `devflow:rules-upkeep` and a hook that asks before every rules edit; Cursor and other agents
propose the edit and wait for the user's OK.

## Where Things Live (conventions the directory tree won't show)

- Single sources of truth: `backend/config/constants.py` (all backend constants), `backend/models/schemas.py`
  (all Pydantic schemas), `frontend/src/utils/constants.ts`, `frontend/src/app/globals.css` (all CSS tokens).
- `frontend/src/app/(app)/page.tsx` (the app, at `/`) is intentionally one large `"use client"` orchestration page;
  there is no landing page, and `/app` redirects to `/`. Page addresses live in `frontend/src/utils/routes.ts`.
- Import stores from the `@/store` barrel and types from `types/index.ts`. All backend calls go through
  `fetchWithErrorHandling()` in `services/api.ts`; jobs are polled via the unified `/api/jobs`.
- Routers only validate, dispatch to a service, and return; `backend/utils/` holds stateless helpers.
- The model store: `backend/services/model_store.py` (blobs, manifests, revisions, versions, storage limit),
  `model_import/` (one reader per file format), `routers/projects.py` (projects, chunked uploads, model, versions,
  events). Format and id rules: `docs/reference/model-format.md`. The browser reads it through
  `frontend/src/lib/model/` (custom viewer loader, in-place update). The `speckle*` file and symbol names in the
  frontend are the viewer, not a server.
- `compas_acoustics_engine.py` is the default geometric-acoustics engine; `hybrid_job.py` runs PFFDTD below
  the crossover and compas_acoustics above. `backend/pffdtd_backend/` is vendored and runs only in `soundisblue-pffdtd`.
- Browser crash / emergency log: `backend/data/logs/client_diagnostics.jsonl` (rotated to `.1`), written by
  `POST /api/public/client-diagnostics` from every view incl. the share view (crashes detected on the next load
  via a localStorage heartbeat; emergency-guard triggers; WebGL context loss; scene render errors). Read it with
  `python scripts/list_client_diagnostics.py [--kind crash]`.
- Transient output goes under `backend/temp/` (gitignored); durable data under `backend/data/`
  (`app.db`, `projects/<space id>/<project_id>/`, `directivities/<user_hash>/`; `soundscapes/` and `study/` are
  archives of earlier versions that no code reads).

## compas_acoustics (CA) — Strict tier, full workflow in the `devflow:ca-workflow` skill

The essentials (Cursor and other agents without the skill: follow these):
- Fork `bouiz/compas_acoustics` is `origin`; `upstream` = gramaziokohler: never push there or open/update an
  upstream PR without the user's go-ahead. One clone per machine (paths in the Machines table), normally on
  `engine-integration`. No `git worktree add`, no second clone.
- `engine-integration` is GENERATED by `scripts/rebuild_ca_integration.py` (upstream `main` + every open PR
  branch + fork-only commits); never develop on it. PR branches (`feat/ fix/ chore/`) start from `upstream/main`.
- Run the rebuild script and every CA check with the `compas-acoustics-bouiz` interpreter (bare `python` is 3.9).
  Checks before each CA commit, from the clone: `invoke lint`, `check`, `format` (then a clean `git status`),
  `test`, `testdocs`, `testcodeblocks` (0 collected is expected), `docs`; plus
  `dotnet test src/compas_acoustics_ghcsharp/CompasAcoustics.sln` when the Grasshopper plugin changed.
- "Push"/"publish" of CA work always ends with the pin: CS `requirements.txt` → full SHA of
  `origin/engine-integration`, CS tests that import `compas_acoustics`, CS commit. Pushing CS `master` is a
  separate go-ahead (it deploys).
- `examples/results/` in the clone (regression recordings, prepared geometry) is gitignored and must never be
  deleted; copy it before discarding a branch.
- A branch is proposed to upstream only when it brings a measured gain (run time, accuracy) or a missing
  capability: state the number. An optional parameter with an unchanged default is required, but is not a
  reason by itself. (user's rule, 2026-12-08, after PR 63 was closed)

## Global Hard Rules

1. **Metadata in SQLite, geometry and media on disk.** Durable metadata (users and their `space_id`, projects,
   project revisions, share links, preferences, libraries, bug reports) lives in `backend/data/app.db` via
   `services/metadata_store.py`; the schema is additive only (old tables stay for a rollback). Model geometry
   (content-addressed mesh blobs and one manifest per revision), audio and media stay on the filesystem under
   `backend/data/projects/` (saved) and `backend/temp/` (transient). Redis is a job store / ephemeral state, not a
   database.
2. **Never block the request thread.** Heavy jobs (ML, acoustics, model import) go through the Redis job store
   (`services/job_store.py.enqueue()`) and run in resident worker processes
   (`workers/worker_main.py --role gpu|cpu|sa3|pffdtd`); LLM/TTS/model-analysis run as in-process
   asyncio tasks (`services/io_jobs.py`). Always return `{job_id, position, total}` immediately.
3. **Scope all file writes to the user's space.** `request.state.session_id` is set by
   `middleware/session.py` to the user's **space id** (`users.space_id`, random; identity comes from
   `AUTH_MODE`: a Clerk login exchanged for our session cookie, the Cloudflare Access JWT email, or an anonymous
   session cookie in dev; see `.cursor/rules/identity.mdc`). Use it for every path, and build a path from
   anything a request sent only through `utils/safe_path.file_in`. A project, upload or export of another space
   answers 404.
4. **TypeScript strict** — `pnpm build` must pass with 0 errors. No `any`.
5. **One source of truth per layer** — constants in `config/constants.py` (backend) or
   `utils/constants.ts` (frontend); never duplicate magic numbers.
6. **Refresh survival is three separate problems — never treat them as one.**
   Domain state (configs/events/receivers/simulations) → backend
   `data/projects/<space id>/<project_id>/soundscape.json`, loaded via the `?project=` URL param,
   autosaved every 3s. UI/session state (panels, wizard step) → `localStorage` via
   Zustand `persist` (`skipHydration: true` + manual `rehydrate()`). The camera is never
   persisted: every model load/refresh frames the model like "Reset camera view". In-flight jobs (ML/LLM/sim) →
   `localStorage` key `soundisblue-inflight-jobs`, resumed by `useJobRecovery`. Mechanics, pitfalls,
   and code patterns: `.cursor/rules/persistence.mdc`.
7. **Debug systematically, not speculatively.** When behavior is unexpected, add `[dbg:*]`-prefixed
   logs at write/read/set sites *before* writing any fix — don't guess-and-check with speculative
   changes (delays, gating, reordering). Full discipline: `global.mdc` § Debugging Discipline.
8. **Model geometry is ours; every change is a revision.** The model store, not a server, holds geometry: object
   ids are stable (Rhino GUIDs, or derived ids), and the id rules and the namespace in
   `docs/reference/model-format.md` never change without a plan, because sounds, materials and receivers are linked
   by object id. Every geometry change is a revision committed by `ModelStore.commit`; never write blobs or
   manifests any other way. `@speckle/viewer` is a pinned rendering library: the browser feeds it through
   `frontend/src/lib/model/` and never talks to a Speckle server. Details: `.cursor/rules/model-geometry.mdc`.
9. **Every UI change must work on both Windows and macOS.** Never rely on platform-specific event
   order or modifiers: Cmd must work wherever Ctrl does (`hasModKey()`), shortcut labels go through
   `formatShortcutKeys()`, and right-click/`contextmenu` logic must not assume the Windows
   order (macOS fires `contextmenu` on press, before the drag). Also cover trackpad gestures
   (two-finger tap, Ctrl+click, pinch = Ctrl+wheel). Checklist: `ui-conventions.mdc` §
   Cross-Platform Input.

10. **The public share view is read-only and anonymous.** `/share/<id>` (Cloudflare Access
    bypassed) may only call `/api/public/*`; it gets its geometry from our backend, so there is no token. Gate
    every new editing control with `useCanEdit()`. Never put the space id, a `/project-files/…` or `/static`
    address, or a private path in a share payload. Static files it loads go in `frontend/public/assets/` (the only
    bypassed public folder). See `.cursor/rules/share-view.mdc`.

## Scoped Rules

Detailed rules for each domain live in `.cursor/rules/*.mdc` and load when you touch matching files (Cursor by
glob, Claude Code through the `paths:` pointers in `.claude/rules/*.md`). Each file's frontmatter
(`description`, `globs`) is the index: list the folder instead of keeping a table here. `global.mdc` is
always loaded. System overview: `ARCHITECTURE.md`.
