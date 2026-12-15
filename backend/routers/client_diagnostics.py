"""Client diagnostics — browser crash / emergency events (``/api/public``, unauthenticated).

Public because the share view (Cloudflare Access bypassed) must be able to report the
crashes its visitors hit. Write-only: there is no listing endpoint; the log is read on
the server with ``python scripts/list_client_diagnostics.py``.
"""

import asyncio

from fastapi import APIRouter, HTTPException, Request, Response

from config.constants import (
    CLIENT_DIAGNOSTICS_RATE_GLOBAL,
    CLIENT_DIAGNOSTICS_RATE_MAX_CLIENTS,
    CLIENT_DIAGNOSTICS_RATE_PER_CLIENT,
    CLIENT_DIAGNOSTICS_RATE_WINDOW_S,
    CLIENT_IP_HEADER,
)
from models.schemas import ClientDiagnosticEvent
from services.client_diagnostics_service import client_diagnostics_service
from services.rate_limiter import ClientRateLimiter

router = APIRouter(prefix="/api/public", tags=["client-diagnostics"])

_limiter = ClientRateLimiter(
    per_client=CLIENT_DIAGNOSTICS_RATE_PER_CLIENT,
    overall=CLIENT_DIAGNOSTICS_RATE_GLOBAL,
    window_s=CLIENT_DIAGNOSTICS_RATE_WINDOW_S,
    max_clients=CLIENT_DIAGNOSTICS_RATE_MAX_CLIENTS,
)


def _client(request: Request) -> str:
    """The visitor's address: Cloudflare's header in production (the socket peer is the tunnel), else the peer."""
    return request.headers.get(CLIENT_IP_HEADER) or (request.client.host if request.client else "") or "unknown"


@router.post("/client-diagnostics", status_code=204)
async def record_client_diagnostic(event: ClientDiagnosticEvent, request: Request) -> Response:
    """Append one crash / emergency event to the client-diagnostics log. 429 past the rate limit."""
    if not _limiter.allow(_client(request)):
        raise HTTPException(status_code=429, detail="Too many diagnostic reports; try again in a minute.")
    await asyncio.to_thread(
        client_diagnostics_service.record,
        event,
        user_agent=request.headers.get("user-agent"),
        user_hash=getattr(request.state, "user_hash", None),
    )
    return Response(status_code=204)
