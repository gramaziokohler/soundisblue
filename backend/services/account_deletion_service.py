"""Complete deletion of an account: every row, file, Redis key and outside record of one user, and nothing of anyone
else.

Who starts it: DELETE /api/me (clerk mode, a login at most ACCOUNT_DELETION_FRESH_LOGIN_S old; administrators too) and
the Clerk webhook ``user.deleted`` (``AuthSessionService.on_account_deletion``). Both first mark the account
'deleting' and end all its sessions through ``AuthSessionService.mark_for_deletion``, which takes effect at once (the
caches are cleared); the work below then runs in the background, so the request returns 202.

The work (``run``), in this order; every stage can run again without harm:

  jobs         cancel the space's queued and running jobs, wait up to ACCOUNT_DELETION_JOB_WAIT_S for the running ones
  shares       revoke every share link of the space's projects
  files        every folder of FOLDER_REGISTRY, and the simulations the space owns: its owner record, and the files
               of a simulation that no other space owns (the simulation helpers of services/paths.py)
  bug_reports  delete the screenshots; the rows keep their description, without user, email or space
  voices       the user's custom Gemini voices at Google (best effort, logged)
  redis        job hashes, the GPU fairness set and the simulation queue of the space
  rows         every row of ROW_RULES (all current tables keyed by user_hash, space_id or email, legacy ones too)
  sweep        files and redis once more: a worker still writing a cancelled job's results must not keep a folder
  clerk        the Clerk user (only once every stage above succeeded)
  account      the login identity, then the users row, last

What stays: when the account was blocked or had used free generations, ``AuthSessionService.mark_for_deletion``
writes a row of ``account_tombstones`` (the SHA-256 of the lower-cased email, whether it was blocked, the generations
used and granted; nothing else), so that deleting an account resets neither a block nor the credits; a new account of
that email takes it over (``link_account``). ``resume_all`` purges the rows older than
ACCOUNT_TOMBSTONE_RETENTION_DAYS.

A stage that fails is logged; the later stages still run, but the Clerk user and the users row stay, so the account
is still 'deleting' and ``resume_all`` takes it up again at the next API start and every
ACCOUNT_DELETION_RETRY_INTERVAL_S. Until the users row is gone, its email cannot sign up again (403 "deleting").

Safety: every folder comes from a helper of services/paths.py, which validates the id it is given; a space id that is
neither empty nor well formed stops the files stage with ValueError (it never reaches the parent folder), and the
removal never follows a symbolic link or junction (the link itself is removed, never what it points to).

Not covered (no owner is recorded; the temp janitor removes them within 24 h): files named by a job or a simulation in
shared temp folders other than those of the simulation helpers, e.g. TTS lines in temp/static/sounds/generated/tts/.
Backups keep deleted accounts for their retention period.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import stat
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Awaitable, Callable, Optional

from config.constants import (
    ACCOUNT_DELETION_JOB_POLL_S,
    ACCOUNT_DELETION_JOB_WAIT_S,
    ACCOUNT_DELETION_RETRY_INTERVAL_S,
    ACCOUNT_TOMBSTONE_RETENTION_DAYS,
    ADMIN_LOG_DELETED_USER,
    AUTH_PROVIDER_CLERK,
    SIMULATION_OWNER_ID_PATTERN,
    SPACE_ID_PATTERN,
    USER_HASH_PATTERN,
    USER_STATUS_DELETING,
)
from services import clerk_service, paths
from services.auth_session_service import AuthSessionService, forget_cached_sessions
from services.job_store import AsyncJobStore
from services.metadata_store import MetadataStore
from services.tts_voice_service import delete_remote_voice

logger = logging.getLogger(__name__)

SPACE = "space_id"
USER = "user_hash"

# Every folder that holds one space's or one user's data and nothing else: (helper of services/paths.py, which id).
# tests/test_account_deletion.py fails while a helper of that kind in services/paths.py is missing here.
FOLDER_REGISTRY: tuple[tuple[Callable[[str], Path], str], ...] = (
    (paths.space_projects_dir, SPACE),                # data/projects/<space>: projects, models, saved media
    (paths.user_directivities_dir, USER),             # data/directivities/<user_hash>
    (paths.user_sounds_dir, SPACE),                   # temp/static/sounds/generated/<space>
    (paths.analysis_dir, SPACE),                      # temp/analysis/<space>: analyses, scenarios, agent results
    (paths.space_impulse_responses_dir, SPACE),       # temp/static/impulse_responses/<space>
    (paths.space_uploads_dir, SPACE),                 # temp/uploads/<space>
    (paths.space_exports_dir, SPACE),                 # temp/exports/<space>
    (paths.space_finished_simulations_dir, SPACE),    # temp/finished_simulations/<space>
    (paths.space_preflight_dir, SPACE),               # temp/simulations/preflight/<space>
    (paths.space_sa3_sources_dir, SPACE),             # temp/sa3_sources/<space>
)


@dataclass(frozen=True)
class RowRule:
    """One statement of the ``rows`` stage; ``scrub``: the rows stay without the user's data."""

    table: str
    sql: str  # named parameters: :user_hash, :space_id, :email, :deleted
    scrub: bool = False


_SPACE_PROJECTS = "project_id IN (SELECT project_id FROM projects WHERE space_id = :space_id)"

# Every table holding a user's or a space's rows, in the order they are removed (children before their parents).
ROW_RULES: tuple[RowRule, ...] = (
    RowRule("share_reports", f"UPDATE share_reports SET project_id = NULL WHERE {_SPACE_PROJECTS}", scrub=True),
    RowRule("project_shares", f"DELETE FROM project_shares WHERE {_SPACE_PROJECTS}"),
    RowRule("project_revisions", f"DELETE FROM project_revisions WHERE {_SPACE_PROJECTS}"),
    RowRule("projects", "DELETE FROM projects WHERE space_id = :space_id"),
    RowRule("generation_scenarios", "DELETE FROM generation_scenarios WHERE generation_id IN "
                                    "(SELECT id FROM generations WHERE user_hash = :user_hash)"),
    RowRule("generations", "DELETE FROM generations WHERE user_hash = :user_hash"),
    RowRule("daily_usage", "DELETE FROM daily_usage WHERE scope = :user_hash"),
    RowRule("user_preferences", "DELETE FROM user_preferences WHERE user_hash = :user_hash"),
    RowRule("custom_voices", "DELETE FROM custom_voices WHERE user_hash = :user_hash"),
    RowRule("user_materials", "DELETE FROM user_materials WHERE user_hash = :user_hash"),
    RowRule("user_directivities", "DELETE FROM user_directivities WHERE user_hash = :user_hash"),
    RowRule("access_requests", "DELETE FROM access_requests WHERE user_hash = :user_hash"),
    RowRule("auth_sessions", "DELETE FROM auth_sessions WHERE user_hash = :user_hash"),
    RowRule("bug_reports", "UPDATE bug_reports SET user_hash = NULL, user_email = NULL, workspace_id = NULL, "
                           "screenshot_path = NULL WHERE user_hash = :user_hash OR user_email = :email "
                           "OR workspace_id = :space_id", scrub=True),
    RowRule("admin_log", "UPDATE admin_log SET admin_hash = :deleted WHERE admin_hash = :user_hash", scrub=True),
    RowRule("admin_log", "UPDATE admin_log SET target = :deleted WHERE target = :user_hash", scrub=True),
    # Tables of the old shared workspaces (no code reads them; kept for a rollback): the rows naming the user.
    RowRule("sessions", "DELETE FROM sessions WHERE user_hash = :user_hash"),
    RowRule("workspace_members", "DELETE FROM workspace_members WHERE user_hash = :user_hash"),
    RowRule("workspaces", "DELETE FROM workspaces WHERE owner_hash = :user_hash"),
    RowRule("invites", "DELETE FROM invites WHERE created_by IN (:user_hash, :email)"),
    RowRule("model_shares", "DELETE FROM model_shares WHERE created_by IN (:user_hash, :email)"),
)
# The ``account`` stage, after the Clerk user: the login identity names the Clerk user to delete until then.
FINAL_ROW_RULES: tuple[RowRule, ...] = (
    RowRule("user_identities", "DELETE FROM user_identities WHERE user_hash = :user_hash"),
    RowRule("auth_sessions", "DELETE FROM auth_sessions WHERE user_hash = :user_hash"),
    RowRule("users", "DELETE FROM users WHERE user_hash = :user_hash"),
)
# Tables that hold nothing of a user (legacy content tables keyed by workspace and model ids).
NO_USER_DATA_TABLES = frozenset({"blobs", "blob_refs", "model_workspace", "model_workspaces", "app_settings"})
# Tables kept after a deletion on purpose: account_tombstones holds the email's SHA-256 only, for
# ACCOUNT_TOMBSTONE_RETENTION_DAYS (the privacy page says so).
KEPT_AFTER_DELETION_TABLES = frozenset({"account_tombstones"})


@dataclass(frozen=True)
class _Account:
    user_hash: str
    space_id: Optional[str]  # None: the account never had a space
    email: str
    subject: Optional[str]  # its Clerk user, if any


# ── removing files without following links ───────────────────────────────
def _is_link(st: os.stat_result) -> bool:
    """A symbolic link or any Windows reparse point (junctions included)."""
    reparse = getattr(st, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    return stat.S_ISLNK(st.st_mode) or bool(reparse)


def remove_tree(path: Path) -> int:
    """Delete ``path`` (a file, a folder with everything in it, or a link); returns the entries removed. A link or
    junction, at the top or anywhere below, is removed itself: what it points to is never touched."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return 0
    if _is_link(st):
        try:
            os.unlink(path)
        except OSError:
            os.rmdir(path)  # a directory junction or a directory symlink on Windows
        return 1
    if stat.S_ISDIR(st.st_mode):
        with os.scandir(path) as entries:
            children = [Path(entry.path) for entry in entries]
        removed = sum(remove_tree(child) for child in children)
        os.rmdir(path)
        return removed + 1
    try:
        os.unlink(path)
    except PermissionError:  # read-only on Windows
        os.chmod(path, stat.S_IWRITE)
        os.unlink(path)
    return 1


def _folders(account: _Account) -> list[Path]:
    """The account's folders; ValueError (from services/paths.py) for an id that is not well formed."""
    if not re.fullmatch(USER_HASH_PATTERN, account.user_hash):
        raise ValueError(f"invalid user hash: {account.user_hash!r}")
    if account.space_id is not None and not re.fullmatch(SPACE_ID_PATTERN, account.space_id):
        raise ValueError(f"invalid space id: {account.space_id!r}")
    folders = []
    for helper, kind in FOLDER_REGISTRY:
        key = account.space_id if kind == SPACE else account.user_hash
        if key is None:
            continue
        folder = helper(key)
        if folder.name != key:  # a helper must name the account's own folder, never its parent
            raise ValueError(f"{helper.__name__} does not name a folder of its own: {folder}")
        folders.append(folder)
    return folders


def _remove_simulations(space_id: str) -> int:
    """The space's owner records; the files of a simulation that no other space owns."""
    root = paths.simulation_owners_root()
    if not root.is_dir():
        return 0
    removed = 0
    for entry in os.scandir(root):
        if not re.fullmatch(SIMULATION_OWNER_ID_PATTERN, entry.name) or entry.is_symlink() or not entry.is_dir():
            continue
        owners_dir = paths.simulation_owners_dir(entry.name)
        if not os.path.lexists(owners_dir / space_id):
            continue
        if any(other.name != space_id for other in os.scandir(owners_dir)):
            removed += remove_tree(owners_dir / space_id)  # shared: the others keep the files
            continue
        for path in paths.simulation_temp_paths(entry.name):
            removed += remove_tree(path)
        for folder, pattern in paths.simulation_temp_globs(entry.name):
            for path in folder.glob(pattern) if folder.is_dir() else ():
                removed += remove_tree(path)
        removed += remove_tree(owners_dir)
    return removed


def _remove_files(account: _Account) -> int:
    removed = sum(remove_tree(folder) for folder in _folders(account))
    if account.space_id:
        removed += _remove_simulations(account.space_id)
    return removed


# ── the service ──────────────────────────────────────────────────────────
class AccountDeletionService:
    def __init__(
        self,
        store: MetadataStore,
        sessions: AuthSessionService,
        jobs: AsyncJobStore,
        *,
        delete_clerk_user: Callable[[str], Awaitable[None]] = clerk_service.delete_user,
        delete_voice: Callable[[str], None] = delete_remote_voice,
    ) -> None:
        self._store = store
        self._sessions = sessions
        self._jobs = jobs
        self._delete_clerk_user = delete_clerk_user
        self._delete_voice = delete_voice
        self._running: set[str] = set()
        self._tasks: set[asyncio.Task] = set()

    # ── starting ─────────────────────────────────────────────────────────
    async def request(self, user_hash: str) -> None:
        """DELETE /api/me: the account is 'deleting' and signed out everywhere now; its data goes in the background."""
        await asyncio.to_thread(self._sessions.mark_for_deletion, user_hash)
        logger.info("Account %s asked to be deleted", user_hash)
        self.start(user_hash)

    def start(self, user_hash: str) -> None:
        """Run the deletion of one account in the background (at most one run per account at a time)."""
        if user_hash in self._running:
            return
        task = asyncio.get_running_loop().create_task(self.run(user_hash))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def resume_all(self) -> int:
        """Take up every account left 'deleting' (by an interruption or a failed stage); returns how many finished.
        Also purges the tombstones older than ACCOUNT_TOMBSTONE_RETENTION_DAYS."""
        cutoff = datetime.now(timezone.utc) - timedelta(days=ACCOUNT_TOMBSTONE_RETENTION_DAYS)
        purged = await asyncio.to_thread(self._store.purge_account_tombstones, cutoff.isoformat())
        if purged:
            logger.info("Purged %d tombstone(s) of accounts deleted more than %d days ago", purged,
                        ACCOUNT_TOMBSTONE_RETENTION_DAYS)
        finished = 0
        for user_hash in await asyncio.to_thread(self._store.users_with_status, USER_STATUS_DELETING):
            if user_hash not in self._running and await self.run(user_hash):
                finished += 1
        return finished

    async def resume_loop(self) -> None:
        """At API start, then every ACCOUNT_DELETION_RETRY_INTERVAL_S."""
        while True:
            try:
                await self.resume_all()
            except Exception as exc:  # noqa: BLE001 - the loop must survive; the next round retries
                logger.exception("Resuming account deletions failed: %s", exc)
            await asyncio.sleep(ACCOUNT_DELETION_RETRY_INTERVAL_S)

    # ── the work ─────────────────────────────────────────────────────────
    async def run(self, user_hash: str) -> bool:
        """Delete everything of an account marked 'deleting'; True when nothing of it is left."""
        if user_hash in self._running:
            return False
        self._running.add(user_hash)
        try:
            return await self._run(user_hash)
        finally:
            self._running.discard(user_hash)

    async def _run(self, user_hash: str) -> bool:
        user = await asyncio.to_thread(self._store.get_user, user_hash)
        if user is None:
            return True
        if user["status"] != USER_STATUS_DELETING:
            logger.error("Account %s is not marked for deletion: nothing deleted", user_hash)
            return False
        subject = await asyncio.to_thread(self._store.get_identity_subject, AUTH_PROVIDER_CLERK, user_hash)
        account = _Account(user_hash=user_hash, space_id=user["space_id"], email=user["email"], subject=subject)
        stages: tuple[tuple[str, Callable[[_Account], Awaitable[None]]], ...] = (
            ("jobs", self._stop_jobs), ("shares", self._revoke_shares), ("files", self._remove_files),
            ("bug_reports", self._scrub_bug_reports), ("voices", self._delete_voices), ("redis", self._forget_redis),
            ("rows", self._delete_rows), ("sweep", self._sweep),
        )
        failed = []
        for name, stage in stages:
            try:
                await stage(account)
            except Exception as exc:  # noqa: BLE001 - logged; the account stays 'deleting' and is retried
                logger.exception("Deleting account %s: stage %s failed: %s", user_hash, name, exc)
                failed.append(name)
        if failed:
            logger.warning("Account %s is not deleted yet (failed: %s); retried later", user_hash, ", ".join(failed))
            return False
        try:
            if account.subject:
                await self._delete_clerk_user(account.subject)
            await asyncio.to_thread(self._statements, FINAL_ROW_RULES, account)
        except Exception as exc:  # noqa: BLE001 - Clerk unreachable: retried later
            logger.exception("Deleting account %s: the login could not be removed yet: %s", user_hash, exc)
            return False
        forget_cached_sessions()  # a cache that still names the deleted account forgets it
        logger.info("Account %s deleted", user_hash)
        return True

    async def _stop_jobs(self, account: _Account) -> None:
        if not account.space_id:
            return
        running = await self._jobs.cancel_space_jobs(account.space_id, running=True)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + ACCOUNT_DELETION_JOB_WAIT_S
        while running and loop.time() < deadline:
            await asyncio.sleep(ACCOUNT_DELETION_JOB_POLL_S)
            running = await self._jobs.unfinished(running)
        if running:  # the sweep removes what they still write
            logger.warning("Deleting account %s: %d job(s) still running after %.0f s", account.user_hash,
                           len(running), ACCOUNT_DELETION_JOB_WAIT_S)

    async def _revoke_shares(self, account: _Account) -> None:
        if account.space_id:
            await asyncio.to_thread(self._store.revoke_space_shares, account.space_id)

    async def _remove_files(self, account: _Account) -> None:
        removed = await asyncio.to_thread(_remove_files, account)
        logger.info("Deleting account %s: %d file(s) and folder(s) removed", account.user_hash, removed)

    async def _scrub_bug_reports(self, account: _Account) -> None:
        def scrub() -> None:
            for report in self._store.bug_reports_of(account.user_hash, account.email, account.space_id):
                remove_tree(paths.bug_report_dir(report["id"]))
            self._store.run_statements([(rule.sql, self._params(account)) for rule in ROW_RULES
                                        if rule.table == "bug_reports"])

        await asyncio.to_thread(scrub)

    async def _delete_voices(self, account: _Account) -> None:
        for voice in await asyncio.to_thread(self._store.list_custom_voices, account.user_hash):
            try:
                await asyncio.to_thread(self._delete_voice, voice["gemini_voice_id"])
            except Exception as exc:  # noqa: BLE001 - best effort: the voice expires at Google
                logger.warning("Deleting account %s: Gemini voice %s not deleted: %s", account.user_hash,
                               voice["gemini_voice_id"], exc)

    async def _forget_redis(self, account: _Account) -> None:
        if account.space_id:
            await self._jobs.forget_space(account.space_id)

    async def _delete_rows(self, account: _Account) -> None:
        await asyncio.to_thread(self._statements, ROW_RULES, account)

    async def _sweep(self, account: _Account) -> None:
        await self._remove_files(account)
        await self._forget_redis(account)

    def _statements(self, rules: tuple[RowRule, ...], account: _Account) -> None:
        self._store.run_statements([(rule.sql, self._params(account)) for rule in rules])

    @staticmethod
    def _params(account: _Account) -> dict:
        return {"user_hash": account.user_hash, "space_id": account.space_id, "email": account.email,
                "deleted": ADMIN_LOG_DELETED_USER}
