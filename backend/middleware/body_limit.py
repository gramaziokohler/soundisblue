"""Size limit of every request body (config/body_limits.py), before anything reads it.

A pure ASGI middleware, so that it sees the raw ``receive`` channel: a declared Content-Length above the route's limit
(or one that is not a number) is answered with 413 "too_large" before the app runs; a body without a length, or longer
than it said, is counted while it streams in and cut off past the limit. The app sees the cut as an ``ApiError`` 413
raised by ``receive``, which FastAPI passes on to its handler; a route that already answered is left as it is.
"""

from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from config.body_limits import body_limit
from config.constants import API_ERROR_TOO_LARGE
from services.api_errors import ApiError, api_error_response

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
