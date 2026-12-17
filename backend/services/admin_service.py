"""Administration: the day's figures, accounts (plan, status, granted generations), access requests and reports of
shared projects. Routes: routers/admin.py (level ADMIN in config/access_policy.py: anyone else gets a 404).

* A change takes effect on the next request: the session caches are cleared (``forget_cached_sessions``), which also
  empties the identity cache of the cloudflare mode (middleware/session.py).
* An administrator cannot block or demote their own account (409 "own_account"); an account being deleted cannot be
  changed (409 "deleting").
* Blocking cancels the account's jobs (queued ones at once, running ones are told to stop), ends its event streams
  (they check the account again when the caches are cleared, services/project_events.py) and hides its share links
  (``resolve_share`` reads the owner's status) until it is unblocked.
* Closing a report may revoke its link for good: ``project_shares.blocked_at`` keeps the project from being shared
  again (403 "share_blocked", services/share_service.py).
* Every change is written to ``admin_log`` (who, what, which account or link, old and new value) and to the log.

Anonymous browsers and load-test users are neither counted nor listed. The space id never leaves this module.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import re
import time
from datetime import datetime, timezone
from typing import Callable, Optional

from redis.exceptions import RedisError

from config.constants import (
    ADMIN_CURSOR_MAX_CHARS,
    ADMIN_REPORTS_MAX,
    ADMIN_USERS_PAGE_SIZE,
    ADMIN_USERS_QUERY_MAX_CHARS,
    API_ERROR_BAD_CURSOR,
    API_ERROR_DELETING,
    API_ERROR_NOT_FOUND,
    API_ERROR_OWN_ACCOUNT,
    FREE_GENERATIONS_PER_DAY_ALL,
    USAGE_CLIPS,
    USAGE_GENERATION_STARTS,
    USAGE_SPEECH_LINES,
    USER_HASH_PATTERN,
    USER_STATUS_BLOCKED,
    USER_STATUS_DELETING,
)
from models.schemas import AdminOverview, AdminReport, AdminReports, AdminUser, AdminUserChange, AdminUsersPage
from services.api_errors import ApiError
from services.auth_session_service import forget_cached_sessions
from services.job_store import AsyncJobStore
from services.metadata_store import MetadataStore
from services.notification_service import NotificationService
from services.plan_service import is_member

logger = logging.getLogger(__name__)

_CURSOR_DATE_MAX_CHARS = 64
_ACTION_CLOSE_REPORT = "close_report"
_ACTION_REVOKE_SHARE = "revoke_share"


def _bad_cursor() -> ApiError:
    return ApiError(400, "This page of the list no longer exists. Load the list again.", API_ERROR_BAD_CURSOR)


def encode_cursor(row: dict) -> str:
    key = [int(row["has_request"]), row["created_at"], row["user_hash"]]
    return base64.urlsafe_b64encode(json.dumps(key).encode()).rstrip(b"=").decode()


def decode_cursor(cursor: str) -> tuple[int, str, str]:
    """The key ``(has_request, created_at, user_hash)`` of a page's last row; 400 "bad_cursor" for anything else."""
    if len(cursor) > ADMIN_CURSOR_MAX_CHARS:
        raise _bad_cursor()
    try:
        key = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise _bad_cursor() from None
    if not (isinstance(key, list) and len(key) == 3 and type(key[0]) is int and key[0] in (0, 1)
            and isinstance(key[1], str) and len(key[1]) <= _CURSOR_DATE_MAX_CHARS
            and isinstance(key[2], str) and re.fullmatch(USER_HASH_PATTERN, key[2])):
        raise _bad_cursor()
    return key[0], key[1], key[2]


def _admin_user(row: dict) -> AdminUser:
    return AdminUser(
        user_id=row["user_hash"], email=row["email"], display_name=row["display_name"], plan=row["plan"],
        status=row["status"], extra_generations=int(row["extra_generations"] or 0),
        generations_used=int(row["generations_used"]), projects=int(row["projects"]), created_at=row["created_at"],
        access_request=row["access_request"],
    )


class AdminService:
    def __init__(self, store: MetadataStore, jobs: AsyncJobStore, clock: Callable[[], float] = time.time,
                 notifications: Optional[NotificationService] = None) -> None:
        self._store = store
        self._jobs = jobs
        self._clock = clock
        self._notifications = notifications  # None: no email (tests, a server without the service)

    # ── reading (blocking: call in a thread) ─────────────────────────────
    def overview(self) -> AdminOverview:
        day = datetime.fromtimestamp(self._clock(), timezone.utc).strftime("%Y-%m-%d")
        figures = self._store.admin_overview(day)
        usage = figures["usage"]
        return AdminOverview(
            users=figures["users"],
            today={"generations": usage.get(USAGE_GENERATION_STARTS, 0), "sound_clips": usage.get(USAGE_CLIPS, 0),
                   "speech_lines": usage.get(USAGE_SPEECH_LINES, 0), "signups": figures["signups"]},
            free_generations_per_day=FREE_GENERATIONS_PER_DAY_ALL,
        )

    def users(self, query: str, cursor: Optional[str]) -> AdminUsersPage:
        """One page: open access requests first, then the newest accounts."""
        after = decode_cursor(cursor) if cursor else None
        rows = self._store.admin_users(query.strip()[:ADMIN_USERS_QUERY_MAX_CHARS], after, ADMIN_USERS_PAGE_SIZE + 1)
        page = rows[:ADMIN_USERS_PAGE_SIZE]
        next_cursor = encode_cursor(page[-1]) if len(rows) > ADMIN_USERS_PAGE_SIZE else None
        return AdminUsersPage(users=[_admin_user(r) for r in page], next_cursor=next_cursor)

    def reports(self) -> AdminReports:
        return AdminReports(reports=[AdminReport(**r) for r in self._store.list_share_reports(ADMIN_REPORTS_MAX)])

    # ── changing ─────────────────────────────────────────────────────────
    async def update_user(self, admin_hash: str, user_id: str, change: AdminUserChange) -> AdminUser:
        """Apply the given fields of ``change``; the account as it is now. Raises ApiError (404, 409)."""
        row, blocked, became_member = await asyncio.to_thread(self._apply, admin_hash, user_id, change)
        forget_cached_sessions()  # the next request reads the account again
        if became_member and self._notifications is not None:
            await asyncio.to_thread(self._notifications.became_member, user_id)  # the email goes out in the background
        if blocked:
            await self._cancel_jobs(row["space_id"], user_id)
        listed = await asyncio.to_thread(self._store.admin_users, "", None, 1, user_id)
        return _admin_user(listed[0])

    def _apply(self, admin_hash: str, user_id: str, change: AdminUserChange) -> tuple[dict, bool, bool]:
        """In one transaction: check, change, log. Returns the user's row, whether this blocked the account and
        whether it raised a free account to a member."""
        store = self._store
        with store.transaction():
            user = store.get_user(user_id) if re.fullmatch(USER_HASH_PATTERN, user_id) else None
            if user is None or not store.admin_users("", None, 1, user_id):  # unknown, or an anonymous one
                raise ApiError(404, "This account does not exist.", API_ERROR_NOT_FOUND)
            if user["status"] == USER_STATUS_DELETING:
                raise ApiError(409, "This account is being deleted.", API_ERROR_DELETING)
            if user_id == admin_hash and (change.status == USER_STATUS_BLOCKED
                                          or (change.plan is not None and not is_member(change.plan))):
                raise ApiError(409, "You cannot block or demote your own account.", API_ERROR_OWN_ACCOUNT)
            blocked = became_member = False
            if change.plan is not None and change.plan != user["plan"]:
                store.set_user_plan(user_id, change.plan)
                if is_member(change.plan):
                    became_member = True
                    store.delete_access_request(user_id)  # granted
                self._log(admin_hash, "plan", user_id, user["plan"], change.plan)
            if change.status is not None and change.status != user["status"]:
                store.set_user_status(user_id, change.status)
                blocked = change.status == USER_STATUS_BLOCKED
                self._log(admin_hash, "status", user_id, user["status"], change.status)
            old_extra = int(user["extra_generations"] or 0)
            if change.extra_generations is not None and change.extra_generations != old_extra:
                store.set_user_extra_generations(user_id, change.extra_generations)
                self._log(admin_hash, "extra_generations", user_id, str(old_extra), str(change.extra_generations))
        return user, blocked, became_member

    async def _cancel_jobs(self, space_id: Optional[str], user_id: str) -> None:
        if not space_id:
            return
        try:
            await self._jobs.cancel_space_jobs(space_id, running=True)
        except (RedisError, OSError) as exc:  # the account is blocked anyway; its jobs expire in the queue
            logger.warning("Could not cancel the jobs of blocked account %s: %s", user_id, exc)

    def close_report(self, admin_hash: str, report_id: str, revoke_share: bool) -> None:
        """Close a report (404 when unknown); with ``revoke_share`` also revoke its link and keep the project from
        being shared again."""
        store = self._store
        with store.transaction():
            report = store.get_share_report(report_id)
            if report is None:
                raise ApiError(404, "This report does not exist.", API_ERROR_NOT_FOUND)
            if report["status"] != "closed":
                store.close_share_report(report_id)
                self._log(admin_hash, _ACTION_CLOSE_REPORT, report_id, report["status"], "closed")
            if revoke_share and store.block_share(report["share_id"]):
                self._log(admin_hash, _ACTION_REVOKE_SHARE, report["share_id"], None, "blocked")

    def request_access(self, user_hash: str, plan: Optional[str], message: str) -> None:
        """A free account asks for a full one (one request per account, the latest text kept); a member has nothing
        to ask for."""
        if is_member(plan) or not user_hash:
            return
        message = message.strip()
        changed = self._store.upsert_access_request(user_hash, message)
        logger.info("Access request from account %s", user_hash)
        if changed and self._notifications is not None:
            self._notifications.access_requested(user_hash, message)  # the email goes out in the background

    def _log(self, admin_hash: str, action: str, target: str, old: Optional[str], new: Optional[str]) -> None:
        self._store.add_admin_log(admin_hash, action, target, old, new)
        logger.info("Admin %s: %s of %s from %r to %r", admin_hash, action, target, old, new)
