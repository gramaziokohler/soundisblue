# Onboarding — Sound is blue

Two pages for a person joining the project. Agents read `AGENTS.md` instead; this page points into it.

## What the app does

A web app for designing the soundscape of an architectural space. You upload a 3D model file into a project, place
sound sources and listeners, generate or pick sounds (AI text-to-audio, speech, the sound catalog), simulate the room
acoustics (geometric engine *compas_acoustics*, wave solver *PFFDTD*, or a hybrid of both), and listen to the
result binaurally or in ambisonics. An LLM (Gemini) can orchestrate the whole scene from a text prompt.

## How it is built

| Part | Tech | Where |
| --- | --- | --- |
| Frontend | Next.js + React, Zustand stores, Three.js through the `@speckle/viewer` library (rendering only), Web Audio | `frontend/src` |
| API | FastAPI; routers validate and dispatch, services hold logic | `backend/routers`, `backend/services` |
| Heavy jobs | Redis job store + resident workers (`gpu`, `cpu`, `sa3`, `pffdtd`) | `backend/services/job_store.py`, `backend/workers` |
| Data | SQLite metadata (`backend/data/app.db`), projects, model geometry and media on disk (`backend/data/projects/`, transient `backend/temp/`) | `backend/services/model_store.py` |
| Acoustics library | `compas_acoustics` (separate repo, fork `bouiz/compas_acoustics`) | pinned in `requirements.txt` |
| Production | one Windows server, nssm services, Cloudflare tunnel, auto-deploy from `master`; login by Cloudflare Access today, by Clerk accounts (free and full plans) once `AUTH_MODE=clerk` is set | `deploy/PRODUCTION.md` |

System overview: [`ARCHITECTURE.md`](../ARCHITECTURE.md). Product term → file: [`docs/agents/GLOSSARY.md`](agents/GLOSSARY.md). A one-line-per-file map: [`docs/agents/MAP.md`](agents/MAP.md).

## Get it running (dev PC)

1. Follow [`deploy/README.md`](../deploy/README.md) once: conda/mamba envs (`soundisblue`, `soundisblue-sa3`,
   `soundisblue-pffdtd`), Memurai (Redis), `pnpm install` in `frontend/`, `.env` keys.
2. Start Redis, the backend, the frontend, and the workers you need — commands in
   [`AGENTS.md` § Run Commands](../AGENTS.md). Open `http://localhost:3000/app` (`/` is the public landing page). There
   is no login on the dev PC: with `AUTH_MODE` unset every account is a member.
3. A scene to try things on: start a `cpu` worker, then upload any .3dm, .obj, .stl, .glb or .ply on Home. It
   becomes a project at `http://localhost:3000/app?project=<project_id>`.

## Day-to-day rules

- **Branches and PRs.** Work on `feat/…`, `fix/…`, `ui/…` branches; open a PR; squash-merge into `master`.
  Merging into `master` deploys to soundisblue.com, so `master` must always be releasable.
- **Commit titles** read `Area: statement` (e.g. `Grid listeners: per-source progress rows`); larger commits
  add Problem / Solution / Validation.
- **Gates before every commit:** TypeScript check (0 errors), ruff `F,E9` on changed Python files, the tests of
  the area you touched. Commands: [`AGENTS.md` § Gates and tests](../AGENTS.md).
- **One source of truth** for constants (`backend/config/constants.py`, `frontend/src/utils/constants.ts`),
  schemas (`backend/models/schemas.py`) and colours/spacing (CSS tokens in `frontend/src/app/globals.css`).
- **Strictness depends on the area**: acoustics engine, job system, persistence and deployment are strict
  (tests first, review); UI components are flexible. Table in `AGENTS.md`.

## Working with AI agents

The repo is set up for Claude Code (and Cursor):
- `AGENTS.md` / `CLAUDE.md`: what every agent loads. `.cursor/rules/*.mdc`: domain rules loaded by path.
- The private plugin `devflow` (repo `bouiz/claude-toolkit`) adds workflow skills (bug fix, feature, publish,
  report…), cheap subagents for big tasks, and hooks that block risky git commands and run the gates.
  Trust the folder in Claude Code once and accept the plugin install.
- Say "commit", "push" or "publish" and the agent follows the branch/PR flow above; "publish" deploys.

## Who to ask

Taha Bouizargan (maintainer). Production access and secrets are not in the repo: ask.
