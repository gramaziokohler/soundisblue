# AGENTS.md — Sound is blue

## Project

Acoustic soundscape design tool for architectural spaces. A 3D Speckle model viewer connects AI audio
generation (TangoFlux / AudioLDM2), spatial room acoustics simulation (pyroomacoustics, PFFDTD),
sound library search (Freesound / BBC), LLM-driven workflow orchestration (Gemini), and
ambisonic / binaural spatial audio rendering.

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
| backend logic | `"$PY" -m pytest tests/<file>.py -q` (`backend/`; config `backend/pytest.ini`) | full: 478 passed, ~7 min | Standard/Strict tier; full suite before publish of Strict work |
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
merged; the agent-docs job is not required yet. Admins can still push a hotfix directly. The local gates above still come first: CI is the
backstop, not the test loop.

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
- Keep read-only commands simple so they match the permission allow rules: one command per call, no loops or
  shell variables, and `cd` on its own rather than chained to `git`/`gh`. (user's rule, 2026-12-08)

**Test data:** a real scene for checks that need one (not by default): Speckle model `d6aae1de14`
(project `b1dcc731a1`), opened as `http://localhost:3000/?model_id=d6aae1de14`, with its saved soundscape,
simulations, grid heatmaps and IRs under `backend/data/soundscapes/<dev workspace>/d6aae1de14/`.

## Run the app

- **Dev PC:** the `run-app` skill (Claude) or `deploy/README.md` (people, Cursor). Order: Redis (Memurai) →
  backend `uvicorn main:app --reload --log-config log_config.json` from `backend/` in `soundisblue` → frontend
  `pnpm dev` in `frontend/` → workers only when jobs are needed: `python -m workers.worker_main --role
  gpu|cpu|pffdtd --slots N --worker-id <id>` in `soundisblue`; `--role sa3` only in the isolated `soundisblue-sa3` env
  (torch 2.7.1 / transformers 5; setup `deploy/README.md` §0.1). PFFDTD calls the `soundisblue-pffdtd` env (§0.2).
- **Production host:** never by hand: `soundisblue restart <svc>`, logs in `C:\soundisblue\logs\` (`deploy/PRODUCTION.md`).
- **Ruff:** `backend/ruff.toml` selects hard errors only (`F,E9`) and skips vendored code, so `ruff check` run in
  `backend/` is the gate. Style rules were never applied to this code: do not add `--select` groups or follow import
  sorting suggestions. Never `--fix` whole folders. Installed from `requirements-dev.txt`.

## How agents work here (Claude Code: devflow plugin from the private `bouiz/claude-toolkit`)

**Strictness tiers** — the rules every change follows depend on where it lands:

| Tier | Paths | Before "done" |
| --- | --- | --- |
| Strict | compas_acoustics; `backend/services/*acoustic*`, `*pffdtd*`, `hybrid*`, `simulation*`; `job_store.py`, `io_jobs.py`, `workers/`; persistence (`soundscape.py`, `metadata_store.py`, `soundscape-serializer.ts`, persisted stores); `middleware/`; `deploy/`; share view (`/share`, `api/public`) | plan first; failing test before the fix; full area suite; `/code-review` before publish; Problem/Solution/Validation commit body |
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
assigned to `bouiz` (`gh pr create --assignee bouiz`; GitHub refuses `--reviewer` for the PR's own author); "publish" squash-merges the PR
into `master`, which **deploys to production**; "hotfix" is the only direct commit to `master`. Titles
`Area: statement`. Pull with rebase. The devflow hook asks before any push/commit/merge on `master` and denies
force-pushes and `--no-verify`. After pushing a fix, the agent turns on Auto-fix for its PR, fixes red checks
itself and never polls CI; `.github/workflows/ready-to-merge.yml` marks the PR ready and comments once every
check is green, which is the user's cue to merge. (user's rule, 2026-12-04) A fix the user asked for is
committed, pushed and opened as a draft PR without asking once its gates pass; only "publish" (merge) waits for
the user's word. (user's rule, 2026-12-05) That wait is for `master` only: an agent may merge into any other
branch (`git merge`, or `gh pr merge` on a PR whose base is not `master`/`main`) without asking; check the base
with `gh pr view <n> --json baseRefName` first. (user's rule, 2026-12-14)

Stacked PRs (one PR based on another's branch) are published bottom-up: point the next PR at `master` first
(`gh pr edit <n> --base master`), push to its branch so CI runs, and merge the one below without
`--delete-branch`, because deleting a base branch closes every PR stacked on it (seen on PR 49, 2026-12-06).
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
recoverable from git (tag `pre-cleanup-2026-12`). `backend/tests/benchmarks/` is research code: do not read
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
- `frontend/src/app/page.tsx` is intentionally one large `"use client"` orchestration page.
- Import stores from the `@/store` barrel and types from `types/index.ts`. All backend calls go through
  `fetchWithErrorHandling()` in `services/api.ts`; jobs are polled via the unified `/api/jobs`.
- Routers only validate, dispatch to a service, and return; `backend/utils/` holds stateless helpers.
- `compas_acoustics_engine.py` is the default geometric-acoustics engine; `hybrid_job.py` runs PFFDTD below
  the crossover and compas_acoustics above. `backend/pffdtd_backend/` is vendored and runs only in `soundisblue-pffdtd`.
- Browser crash / emergency log: `backend/data/logs/client_diagnostics.jsonl` (rotated to `.1`), written by
  `POST /api/public/client-diagnostics` from every view incl. the share view (crashes detected on the next load
  via a localStorage heartbeat; emergency-guard triggers; WebGL context loss; scene render errors). Read it with
  `python scripts/list_client_diagnostics.py [--kind crash]`.
- Transient output goes under `backend/temp/` (gitignored); durable data under `backend/data/`
  (`app.db`, `soundscapes/`, `directivities/<user_hash>/`).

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

1. **Metadata in SQLite, media on disk.** Durable metadata (users, sessions, workspaces,
   membership, invites, blob refs) lives in `backend/data/app.db` via
   `services/metadata_store.py`. Audio/media stays on the filesystem under `backend/temp/`
   (transient) and `backend/data/` (saved). Redis is a job store / ephemeral state, not a database.
2. **Never block the request thread.** Heavy jobs (ML, acoustics) go through the Redis job store
   (`services/job_store.py.enqueue()`) and run in resident worker processes
   (`workers/worker_main.py --role gpu|cpu|sa3|pffdtd`); LLM/TTS/model-analysis run as in-process
   asyncio tasks (`services/io_jobs.py`). Always return `{job_id, position, total}` immediately.
3. **Scope all file writes to a workspace.** `request.state.session_id` is set by
   `middleware/session.py` to the **workspace id** (identity comes from the Cloudflare Access JWT
   email, or an anonymous session cookie in dev). Use it for every path.
4. **TypeScript strict** — `pnpm build` must pass with 0 errors. No `any`.
5. **One source of truth per layer** — constants in `config/constants.py` (backend) or
   `utils/constants.ts` (frontend); never duplicate magic numbers.
6. **Refresh survival is three separate problems — never treat them as one.**
   Domain state (configs/events/receivers/simulations) → backend
   `data/soundscapes/<session>/<model_id>/soundscape.json`, loaded via `?model_id=` URL param,
   autosaved every 3s. UI/session state (panels, wizard step) → `localStorage` via
   Zustand `persist` (`skipHydration: true` + manual `rehydrate()`). The camera is never
   persisted: every model load/refresh frames the model like "Reset camera view". In-flight jobs (ML/LLM/sim) →
   `localStorage` key `soundisblue-inflight-jobs`, resumed by `useJobRecovery`. Mechanics, pitfalls,
   and code patterns: `.cursor/rules/persistence.mdc`.
7. **Debug systematically, not speculatively.** When behavior is unexpected, add `[dbg:*]`-prefixed
   logs at write/read/set sites *before* writing any fix — don't guess-and-check with speculative
   changes (delays, gating, reordering). Full discipline: `global.mdc` § Debugging Discipline.
8. **Speckle uploads land as bundle-only versions — re-materialize them.** Speckle 2026.9 ingestion
   (`startFileIngestion`) stores files as bundles (`referencedObject = bundle.<project>.<model>.<version>`)
   with no legacy object graph; the pinned viewer and the acoustic pipeline cannot read them. The
   backend re-materializes each bundle into a normal legacy version and the client polls for it. Never
   return an ingestion id or a bundle version id as `version_id`, and keep `specklepy[bundle]` +
   `gql>=4` (gql 4 needs `variable_values=`). Full flow and pitfalls: `speckle.mdc` § File Uploads.
9. **Every UI change must work on both Windows and macOS.** Never rely on platform-specific event
   order or modifiers: Cmd must work wherever Ctrl does (`hasModKey()`), shortcut labels go through
   `formatShortcutKeys()`, and right-click/`contextmenu` logic must not assume the Windows
   order (macOS fires `contextmenu` on press, before the drag). Also cover trackpad gestures
   (two-finger tap, Ctrl+click, pinch = Ctrl+wheel). Checklist: `ui-conventions.mdc` §
   Cross-Platform Input.

10. **The public share view is read-only and anonymous.** `/share/<id>` (Cloudflare Access
    bypassed) may only call `/api/public/*` and Speckle. Gate every new editing control with
    `useCanEdit()`. Never expose `SPECKLE_TOKEN` or `/soundscapes/<ws>/…` paths to it. Static
    files it loads go in `frontend/public/assets/` (the only bypassed public folder). See
    `.cursor/rules/share-view.mdc`.

## Scoped Rules

Detailed rules for each domain live in `.cursor/rules/*.mdc` and load when you touch matching files (Cursor by
glob, Claude Code through the `paths:` pointers in `.claude/rules/*.md`). Each file's frontmatter
(`description`, `globs`) is the index: list the folder instead of keeping a table here. `global.mdc` is
always loaded. System overview: `ARCHITECTURE.md`.
