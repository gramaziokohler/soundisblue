"""Identity middleware: who the caller is, and which private space is theirs.

  1. If Cloudflare Access is configured, verify the Access JWT and use its
     verified ``email`` as the identity (no custom login). An allowlisted
     service token + ``X-Loadtest-User`` header maps to a synthetic load-test
     user instead (see ``LOADTEST_SERVICE_TOKEN_IDS``).
  2. Else if ``AUTH_DEV_BYPASS`` is set, use ``DEV_USER_EMAIL`` (local dev).
  3. Else an anonymous user, ``anon+<token>@local``, named by the
     ``soundisblue_session`` cookie.

Every user has one private space (``users.space_id``: random, so it cannot be
guessed from the email). ``request.state.session_id`` is that space id: the
folder of the user's files, the owner of their jobs and the scope of their
projects. ``user_email`` / ``user_hash`` name the user. ``access_email`` is the
email verified from a Cloudflare Access JWT, and None for every other identity
(anonymous, dev bypass, load-test token): what an administrator check reads
(``access_service.may_change_api_keys``). The cookie only says
which anonymous user this is. It never holds the space id, which is in the
owner's media addresses and must not work as a credential.

The database is off the hot path: the first request of a user looks the ids up in a thread, later ones find them in
memory (``_KnownUsers``), so a writer holding the store's lock never stalls the event loop.
"""

import asyncio
import logging
import os
import secrets
from collections import OrderedDict

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from config.constants import (
    AUTH_DEV_BYPASS,
    CF_ACCESS_REQUIRE,
    DEV_USER_EMAIL,
    IDENTITY_CACHE_MAX_USERS,
    PROJECT_FILES_URL_PREFIX,
    PUBLIC_API_PREFIX,
    SESSION_COOKIE,
    SESSION_COOKIE_LEGACY,
    SESSION_COOKIE_MAX_AGE,
    SESSION_TOKEN_BYTES,
)
from services.access_service import cf_configured, extract_email, extract_loadtest_email
from services.metadata_store import MetadataStore, metadata_store

logger = logging.getLogger(__name__)

_COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "true").lower() in ("true", "1", "yes")

# Static/media routes never need identity and are hit many times per page — skip
# all DB work and cookie writes for them. Public share routes (`/api/public`) are
# reached by anonymous embeds without an Access JWT, so they skip it too.
_SKIP_PREFIXES = ("/static", PROJECT_FILES_URL_PREFIX, PUBLIC_API_PREFIX)


def _set_cookie(response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        httponly=True,
        secure=_COOKIE_SECURE,
        samesite="lax",
        max_age=SESSION_COOKIE_MAX_AGE,
    )


class _KnownUsers:
    """``(user_hash, space_id)`` of the users this process has seen, by email, the least recent dropped first.

    A user's space id never changes once set, so an entry needs no expiry. The entries are facts of one database:
    a store opened on another file (tests) starts the cache afresh. Only the event loop's thread reads and writes it.
    """

    def __init__(self) -> None:
        self._store: MetadataStore | None = None
        self._ids: OrderedDict[str, tuple[str, str]] = OrderedDict()

    def get(self, store: MetadataStore, email: str) -> tuple[str, str] | None:
        if store is not self._store:
            self._store, self._ids = store, OrderedDict()
            return None
        ids = self._ids.get(email)
        if ids is not None:
            self._ids.move_to_end(email)
        return ids

    def put(self, store: MetadataStore, email: str, ids: tuple[str, str]) -> None:
        if store is not self._store:
            return  # the store was replaced while the lookup ran
        self._ids[email] = ids
        while len(self._ids) > IDENTITY_CACHE_MAX_USERS:
            self._ids.popitem(last=False)


_known_users = _KnownUsers()


def _look_up(store: MetadataStore, email: str, display_name: str | None) -> tuple[str, str]:
    """``(user_hash, space_id)`` of the user with this email, created on the first visit. Blocks on the store's lock."""
    user = store.get_or_create_user(email, display_name)
    return user["user_hash"], user["space_id"] or store.ensure_space_id(user["user_hash"])


async def _identify(email: str, display_name: str | None = None) -> tuple[str, str]:
    """``(user_hash, space_id)``: from memory for a known user, else from the database in a thread, so a slow writer
    holding the store's lock never stalls the event loop."""
    store = metadata_store
    known = _known_users.get(store, email)
    if known is not None:
        return known
    user_hash, space_id = await asyncio.to_thread(_look_up, store, email, display_name)
    if space_id:
        _known_users.put(store, email, (user_hash, space_id))
    return user_hash, space_id


class SessionMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        # Liveness probe (the local supervisor), media and public share routes: no identity, no DB, no cookie.
        if request.url.path == "/api/healthz" or request.url.path.startswith(_SKIP_PREFIXES):
            request.state.session_id = ""
            request.state.user_email = None
            request.state.user_hash = None
            request.state.access_email = None
            return await call_next(request)

        email = None
        access_email = None
        if cf_configured():
            access_email = extract_email(request)
            email = access_email or extract_loadtest_email(request)
            if not email:
                # Diagnostic: Cloudflare is configured but this request carried
                # no verifiable Access token (missing/expired/rotated/clock-skew
                # rejected, or the origin was hit directly). We fall back to the
                # anonymous session unless enforcement is on — logging makes that
                # silent degradation visible.
                logger.info(
                    "Cloudflare Access configured but no verifiable token on %s — anonymous fallback",
                    request.url.path,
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
                user_hash, space_id = await _identify(email)
            else:
                token = request.cookies.get(SESSION_COOKIE) or request.cookies.get(SESSION_COOKIE_LEGACY)
                if not token:
                    token = new_token = secrets.token_urlsafe(SESSION_TOKEN_BYTES)
                email = f"anon+{token}@local"
                user_hash, space_id = await _identify(email, "Anonymous")
        except Exception as exc:  # noqa: BLE001 - whatever fails, nobody is served without a space of their own
            logger.exception("Identity resolution failed: %s", exc)
            return JSONResponse(
                {"detail": "The server could not check who you are. Try again in a moment."}, status_code=503)

        request.state.session_id = space_id
        request.state.user_email = email
        request.state.user_hash = user_hash
        request.state.access_email = access_email

        response = await call_next(request)
        if new_token:
            _set_cookie(response, new_token)
        return response
