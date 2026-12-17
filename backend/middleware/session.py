"""Identity middleware: who the caller is, and which private space is theirs.

The login mode (``access_service.auth_mode``) decides who the caller is:

* ``clerk``: our login session. The ``soundisblue_auth`` cookie (made by POST /api/auth/session from a Clerk login,
  ``services/auth_session_service.py``) names the user; without a valid one the answer is 401 "signed_out", never an
  anonymous user. A blocked account gets 403 "blocked", one being deleted 403 "deleting". Every request that changes
  something (not GET/HEAD/OPTIONS) needs an ``Origin`` in ``CLERK_AUTHORIZED_PARTIES`` (403 "bad_origin"), and a
  signed-in user's changes are rate limited (429 "rate_limited"; saving the scene, upload parts and mesh reads are
  not counted). Open without a session: /api/healthz, /api/public/…, and POST /api/auth/session, /api/auth/logout,
  /api/webhooks/clerk; a path matches exactly or by whole segments ("/api/publicity" is not public). A served session
  is checked with Clerk again now and then, behind the request (``auth_session_service.recheck_later``).
* ``cloudflare`` and ``dev`` (as before accounts existed):
  1. If Cloudflare Access is configured, verify the Access JWT and use its verified ``email`` as the identity. An
     allowlisted service token + ``X-Loadtest-User`` header maps to a synthetic load-test user instead
     (see ``LOADTEST_SERVICE_TOKEN_IDS``).
  2. Else if ``AUTH_DEV_BYPASS`` is set, use ``DEV_USER_EMAIL`` (local dev).
  3. Else an anonymous user, ``anon+<token>@local``, named by the ``soundisblue_session`` cookie.
  AUTH_MODE unset without Access (an implicit dev mode) answers this computer only: anything else gets 403
  "not_local" (``utils/client_address.request_is_local``); AUTH_MODE=dev, set on purpose, serves other devices.
  The Clerk webhook path gets no identity in these modes either (its signature is its credential).

Every user has one private space (``users.space_id``: random, so it cannot be guessed from the email).
``request.state.session_id`` is that space id: the folder of the user's files, the owner of their jobs and the scope
of their projects. ``user_email`` / ``user_hash`` name the user; ``plan``, ``user_status`` and ``auth_age_s`` (seconds
since the login's first factor, None when unknown: only clerk mode knows it) describe the account; outside clerk mode
everyone is a member, and a blocked account (or one being deleted) is refused like in clerk mode. ``access_email`` is the email verified from a Cloudflare Access JWT, and None for every
other identity: what the administrator check of cloudflare mode reads (``access_service.is_admin``). The cookies only
say which session or anonymous user this is. They never hold the space id, which is in the owner's media addresses
and must not work as a credential.

Media (/static, /project-files): in clerk and cloudflare modes they need the identity too, and the mounts
(``middleware/static_files.py``) serve a file only to the space it belongs to. Resolving a media request never writes:
an unknown anonymous cookie gets no user. In dev mode they stay open, because the dev frontend fetches them from
another port without the cookie.

``still_signed_in`` asks again, for a response that lasts (the event stream), whether its caller may still be served.

The database is off the hot path: the first request of a user looks the ids up in a thread, later ones find them in
memory (``_KnownUsers``, and the session cache of ``auth_session_service``), so a writer holding the store's lock
never stalls the event loop.
"""

import asyncio
import logging
import re
import secrets
from collections import OrderedDict
from typing import Optional

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from config.constants import (
    API_ERROR_BAD_ORIGIN,
    API_ERROR_IDENTITY_UNAVAILABLE,
    API_ERROR_NOT_LOCAL,
    API_ERROR_RATE_LIMITED,
    API_ERROR_SIGNED_OUT,
    AUTH_COOKIE,
    AUTH_DEV_BYPASS,
    AUTH_LOGOUT_PATH,
    AUTH_MODE_CLERK,
    AUTH_MODE_DEV,
    AUTH_RATE_MAX_CLIENTS,
    AUTH_RATE_WINDOW_S,
    AUTH_SAFE_METHODS,
    AUTH_SESSION_PATH,
    CF_ACCESS_REQUIRE,
    CLERK_WEBHOOK_PATH,
    COOKIE_SECURE,
    DEV_USER_EMAIL,
    HEALTHZ_PATH,
    IDENTITY_CACHE_MAX_USERS,
    PLAN_MEMBER,
    PROJECT_FILES_URL_PREFIX,
    PUBLIC_API_PREFIX,
    SESSION_COOKIE,
    SESSION_COOKIE_LEGACY,
    SESSION_COOKIE_MAX_AGE,
    SESSION_TOKEN_BYTES,
    STATIC_MOUNT_PATH,
    USER_CHANGE_RATE_EXEMPT,
    USER_CHANGE_RATE_GLOBAL,
    USER_CHANGE_RATE_PER_USER,
    USER_STATUS_ACTIVE,
)
from services.access_service import auth_mode, cf_configured, extract_email, extract_loadtest_email, implicit_dev_mode
from services.api_errors import api_error_response
from services.auth_session_service import (
    account_changes,
    recheck_later,
    refusal_for,
    refusal_for_status,
    resolve_session,
)
from services.clerk_service import authorized_parties
from services.metadata_store import MetadataStore, metadata_store
from services.rate_limiter import ClientRateLimiter
from utils.client_address import request_is_local

logger = logging.getLogger(__name__)

_MEDIA_PREFIXES = (STATIC_MOUNT_PATH, PROJECT_FILES_URL_PREFIX)
# POST only: reachable without a session in clerk mode (signing in, signing out, Clerk's events).
_SIGN_IN_PATHS = frozenset({AUTH_SESSION_PATH, AUTH_LOGOUT_PATH, CLERK_WEBHOOK_PATH})
_CHANGE_RATE_EXEMPT = tuple((method, re.compile(pattern)) for method, pattern in USER_CHANGE_RATE_EXEMPT)
_user_limiter = ClientRateLimiter(
    per_client=USER_CHANGE_RATE_PER_USER,
    overall=USER_CHANGE_RATE_GLOBAL,
    window_s=AUTH_RATE_WINDOW_S,
    max_clients=AUTH_RATE_MAX_CLIENTS,
)


def _plain(path: str) -> bool:
    """A path without dot segments, empty segments or backslashes: only such a path can match a public prefix."""
    return "\\" not in path and not any(seg in ("", ".", "..") for seg in path.split("/")[1:])


def _under(path: str, prefix: str) -> bool:
    """``path`` is ``prefix`` or below it by whole segments."""
    return _plain(path) and (path == prefix or path.startswith(prefix + "/"))


def _is_media(path: str) -> bool:
    return any(path == prefix or path.startswith(prefix + "/") for prefix in _MEDIA_PREFIXES)


def _set_cookie(response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        max_age=SESSION_COOKIE_MAX_AGE,
    )


def _set_identity(request, space_id: str, email: Optional[str], user_hash: Optional[str],
                  access_email: Optional[str] = None, plan: Optional[str] = None, status: Optional[str] = None,
                  auth_age_s: Optional[int] = None) -> None:
    state = request.state
    state.session_id = space_id
    state.user_email = email
    state.user_hash = user_hash
    state.access_email = access_email
    state.plan = plan
    state.user_status = status
    state.auth_age_s = auth_age_s


def _no_identity(request) -> None:
    _set_identity(request, "", None, None)


class _KnownUsers:
    """``(user_hash, space_id, status)`` of the users this process has seen, by email, the least recent dropped first.

    A user's space id never changes once set; its status changes only through this process (an administrator,
    services/auth_session_service.py), which moves ``account_changes()`` and so empties this cache. The entries are
    facts of one database: a store opened on another file (tests) starts the cache afresh. Only the event loop's
    thread reads and writes it.
    """

    def __init__(self) -> None:
        self._store: MetadataStore | None = None
        self._changes = -1
        self._ids: OrderedDict[str, tuple[str, str, str]] = OrderedDict()

    def get(self, store: MetadataStore, email: str) -> tuple[str, str, str] | None:
        if store is not self._store or account_changes() != self._changes:
            self._store, self._changes, self._ids = store, account_changes(), OrderedDict()
            return None
        ids = self._ids.get(email)
        if ids is not None:
            self._ids.move_to_end(email)
        return ids

    def put(self, store: MetadataStore, email: str, ids: tuple[str, str, str], changes: int) -> None:
        if store is not self._store or changes != self._changes:
            return  # the store was replaced, or an account changed, while the lookup ran
        self._ids[email] = ids
        while len(self._ids) > IDENTITY_CACHE_MAX_USERS:
            self._ids.popitem(last=False)


_known_users = _KnownUsers()


def _look_up(store: MetadataStore, email: str, display_name: str | None) -> tuple[str, str, str]:
    """``(user_hash, space_id, status)`` of the user with this email, created on the first visit. Blocks on the
    store's lock."""
    user = store.get_or_create_user(email, display_name)
    return user["user_hash"], user["space_id"] or store.ensure_space_id(user["user_hash"]), user["status"]


def _find(store: MetadataStore, email: str) -> tuple[str, str, str] | None:
    """``(user_hash, space_id, status)`` of an existing user with a space; writes nothing (media requests)."""
    user = store.get_user_by_email(email)
    return (user["user_hash"], user["space_id"], user["status"]) if user and user["space_id"] else None


async def _identify(email: str, display_name: str | None = None,
                    create: bool = True) -> tuple[str, str, str] | None:
    """``(user_hash, space_id, status)``: from memory for a known user, else from the database in a thread, so a
    slow writer holding the store's lock never stalls the event loop. ``create=False``: None for a user not in the
    database."""
    store = metadata_store
    known = _known_users.get(store, email)
    if known is not None:
        return known
    changes = account_changes()
    if create:
        ids = await asyncio.to_thread(_look_up, store, email, display_name)
    else:
        ids = await asyncio.to_thread(_find, store, email)
    if ids and ids[1]:
        _known_users.put(store, email, ids, changes)
    return ids


async def still_signed_in(request) -> bool:
    """For a response that lasts (the event stream): may the caller of ``request`` still be served? Its session or
    account is read again through the caches (no database read unless something changed), and must still name the
    same space and be active. A lookup that fails answers True: a busy database ends no stream."""
    space_id = getattr(request.state, "session_id", "")
    try:
        if auth_mode() == AUTH_MODE_CLERK:
            user = await resolve_session(metadata_store, request.cookies.get(AUTH_COOKIE))
            return user is not None and user.space_id == space_id and refusal_for(user) is None
        email = getattr(request.state, "user_email", None)
        ids = await _identify(email, create=False) if email else None
        return ids is not None and ids[1] == space_id and refusal_for_status(ids[2]) is None
    except Exception as exc:  # noqa: BLE001 - see the docstring
        logger.warning("Could not check a long response's caller again: %s", exc)
        return True


def _unavailable() -> JSONResponse:
    return api_error_response(
        503, "The server could not check who you are. Try again in a moment.", API_ERROR_IDENTITY_UNAVAILABLE)


def _change_counted(method: str, path: str) -> bool:
    return method not in AUTH_SAFE_METHODS and not any(
        method == m and pattern.match(path) for m, pattern in _CHANGE_RATE_EXEMPT)


class SessionMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        mode = auth_mode()
        if mode == AUTH_MODE_CLERK:
            return await self._clerk(request, call_next)

        if implicit_dev_mode() and not request_is_local(request):
            return api_error_response(
                403, "This server runs in local development mode and answers this computer only. Set AUTH_MODE=dev "
                "to test from other devices.", API_ERROR_NOT_LOCAL)

        path = request.scope.get("path", "")
        media = _is_media(path)
        # Liveness probe (the local supervisor) and public share routes: no identity, no DB, no cookie. Media too in
        # dev mode (see the module docstring).
        # Clerk's webhook carries its own credential (the Svix signature) in every mode: no identity, no cookie.
        if (path == HEALTHZ_PATH or path == CLERK_WEBHOOK_PATH or _under(path, PUBLIC_API_PREFIX)
                or (media and mode == AUTH_MODE_DEV)):
            _no_identity(request)
            return await call_next(request)

        email = None
        access_email = None
        if cf_configured():
            # In a thread: verifying may download the team's keys (services/jwks_cache.py)
            access_email = await asyncio.to_thread(extract_email, request)
            email = access_email or await asyncio.to_thread(extract_loadtest_email, request)
            if not email:
                # Diagnostic: Cloudflare is configured but this request carried
                # no verifiable Access token (missing/expired/rotated/clock-skew
                # rejected, or the origin was hit directly). We fall back to the
                # anonymous session unless enforcement is on — logging makes that
                # silent degradation visible.
                logger.info(
                    "Cloudflare Access configured but no verifiable token on %s — anonymous fallback",
                    path,
                )
                if CF_ACCESS_REQUIRE:
                    # Access is enforced but this request carries no valid token.
                    # Reject defensively if the origin is ever hit directly.
                    return JSONResponse(
                        {"detail": "Not authenticated (Cloudflare Access)"},
                        status_code=401,
                    )
        elif AUTH_DEV_BYPASS:
            email = DEV_USER_EMAIL

        new_token = None
        try:
            if email:
                ids = await _identify(email, create=not media)
            else:
                token = request.cookies.get(SESSION_COOKIE) or request.cookies.get(SESSION_COOKIE_LEGACY)
                if not token and not media:
                    token = new_token = secrets.token_urlsafe(SESSION_TOKEN_BYTES)
                email = f"anon+{token}@local" if token else None
                ids = await _identify(email, "Anonymous", create=not media) if email else None
        except Exception as exc:  # noqa: BLE001 - whatever fails, nobody is served without a space of their own
            logger.exception("Identity resolution failed: %s", exc)
            return _unavailable()

        if ids is None:  # media of a user this server does not know: the mounts answer 404
            _no_identity(request)
            return await call_next(request)
        user_hash, space_id, status = ids
        refusal = refusal_for_status(status)
        if refusal is not None:  # blocked by an administrator, or being deleted
            return api_error_response(refusal.status_code, str(refusal.detail), refusal.code)
        _set_identity(request, space_id, email, user_hash, access_email, PLAN_MEMBER, USER_STATUS_ACTIVE)

        response = await call_next(request)
        if new_token:
            _set_cookie(response, new_token)
        return response

    async def _clerk(self, request, call_next):
        path = request.scope.get("path", "")
        method = request.method.upper()
        public = _under(path, PUBLIC_API_PREFIX)
        if method not in AUTH_SAFE_METHODS and not public and path != CLERK_WEBHOOK_PATH:
            if request.headers.get("origin") not in authorized_parties():
                return api_error_response(
                    403, "This request did not come from the app's own pages.", API_ERROR_BAD_ORIGIN)
        if path == HEALTHZ_PATH or public or (method == "POST" and path in _SIGN_IN_PATHS):
            _no_identity(request)
            return await call_next(request)

        try:
            user = await resolve_session(metadata_store, request.cookies.get(AUTH_COOKIE))
        except Exception as exc:  # noqa: BLE001 - whatever fails, nobody is served without a space of their own
            logger.exception("Session lookup failed: %s", exc)
            return _unavailable()
        if user is None:
            return api_error_response(401, "Sign in to continue.", API_ERROR_SIGNED_OUT)
        refusal = refusal_for(user)
        if refusal is not None:
            return api_error_response(refusal.status_code, str(refusal.detail), refusal.code)
        recheck_later(metadata_store, user)  # asks Clerk again now and then, behind this request
        if _change_counted(method, path) and not _user_limiter.allow(user.user_hash):
            return api_error_response(
                429, "Too many changes in a short time. Wait a moment, then try again.", API_ERROR_RATE_LIMITED)

        _set_identity(request, user.space_id, user.email, user.user_hash, None, user.plan, user.status,
                      user.auth_age_s())
        return await call_next(request)
