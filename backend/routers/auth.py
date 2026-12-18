"""Identity endpoints: liveness probe, the current user, and the login session of ``AUTH_MODE=clerk``.

POST /api/auth/session exchanges a Clerk session token (``Authorization: Bearer``) for our own session cookie;
POST /api/auth/logout ends it. Both, like the Clerk webhook, are reachable without a session (middleware/session.py);
every other route here needs one in clerk mode. DELETE /api/me deletes the account (clerk mode, fresh login:
services/account_deletion_service.py); POST /api/access-request asks the administrator for a full account.
"""

import asyncio
from typing import Optional

from fastapi import APIRouter, Request, Response

from config.constants import (
    ACCOUNT_DELETION_FRESH_LOGIN_S,
    API_ERROR_LOGIN_NOT_FRESH,
    API_ERROR_NOT_FOUND,
    API_ERROR_RATE_LIMITED,
    API_ERROR_SIGNED_OUT,
    AUTH_COOKIE,
    AUTH_EXCHANGE_FAILED_PER_CLIENT,
    AUTH_EXCHANGE_RATE_PER_CLIENT,
    AUTH_EXCHANGE_RATE_PER_SUBJECT,
    AUTH_MODE_CLERK,
    AUTH_RATE_MAX_CLIENTS,
    AUTH_RATE_WINDOW_S,
    AUTH_SESSION_MAX_AGE_S,
    COOKIE_SECURE,
)
from models.schemas import AccessRequestCreate, AuthConfigResponse, CurrentUser, GenerationAllowance
from services import clerk_service
from services.account_deletion_service import AccountDeletionService
from services.admin_service import AdminService
from services.access_service import auth_mode, is_admin
from services.api_errors import ApiError
from services.auth_session_service import AuthSessionService
from services.generation_credits import GenerationCredits
from services.metadata_store import metadata_store
from services.plan_service import Account
from services.rate_limiter import ClientRateLimiter
from utils.client_address import client_ip

router = APIRouter(prefix="/api", tags=["identity"])

_service: Optional[AuthSessionService] = None
_credits: Optional[GenerationCredits] = None
_deletion: Optional[AccountDeletionService] = None
_admin: Optional[AdminService] = None
# Each limit counts for its own address or Clerk user only: one over all addresses would let anyone lock everybody out.
_exchange_limiter = ClientRateLimiter(
    per_client=AUTH_EXCHANGE_RATE_PER_CLIENT,
    overall=None,
    window_s=AUTH_RATE_WINDOW_S,
    max_clients=AUTH_RATE_MAX_CLIENTS,
)
# Per Clerk user, once its token verified: one login cannot hammer Clerk's API through us.
_subject_limiter = ClientRateLimiter(
    per_client=AUTH_EXCHANGE_RATE_PER_SUBJECT,
    overall=None,
    window_s=AUTH_RATE_WINDOW_S,
    max_clients=AUTH_RATE_MAX_CLIENTS,
)
# Failed exchanges (a token that does not verify, a session Clerk ended, a refused account) per address.
_failed_limiter = ClientRateLimiter(
    per_client=AUTH_EXCHANGE_FAILED_PER_CLIENT,
    overall=None,
    window_s=AUTH_RATE_WINDOW_S,
    max_clients=AUTH_RATE_MAX_CLIENTS,
)
_FAILED_EXCHANGE_STATUSES = (401, 403, 409)  # the caller's doing; 503 (Clerk down) and 429 are not counted
_BEARER = "bearer "


def init_auth_router(service: AuthSessionService, credits: GenerationCredits) -> None:
    global _service, _credits
    _service, _credits = service, credits


def init_account_routes(deletion: AccountDeletionService, admin: AdminService) -> None:
    global _deletion, _admin
    _deletion, _admin = deletion, admin


def _sessions() -> AuthSessionService:
    if _service is None:  # main.py injects it; a test app without it has no login sessions
        raise ApiError(404, "Not found.", API_ERROR_NOT_FOUND)
    return _service


@router.get("/healthz")
async def healthz() -> dict:
    """Liveness probe for the local supervisor/watchdog.

    Deliberately unauthenticated and DB-free: the supervisor runs on the same
    host and must be able to poll it even when Cloudflare Access enforcement is
    on (the middleware exempts this path).
    """
    return {"status": "ok"}


@router.get("/public/auth-config", response_model=AuthConfigResponse)
async def auth_config(response: Response) -> AuthConfigResponse:
    """How the browser signs in, read at run time so that switching AUTH_MODE needs no frontend rebuild. Public
    (no session) and never cached; the Clerk publishable key only in clerk mode, never a secret."""
    response.headers["Cache-Control"] = "no-store"
    mode = auth_mode()
    key = clerk_service.publishable_key() if mode == AUTH_MODE_CLERK else ""
    return AuthConfigResponse(auth_mode=mode, clerk_publishable_key=key or None)


async def _generations(request: Request) -> Optional[GenerationAllowance]:
    """A free account's scene generations; None for a member (and without the credits service)."""
    state = request.state
    account = Account(user_hash=getattr(state, "user_hash", None), plan=getattr(state, "plan", None))
    if _credits is None or not account.free or not account.user_hash:
        return None
    allowance = await asyncio.to_thread(_credits.allowance, account)
    return GenerationAllowance(**allowance) if allowance else None


def _current_user(request: Request, user: Optional[dict],
                  generations: Optional[GenerationAllowance] = None) -> CurrentUser:
    state = request.state
    account = Account(user_hash=getattr(state, "user_hash", None), plan=getattr(state, "plan", None))
    requested = bool(
        auth_mode() == AUTH_MODE_CLERK and account.free and account.user_hash
        and metadata_store.has_access_request(account.user_hash)
    )
    return CurrentUser(
        email=getattr(state, "user_email", None),
        user_id=getattr(state, "user_hash", None),
        display_name=(user or {}).get("display_name"),
        plan=getattr(state, "plan", None),
        status=getattr(state, "user_status", None),
        is_admin=is_admin(request),
        auth_mode=auth_mode(),
        terms_accepted=bool((user or {}).get("terms_accepted_at")),
        generations=generations,
        access_requested=requested,
    )


@router.get("/me", response_model=CurrentUser)
async def get_me(request: Request) -> CurrentUser:
    """The caller's identity and account (plan, status, administrator, accepted terms; a free account's scene
    generations ``{used, limit, running}``, null for members; ``access_requested``: a free account has an open request
    for a full one), never the space id.

    ``email`` is the verified one (Cloudflare Access, the Clerk account) or the dev bypass's; anonymous fallback
    sessions report a synthetic ``anon+…@local`` address. In clerk mode a caller without a session never gets here:
    the middleware answers 401 "signed_out".
    """
    user_hash = getattr(request.state, "user_hash", None)
    user: Optional[dict] = metadata_store.get_user(user_hash) if user_hash else None
    return _current_user(request, user, await _generations(request))


@router.post("/auth/session", response_model=CurrentUser)
async def create_session(request: Request, response: Response) -> CurrentUser:
    """Exchange a Clerk session token for our session cookie (clerk mode only; 404 otherwise).

    401 "signed_out" for a missing or invalid token, 403 "email_unverified", 409 "email_in_use", 403 "blocked" /
    "deleting", 403 "email_not_allowed" (a NEW account at a throwaway email domain), 429 "network_signup_limit" (a NEW
    free account past FREE_SIGNUPS_PER_NETWORK_PER_DAY from this address), 429 "rate_limited"
    (AUTH_EXCHANGE_RATE_PER_CLIENT per address, AUTH_EXCHANGE_RATE_PER_SUBJECT per Clerk user, and an address past
    AUTH_EXCHANGE_FAILED_PER_CLIENT failed exchanges; no limit over all addresses; an IPv6 address counts as its /64),
    503 "login_unavailable".
    """
    if auth_mode() != AUTH_MODE_CLERK:
        raise ApiError(404, "Not found.", API_ERROR_NOT_FOUND)
    service = _sessions()
    address = client_ip(request)
    if _failed_limiter.full(address) or not _exchange_limiter.allow(address):
        raise ApiError(429, "Too many sign-in attempts. Wait a minute, then try again.", API_ERROR_RATE_LIMITED)
    header = request.headers.get("authorization") or ""
    bearer = header[len(_BEARER):].strip() if header.lower().startswith(_BEARER) else ""
    try:
        if not bearer:
            raise ApiError(401, "Sign in to continue.", API_ERROR_SIGNED_OUT)
        token, user = await service.sign_in(bearer, request.cookies.get(AUTH_COOKIE), _subject_limiter.allow, address)
    except ApiError as exc:
        if exc.status_code in _FAILED_EXCHANGE_STATUSES:
            _failed_limiter.allow(address)  # counts the failure
        raise
    response.set_cookie(
        AUTH_COOKIE,
        token,
        max_age=AUTH_SESSION_MAX_AGE_S,
        path="/",
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
    )
    state = request.state
    state.user_email, state.user_hash = user["email"], user["user_hash"]
    state.plan, state.user_status = user["plan"], user["status"]
    return _current_user(request, user, await _generations(request))


@router.post("/auth/logout", status_code=204)
async def logout(request: Request) -> Response:
    """End this browser's session and clear its cookie; also fine when already signed out."""
    if _service is not None:
        await _service.sign_out(request.cookies.get(AUTH_COOKIE))
    response = Response(status_code=204)
    response.delete_cookie(AUTH_COOKIE, path="/", httponly=True, secure=COOKIE_SECURE, samesite="lax")
    return response


@router.post("/auth/accept-terms", status_code=204)
async def accept_terms(request: Request) -> Response:
    """Record that the signed-in user accepted the terms (the first acceptance is kept)."""
    user_hash = getattr(request.state, "user_hash", None)
    if not user_hash:
        raise ApiError(401, "Sign in to continue.", API_ERROR_SIGNED_OUT)
    await _sessions().accept_terms(user_hash)
    return Response(status_code=204)



@router.delete("/me", status_code=202)
async def delete_me(request: Request) -> Response:
    """Delete the caller's account and everything of it (clerk mode only; 404 otherwise). Administrators may too.

    Needs a login whose first factor is at most ACCOUNT_DELETION_FRESH_LOGIN_S old, else 403 "login_not_fresh" (sign
    in again). 202: the account is 'deleting' and signed out everywhere now; its data is removed in the background
    (services/account_deletion_service.py). Its email can sign up again once that is complete.
    """
    if auth_mode() != AUTH_MODE_CLERK or _deletion is None:
        raise ApiError(404, "Not found.", API_ERROR_NOT_FOUND)
    user_hash = getattr(request.state, "user_hash", None)
    if not user_hash:
        raise ApiError(401, "Sign in to continue.", API_ERROR_SIGNED_OUT)
    age = getattr(request.state, "auth_age_s", None)
    if age is None or age > ACCOUNT_DELETION_FRESH_LOGIN_S:
        raise ApiError(403, "Sign in again to delete your account.", API_ERROR_LOGIN_NOT_FRESH)
    await _deletion.request(user_hash)
    response = Response(status_code=202)
    response.delete_cookie(AUTH_COOKIE, path="/", httponly=True, secure=COOKIE_SECURE, samesite="lax")
    return response


@router.post("/access-request", status_code=204)
async def request_access(payload: AccessRequestCreate, request: Request) -> Response:
    """A free account asks the administrator for a full one (one request per account, the latest text kept; cleared
    when the account becomes a member). A member's request is answered alike and not stored."""
    user_hash = getattr(request.state, "user_hash", None)
    if not user_hash:
        raise ApiError(401, "Sign in to continue.", API_ERROR_SIGNED_OUT)
    if _admin is None:
        raise ApiError(404, "Not found.", API_ERROR_NOT_FOUND)
    await asyncio.to_thread(_admin.request_access, user_hash, getattr(request.state, "plan", None), payload.message)
    return Response(status_code=204)
