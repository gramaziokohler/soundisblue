# Public accounts: Clerk login, our own session, a free plan

Decided 2026-12-16 by the user; written the same day (plan `docs/plans/2026-12-16-public-accounts.md`).
Status: accepted. The code is on `feat/accounts`. Merging it does not open the site: login stays on Cloudflare Access
until `AUTH_MODE=clerk` is set on the production host (`deploy/PRODUCTION.md` § Accounts (Clerk)).

## Context

Until now every visitor needed an invitation. Cloudflare Access named the user by email, there was no login page or
account page, and nothing limited what a user spent on Gemini, GPU time or disk. The user wants anyone to be able to
sign up and try the app within limits, while share links and the docs stay public.

What shaped the design:

- The API serves audio files, 3D meshes and an event stream. An `<audio>` element, an `EventSource` and the 3D loaders
  send cookies but cannot attach an `Authorization` header or retry a refused request.
- Production ran a Next.js version with a remote-code-execution flaw (CVE-2025-55182; plan, step 0). A gate that lives
  only in the frontend is as strong as the frontend.
- Existing users are named by the hash of their Access email and own projects, materials and directivities. These stay
  theirs.
- Going back to Access has to stay possible, and the schema is additive.

## Decision

Login is **Clerk**. Sessions, accounts, plans and limits are ours, in the FastAPI backend. The Cloudflare tunnel stays.

- **Our own cookie, made once from the Clerk token.** The browser signs in with Clerk, then calls
  `POST /api/auth/session` with the Clerk token. The backend checks it (RS256 signature against the instance's keys,
  exact issuer, expiry, `azp` among `CLERK_AUTHORIZED_PARTIES`, no pending session task), asks Clerk whether the session
  is still active, and sets `soundisblue_auth`: 32 random bytes, HttpOnly, Secure, SameSite=Lax, valid 12 hours, not
  renewed by use. Only its SHA-256 is stored (`auth_sessions`), with the Clerk session id, so a revoked Clerk session
  ends it (webhook). Why: a Clerk token lives 60 seconds. A cookie is the only credential that audio elements, the
  event stream and the 3D loaders can send, and the page cannot retry them when it expires. After 12 hours the page
  exchanges a fresh token.
- **The backend is the gate, not Next middleware.** In `clerk` mode `middleware/session.py` answers 401 `signed_out`
  to every request without a valid session; it never makes an anonymous user. Open without a session: `/api/healthz`,
  `/api/public/*`, and POST on the session exchange, the logout and the Clerk webhook. Every other state-changing
  request needs an `Origin` listed in `CLERK_AUTHORIZED_PARTIES`. `/static` and `/project-files` serve a file only to
  the space it belongs to. Why not Next middleware: everything worth protecting (data, media, jobs, events) is served
  by FastAPI, so a Next gate would protect only pages. It would also be a second place to keep in step with the access
  table, and it sits in the layer that had the flaw above. The frontend only decides what to show; it never holds a
  secret.
- **The Clerk user id names the account, not the email.** `user_identities (provider, subject) -> user_hash`. An
  email is used once, to link a first login to an existing account: only when Clerk verified it, and only when that
  account has no Clerk login yet (the members of the Access days keep their projects this way). Anonymous and load-test
  addresses are refused. A new account gets a random `user_hash` and space id. Why: addresses are reassigned and
  changed, and an address a provider did not verify must never open someone else's projects. A user who changes their
  email at Clerk keeps their account. `get_or_create_user` looks a user up by the email column, not by the hash of the
  email, so accounts with a random hash are found again under Access.
- **Plans.** `free` or `member`. Everyone who existed before, and everyone in the `cloudflare` and `dev` modes, is a
  member: nothing changes for them. New Clerk accounts are free. What each plan may do is one table,
  `config/access_policy.py`, read by one dependency (`services/plan_service.py` `enforce_access`) installed on the
  whole app. A route without an entry is open to signed-in users for GET and members-only for any other method, and
  `tests/test_access_policy.py` fails until it has one.
- **Free users have no import and no simulations.** They work in the app's virtual room, which scenes already support
  without a model. A free account can generate scenes, edit, mix, play, save, share and export. Assumption: the plan
  records the decision, not its reason. These two features are the ones whose cost is not bounded by a count of
  generations: an import parses an untrusted file and writes up to 10 GiB per user (`MODEL_STORAGE_LIMIT_BYTES`), and
  a simulation keeps a CPU or GPU worker busy for as long as the user asks. The same table keeps the scene-edit chat,
  custom voices, single prompts outside a scene, the BBC library (until its licence is confirmed) and the model choice
  (defaults only) for members.
- **A generation is counted at the server, from the first request to the last file.**
  1. `POST /api/scenarist` reserves one credit in one `BEGIN IMMEDIATE` transaction, so parallel requests cannot
     overspend. It is refused while the user has a generation running (409 `generation_running`), when reserved and
     spent credits reach the limit (403 `no_credits`), and past the daily caps (429 `daily_limit`).
  2. When the scenario exists, its id is bound to the generation and the credit is spent. If the scenario fails, the
     API restarts, or the job is cancelled before its model call started (or later without producing a scenario), the
     credit is refunded; a cancel after that keeps it spent. Of spend and refund exactly one wins.
  3. Foley, speech, orchestrate, sounds and TTS must name a scenario of a spent generation of the same user (anything
     else answers 404). They run at most 3 times per step, make at most 60 clips and 60 speech lines, and stay under the
     maximum durations. A failed run can be retried without a new credit. The generation id is saved with the scene, so
     a refresh in the middle of a generation recovers it.
  4. Whole app: 100 free generations a day, and 10 starts per free user a day, refunded starts included so that a
     cancel loop ends. Every number is a constant in `config/constants.py` with an environment override.
- **Free GPU jobs wait in a second queue.** Sound and Stable Audio jobs of free accounts go to `<queue>:free`, which a
  worker leases after the members' queue. A free job that has waited `FREE_QUEUE_MAX_WAIT_S` (900 s) goes first, at most
  once between two members' jobs.
- **Administrators pass two checks.** The account's verified email must be in `ADMIN_EMAILS`. When Cloudflare Access is
  configured, the request must also carry a valid Access login whose email is in `ADMIN_EMAILS`. Access stays on
  `/admin` and `/api/admin` after the switch; it is the second lock, not the way users log in.

**Changed during the security review (2026-12-16).** A cancelled generation or step is refunded only when it was
cancelled before its model call started (the scenarist also when it produced no scenario); daily starts are never given
back. Each space holds at most 1 GiB of media on the free plan and 50 GiB as a member (403 `storage_limit`; a save of a
full space keeps the scene and says `media_skipped`). A deleted account that was blocked or had used free generations
leaves the SHA-256 of its email for 12 months, so that signing up again does not reset either. Blocking also stops the
account's running jobs and ends its event streams.

## Alternatives considered

Prices below are the maintainer's figures of 2026-12-16; they were not re-checked for this document.

| Alternative | Why not |
| --- | --- |
| Stay on Cloudflare Access | Free up to 50 users, then about $7 per user per month. It also gives no sign-up page, no account page and no plan or limit; those would be built anyway. |
| WorkOS | A custom domain for the login costs $99 a month. |
| Self-hosted Better Auth | We would run and patch it, and several account-takeover advisories were published against it in 2026. |
| The Clerk token as the credential of every request | It lives 60 seconds; media elements, the event stream and the 3D loaders cannot renew it. |
| A gate in Next middleware | Protects pages only, duplicates the access table, and sits in the layer with the 2025 flaw. |
| The email as the account key | Addresses are reused and changed; an unverified one could open someone else's projects. |
| Sample projects for free users | Dropped by the user: free users start in the virtual room. |

## Consequences

- **What changes at the merge, with `AUTH_MODE` unset** (read in the code, not measured): the app stays at `/` and
  there is no landing page (the first version put the app at `/app` and a landing page at `/`; the old `/app` links
  redirect to `/`); `/static` and `/project-files` answer only
  to the owning space in the `cloudflare` mode too, so a file outside a space folder is no longer served; the ElevenLabs
  key is read on the server (`ELEVENLABS_API_KEY`), and `NEXT_PUBLIC_ELEVENLABS_API_KEY` is no longer read; changing the
  server's API keys is refused outside `dev` mode unless the caller is in `ADMIN_EMAILS`. Plans, credits and the Origin
  check do not apply: every account is a member.
- **Clerk is a dependency.** While it is down nobody can sign in (503 `login_unavailable`); sessions already made keep
  working until they expire (12 hours). Login data is held by Clerk; the terms and privacy pages are drafts that the
  operator must review before sign-ups open (`deploy/PRODUCTION.md`).
- **Deleted accounts stay in backups** for as long as the snapshots live: the newest of each of 12 months
  (`BACKUP_KEEP_MONTHLY`).
- **Rollback is a mode switch, not a data change.** Turn Access back on for the whole site first, then set
  `AUTH_MODE=cloudflare`. Accounts made with Clerk keep their projects and are found by email; in that mode they are
  members. Reverting the code itself is not safe for those accounts: the code before this change looks users up by the
  hash of the email only, which a Clerk-made account does not have. Steps and what to check:
  `deploy/PRODUCTION.md` § Accounts (Clerk).
- **The admin check depends on one number.** The Access application of `/admin` and `/api/admin` must have the
  audience in `CF_ACCESS_AUD`, or no one is an administrator.
- **Cost of the free plan is bounded by constants.** An operator can lower every cap with an environment variable and
  `soundisblue restart api`; sign-ups can start in Clerk's waitlist or invite-only mode.
