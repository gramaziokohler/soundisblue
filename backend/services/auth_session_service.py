"""Login sessions of ``AUTH_MODE=clerk``: a Clerk token is exchanged once for our own cookie.

Why our own cookie: Clerk tokens live 60 s, and audio elements, the event stream and the 3D loaders can neither attach
a header nor retry. The cookie (``AUTH_COOKIE``) is 32 random bytes; only its SHA-256 is stored (``auth_sessions``),
with the Clerk session it came from, so a Clerk revocation ends it. It lasts ``AUTH_SESSION_MAX_AGE_S`` and is not
renewed by use.

Accounts (``link_account``, one transaction): the Clerk user id names the account (``user_identities``), not the
email. A first login with a *verified* email that an account without a Clerk login has (a member from the Cloudflare
Access days) links to it and keeps its plan; an email held by an account linked to another Clerk user, or by an
anonymous or load-test identity, is refused; anything else is a new free account with a random ``user_hash`` and
space id, so a reused email never opens someone else's projects. A new account takes over the tombstone of a deleted
one of the same email (``account_tombstones``, written by ``mark_for_deletion``): blocked, it is created blocked (403
"blocked"; an administrator can unblock it), and the free generations used count toward its limit
(``users.prior_generations``: used minus granted).

Sign-up rules (config/constants.py, utils/email_policy.py, services/network_limits.py), applied to a NEW account only
(never to one that is found or linked, so nobody who has an account is locked out by them): an email at a throwaway
domain is refused (403 "email_not_allowed"), and past FREE_SIGNUPS_PER_NETWORK_PER_DAY new free accounts from one
network and UTC day, 429 "network_signup_limit"; both before any row is written. An account whose verified email is at
a MEMBER_EMAIL_DOMAINS domain (or a subdomain) is created a member, is not counted against the network, and when it is a
free active account at its next sign-in (also when it is linked, or its verified email changed) it becomes a member:
its access request is cleared like an administrator's grant would, and the change is logged to ``admin_log`` as
``ADMIN_LOG_MEMBER_EMAIL_DOMAIN``. A member is never lowered, and a blocked or deleting account is left as it is.

``sign_in`` also asks Clerk for the session behind the token: it must exist, be the token's user's and be "active"
(else 401 "signed_out"), because a token lives 60 s and one of a session revoked seconds ago still verifies. When
Clerk cannot be asked, nobody signs in (503 "login_unavailable").

``recheck_later`` asks Clerk again about a session, at most every AUTH_SESSION_RECHECK_S, in a task of its own that
never delays the request: a session Clerk ended is removed (and so refused from then on), and Clerk not answering
changes nothing. ``note_auth_mode`` ends every login session when the API starts in another mode than the last time.

``resolve_session`` is what the middleware reads on every request. It keeps recent sessions in memory; every change
made through this module (logout, a webhook, blocking) clears them at once in this process, and the entries expire
after ``AUTH_SESSION_CACHE_TTL_S`` for changes made elsewhere. A change that lands while a row is being read wins:
the cache counts its changes, and a read stores its row only when none happened meanwhile. Reading a session never
writes.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Optional

from config.constants import (
    ADMIN_LOG_MEMBER_EMAIL_DOMAIN,
    API_ERROR_BLOCKED,
    API_ERROR_DELETING,
    API_ERROR_EMAIL_IN_USE,
    API_ERROR_EMAIL_NOT_ALLOWED,
    API_ERROR_EMAIL_UNVERIFIED,
    API_ERROR_LOGIN_UNAVAILABLE,
    API_ERROR_RATE_LIMITED,
    API_ERROR_SIGNED_OUT,
    APP_SETTING_AUTH_MODE,
    AUTH_PROVIDER_CLERK,
    AUTH_SESSION_CACHE_MAX,
    AUTH_SESSION_CACHE_TTL_S,
    AUTH_SESSION_MAX_AGE_S,
    AUTH_SESSION_RECHECK_S,
    AUTH_SESSION_RECHECKS_RUNNING_MAX,
    AUTH_SESSION_TOKEN_BYTES,
    CLERK_SESSION_STATUS_ACTIVE,
    PLAN_FREE,
    PLAN_MEMBER,
    RESERVED_EMAIL_SUFFIXES,
    USER_STATUS_ACTIVE,
    USER_STATUS_BLOCKED,
    USER_STATUS_DELETING,
)
from services import clerk_service
from services.api_errors import ApiError
from services.clerk_service import ClerkUser
from services.metadata_store import MetadataStore, new_space_id, user_hash_for_email
from services.network_limits import NetworkLimits
from utils.email_policy import is_disposable_email, is_member_email

logger = logging.getLogger(__name__)

_SECONDS_PER_MINUTE = 60


def _clock() -> float:
    return time.time()


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _reserved(email: str) -> bool:
    return email.endswith(RESERVED_EMAIL_SUFFIXES)


@dataclass(frozen=True)
class SignedInUser:
    """Who a valid session cookie names (``request.state`` in clerk mode)."""

    user_hash: str
    space_id: str
    email: str
    plan: str
    status: str
    expires_at: int
    auth_time: Optional[int]  # Unix seconds of the login's first factor; None: unknown
    token_hash: str = ""
    provider_session_id: Optional[str] = None  # the Clerk session it was made from

    def auth_age_s(self) -> Optional[int]:
        """Seconds since the login's first factor; None when unknown (never "fresh")."""
        return None if self.auth_time is None else max(0, int(_clock()) - self.auth_time)


class _SessionCache:
    """Recently read sessions by token hash, the least recent dropped first; facts of one database (``_KnownUsers``
    in middleware/session.py does the same). Only the event loop's thread uses it."""

    def __init__(self) -> None:
        self._store: Optional[MetadataStore] = None
        self._entries: OrderedDict[str, tuple[float, SignedInUser]] = OrderedDict()
        self._changes = 0  # raised by every drop and clear

    def changes(self) -> int:
        """Read before a session's row is read; hand it to ``put``."""
        return self._changes

    def get(self, store: MetadataStore, token_hash: str, now: float) -> Optional[SignedInUser]:
        if store is not self._store:
            self._store, self._entries = store, OrderedDict()
            self._changes += 1
            return None
        entry = self._entries.get(token_hash)
        if entry is None:
            return None
        if now - entry[0] > AUTH_SESSION_CACHE_TTL_S:
            del self._entries[token_hash]
            return None
        self._entries.move_to_end(token_hash)
        return entry[1]

    def put(self, store: MetadataStore, token_hash: str, user: SignedInUser, now: float, changes: int) -> None:
        """Remember a row read since ``changes()`` said ``changes``, unless a session was dropped or every session
        cleared meanwhile: that change may be newer than the row."""
        if store is not self._store or changes != self._changes:
            return
        self._entries[token_hash] = (now, user)
        while len(self._entries) > AUTH_SESSION_CACHE_MAX:
            self._entries.popitem(last=False)

    def drop(self, token_hash: str) -> None:
        self._changes += 1
        self._entries.pop(token_hash, None)

    def clear(self) -> None:
        self._changes += 1
        self._entries.clear()


_cache = _SessionCache()


def forget_cached_sessions() -> None:
    """Drop every remembered session: the next request of each reads the database again."""
    _cache.clear()


def account_changes() -> int:
    """Raised by every change that clears the sessions (logout, blocking, a plan change, a deletion): a cache of
    accounts kept elsewhere (middleware/session.py) starts afresh when it moved."""
    return _cache.changes()


def _signed_in(row: Mapping[str, Any]) -> Optional[SignedInUser]:
    if not row.get("space_id"):
        return None  # a login account always has one; refuse rather than serve an empty space
    return SignedInUser(
        user_hash=row["user_hash"], space_id=row["space_id"], email=row["email"], plan=row["plan"],
        status=row["status"], expires_at=int(row["expires_at"]), auth_time=row["auth_time"],
        token_hash=row["token_hash"], provider_session_id=row.get("provider_session_id"),
    )


async def resolve_session(store: MetadataStore, token: Optional[str]) -> Optional[SignedInUser]:
    """The signed-in user of a session cookie, or None (no such session, or expired). Reads only."""
    if not token or len(token) > 4 * AUTH_SESSION_TOKEN_BYTES:
        return None
    token_hash = hash_token(token)
    now = _clock()
    user = _cache.get(store, token_hash, now)
    if user is None:
        changes = _cache.changes()
        row = await asyncio.to_thread(store.get_auth_session, token_hash)
        user = _signed_in(row) if row else None
        if user is None:
            return None
        _cache.put(store, token_hash, user, now, changes)
    if user.expires_at <= now:
        _cache.drop(token_hash)
        return None
    return user


class _Rechecks:
    """When each session was last checked with Clerk (by token hash), the least recent forgotten first, and the checks
    running now. Only the event loop's thread uses it."""

    def __init__(self) -> None:
        self._checked: OrderedDict[str, float] = OrderedDict()
        self._running: set[asyncio.Task] = set()

    def checked(self, token_hash: str, now: float) -> None:
        self._checked[token_hash] = now
        self._checked.move_to_end(token_hash)
        while len(self._checked) > AUTH_SESSION_CACHE_MAX:
            self._checked.popitem(last=False)

    def due(self, token_hash: str, now: float) -> bool:
        last = self._checked.get(token_hash)
        return (last is None or now - last >= AUTH_SESSION_RECHECK_S) and len(self._running) < (
            AUTH_SESSION_RECHECKS_RUNNING_MAX)

    def run(self, coro) -> None:
        task = asyncio.create_task(coro)
        self._running.add(task)
        task.add_done_callback(self._running.discard)


_rechecks = _Rechecks()


def recheck_later(store: MetadataStore, user: SignedInUser) -> None:
    """Ask Clerk about the user's session behind this request, when it is due; returns at once (event loop only)."""
    if not user.provider_session_id or not user.token_hash:
        return
    now = _clock()
    if not _rechecks.due(user.token_hash, now):
        return
    _rechecks.checked(user.token_hash, now)
    _rechecks.run(_recheck(store, user.provider_session_id))


async def _recheck(store: MetadataStore, provider_session_id: str) -> None:
    try:
        session = await clerk_service.fetch_session(provider_session_id)
    except (clerk_service.ClerkUnavailable, ValueError) as exc:
        logger.info("A login session could not be checked with Clerk (%s); it stays", exc)
        return
    if session is not None and session.status == CLERK_SESSION_STATUS_ACTIVE:
        return
    try:
        ended = await asyncio.to_thread(store.delete_auth_sessions_of_provider_session, provider_session_id)
    except Exception as exc:  # noqa: BLE001 - a background task: logged, tried again at the next check
        logger.warning("A login session Clerk ended could not be removed: %s", exc)
        return
    forget_cached_sessions()
    logger.info("Removed %d login session(s) whose Clerk session ended", ended)


def refusal_for_status(status: Optional[str]) -> Optional[ApiError]:
    """Why an account of this status may not be served (blocked, being deleted), or None."""
    if status == USER_STATUS_ACTIVE:
        return None
    if status == USER_STATUS_DELETING:
        return ApiError(403, "This account is being deleted.", API_ERROR_DELETING)
    return ApiError(403, "This account is blocked. Contact the administrator.", API_ERROR_BLOCKED)


def refusal_for(user: SignedInUser) -> Optional[ApiError]:
    """Why a signed-in user may not be served (blocked, being deleted), or None."""
    return refusal_for_status(user.status)


class AuthSessionService:
    def __init__(self, store: MetadataStore, network: Optional[NetworkLimits] = None) -> None:
        self._store = store
        self._network = network or NetworkLimits(store)
        self._on_deletion: Optional[Callable[[str], None]] = None

    def on_account_deletion(self, start: Callable[[str], None]) -> None:
        """``start(user_hash)`` begins removing an account's data (services/account_deletion_service.py); called on
        the event loop when a ``user.deleted`` event marked an account."""
        self._on_deletion = start

    # ── accounts ─────────────────────────────────────────────────────────
    def link_account(self, subject: str, clerk_user: Optional[ClerkUser], network: Optional[str] = None) -> dict:
        """The account of a Clerk user, linked or created in one transaction (rules in the module docstring), with
        its space id. ``clerk_user`` None: Clerk does not know the user, which only a known account survives.
        ``network``: the client address (``client_ip``) for the per-network cap of new accounts; None: no cap. Raises
        ApiError."""
        store = self._store
        with store.transaction():
            user = self._linked_account(subject, clerk_user, network)
            if not user.get("space_id"):  # an old account that never came back since spaces exist
                store.ensure_space_id(user["user_hash"])
                user = store.get_user(user["user_hash"]) or user
            return user

    def _linked_account(self, subject: str, clerk_user: Optional[ClerkUser], network: Optional[str]) -> dict:
        """Inside link_account's transaction."""
        store = self._store
        user = store.get_user_by_identity(AUTH_PROVIDER_CLERK, subject)
        if user is not None:
            if clerk_user is not None:
                self._refresh(user, clerk_user)
                self._raise_to_member(user["user_hash"], clerk_user.email)
            return store.get_user(user["user_hash"]) or user
        email = clerk_user.email if clerk_user is not None else None
        if not email:
            raise ApiError(403, "Verify your email address with the login provider, then sign in again.",
                           API_ERROR_EMAIL_UNVERIFIED)
        in_use = ApiError(409, "This email address belongs to another account.", API_ERROR_EMAIL_IN_USE)
        if _reserved(email):
            raise in_use
        user = store.get_user_by_email(email)
        if user is not None:
            if user["status"] == USER_STATUS_DELETING:  # the email is free again once the deletion is complete
                raise ApiError(403, "This account is being deleted.", API_ERROR_DELETING)
            if store.get_identity_subject(AUTH_PROVIDER_CLERK, user["user_hash"]) is not None:
                raise in_use
            store.add_user_identity(AUTH_PROVIDER_CLERK, subject, user["user_hash"])
            logger.info("Linked a Clerk login to the existing account %s", user["user_hash"])
            self._raise_to_member(user["user_hash"], email)
            return store.get_user(user["user_hash"]) or user
        member = is_member_email(email)
        if is_disposable_email(email):
            logger.info("Sign-up refused: a throwaway email domain")
            raise ApiError(403, "Sign up with a permanent email address. Temporary mailboxes are not accepted.",
                           API_ERROR_EMAIL_NOT_ALLOWED)
        scope = None if member else self._network.scope_of(network)
        self._network.check_signup(scope)
        email_hash = user_hash_for_email(email)
        tombstone = store.get_account_tombstone(email_hash) or {}
        user = store.create_user(
            email, clerk_user.display_name, plan=PLAN_MEMBER if member else PLAN_FREE, space_id=new_space_id(),
            status=USER_STATUS_BLOCKED if tombstone.get("blocked") else USER_STATUS_ACTIVE,
            prior_generations=max(0, int(tombstone.get("generations_used") or 0)
                                  - int(tombstone.get("extra_generations") or 0)),
        )
        store.add_user_identity(AUTH_PROVIDER_CLERK, subject, user["user_hash"])
        self._network.count_signup(scope)
        if tombstone:
            store.delete_account_tombstone(email_hash)  # the new account carries it now
            logger.info("The new account %s took over what a deleted account of its email left", user["user_hash"])
        logger.info("Created the account %s for a new Clerk login", user["user_hash"])
        return user

    def _raise_to_member(self, user_hash: str, verified_email: Optional[str]) -> None:
        """A free, active account whose verified email is at a member domain becomes a member (module docstring).
        Inside a transaction()."""
        store = self._store
        if not verified_email or not is_member_email(verified_email):
            return
        user = store.get_user(user_hash)
        if user is None or user["plan"] != PLAN_FREE or user["status"] != USER_STATUS_ACTIVE:
            return
        if store.has_plan_decision(user_hash):  # an administrator set this account free: that decision stands
            return
        store.set_user_plan(user_hash, PLAN_MEMBER)
        store.delete_access_request(user_hash)
        store.add_admin_log(ADMIN_LOG_MEMBER_EMAIL_DOMAIN, "plan", user_hash, PLAN_FREE, PLAN_MEMBER)
        logger.info("Account %s is a member now: its verified email is at a member domain", user_hash)

    def _refresh(self, user: dict, clerk_user: ClerkUser) -> None:
        """Follow a changed verified email (unless another account has it) and name. Inside a transaction()."""
        store = self._store
        email = clerk_user.email
        if email and email != user["email"] and not _reserved(email):
            if store.get_user_by_email(email) is None:
                store.set_user_email(user["user_hash"], email)
            else:
                logger.warning("Account %s: the new email is held by another account; kept the old one",
                               user["user_hash"])
        if clerk_user.display_name and clerk_user.display_name != user.get("display_name"):
            store.set_user_display_name(user["user_hash"], clerk_user.display_name)

    def refresh_from_clerk(self, subject: str, clerk_user: ClerkUser) -> bool:
        """Refresh the linked account with the user as Clerk holds it; False when no account has this login."""
        with self._store.transaction():
            user = self._store.get_user_by_identity(AUTH_PROVIDER_CLERK, subject)
            if user is None:
                return False
            self._refresh(user, clerk_user)
        forget_cached_sessions()
        return True

    def set_user_status(self, user_hash: str, status: str) -> bool:
        """Block, unblock or mark an account; its sessions are refused from the next request on."""
        changed = self._store.set_user_status(user_hash, status)
        forget_cached_sessions()
        return changed

    def mark_for_deletion(self, user_hash: str) -> bool:
        """Mark an account 'deleting' and end all its sessions, at once in this process (caches cleared): from the next
        request on it is refused with code "deleting". False for an unknown user.

        In the same transaction, an account that was blocked or had used free generations leaves a tombstone keyed by
        its email's hash (module docstring): read now, while the status still says 'blocked'."""
        store = self._store
        with store.transaction():
            user = store.get_user(user_hash)
            if user is not None and user["status"] != USER_STATUS_DELETING:
                blocked = user["status"] == USER_STATUS_BLOCKED
                used = store.count_used_generations(user_hash)
                if blocked or used:
                    store.put_account_tombstone(user_hash_for_email(user["email"]), blocked, used,
                                                int(user.get("extra_generations") or 0))
            marked = store.set_user_status(user_hash, USER_STATUS_DELETING)
        store.delete_auth_sessions_of_user(user_hash)
        forget_cached_sessions()
        return marked

    def begin_account_deletion(self, subject: str) -> Optional[str]:
        """The Clerk user was deleted: mark the account 'deleting' and end its sessions; returns its user_hash.
        ``handle_clerk_event`` then starts the removal of its data (``on_account_deletion``)."""
        user = self._store.get_user_by_identity(AUTH_PROVIDER_CLERK, subject)
        if user is None:
            return None
        self.mark_for_deletion(user["user_hash"])
        logger.info("Account %s marked for deletion (its Clerk user was deleted)", user["user_hash"])
        return user["user_hash"]

    def end_provider_session(self, provider_session_id: str) -> int:
        """A Clerk session was revoked, ended or removed: end ours made from it. Returns how many."""
        ended = self._store.delete_auth_sessions_of_provider_session(provider_session_id)
        forget_cached_sessions()
        return ended

    def note_auth_mode(self, mode: str) -> int:
        """At start-up: record the login mode; when it differs from the last start's, end every login session (a
        cookie made under one mode is no proof under another). Returns how many ended."""
        store = self._store
        with store.transaction():
            previous = store.get_setting(APP_SETTING_AUTH_MODE)
            ended = store.delete_all_auth_sessions() if previous is not None and previous != mode else 0
            store.set_setting(APP_SETTING_AUTH_MODE, mode)
        if ended:
            forget_cached_sessions()
            logger.info("The login mode changed from %s to %s: ended %d login session(s)", previous, mode, ended)
        return ended

    # ── sessions ─────────────────────────────────────────────────────────
    async def sign_in(self, bearer: str, old_token: Optional[str],
                      allow_subject: Optional[Callable[[str], bool]] = None,
                      network: Optional[str] = None) -> tuple[str, dict]:
        """Exchange a Clerk session token for a new session cookie value; returns it with the user's row.
        The browser's previous session (``old_token``) ends. ``allow_subject(clerk user id)``: False refuses the
        exchange with 429 once the token verified, before Clerk is asked anything. ``network``: the client address, for
        the sign-up rules (``link_account``). Raises ApiError."""
        claims = await asyncio.to_thread(clerk_service.verify_token, bearer)
        if claims is None:
            raise ApiError(401, "Your login could not be checked. Sign in again.", API_ERROR_SIGNED_OUT)
        if allow_subject is not None and not allow_subject(claims.subject):
            raise ApiError(429, "Too many sign-ins for this account. Wait a minute, then try again.",
                           API_ERROR_RATE_LIMITED)
        try:
            session = await clerk_service.fetch_session(claims.session_id)
            clerk_user = await clerk_service.fetch_user(claims.subject)
        except clerk_service.ClerkUnavailable as exc:
            logger.warning("Clerk did not answer for a login (%s)", exc)
            raise ApiError(503, "The login service is not reachable. Try again in a moment.",
                           API_ERROR_LOGIN_UNAVAILABLE) from None
        if session is None or not session.active_for(claims.subject):
            logger.info("Login refused: Clerk does not hold the token's session active for its user")
            raise ApiError(401, "Your login has ended. Sign in again.", API_ERROR_SIGNED_OUT)
        known = await asyncio.to_thread(self._store.get_user_by_identity, AUTH_PROVIDER_CLERK, claims.subject)
        if clerk_user is None and known is None:
            raise ApiError(403, "Verify your email address with the login provider, then sign in again.",
                           API_ERROR_EMAIL_UNVERIFIED)
        user = await asyncio.to_thread(self.link_account, claims.subject, clerk_user, network)
        if known is not None and known["plan"] != user["plan"]:  # raised to member: its other sessions say free
            forget_cached_sessions()
        refusal = refusal_for_status(user["status"])
        if refusal is not None:
            raise refusal
        token = secrets.token_urlsafe(AUTH_SESSION_TOKEN_BYTES)
        now = int(_clock())
        age = claims.first_factor_age_min
        auth_time = now - age * _SECONDS_PER_MINUTE if age >= 0 else None
        await asyncio.to_thread(self._replace_session, hash_token(token), user["user_hash"], claims.session_id,
                                now, auth_time, hash_token(old_token) if old_token else None)
        if old_token:
            _cache.drop(hash_token(old_token))
        _rechecks.checked(hash_token(token), _clock())  # Clerk was asked just now
        return token, user

    def _replace_session(self, token_hash: str, user_hash: str, provider_session_id: str, now: int,
                         auth_time: Optional[int], old_hash: Optional[str]) -> None:
        with self._store.transaction():
            self._store.purge_expired_auth_sessions(now)
            if old_hash:
                self._store.delete_auth_session(old_hash)
            self._store.create_auth_session(token_hash, user_hash, provider_session_id,
                                            now + AUTH_SESSION_MAX_AGE_S, auth_time)

    async def sign_out(self, token: Optional[str]) -> None:
        """End the session of this cookie, if any."""
        if not token:
            return
        token_hash = hash_token(token)
        _cache.drop(token_hash)
        await asyncio.to_thread(self._store.delete_auth_session, token_hash)

    async def accept_terms(self, user_hash: str) -> None:
        await asyncio.to_thread(self._store.accept_terms, user_hash)

    # ── webhooks ─────────────────────────────────────────────────────────
    async def handle_clerk_event(self, event_type: object, data: object) -> None:
        """Apply one verified Clerk event. Every handler can run twice (Svix retries) without harm; unknown events
        and events about unknown users change nothing. ``user.updated`` only says that something changed: the user
        is read from Clerk (raises ClerkUnavailable when Clerk does not answer, so the delivery is retried)."""
        if not isinstance(event_type, str) or not isinstance(data, Mapping):
            return
        subject = data.get("id")
        if event_type == "user.updated" and clerk_service.valid_subject(subject):
            known = await asyncio.to_thread(self._store.get_user_by_identity, AUTH_PROVIDER_CLERK, subject)
            clerk_user = await clerk_service.fetch_user(subject) if known is not None else None
            if clerk_user is not None:  # None: Clerk no longer knows the user, whose deletion event follows
                await asyncio.to_thread(self.refresh_from_clerk, subject, clerk_user)
        elif event_type == "user.deleted" and clerk_service.valid_subject(subject):
            user_hash = await asyncio.to_thread(self.begin_account_deletion, subject)
            if user_hash is not None and self._on_deletion is not None:
                self._on_deletion(user_hash)
        elif event_type in ("session.revoked", "session.ended", "session.removed") \
                and clerk_service.valid_session_id(subject):
            await asyncio.to_thread(self.end_provider_session, subject)
