"""What the routes of the local model store share: the caller's space, and blocking calls with their errors.

The space is ``request.state.session_id`` (``middleware/session.py``). A project or an upload of another space does not
exist for the caller: 404, never 403.
"""

import asyncio
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from typing import Annotated, AsyncIterator, Callable, Iterator, ParamSpec, TypeVar

from fastapi import Depends, HTTPException, Request
from pydantic import TypeAdapter, ValidationError
from redis.exceptions import RedisError
from starlette.datastructures import FormData
from starlette.datastructures import UploadFile as FormFile
from starlette.types import Message

from config.constants import API_ERROR_TOO_LARGE
from services import model_versions as store_errors
from services.api_errors import ApiError
from services import project_exports as export_errors
from services import upload_sessions as upload_errors
from utils.request_numbers import BadNumber

P = ParamSpec("P")
T = TypeVar("T")

_BUSY = "The server is busy with other changes. Try again in a moment."

# Error -> status and the text for the user (None: the error's own). The first class that matches counts.
_RESPONSES: tuple[tuple[type[Exception], int, str | None], ...] = (
    (store_errors.ProjectNotFoundError, 404, "This project does not exist."),
    (store_errors.RevisionNotFoundError, 404, "This version of the model does not exist."),
    (store_errors.MissingBlobsError, 404, "Some of the meshes are not part of this project."),
    (store_errors.GeometryDeletedError, 410, "The geometry of this version was deleted."),
    (store_errors.LatestVersionError, 409, None),
    (store_errors.VersionInUseError, 409, None),
    (store_errors.StorageLimitError, 507, "Your model storage is full. Delete old versions or projects first."),
    (store_errors.ModelStoreBusyError, 503, _BUSY),
    (upload_errors.UploadNotFoundError, 404, None),
    (upload_errors.SourceNotKeptError, 404, None),
    (upload_errors.UploadTypeError, 415, None),
    (upload_errors.UploadTooLargeError, 413, None),
    (upload_errors.UploadPartError, 400, None),
    (upload_errors.UploadConflictError, 409, None),
    (upload_errors.DiskFullError, 503, None),
    (upload_errors.OpenUploadsLimitError, 503, None),
    (export_errors.ExportNotFoundError, 404, None),
    (sqlite3.OperationalError, 503, _BUSY),
    (RedisError, 503, "The job queue is not reachable. Try again in a moment."),
)


@contextmanager
def http_errors() -> Iterator[None]:
    """Turn the refusals of the services into HTTP answers; anything else stays a server error."""
    try:
        yield
    except tuple(error for error, _, _ in _RESPONSES) as exc:
        status, text = next((s, t) for error, s, t in _RESPONSES if isinstance(exc, error))
        raise HTTPException(status_code=status, detail=text or str(exc)) from exc


async def in_thread(work: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """Run a blocking service call off the event loop."""
    with http_errors():
        return await asyncio.to_thread(work, *args, **kwargs)


async def _space_id(request: Request) -> str:
    """The verified user's private space. It never appears in a response."""
    space_id = request.state.session_id
    if not space_id:
        raise HTTPException(status_code=401, detail="No identity for this request")
    return space_id


SpaceId = Annotated[str, Depends(_space_id)]


@asynccontextmanager
async def capped_form(request: Request, max_bytes: int, too_large: str) -> AsyncIterator[FormData]:
    """The multipart form of a request whose body may hold at most ``max_bytes``, else 413 with ``too_large``.

    A declared length above the cap is refused before anything is read; a body that grows past it (no length, or a
    false one) is cut off while it streams in, so an oversized upload is never held whole. The route must declare no
    ``File``/``Form`` parameter, or FastAPI reads the whole body before the route runs.
    """
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > max_bytes:
        raise HTTPException(status_code=413, detail=too_large)
    received = 0

    async def receive() -> Message:
        nonlocal received
        message = await request.receive()
        received += len(message.get("body", b""))
        if received > max_bytes:
            raise HTTPException(status_code=413, detail=too_large)
        return message

    form = await Request(request.scope, receive).form()
    try:
        yield form
    finally:
        await form.close()


async def capped_body(request: Request, max_bytes: int, too_large: str) -> bytes:
    """The raw body of a request, refused (413 "too_large") as soon as it is known to exceed ``max_bytes``: a declared
    length above it before anything is read, else while it streams in. The route must declare no body parameter."""
    refusal = ApiError(413, too_large, API_ERROR_TOO_LARGE)
    declared = request.headers.get("content-length")
    if declared is not None and (not declared.isdigit() or int(declared) > max_bytes):
        raise refusal
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > max_bytes:
            raise refusal
    return bytes(body)


def form_file(form: FormData, name: str) -> FormFile:
    """The uploaded file ``name`` of a ``capped_form``, else 422 like a missing ``File(...)`` parameter."""
    value = form.get(name)
    if not isinstance(value, FormFile):
        raise HTTPException(status_code=422, detail=f"The request needs the file {name}")
    return value


def number_or_400(check: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """A check of ``utils/request_numbers.py``; its BadNumber answers 400 with the check's text."""
    try:
        return check(*args, **kwargs)
    except BadNumber as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def form_value(form: FormData, name: str, kind: type[T], default: T) -> T:
    """The field ``name`` of a ``capped_form`` read as ``kind`` the way a ``Form(...)`` parameter is ("true", "1",
    "-18.5"), ``default`` when it is absent, else 422."""
    value = form.get(name)
    if value is None:
        return default
    try:
        if not isinstance(value, str):
            raise ValueError(name)
        return TypeAdapter(kind).validate_python(value)
    except (ValueError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail=f"Invalid value for {name}") from exc
