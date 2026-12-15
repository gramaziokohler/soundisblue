"""Identity middleware: who the caller is, and which private space is theirs.

  0. Under ``/api/plugin/`` only: ``Authorization: Bearer <device token>`` of a
     paired Rhino plugin names the token's user (``services/plugin_pairing.py``);
     an unknown or revoked token is refused with 401. ``/api/plugin/pair`` has
     no identity. A bearer token on any other path is ignored.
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
projects. ``user_email`` / ``user_hash`` name the user. The cookie only says
which anonymous user this is. It never holds the space id, which is in the
owner's media addresses and must not work as a credential.
"""

import asyncio
import logging
import os
import secrets

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from config.constants import (
    AUTH_DEV_BYPASS,
    CF_ACCESS_REQUIRE,
    DEV_USER_EMAIL,
    PROJECT_FILES_URL_PREFIX,
    PUBLIC_API_PREFIX,
    SESSION_COOKIE,
    SESSION_COOKIE_LEGACY,
    SESSION_COOKIE_MAX_AGE,
    SESSION_TOKEN_BYTES,
)
from services.access_service import cf_configured, extract_email, extract_loadtest_email
from services.metadata_store import metadata_store
# Rhino plugin device tokens (routers/plugin.py)
from config.constants import PLUGIN_API_PREFIX, PLUGIN_PAIR_PATH
from services.plugin_errors import BUSY as PLUGIN_BUSY, UNAUTHORIZED as PLUGIN_UNAUTHORIZED
from services.plugin_pairing import token_identity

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


def _identify(email: str, display_name: str | None = None) -> tuple[str, str]:
    """``(user_hash, space_id)`` of the user with this email, created on the first visit."""
    user = metadata_store.get_or_create_user(email, display_name)
    return user["user_hash"], user["space_id"] or metadata_store.ensure_space_id(user["user_hash"])


def _bearer_token(request) -> str | None:
    """The device token of a Rhino plugin call; None without ``Authorization: Bearer``."""
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    return token.strip() or None if scheme.lower() == "bearer" else None


async def _plugin_identity(request, token: str):
    """Rhino plugin (``/api/plugin/*`` only): the device token names the user. Refused at once when unknown or
    revoked; never falls back to another identity. Returns a response to send, or None to go on."""
    try:
        identity = await asyncio.to_thread(token_identity, metadata_store, token)  # SQLite may wait on a lock
    except Exception as exc:  # noqa: BLE001 - as below: nobody is served without a verified identity
        logger.exception("Plugin token check failed: %s", exc)
        return JSONResponse({"code": "busy", "detail": PLUGIN_BUSY}, status_code=503)
    if identity is None:
        return JSONResponse({"code": "unauthorized", "detail": PLUGIN_UNAUTHORIZED}, status_code=401)
    request.state.session_id = identity.space_id
    request.state.user_email = identity.email
    request.state.user_hash = identity.user_hash
    request.state.plugin_device = identity
    return None


class SessionMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        request.state.plugin_device = None
        path = request.url.path
        # Rhino plugin: a bearer token counts on /api/plugin/ and nowhere else; `pair` has no identity (the code
        # is the credential). Plugin calls without a token (the browser's codes and devices) go on below.
        if path.startswith(PLUGIN_API_PREFIX) and path != PLUGIN_PAIR_PATH and (token := _bearer_token(request)):
            refused = await _plugin_identity(request, token)
            return refused or await call_next(request)
        # Liveness probe (the local supervisor), media, public share routes and pairing: no identity, no DB, no cookie.
        if path in ("/api/healthz", PLUGIN_PAIR_PATH) or path.startswith(_SKIP_PREFIXES):
            request.state.session_id = ""
            request.state.user_email = None
            request.state.user_hash = None
            return await call_next(request)

        email = None
        if cf_configured():
            email = extract_email(request) or extract_loadtest_email(request)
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
                user_hash, space_id = _identify(email)
            else:
                token = request.cookies.get(SESSION_COOKIE) or request.cookies.get(SESSION_COOKIE_LEGACY)
                if not token:
                    token = new_token = secrets.token_urlsafe(SESSION_TOKEN_BYTES)
                email = f"anon+{token}@local"
                user_hash, space_id = _identify(email, "Anonymous")
        except Exception as exc:  # noqa: BLE001 - whatever fails, nobody is served without a space of their own
            logger.exception("Identity resolution failed: %s", exc)
            return JSONResponse(
                {"detail": "The server could not check who you are. Try again in a moment."}, status_code=503)

        request.state.session_id = space_id
        request.state.user_email = email
        request.state.user_hash = user_hash

        response = await call_next(request)
        if new_token:
            _set_cookie(response, new_token)
        return response
