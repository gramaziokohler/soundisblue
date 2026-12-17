"""Size limit of every request body (config/body_limits.py), before anything reads it, and what a JSON body may hold.

``BodyLimitMiddleware``, outside the identity: a pure ASGI middleware, so that it sees the raw ``receive`` channel: a
declared Content-Length above the route's limit (or one that is not a number) is answered with 413 "too_large" before
the app runs; a body without a length, or longer than it said, is counted while it streams in and cut off past the
limit. The app sees the cut as an ``ApiError`` 413 raised by ``receive``, which FastAPI passes on to its handler; a
route that already answered is left as it is.

``JsonBodyGuard``, inside the identity (a caller refused there never gets this far): every body that is not a file
upload is a JSON body, whatever its content type says (FastAPI parses a body without one as JSON, routes read theirs
with ``json.loads``). It is read whole within its byte limit, then its structure characters and its nesting are counted
in the raw bytes (utils/json_shape.py), and 413 "too_large" above the route's caps, before anything parses it. A body
is received first, at most JSON_BODIES_ARRIVING_PER_USER of one user at once and for JSON_BODY_TIMEOUT_S (408), so a slow
client holds up nobody else. Bodies being handled at once then share JSON_PARSE_BUDGET_BYTES until their answer starts
(``FairGate``: requests wait their turn, one user after the other, never refused for it); a route marked ``one_per_user`` (the scene save) serves one request of a user at a
time, and a second one that waited SCENE_SAVE_WAIT_S gets 429 "rate_limited".
"""

import asyncio
from typing import Optional

from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from config.body_limits import JsonRule, body_limit, json_rule
from config.constants import (
    API_ERROR_RATE_LIMITED,
    API_ERROR_TIMEOUT,
    API_ERROR_TOO_LARGE,
    JSON_BODIES_ARRIVING_PER_USER,
    JSON_BODY_TIMEOUT_S,
    JSON_DEPTH_MAX,
    JSON_GUARD_INLINE_BYTES,
    JSON_PARSE_BUDGET_BYTES,
    SCENE_SAVE_WAIT_S,
)
from services.api_errors import ApiError, api_error_response
from services.fair_gate import FairGate, GateTimeout
from utils.client_address import client_ip
from utils.json_shape import nesting_depth, structure_count

_MIB = 1024**2


def _text(limit: int) -> str:
    size = f"{limit / _MIB:.0f} MB" if limit >= _MIB else f"{max(1, limit // 1024)} KB"
    return f"This request is too large (at most {size})."


class BodyTooLarge(ApiError):
    def __init__(self, limit: int) -> None:
        super().__init__(413, _text(limit), API_ERROR_TOO_LARGE)


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = body_limit(scope["method"], scope["path"])
        declared = Headers(scope=scope).get("content-length")
        if declared is not None and (not declared.strip().isdigit() or int(declared) > limit):
            await api_error_response(413, _text(limit), API_ERROR_TOO_LARGE)(scope, receive, send)
            return

        received = 0
        started = False

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise BodyTooLarge(limit)
            return message

        async def tracked_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracked_send)
        except BodyTooLarge:
            if started:  # the route answered already; the connection ends with what it sent
                return
            await api_error_response(413, _text(limit), API_ERROR_TOO_LARGE)(scope, receive, send)


_parse_budget = FairGate(JSON_PARSE_BUDGET_BYTES)
_one_per_user = FairGate(None, per_owner=1)
_arriving = FairGate(None, per_owner=JSON_BODIES_ARRIVING_PER_USER)
_SLOW = "This request took too long to arrive. Check your connection, then try again."
_BUSY = "Another save of this project is still on its way. It is tried again in a moment."


def _owner(scope: Scope) -> str:
    """Who waits in turn: the user (set by the identity middleware), else the address."""
    state = scope.get("state") or {}
    user = state.get("user_hash") or state.get("session_id")
    return f"user:{user}" if user else f"ip:{client_ip(Request(scope))}"


def _has_body(headers: Headers) -> bool:
    declared = headers.get("content-length")
    if declared is not None:
        return declared.strip() not in ("", "0")
    return "transfer-encoding" in headers


def _refusal(body: bytes, rule: JsonRule) -> Optional[str]:
    """Why the body may not be parsed, or None."""
    if structure_count(body) > rule.max_structure:
        return f"This request holds too many items (at most {rule.max_structure:,})."
    if nesting_depth(body) > JSON_DEPTH_MAX:
        return f"This request is nested too deeply (at most {JSON_DEPTH_MAX} levels)."
    return None


async def _read_all(receive: Receive) -> Optional[bytes]:
    """The whole body; None when the client went away first."""
    chunks: list[bytes] = []
    while True:
        message = await receive()
        if message["type"] == "http.disconnect":
            return None
        chunks.append(message.get("body", b""))
        if not message.get("more_body", False):
            return b"".join(chunks)


class JsonBodyGuard:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # The "lifespan" scope (start and stop of the API) has no headers: raising on it makes uvicorn skip the start-up
        # code without an error.
        rule = json_rule(scope["method"], scope["path"]) if scope["type"] == "http" else None
        if rule is None or not _has_body(Headers(scope=scope)):
            await self.app(scope, receive, send)
            return
        owner = _owner(scope)
        if rule.one_per_user:
            try:
                async with _one_per_user.hold(owner, timeout=SCENE_SAVE_WAIT_S):
                    await self._guarded(scope, receive, send, rule, owner)
            except GateTimeout:
                await api_error_response(429, _BUSY, API_ERROR_RATE_LIMITED)(scope, receive, send)
            return
        await self._guarded(scope, receive, send, rule, owner)

    async def _guarded(self, scope: Scope, receive: Receive, send: Send, rule: JsonRule, owner: str) -> None:
        """Receive the body (a slow client waits alone), then take its size from the shared budget while it is measured,
        parsed and handled: until the answer starts, so that a long stream of an answer holds nothing."""
        async with _arriving.hold(owner):
            try:
                body = await asyncio.wait_for(_read_all(receive), JSON_BODY_TIMEOUT_S)
            except BodyTooLarge:
                await api_error_response(413, _text(rule.max_bytes), API_ERROR_TOO_LARGE)(scope, receive, send)
                return
            except asyncio.TimeoutError:
                await api_error_response(408, _SLOW, API_ERROR_TIMEOUT)(scope, receive, send)
                return
        if body is None:
            return

        taken: Optional[int] = await _parse_budget.acquire(owner, len(body))

        def give_back() -> None:
            nonlocal taken
            if taken is not None:
                units, taken = taken, None
                _parse_budget.release(owner, units)

        async def send_and_give_back(message: Message) -> None:
            if message["type"] == "http.response.start":
                give_back()
            await send(message)

        try:
            if len(body) > JSON_GUARD_INLINE_BYTES:
                refusal = await asyncio.to_thread(_refusal, body, rule)
            else:
                refusal = _refusal(body, rule)
            if refusal is not None:
                await api_error_response(413, refusal, API_ERROR_TOO_LARGE)(scope, receive, send)
                return
            replayed = False

            async def replay() -> Message:
                nonlocal replayed
                if not replayed:
                    replayed = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return await receive()

            await self.app(scope, replay, send_and_give_back)
        finally:
            give_back()
