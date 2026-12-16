"""Clerk, the login provider of ``AUTH_MODE=clerk``: session tokens, users, webhook signatures.

* ``verify_token``: a Clerk session token (a 60 s RS256 JWT) is checked against the instance's JWKS
  (``CLERK_ISSUER`` + ``/.well-known/jwks.json``): signature with RS256 only, exact issuer, ``exp``/``nbf``/``iat``
  with ``CLERK_JWT_LEEWAY_S``, ``azp`` (the page that asked for it) in ``CLERK_AUTHORIZED_PARTIES``, no pending
  session task. It blocks on the JWKS download the first time: call it in a thread.
* ``fetch_user`` / ``delete_user``: Clerk's Backend API with ``CLERK_SECRET_KEY``. Only a *verified* primary email
  counts as the user's email.
* ``fetch_session``: the session a token names, as Clerk holds it now (its user, and whether it is still active): a
  token lives 60 s, so one of a session revoked seconds ago still verifies.
* ``verify_webhook``: the Svix signature of a webhook, checked by hand (HMAC-SHA256, constant-time compare,
  ``CLERK_WEBHOOK_TOLERANCE_S``).

Settings are read from the environment when used and never logged, nor are tokens.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import logging
import os
import re
import threading
import time
from dataclasses import dataclass
from typing import Mapping, Optional
from urllib.parse import urlsplit

import httpx
import jwt
from jwt import PyJWKClient

from config.constants import (
    CLERK_API_BASE_URL,
    CLERK_API_TIMEOUT_S,
    CLERK_AUTHORIZED_PARTIES_ENV,
    CLERK_EMAIL_VERIFIED,
    CLERK_ISSUER_ENV,
    CLERK_JWKS_CACHE_TTL_S,
    CLERK_JWKS_PATH,
    CLERK_JWKS_TIMEOUT_S,
    CLERK_JWT_ALGORITHMS,
    CLERK_JWT_LEEWAY_S,
    CLERK_JWT_REQUIRED_CLAIMS,
    CLERK_PUBLISHABLE_KEY_ENV,
    CLERK_REQUIRED_ENV,
    CLERK_SECRET_KEY_ENV,
    CLERK_SESSION_ID_PATTERN,
    CLERK_SESSION_STATUS_ACTIVE,
    CLERK_SESSION_STATUS_PENDING,
    CLERK_TOKEN_MAX_CHARS,
    CLERK_USER_ID_PATTERN,
    CLERK_WEBHOOK_SECRET_ENV,
    CLERK_WEBHOOK_TOLERANCE_S,
    SVIX_ID_HEADER,
    SVIX_SECRET_PREFIX,
    SVIX_SIGNATURE_HEADER,
    SVIX_SIGNATURE_VERSION,
    SVIX_TIMESTAMP_HEADER,
)

logger = logging.getLogger(__name__)

_USER_ID = re.compile(CLERK_USER_ID_PATTERN)
_SESSION_ID = re.compile(CLERK_SESSION_ID_PATTERN)
_SVIX_ID_MAX_CHARS = 256

# One JWKS client per issuer: it keeps the keys for CLERK_JWKS_CACHE_TTL_S.
_jwks_clients: dict[str, PyJWKClient] = {}
_jwks_lock = threading.Lock()


class ClerkUnavailable(Exception):
    """Clerk's Backend API did not answer as expected (network, 5xx, rate limit)."""


@dataclass(frozen=True)
class ClerkClaims:
    subject: str  # Clerk user id, user_…
    session_id: str  # Clerk session id, sess_…
    first_factor_age_min: int  # minutes since the password/OAuth step of the login; -1: unknown (never "fresh")


@dataclass(frozen=True)
class ClerkSession:
    user_id: str  # Clerk user id, user_…
    status: str  # "active", "revoked", "ended", "expired", "removed", "abandoned", "replaced", "pending"

    def active_for(self, subject: str) -> bool:
        return self.status == CLERK_SESSION_STATUS_ACTIVE and self.user_id == subject


@dataclass(frozen=True)
class ClerkUser:
    email: Optional[str]  # the primary address, lower case, only when Clerk verified it
    display_name: Optional[str]


# ── settings ─────────────────────────────────────────────────────────────
def _setting(name: str) -> str:
    return os.environ.get(name, "").strip()


def issuer() -> str:
    return _setting(CLERK_ISSUER_ENV)


def publishable_key() -> str:
    """The key the browser's Clerk library starts with (public by design)."""
    return _setting(CLERK_PUBLISHABLE_KEY_ENV)


def authorized_parties() -> frozenset[str]:
    """The exact origins (scheme://host[:port]) whose pages may use a token or change anything."""
    return frozenset(p.strip() for p in _setting(CLERK_AUTHORIZED_PARTIES_ENV).split(",") if p.strip())


def _is_origin(value: str) -> bool:
    parts = urlsplit(value)
    return (parts.scheme in ("http", "https") and bool(parts.netloc) and "@" not in parts.netloc
            and value == f"{parts.scheme}://{parts.netloc}")


def _webhook_key() -> Optional[bytes]:
    secret = _setting(CLERK_WEBHOOK_SECRET_ENV)
    if not secret.startswith(SVIX_SECRET_PREFIX):
        return None
    try:
        key = base64.b64decode(secret[len(SVIX_SECRET_PREFIX):], validate=True)
    except (binascii.Error, ValueError):
        return None
    return key or None


def settings_problems() -> list[str]:
    """What keeps clerk mode from starting, by setting name only (never a value)."""
    problems = [f"{name} is not set" for name in CLERK_REQUIRED_ENV if not _setting(name)]
    if _setting(CLERK_ISSUER_ENV):
        parts = urlsplit(issuer())
        if parts.scheme != "https" or not parts.netloc or parts.query or parts.fragment:
            problems.append(f"{CLERK_ISSUER_ENV} must be an https URL")
    if _setting(CLERK_AUTHORIZED_PARTIES_ENV) and not all(_is_origin(p) for p in authorized_parties()):
        problems.append(f"{CLERK_AUTHORIZED_PARTIES_ENV} must list exact origins such as https://example.com")
    if _setting(CLERK_WEBHOOK_SECRET_ENV) and _webhook_key() is None:
        problems.append(f"{CLERK_WEBHOOK_SECRET_ENV} is not a Svix signing secret ({SVIX_SECRET_PREFIX}…)")
    return problems


def valid_subject(subject: object) -> bool:
    return isinstance(subject, str) and bool(_USER_ID.fullmatch(subject))


def valid_session_id(session_id: object) -> bool:
    return isinstance(session_id, str) and bool(_SESSION_ID.fullmatch(session_id))


# ── session tokens ───────────────────────────────────────────────────────
def _jwks_client(iss: str) -> PyJWKClient:
    with _jwks_lock:
        client = _jwks_clients.get(iss)
        if client is None:
            client = _jwks_clients[iss] = PyJWKClient(
                f"{iss.rstrip('/')}{CLERK_JWKS_PATH}", cache_keys=True, lifespan=CLERK_JWKS_CACHE_TTL_S,
                timeout=CLERK_JWKS_TIMEOUT_S,
            )
        return client


def _first_factor_age(claims: dict) -> int:
    fva = claims.get("fva")
    if isinstance(fva, list) and fva and isinstance(fva[0], int) and not isinstance(fva[0], bool) and fva[0] >= 0:
        return fva[0]
    return -1


def verify_token(token: str) -> Optional[ClerkClaims]:
    """The user and session a Clerk session token names, or None when anything about it is wrong. Blocking."""
    iss = issuer()
    parties = authorized_parties()
    if not iss or not parties or not isinstance(token, str) or not token or len(token) > CLERK_TOKEN_MAX_CHARS:
        return None
    try:
        if jwt.get_unverified_header(token).get("alg") not in CLERK_JWT_ALGORITHMS:
            return None
        signing_key = _jwks_client(iss).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=CLERK_JWT_ALGORITHMS,
            issuer=iss,
            leeway=CLERK_JWT_LEEWAY_S,
            options={"require": CLERK_JWT_REQUIRED_CLAIMS},
        )
    except Exception as exc:  # noqa: BLE001 - any failure is a refusal; the token itself is never logged
        logger.info("Clerk session token refused: %s", type(exc).__name__)
        return None
    if claims.get("azp") not in parties:
        logger.info("Clerk session token refused: authorized party not allowed")
        return None
    if claims.get("sts") == CLERK_SESSION_STATUS_PENDING:
        logger.info("Clerk session token refused: the session has a pending task")
        return None
    subject, session_id = claims.get("sub"), claims.get("sid")
    if not valid_subject(subject) or not valid_session_id(session_id):
        logger.info("Clerk session token refused: unexpected user or session id")
        return None
    return ClerkClaims(subject=subject, session_id=session_id, first_factor_age_min=_first_factor_age(claims))


# ── users (Backend API) ──────────────────────────────────────────────────
def user_from_payload(data: Mapping) -> ClerkUser:
    """A Clerk user object (Backend API, ``user.*`` webhooks) as email + name."""
    email = None
    primary = data.get("primary_email_address_id")
    for address in data.get("email_addresses") or []:
        if not isinstance(address, Mapping) or address.get("id") != primary:
            continue
        verification = address.get("verification") or {}
        value = address.get("email_address")
        if isinstance(verification, Mapping) and verification.get("status") == CLERK_EMAIL_VERIFIED \
                and isinstance(value, str) and "@" in value:
            email = value.strip().lower()
    names = [data.get("first_name"), data.get("last_name")]
    name = " ".join(n.strip() for n in names if isinstance(n, str) and n.strip())
    username = data.get("username")
    display_name = name or (username.strip() if isinstance(username, str) and username.strip() else None)
    return ClerkUser(email=email, display_name=display_name)


def _user_url(subject: str) -> str:
    if not valid_subject(subject):
        raise ValueError("not a Clerk user id")
    return f"{CLERK_API_BASE_URL}/users/{subject}"


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {_setting(CLERK_SECRET_KEY_ENV)}"}


async def fetch_user(subject: str) -> Optional[ClerkUser]:
    """The user's verified email and name from Clerk; None when Clerk does not know the user.
    Raises ClerkUnavailable when Clerk cannot answer, ValueError for an id of the wrong shape."""
    url = _user_url(subject)
    try:
        async with httpx.AsyncClient(timeout=CLERK_API_TIMEOUT_S) as client:
            response = await client.get(url, headers=_headers())
    except httpx.HTTPError as exc:
        raise ClerkUnavailable(type(exc).__name__) from None
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        raise ClerkUnavailable(f"HTTP {response.status_code}")
    try:
        data = response.json()
    except ValueError:
        raise ClerkUnavailable("not JSON") from None
    if not isinstance(data, Mapping) or data.get("id") != subject:
        raise ClerkUnavailable("unexpected answer")
    return user_from_payload(data)


async def fetch_session(session_id: str) -> Optional[ClerkSession]:
    """The session as Clerk holds it now; None when Clerk does not know it.
    Raises ClerkUnavailable when Clerk cannot answer, ValueError for an id of the wrong shape."""
    if not valid_session_id(session_id):
        raise ValueError("not a Clerk session id")
    try:
        async with httpx.AsyncClient(timeout=CLERK_API_TIMEOUT_S) as client:
            response = await client.get(f"{CLERK_API_BASE_URL}/sessions/{session_id}", headers=_headers())
    except httpx.HTTPError as exc:
        raise ClerkUnavailable(type(exc).__name__) from None
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        raise ClerkUnavailable(f"HTTP {response.status_code}")
    try:
        data = response.json()
    except ValueError:
        raise ClerkUnavailable("not JSON") from None
    if not isinstance(data, Mapping) or data.get("id") != session_id:
        raise ClerkUnavailable("unexpected answer")
    user_id, status = data.get("user_id"), data.get("status")
    if not isinstance(user_id, str) or not isinstance(status, str):
        raise ClerkUnavailable("unexpected answer")
    return ClerkSession(user_id=user_id, status=status)


async def delete_user(subject: str) -> None:
    """Delete the user at Clerk (also when Clerk no longer knows it). Raises ClerkUnavailable, or ValueError."""
    url = _user_url(subject)
    try:
        async with httpx.AsyncClient(timeout=CLERK_API_TIMEOUT_S) as client:
            response = await client.delete(url, headers=_headers())
    except httpx.HTTPError as exc:
        raise ClerkUnavailable(type(exc).__name__) from None
    if response.status_code not in (200, 404):
        raise ClerkUnavailable(f"HTTP {response.status_code}")


# ── webhooks (Svix) ──────────────────────────────────────────────────────
def verify_webhook(headers: Mapping[str, str], body: bytes, now: Optional[float] = None) -> bool:
    """True when ``body`` carries a valid Svix signature of ``CLERK_WEBHOOK_SECRET`` made within the tolerance."""
    key = _webhook_key()
    msg_id = headers.get(SVIX_ID_HEADER) or ""
    timestamp = headers.get(SVIX_TIMESTAMP_HEADER) or ""
    signatures = headers.get(SVIX_SIGNATURE_HEADER) or ""
    if key is None or not msg_id or len(msg_id) > _SVIX_ID_MAX_CHARS or not signatures or not timestamp.isdigit():
        return False
    if abs((time.time() if now is None else now) - int(timestamp)) > CLERK_WEBHOOK_TOLERANCE_S:
        return False
    signed = f"{msg_id}.{timestamp}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest())
    for candidate in signatures.split(" "):
        version, _, signature = candidate.partition(",")
        if version == SVIX_SIGNATURE_VERSION and hmac.compare_digest(signature.encode(), expected):
            return True
    return False
