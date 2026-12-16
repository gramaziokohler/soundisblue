"""POST /api/webhooks/clerk: account and session events from Clerk, delivered and signed by Svix.

Exists only in ``AUTH_MODE=clerk`` (404 otherwise). Reachable without a session and without an Origin
(middleware/session.py); the Svix signature is the only credential, checked on the raw body before anything is parsed
(``clerk_service.verify_webhook``). Events: ``user.updated``, ``user.deleted``, ``session.revoked`` / ``ended`` /
``removed``; anything else is acknowledged with 204 and ignored. Handlers are idempotent (Svix retries).
"""

import json
from typing import Optional

from fastapi import APIRouter, HTTPException, Request, Response

from config.constants import (
    API_ERROR_BAD_EVENT,
    API_ERROR_BAD_SIGNATURE,
    API_ERROR_RATE_LIMITED,
    API_ERROR_TOO_LARGE,
    AUTH_MODE_CLERK,
    AUTH_RATE_MAX_CLIENTS,
    AUTH_RATE_WINDOW_S,
    CLERK_WEBHOOK_MAX_BYTES,
    CLERK_WEBHOOK_RATE_GLOBAL,
    CLERK_WEBHOOK_RATE_PER_CLIENT,
)
from services import clerk_service
from services.access_service import auth_mode
from services.api_errors import ApiError
from services.auth_session_service import AuthSessionService
from services.rate_limiter import ClientRateLimiter
from utils.client_address import client_ip

router = APIRouter(prefix="/api/webhooks", tags=["webhooks"])

_service: Optional[AuthSessionService] = None
_limiter = ClientRateLimiter(
    per_client=CLERK_WEBHOOK_RATE_PER_CLIENT,
    overall=CLERK_WEBHOOK_RATE_GLOBAL,
    window_s=AUTH_RATE_WINDOW_S,
    max_clients=AUTH_RATE_MAX_CLIENTS,
)
_TOO_LARGE = ApiError(413, "The event is too large.", API_ERROR_TOO_LARGE)


def init_clerk_webhooks_router(service: AuthSessionService) -> None:
    global _service
    _service = service


async def _body(request: Request) -> bytes:
    """The raw body, refused (413) as soon as it exceeds CLERK_WEBHOOK_MAX_BYTES."""
    declared = request.headers.get("content-length")
    if declared is not None and (not declared.isdigit() or int(declared) > CLERK_WEBHOOK_MAX_BYTES):
        raise _TOO_LARGE
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > CLERK_WEBHOOK_MAX_BYTES:
            raise _TOO_LARGE
    return bytes(body)


@router.post("/clerk", status_code=204)
async def clerk_webhook(request: Request) -> Response:
    if auth_mode() != AUTH_MODE_CLERK or _service is None:
        raise HTTPException(status_code=404, detail="Not Found")
    if not _limiter.allow(client_ip(request)):
        raise ApiError(429, "Too many events.", API_ERROR_RATE_LIMITED)
    body = await _body(request)
    if not clerk_service.verify_webhook(request.headers, body):
        raise ApiError(400, "The event signature is not valid.", API_ERROR_BAD_SIGNATURE)
    try:
        event = json.loads(body)
    except ValueError:
        raise ApiError(400, "The event is not JSON.", API_ERROR_BAD_EVENT) from None
    if isinstance(event, dict):
        await _service.handle_clerk_event(event.get("type"), event.get("data"))
    return Response(status_code=204)
