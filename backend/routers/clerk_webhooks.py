"""POST /api/webhooks/clerk: account and session events from Clerk, delivered and signed by Svix.

Exists only in ``AUTH_MODE=clerk`` (404 otherwise). Reachable without a session and without an Origin
(middleware/session.py); the Svix signature is the only credential, checked on the raw body before anything is parsed
(``clerk_service.verify_webhook``). Events: ``user.updated``, ``user.deleted``, ``session.revoked`` / ``ended`` /
``removed``; anything else is acknowledged with 204 and ignored. Handlers are idempotent (Svix retries), and a
delivery already processed (its svix-id, remembered CLERK_WEBHOOK_SEEN_KEEP_S) is acknowledged without running again.
``user.updated`` reads the user from Clerk rather than trusting the event; while Clerk does not answer, the delivery
gets 503 and Svix sends it again later.
"""

import json
import threading
import time
from collections import OrderedDict
from typing import Callable, Optional

from fastapi import APIRouter, HTTPException, Request, Response

from config.constants import (
    API_ERROR_BAD_EVENT,
    API_ERROR_BAD_SIGNATURE,
    API_ERROR_RATE_LIMITED,
    API_ERROR_UPSTREAM,
    AUTH_MODE_CLERK,
    AUTH_RATE_MAX_CLIENTS,
    AUTH_RATE_WINDOW_S,
    CLERK_WEBHOOK_MAX_BYTES,
    CLERK_WEBHOOK_RATE_GLOBAL,
    CLERK_WEBHOOK_RATE_PER_CLIENT,
    CLERK_WEBHOOK_SEEN_KEEP_S,
    CLERK_WEBHOOK_SEEN_MAX,
    SVIX_ID_HEADER,
)
from routers.model_deps import capped_body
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


class _Deliveries:
    """Svix ids of the deliveries processed lately, the oldest dropped first. In this process only."""

    def __init__(self, max_entries: int = CLERK_WEBHOOK_SEEN_MAX, keep_s: float = CLERK_WEBHOOK_SEEN_KEEP_S,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._max, self._keep_s, self._clock = max_entries, keep_s, clock
        self._done: OrderedDict[str, float] = OrderedDict()
        self._lock = threading.Lock()

    def processed(self, msg_id: str) -> bool:
        with self._lock:
            when = self._done.get(msg_id)
            return when is not None and self._clock() - when < self._keep_s

    def done(self, msg_id: str) -> None:
        with self._lock:
            self._done[msg_id] = self._clock()
            self._done.move_to_end(msg_id)
            while len(self._done) > self._max:
                self._done.popitem(last=False)


_deliveries = _Deliveries()


def init_clerk_webhooks_router(service: AuthSessionService) -> None:
    global _service
    _service = service


@router.post("/clerk", status_code=204)
async def clerk_webhook(request: Request) -> Response:
    if auth_mode() != AUTH_MODE_CLERK or _service is None:
        raise HTTPException(status_code=404, detail="Not Found")
    if not _limiter.allow(client_ip(request)):
        raise ApiError(429, "Too many events.", API_ERROR_RATE_LIMITED)
    body = await capped_body(request, CLERK_WEBHOOK_MAX_BYTES, "The event is too large.")
    if not clerk_service.verify_webhook(request.headers, body):
        raise ApiError(400, "The event signature is not valid.", API_ERROR_BAD_SIGNATURE)
    msg_id = request.headers.get(SVIX_ID_HEADER) or ""  # present and short: verify_webhook checked it
    if _deliveries.processed(msg_id):
        return Response(status_code=204)
    try:
        event = json.loads(body)
    except ValueError:
        raise ApiError(400, "The event is not JSON.", API_ERROR_BAD_EVENT) from None
    if isinstance(event, dict):
        try:
            await _service.handle_clerk_event(event.get("type"), event.get("data"))
        except clerk_service.ClerkUnavailable:
            raise ApiError(503, "The login service did not answer; send the event again later.",
                           API_ERROR_UPSTREAM) from None
    _deliveries.done(msg_id)
    return Response(status_code=204)
