"""What the routes of the local model store share: the caller's space, and blocking calls with their errors.

These routes act in the user's private space, not in the workspace of ``request.state.session_id``. A project or an
upload of another space does not exist for the caller: 404, never 403.
"""

import asyncio
import sqlite3
from contextlib import contextmanager
from typing import Annotated, Callable, Iterator, ParamSpec, TypeVar

from fastapi import Depends, HTTPException, Request
from redis.exceptions import RedisError

from services import model_versions as store_errors
from services import project_exports as export_errors
from services import upload_sessions as upload_errors
from services.metadata_store import metadata_store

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


def _space_id(request: Request) -> str:
    """The verified user's private space. It never appears in a response."""
    user_hash = getattr(request.state, "user_hash", None)
    if not user_hash:
        raise HTTPException(status_code=401, detail="No identity for this session")
    with http_errors():
        return metadata_store.ensure_space_id(user_hash)


SpaceId = Annotated[str, Depends(_space_id)]  # FastAPI runs the plain function in a thread
