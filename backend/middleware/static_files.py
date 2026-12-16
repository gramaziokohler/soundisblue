"""Static mounts for files that change at runtime: generated sounds, results, saved media.

In clerk and cloudflare modes a file is served only to the space it belongs to (``services/media_access.py``; the
caller's space comes from ``middleware/session.py``): anything else answers 404, as if it did not exist. In dev mode
media stay open, because the dev frontend fetches them from another port without the cookie.
"""

from pathlib import Path

from fastapi.staticfiles import StaticFiles
from starlette.responses import Response

from config.constants import API_ERROR_NOT_FOUND, AUTH_MODE_DEV, PROJECT_AUDIO_SUBDIR, PROJECT_IR_SUBDIR
from services.access_service import auth_mode
from services.api_errors import api_error_response
from services.media_access import project_file_allowed, static_file_allowed


def _caller_space(scope) -> str:
    return (scope.get("state") or {}).get("session_id") or ""


def _not_found() -> Response:
    return api_error_response(404, "Not found.", API_ERROR_NOT_FOUND)


class NoStoreStaticFiles(StaticFiles):
    """StaticFiles that always sends `Cache-Control: no-store`.

    Generated audio, IRs, analysis JSONs and saved soundscape files are written
    in place / deleted at runtime (reprocess, calibrate, delete-sound, save),
    so browsers and Cloudflare must never serve a stale copy of the same URL.
    """

    async def get_response(self, path: str, scope) -> Response:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-store"
        return response


class OwnedStaticFiles(NoStoreStaticFiles):
    """/static: generated sounds, impulse responses and solver IRs, each only to its owner (outside dev mode)."""

    async def get_response(self, path: str, scope) -> Response:
        if auth_mode() != AUTH_MODE_DEV and not static_file_allowed(path, _caller_space(scope)):
            return _not_found()
        return await super().get_response(path, scope)


class ProjectMediaFiles(NoStoreStaticFiles):
    """Saved sounds, scene images and impulse responses of projects: ``<space_id>/<project_id>/<folder>/<file>``.

    Only the two media folders are served, never the scene, the model or its source file; outside dev mode only to
    the space in the path.
    """

    async def get_response(self, path: str, scope) -> Response:
        if auth_mode() != AUTH_MODE_DEV and not project_file_allowed(path, _caller_space(scope)):
            return _not_found()
        return await super().get_response(path, scope)

    def lookup_path(self, path: str):
        parts = Path(path).parts
        if len(parts) != 4 or parts[2] not in (PROJECT_AUDIO_SUBDIR, PROJECT_IR_SUBDIR):
            return "", None
        return super().lookup_path(path)
