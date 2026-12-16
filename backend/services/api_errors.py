"""Refusals with a machine-readable code: ``{"detail": "<text for the user>", "code": "<code>"}``.

``detail`` stays a plain string, as every other error of the API, because the frontend shows it; ``code`` (one of the
``API_ERROR_*`` constants) lets the interface react (sign in again, show a lock). Routes and services raise
``ApiError``; ``main.py`` registers ``api_error_handler`` for it. Middleware cannot raise into that handler, so it
returns ``api_error_response`` directly.
"""

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse


class ApiError(HTTPException):
    """An HTTPException that also carries a code. Without the handler it still answers ``{"detail": ...}``."""

    def __init__(self, status_code: int, detail: str, code: str, headers: dict[str, str] | None = None) -> None:
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code


def api_error_response(status_code: int, detail: str, code: str) -> JSONResponse:
    return JSONResponse({"detail": detail, "code": code}, status_code=status_code)


async def api_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, ApiError):  # registered for ApiError only
        raise exc
    response = api_error_response(exc.status_code, str(exc.detail), exc.code)
    for name, value in (exc.headers or {}).items():
        response.headers[name] = value
    return response
