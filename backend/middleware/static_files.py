"""Static mounts for files that change at runtime: generated sounds, results, saved media."""

from pathlib import Path

from fastapi.staticfiles import StaticFiles
from starlette.responses import Response

from config.constants import PROJECT_AUDIO_SUBDIR, PROJECT_IR_SUBDIR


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


class ProjectMediaFiles(NoStoreStaticFiles):
    """Saved sounds, scene images and impulse responses of projects: ``<space_id>/<project_id>/<folder>/<file>``.

    Like ``/static``, media URLs carry no identity: the unguessable space id in them is the key. So only the two
    media folders are served, never the scene, the model or its source file.
    """

    def lookup_path(self, path: str):
        parts = Path(path).parts
        if len(parts) != 4 or parts[2] not in (PROJECT_AUDIO_SUBDIR, PROJECT_IR_SUBDIR):
            return "", None
        return super().lookup_path(path)
