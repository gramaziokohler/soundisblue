"""Refusals with a machine-readable code: ``{"detail": "<text for the user>", "code": "<code>"}``.

``detail`` stays a plain string, as every other error of the API, because the frontend shows it; ``code`` (one of the
``API_ERROR_*`` constants) lets the interface react (sign in again, show a lock). Routes and services raise
``ApiError``; ``main.py`` registers ``api_error_handler`` for it. Middleware cannot raise into that handler, so it
returns ``api_error_response`` directly.

Validation errors (422) keep FastAPI's shape, ``{"detail": [{"type", "loc", "msg"}, ...]}`` (the frontend shows the
first ``msg``), but never the input they were found in (it may be megabytes, or someone else's data echoed back), and
only the first VALIDATION_ERRORS_MAX. A body with more problems than that is answered with one, counting them: built
one by one, a million errors take more than a gigabyte (``cap_validation_errors``).
"""

from typing import Any

from fastapi import HTTPException, Request
from fastapi._compat import ModelField, _regenerate_error_with_loc
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from config.constants import VALIDATION_ERRORS_MAX, VALIDATION_TEXT_MAX_CHARS

TOO_MANY_ERRORS = "too_many_errors"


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


def _short(value: Any) -> Any:
    """A part of a location: a key of the request may be long, and is the caller's text."""
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return str(value)[:VALIDATION_TEXT_MAX_CHARS]


async def validation_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestValidationError):  # registered for RequestValidationError only
        raise exc
    detail = [
        {"type": str(error.get("type", "")), "loc": [_short(part) for part in error.get("loc", ())],
         "msg": str(error.get("msg", ""))[:VALIDATION_TEXT_MAX_CHARS]}
        for error in exc.errors()[:VALIDATION_ERRORS_MAX]
    ]
    return JSONResponse({"detail": detail}, status_code=422)


def _capped_validate(self: ModelField, value: Any, values: dict | None = None, *,
                     loc: tuple = ()) -> tuple[Any, list[dict] | None]:
    """FastAPI's ``ModelField.validate`` (fastapi/_compat.py), except that a ValidationError with more than
    VALIDATION_ERRORS_MAX errors becomes one: FastAPI copies every error into dicts three times."""
    try:
        return self._type_adapter.validate_python(value, from_attributes=True), None
    except ValidationError as exc:
        count = exc.error_count()
        if count > VALIDATION_ERRORS_MAX:
            return None, [{"type": TOO_MANY_ERRORS, "loc": loc, "input": None,
                           "msg": f"The request has {count:,} invalid values."}]
        return None, _regenerate_error_with_loc(errors=exc.errors(include_url=False), loc_prefix=loc)


def cap_validation_errors() -> None:
    """Make every route of the process answer many validation errors as one (main.py calls it once)."""
    ModelField.validate = _capped_validate
