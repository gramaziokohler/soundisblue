---
status: active
created: 2026-12-16
branch: feat/accounts
tier: strict
---

# Public accounts, free plan and public pages

## Context

Sound is blue sits behind Cloudflare Access: every visitor needs an invitation, there is no login screen or account
page, and nothing limits what a user spends. You want anyone to sign up and try it: 3 free scene generations, no model
import, projects linked to the account, with share links and docs public.

**Your decisions**
- Login: **Clerk**. The Cloudflare tunnel stays.
- Free users: 3 scene generations, **no import and therefore no simulations**. They work in the app's virtual room,
  which scenes already support without a model. My earlier idea of sample projects is dropped.
- The Next.js security upgrade ships first, in its own PR, and I merge it when its checks are green.

**Outcome:** one branch, `feat/accounts`, ready to merge. Merging it does not open the site: login stays on Cloudflare
Access until you set `AUTH_MODE=clerk` on the production host.

## Step 0: urgent security patch (branch `fix/next-security-upgrade`, own PR)

Production runs Next.js 15.5.4 with React 19.1.0, affected by the React Server Components remote-code-execution flaw
(CVE-2025-55182). `/share` is public, so Access does not shield it.
- `frontend/package.json` + `pnpm-lock.yaml`: `next` 15.5.31, `@next/env` to the same version, `react` and `react-dom`
  19.1.10 (Clerk also needs at least 19.1.4).
- Run tsc, vitest, knip and `pnpm build` (dependency change). PR, Auto-fix, squash-merge into `master` when green.
- Then check what can be seen from outside (`/share/…` answers 200) and tell you to confirm the deploy with
  `soundisblue status` and `frontend-build.log`. Because the hole was open, also advise you to review the host for
  signs of intrusion and rotate the API keys in `.env.local`.

## Design

**Login.** The browser signs in with Clerk, then exchanges the Clerk token once for our own cookie:
`POST /api/auth/session`. Reason: Clerk tokens live 60 seconds, and audio elements, the event stream and the 3D loaders
cannot attach a header or retry. Our cookie is HttpOnly, Secure, SameSite=Lax, random, stored hashed, valid 12 hours,
tied to the Clerk session and revocable.

**`AUTH_MODE`** (`config/constants.py`): `cloudflare`, `clerk` or `dev`. Unset keeps today's behaviour. In `clerk` mode a
request without a valid session gets 401, never an anonymous user, and the API refuses to start if a Clerk setting is
missing.

**New tables** in `services/metadata_store.py` (additive)

| Table / column | Purpose |
| --- | --- |
| `users.plan`, `status`, `extra_generations`, `terms_accepted_at` | `free` or `member`; `active`, `blocked`, `deleting` |
| `user_identities` (provider, subject → user_hash) | the Clerk user id names the account, not the email |
| `auth_sessions` | our login sessions, hashed |
| `generations` | one row per scene generation: owner, scenario id, status, steps and clips used |
| `daily_usage` | per-user and whole-app daily counters |
| `share_reports` | reports of shared content |

- **Existing users** become `member` and keep everything. Anyone who arrives through Cloudflare Access before the switch
  is a `member` too. On first Clerk login, a *verified* email that matches an unlinked account links to it, so projects
  stay. New accounts get a random `user_hash`, so a reused email can never open someone else's projects.
  `get_or_create_user` therefore looks a user up by the email column instead of by the email's hash (needed for rollback).

**What each plan may do** is one table, `config/access_policy.py`, read by one FastAPI dependency. A test walks every
route and fails if one that writes or spends has no entry, so a future route cannot be left open by accident.

| | Free | Member |
| --- | --- | --- |
| Scene generation | 3 in total, plus any you grant | as today |
| Edit, mix, play, save, share, export | yes | yes |
| Model or `.sibproj` import, model analysis | no | yes |
| Simulations, impulse responses, directivities | no | yes |
| Scene-edit chat, custom voices, single prompts outside a scene, BBC library | no | yes |
| AI models | fixed defaults; no TangoFlux | choice as today |

BBC stays member-only until you confirm its licence allows public use.

**Counting a generation**
- `POST /api/scenarist` reserves one credit in a transaction, so parallel requests cannot overspend.
- If the scenario fails or the server restarts, the credit comes back. Once a scenario exists, the credit is spent.
- Foley, speech, orchestrate, sounds and TTS must name that generation, belong to the caller and stay under caps:
  3 runs per step, 60 clips, 60 speech lines, the current maximum durations. A failed step can be retried without a new
  credit. This also covers refresh recovery, because the generation id is saved with the scene.
- Whole app: at most 100 free generations per day, plus at most 10 starts per free user per day. All numbers are constants
  with an environment override.

## Steps on `feat/accounts` (own worktree, one commit or more per step, failing test first for security code)

**1. Close the existing gaps**
- Delete both screenshot implementations (`routers/sounds.py`, `frontend/src/app/api/screenshot/`); keep the image in the
  browser in `AnalyzeModelContent.tsx`. Withdraw the separate task card I proposed for this.
- Analysis, scenario, foley and speech files move to a folder per space; every reader in `routers/generation.py`,
  `services/llm_service.py` and `services/project_scene_files.py` resolves them with `utils/safe_path.file_in`.
- `/static` and `/project-files` require a session, and a space id in the path must be the caller's. Share links are
  unaffected: they use `/api/public`. Simulation results and library downloads get the same owner check.
- One size-limited upload reader for the audio, SED and impulse-response routes.
- `may_change_api_keys` fails closed: only `dev` mode allows everyone.
- Remove `NEXT_PUBLIC_ELEVENLABS_API_KEY`; a key typed in Settings still works.

**2. Accounts in the backend**
- `services/clerk_service.py`: verify the token with the existing PyJWT (signature, issuer, expiry, allowed origin), read
  the verified email from Clerk's API, delete a Clerk user.
- `services/auth_session_service.py`, `routers/auth.py` (exchange, logout, `/api/me` with plan and remaining credits),
  `routers/clerk_webhooks.py` (signed events: user changed or deleted, session revoked).
- `middleware/session.py`: the `clerk` branch, an Origin check on every state-changing request, blocked accounts.
- `ClientRateLimiter` (`services/rate_limiter.py`) per user and, before login, per `cf-connecting-ip`.

**3. Plans and credits in the backend**
- `config/access_policy.py`, `services/plan_service.py`, `services/generation_credits.py`; import is blocked inside
  `UploadSessions.start/complete/reimport`, not only at the route.
- Free GPU jobs go to a second queue that workers read after the members' queue (`WorkerJobStore.lease` already takes
  queues in priority order).
- Refusals carry a code (`no_credits`, `members_only`, `daily_limit`, `signed_out`) that the interface turns into text.

**4. Account deletion, reports and admin**
- `DELETE /api/me`: needs a login from the last 10 minutes; cancels jobs, then removes database rows, folders, share links,
  Gemini voices, Redis keys and the Clerk user. It can be resumed if interrupted.
- `POST /api/public/share/{id}/report`, rate limited.
- `/api/admin/*`: find users, change plan, grant credits, block, see daily usage, handle reports and revoke a share. Needs
  an `ADMIN_EMAILS` account and, in production, also a valid Cloudflare Access login.

**5. Frontend: login and structure**
- `@clerk/nextjs` client components only; no Next middleware, because the backend is the gate. `/share` never loads Clerk.
- The app moves from `/` to `/app`; old `/?project=…` links redirect. Paths live in one `utils/routes.ts`, used by
  `lib/project/open-project.ts`, `useProjectSession.ts`, `SceneBottomBar.tsx` and `DocShell.tsx`.
- Pages: `/` (landing: what it does, a demo share if you set one, sign up), `/login`, `/signup`, `/account`, `/admin`,
  `/terms`, `/privacy`.
- `fetchWithErrorHandling` renews an expired session once and retries. The roughly 25 raw backend fetches move to one
  shared helper that sends the cookie.
- When a different account signs in on the same browser, saved interface state and in-flight jobs are cleared.

**6. Frontend: free plan and account page**
- `usePlan()` beside `useCanEdit()`. Import, simulation and other member features show a lock with one line of
  explanation. The scene composer shows "2 of 3 generations left".
- At zero: existing work stays usable, with a "Request access" button that reaches you through the bug-report store.
- `/account`: profile, email and devices (Clerk's component), generations, storage, project export, delete account.
- Share view: "Make your own" and "Report". Docs: a header with login or open-app.
- "Powered by Stability AI" and the licence notice where sounds are generated and on the docs page.

**7. Documents and rules**
- ADR `docs/decisions/2026-12-public-accounts.md`, this plan in `docs/plans/`, `deploy/PRODUCTION.md` (switch, rollback,
  checklist below), `.env.example`, `ARCHITECTURE.md`, code map. `/terms` and `/privacy` are drafts marked for your review.
- Approving this plan approves these rule edits: `identity.mdc` and `share-view.mdc` (new login, media checks, new public
  routes), `AGENTS.md` hard rule 3 (identity source), and glossary rows for account, plan, generation credit and access policy.
  Also a note that `feat/rhino-live-sync` and PR 101 must declare their routes as member-only.

**8. Finish:** full gates, `/code-review` and `/security-review` on the branch, fix the findings, draft PR with Auto-fix
until green. I then ask you once for the merge into `master`.

I work through these without stopping. Larger steps go to subagents as `devflow:delegate` describes, and I check each diff.

## Verification

- **Backend tests:** forged, expired, wrong-origin and wrong-issuer tokens; linking by verified and unverified email;
  reused email; revoked and blocked sessions; cross-site requests; one user reading another's media, analysis or job; the
  route-policy walk; parallel requests for the last credit; refund exactly once, including after a restart; step and clip
  caps; import refused at every entry; complete deletion leaves nothing behind; webhook signature and replay.
- **Frontend tests:** session renewal, account switch clearing, route redirects, lock and credit states.
- **Regression:** existing identity, share and upload suites pass with `AUTH_MODE` unset, which proves the merge is inert.
- **Gates:** tsc, vitest, knip, `pnpm build`, ruff, vulture, API surface, doc paths, CSS tokens, code map and rule sync; the
  full pytest suite in CI.
- **Not covered without your Clerk keys:** real sign-in. I test against a fake issuer and give you a short live checklist:
  sign up, 3 generations then refusal, locked import, share in a private window, delete account.

**Note 2026-12-16, decisions changed during review:** credits come back on a cancel only before the model call started
(the scenarist also without a scenario); media are capped per space (1 GiB free, 50 GiB member: 403 `storage_limit`,
and a save of a full space reports `media_skipped`); a deleted blocked or used free account leaves its email's SHA-256
for 12 months; blocking stops running jobs and ends event streams; request bodies, audio decodes, event streams, bug
reports and sign-in exchanges have limits (`deploy/PRODUCTION.md` § Startup errors and refusals); an unset `AUTH_MODE`
without Access serves this computer only.

## What only you can do

None of this blocks the build; all of it blocks going public.
1. Create the Clerk application (development, then production), Google sign-in credentials and the DNS records it lists.
   Put the keys in `.env.local`; I never handle them.
2. In Cloudflare: before the switch, bypass Access for `/docs`, the landing and login pages and the Clerk webhook. After it,
   remove Access from the rest but keep it on `/admin` and `/api/admin`.
3. Review the terms and privacy texts: operator name, contact, minimum age, backup retention (deleted accounts stay in
   backups up to 12 months), and Clerk storing login data in the US.
4. Confirm the BBC licence, and whether your use needs registration with Stability AI.
5. Turn on offsite backup and choose a demo project to share.

**Going live:** set `AUTH_MODE=clerk` with a Clerk invite-only or waitlist setting for a small group, then open sign-ups.
**Rollback:** turn Access back on for the whole site, then set `AUTH_MODE=cloudflare` and restart the API. No data is
converted, so existing accounts keep working. Accounts created with Clerk keep their projects, found again by email.
