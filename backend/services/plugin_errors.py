"""Refusals of the Rhino plugin API: ``{"code", "detail", ...}`` with a status (docs/reference/plugin-protocol.md).

The plugin switches on ``code``; ``detail`` is a text for the user. Errors of the model store map to the same shape
here, so that every plugin route answers alike.
"""

import sqlite3
from typing import Any, Optional

from redis.exceptions import RedisError

from services import model_versions as store_errors

BUSY = "The server is busy. Try again in a moment."
NOT_FOUND = "This project does not exist."
NEEDS_SPACE = "Your model storage is full. Delete old versions or projects in the app, then sync again."
UNAUTHORIZED = "This device is not connected. Connect it again from the app."


class PluginError(Exception):
    def __init__(self, status: int, code: str, detail: str, **extra: Any):
        super().__init__(detail)
        self.status, self.code, self.detail, self.extra = status, code, detail, extra

    def body(self) -> dict:
        return {"code": self.code, "detail": self.detail, **self.extra}


def needs_space(exc: store_errors.StorageLimitError) -> PluginError:
    return PluginError(
        507, "needs_space", NEEDS_SPACE,
        needed_bytes=exc.needed_bytes, used_bytes=exc.used_bytes, limit_bytes=exc.limit_bytes)


def from_service_error(exc: Exception) -> Optional[PluginError]:
    """The plugin answer for an error of the model store, SQLite or Redis; None for anything else."""
    if isinstance(exc, PluginError):
        return exc
    if isinstance(exc, (store_errors.ProjectNotFoundError, store_errors.RevisionNotFoundError)):
        return PluginError(404, "not_found", NOT_FOUND)
    if isinstance(exc, store_errors.StaleRevisionError):
        return PluginError(
            409, "stale_base", "The model changed in the app since your last push.", revision=exc.head)
    if isinstance(exc, store_errors.MissingBlobsError):
        return PluginError(409, "missing_blobs", "Some meshes are not uploaded yet.", hashes=exc.hashes)
    if isinstance(exc, store_errors.StorageLimitError):
        return needs_space(exc)
    if isinstance(exc, (store_errors.ModelStoreBusyError, sqlite3.OperationalError, RedisError)):
        return PluginError(503, "busy", BUSY)
    return None
