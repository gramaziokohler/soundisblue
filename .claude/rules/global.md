<!-- Generated from .cursor/rules/global.mdc by scripts/sync_claude_rules.py. Edit the .mdc, then rerun the script. -->

# Global Rules — Sound is blue

These complement `AGENTS.md` (machines, gates, tiers, git flow, hard rules) and do not repeat it.
To find where a product term lives (orchestrator, card flow, crossover, share view…), read
`docs/agents/GLOSSARY.md` before grepping.

## Do not run the app to verify edits

Routine UI, layout, styling, routing and component work ends when the code is written. Do not start the
backend or frontend, open a browser, take screenshots or run Playwright as a post-edit checklist.
Start the app (`run-app` skill) and use a browser only when the user asked to run, open or verify the app, or
when you are debugging a live issue that cannot be diagnosed from code, logs or types. If the servers are
already running, reuse them: never restart them to "verify" an edit.

## Backend layers

Order is strict: **routers → services → utils**.
- **Routers** validate input (schemas from `models/schemas.py`), read the session id (the user's space id), dispatch to a
  service, return. No business logic.
- **A path built from anything a request sent** (file name, id, share id, hash) goes through
  `utils/safe_path.file_in(folder, name)`, which returns `None` for a name that is not one plain file name inside
  that folder; answer 404 or 400 on `None`. Never `folder / name` with a client value (four routes had to be fixed).
- **Services** own business logic, ML calls and external APIs. **Utils** are stateless helpers: no service or
  FastAPI imports.
- **Dependency injection:** services are created in `main.py` and handed to routers through
  `init_<name>_router(service)`, stored in a module-level `_service` global. Never instantiate a service inside
  a router or util.
- Every literal (number, path, timeout, model parameter) lives in `config/constants.py`; every request/response
  type in `models/schemas.py`.
- Request handlers write files only under `backend/temp/` (transient; the janitor deletes them after 24 h),
  scoped by space id, e.g. `temp/static/sounds/generated/<session_id>/`, `temp/simulations/<job_id>.json`,
  `temp/uploads/`. Anything a user must find again later belongs under `backend/data/`.

## Frontend

- **Read the design system before any visual work.** Reviewing, proposing or changing how something looks
  (layout, colour, type, spacing, wording, a new control) starts with the design system "Sound is blue"
  (<https://claude.ai/artifact/SsqP6rWAq2PpFcry8aEucf>): its `project/README.md` and `project/directions.md`
  (Decisions). It is an artifact made from a type, so an agent reads those two files by path, not the page. Then
  read `ui-conventions.mdc`. The design system decides what things look like; say so when a request or your own
  proposal contradicts it, instead of building it silently. (user's rule, 2026-12-18: a UI review and PR 144
  were done without reading it, and tinted the one blue)
- Stores from the `@/store` barrel only; never import a store file directly. Adding a store: `zustand-stores.mdc`.
- Backend calls: typed methods on `apiService` in `services/api.ts` (`fetchWithErrorHandling()`,
  `credentials: 'include'`); never raw `fetch` in components or hooks.
- Colours only from CSS custom properties in `app/globals.css` (Tailwind classes like `text-primary` map to them
  through `@theme inline`). No hex, rgba or named colours in components or `constants.ts`. Three.js / Canvas
  colour patterns: `ui-conventions.mdc`.
- Card spacing is token-driven (`--card-space-*`, `--card-gap-*`, `.card-shell`, `.card-stack*`, `.card-field*`,
  `.card-label`, `.card-collapse-body`); the Card owns its inset, so no ad-hoc `space-y-*`/`mb-*`/`px-*` inside.
- TypeScript strict, no `any`; a type assertion only at a verified system boundary, with a comment. Path alias
  `@/*` → `src/*`; no relative import climbing more than one level. Domain types in `src/types/<domain>.ts`,
  re-exported from `src/types/index.ts`.

## File encoding (UTF-8 without BOM)

Commit `63496ba` once rewrote `utils/constants.ts` as UTF-8 read as cp1252, turning every `…`, `—`, `→`, `é` and
emoji into 2–4 garbage characters starting with `â`/`Ã`/`ð`.
- Never rewrite source through Windows PowerShell 5.1 text cmdlets without `-Encoding utf8` (and `-Raw`); prefer
  the Edit/Write tools. Python: always `open(path, encoding="utf-8")`.
- Some files are committed with CRLF: a script edit must keep the original line endings (write bytes /
  `newline=""`), or the diff balloons to the whole file.
- After a scripted bulk edit, grep for mojibake: `[âÃÂð][\x{80}-\x{BF}\x{152}-\x{2122}]` (ripgrep) must match
  nothing. Repair with `python scripts/fix_mojibake.py <file>...`, then check `git diff --stat`.

## Debugging discipline (any unexpected behaviour)

1. **Instrument before you fix:** `[dbg:*]` logs at the write site, the read site and every setter, before any fix.
   A delay, reorder or extra gate not grounded in a log trace is a guess.
2. **Verify the source of truth:** grep the consumer to confirm what it actually reads (store field, local
   `useState`, a different field) before wiring persistence or a sync to it. With ~45 stores plus local state,
   the "obvious" owner is often wrong.
3. **Fix the root cause:** if a value changes unexpectedly, grep every setter/caller, not just the first found.
4. **Timing bugs: structure first** — Suspense boundaries, effect order, mount order — before any delay.
5. **Gate mount-time writes to shared state** (auto-save, auto-advance, sync effects) behind a ref that flips
   only after init/restore completes, so they cannot clobber a restored value.
