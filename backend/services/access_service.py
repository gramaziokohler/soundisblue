"""Cloudflare Access JWT verification.

Cloudflare Access authenticates users by email before forwarding the request to
the origin and attaches a signed JWT (``Cf-Access-Jwt-Assertion`` header, and
``CF_Authorization`` cookie). We verify that JWT against the team's JWKS and use
the ``email`` claim as the user identity — so the user never re-types their
email and no custom login flow is needed.

Requires ``PyJWT[crypto]``. When Cloudflare is not configured this module
returns ``None`` (the caller falls back to the anonymous session cookie), so
local development without Cloudflare keeps working. Verifying may download the
team's keys (services/jwks_cache.py: at most one download per interval, whatever
key id a token names), so the middleware calls ``extract_email`` in a thread.
"""

import logging
import os
import re
import sys
import threading
from typing import Optional

from config.constants import (
    ADMIN_EMAILS_ENV,
    AUTH_DEV_BYPASS,
    AUTH_MODE_CLERK,
    AUTH_MODE_CLOUDFLARE,
    AUTH_MODE_DEV,
    AUTH_MODE_ENV,
    AUTH_MODES,
    CF_ACCESS_AUD,
    CF_ACCESS_COOKIE,
    CF_ACCESS_JWT_HEADER,
    CF_ACCESS_JWT_LEEWAY_S,
    CF_ACCESS_JWKS_CACHE_TTL_S,
    CF_ACCESS_JWKS_TIMEOUT_S,
    CF_ACCESS_TEAM_DOMAIN,
    DEV_USER_EMAIL,
    LOADTEST_EMAIL_DOMAIN,
    LOADTEST_SERVICE_TOKEN_IDS,
    LOADTEST_USER_HEADER,
    LOADTEST_USER_ID_PATTERN,
)
from services import clerk_service
from services.jwks_cache import KeySet

try:  # PyJWT is optional at import time so the app still boots without it.
    import jwt

    _JWT_AVAILABLE = True
except Exception:  # pragma: no cover - exercised only when the dep is missing
    jwt = None  # type: ignore[assignment]
    _JWT_AVAILABLE = False


logger = logging.getLogger(__name__)

_jwks_client = None
_jwks_lock = threading.Lock()


def cf_configured() -> bool:
    """True when Cloudflare Access enforcement is enabled via env."""
    return bool(CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD)


def admin_emails() -> frozenset[str]:
    """The administrators' emails, lower case, from ``ADMIN_EMAILS`` as it is now (comma-separated)."""
    return frozenset(e.strip().lower() for e in os.environ.get(ADMIN_EMAILS_ENV, "").split(",") if e.strip())


def auth_mode() -> str:
    """The login mode (``AUTH_MODE``, read now): "cloudflare", "clerk" or "dev". Unset: "cloudflare" when Access is
    configured, else "dev". Any other value raises, so nothing is served under a mode nobody chose (the start-up check
    ``check_auth_config`` refuses it first)."""
    raw = os.environ.get(AUTH_MODE_ENV, "").strip().lower()
    if not raw:
        return AUTH_MODE_CLOUDFLARE if cf_configured() else AUTH_MODE_DEV
    if raw not in AUTH_MODES:
        raise RuntimeError(f"{AUTH_MODE_ENV} has an unknown value; use one of {', '.join(AUTH_MODES)}")
    return raw


def implicit_dev_mode() -> bool:
    """AUTH_MODE unset and Cloudflare Access not configured: dev mode nobody chose. It serves this computer only
    (middleware/session.py answers 403 "not_local" to anything else); AUTH_MODE=dev serves other devices too."""
    return not os.environ.get(AUTH_MODE_ENV, "").strip() and not cf_configured()


def check_auth_config() -> str:
    """The mode the API runs in; raises RuntimeError (the API does not start) when its settings are wrong.

    Clerk mode needs every Clerk setting, well formed; the message names the setting, never its value. Clerk wins over
    a configured Cloudflare Access, whose token then only backs up the administrator check (``is_admin``). An
    explicit dev mode is refused while Access is configured: dev lets anyone change the server's API keys.
    """
    mode = auth_mode()
    if mode == AUTH_MODE_CLERK:
        problems = clerk_service.settings_problems()
        if problems:
            raise RuntimeError(f"{AUTH_MODE_ENV}=clerk cannot start: " + "; ".join(problems))
    elif mode == AUTH_MODE_DEV and cf_configured():
        raise RuntimeError(
            f"{AUTH_MODE_ENV}=dev while CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are set: dev mode lets anyone change "
            f"the server's API keys. Use {AUTH_MODE_ENV}=cloudflare (or unset it), or remove the Access settings."
        )
    if implicit_dev_mode():
        print(f"[auth] {AUTH_MODE_ENV} is not set and Cloudflare Access is not configured: local development mode, "
              f"which answers requests of this computer only (http://localhost). Set {AUTH_MODE_ENV}=dev to test from "
              f"other devices, or {AUTH_MODE_ENV}=clerk / cloudflare for a public server.", file=sys.stderr, flush=True)
    return mode


def api_docs_settings() -> dict[str, Optional[str]]:
    """FastAPI's interactive docs and schema (/docs, /redoc, /openapi.json): served in dev mode only, because they
    list every route to anyone who asks. The keyword arguments of ``FastAPI(...)`` for the mode the API starts in."""
    if auth_mode() == AUTH_MODE_DEV:
        return {"docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}
    return {"docs_url": None, "redoc_url": None, "openapi_url": None}


def _admin(email: Optional[str]) -> bool:
    return bool(email) and str(email).strip().lower() in admin_emails()


def is_admin(request) -> bool:
    """Whether the caller is an administrator: their *verified* email is in ``ADMIN_EMAILS``.

    cloudflare  the email verified from the Access JWT (``request.state.access_email``); the anonymous fallback and
                load-test tokens have none.
    clerk       the account's email (verified by Clerk before it was linked or changed); when Access is configured
                too, the request must also carry a valid Access JWT whose email is an administrator.
    dev         the dev bypass user, when ``AUTH_DEV_BYPASS`` is on; an anonymous browser never.
    """
    state = request.state
    mode = auth_mode()
    if mode == AUTH_MODE_CLERK:
        if not _admin(getattr(state, "user_email", None)):
            return False
        return not cf_configured() or _admin(extract_email(request))
    if mode == AUTH_MODE_CLOUDFLARE:
        return _admin(getattr(state, "access_email", None))
    email = getattr(state, "user_email", None)
    return AUTH_DEV_BYPASS and email == DEV_USER_EMAIL and _admin(email)


def may_change_api_keys(request) -> bool:
    """Whether the caller may replace the server's API keys (POST /api/tokens): everyone in dev mode (local
    development), else only an administrator (``is_admin``). Never decided by what the request claims, and never
    opened by the mere absence of Cloudflare Access."""
    if auth_mode() == AUTH_MODE_DEV:
        return True
    return is_admin(request)


def _get_jwks_client() -> KeySet:
    global _jwks_client
    if _jwks_client is None:
        with _jwks_lock:
            if _jwks_client is None:
                _jwks_client = KeySet(f"https://{CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs",
                                      CF_ACCESS_JWKS_CACHE_TTL_S, CF_ACCESS_JWKS_TIMEOUT_S)
    return _jwks_client


def _verify_cf_claims(token: str) -> Optional[dict]:
    """Verify a Cloudflare Access JWT and return its claims.

    Checks the signature (RS256 via the team JWKS), issuer, audience, and
    expiry. Returns ``None`` on any failure.
    """
    if not _JWT_AVAILABLE:
        logger.error("PyJWT is not installed — cannot verify Cloudflare Access tokens.")
        return None
    if not token:
        return None

    try:
        signing_key = _get_jwks_client().signing_key(token)
        return jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=CF_ACCESS_AUD,
            issuer=f"https://{CF_ACCESS_TEAM_DOMAIN}",
            # Tolerate a small origin<->Cloudflare clock skew: without it a
            # freshly issued token (nbf/iat in the "near future" relative to a
            # lagging origin clock) is rejected, and the request silently falls
            # back to an anonymous session.
            leeway=CF_ACCESS_JWT_LEEWAY_S,
            options={"require": ["exp", "iss", "aud"]},
        )
    except Exception as exc:  # noqa: BLE001 - any verification failure is a reject
        logger.warning("Cloudflare Access JWT rejected: %s", exc)
        return None


def verify_cf_jwt(token: str) -> Optional[str]:
    """Verify a Cloudflare Access JWT and return the lower-cased email."""
    claims = _verify_cf_claims(token)
    if claims is None:
        return None

    email = str(claims.get("email") or "").strip().lower()
    if not email:
        logger.warning(
            "Cloudflare Access JWT verified but has no `email` claim (claims: %s)",
            sorted(claims.keys()),
        )
        return None
    return email


def extract_email(request) -> Optional[str]:
    """Pull + verify the email from the CF header (preferred) or cookie.

    The header is only trustworthy when the origin is reachable *solely* through
    Cloudflare (Tunnel / Authenticated Origin Pulls). The JWT signature check
    still protects against forged headers if the origin is ever exposed.

    Both sources are tried: a stale/invalid ``Cf-Access-Jwt-Assertion`` header
    must not mask a valid ``CF_Authorization`` cookie (and vice versa). This is
    the difference between resolving the real user and silently degrading to an
    anonymous session when a browser returns from a new network/IP with only one
    of the two credentials refreshed.
    """
    for source, token in (
        ("header", request.headers.get(CF_ACCESS_JWT_HEADER)),
        ("cookie", request.cookies.get(CF_ACCESS_COOKIE)),
    ):
        if not token:
            continue
        email = verify_cf_jwt(token)
        if email:
            return email
        logger.info("Cloudflare Access %s token present but not verifiable", source)
    return None


def extract_loadtest_email(request) -> Optional[str]:
    """Map an allowlisted Access *service token* to a synthetic load-test user.

    Only active when ``LOADTEST_SERVICE_TOKEN_IDS`` is set. The JWT must verify,
    carry no ``email`` (i.e. be a service token), have its ``common_name`` in the
    allowlist, and the request must name a valid user id in
    ``X-Loadtest-User``. Returns ``loadtest-<id>@loadtest.local`` or ``None``.
    """
    if not LOADTEST_SERVICE_TOKEN_IDS:
        return None
    user_id = request.headers.get(LOADTEST_USER_HEADER) or ""
    if not re.match(LOADTEST_USER_ID_PATTERN, user_id):
        return None

    for token in (
        request.headers.get(CF_ACCESS_JWT_HEADER),
        request.cookies.get(CF_ACCESS_COOKIE),
    ):
        if not token:
            continue
        claims = _verify_cf_claims(token)
        if not claims or claims.get("email"):
            continue
        if str(claims.get("common_name") or "") in LOADTEST_SERVICE_TOKEN_IDS:
            return f"loadtest-{user_id.lower()}@{LOADTEST_EMAIL_DOMAIN}"
    return None
