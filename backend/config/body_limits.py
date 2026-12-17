"""The largest request body each route accepts: one table, read by ``middleware/body_limit.py`` for every request.

Every route has a limit: BODY_LIMIT_PUBLIC_BYTES under /api/public, BODY_LIMIT_DEFAULT_BYTES everywhere else (JSON).
A route that needs another one is listed below with the reason, computed from the caps it already has; a route that
reads its body itself (``capped_form``, ``capped_body``, ``request.stream()``) must be listed, which
tests/test_access_policy.py checks on the real app. The route's own cap still applies inside this one.

Every body but a file upload (``upload=True``: multipart files, model parts, never parsed as JSON) is a JSON body,
whatever its content type says, and also has a cap on its structure characters (``max_structure``, else
JSON_STRUCTURE_MAX_DEFAULT) and its nesting (JSON_DEPTH_MAX), checked by ``middleware/body_limit.JsonBodyGuard``
before anything parses it. ``one_per_user``: one such request of a user at a time.

``path`` is the route as declared: a ``{parameter}`` stands for one path segment.
"""

import re
from dataclasses import dataclass
from typing import Optional

from config.constants import (
    AUDIO_UPLOAD_MAX_BYTES,
    BODY_LIMIT_DEFAULT_BYTES,
    BODY_LIMIT_MESH_HASH_BYTES,
    BODY_LIMIT_PUBLIC_BYTES,
    BUG_REPORT_MAX_CONTEXT_BYTES,
    BUG_REPORT_MAX_SCREENSHOT_BYTES,
    CLERK_WEBHOOK_MAX_BYTES,
    CLIENT_DIAGNOSTICS_MAX_BODY_BYTES,
    DIRECTIVITY_MAX_UPLOAD_BYTES,
    IR_UPLOAD_MAX_BYTES,
    JSON_STRUCTURE_MAX_DEFAULT,
    JSON_STRUCTURE_MAX_SCENE,
    MODEL_MAX_OBJECTS,
    MODEL_UPLOAD_PART_BYTES,
    PUBLIC_API_PREFIX,
    REFERENCE_IMAGE_MAX_BYTES,
    REFERENCE_IMAGES_USED,
    SCENE_AUDIO_MAX_BYTES,
    SCENE_IMAGE_MAX_BYTES,
    SCENE_SAVE_MAX_BODY_BYTES,
    SHARE_REPORT_MAX_BODY_BYTES,
)

_BASE64_GROWTH = 4 / 3  # an image sent as a data URI in JSON
_IMAGES = int(REFERENCE_IMAGES_USED * REFERENCE_IMAGE_MAX_BYTES * _BASE64_GROWTH) + BODY_LIMIT_DEFAULT_BYTES
_BUG_REPORT = int(BUG_REPORT_MAX_SCREENSHOT_BYTES * _BASE64_GROWTH) + BUG_REPORT_MAX_CONTEXT_BYTES + 64 * 1024


@dataclass(frozen=True)
class BodyLimit:
    method: str
    path: str
    max_bytes: int
    reason: str
    upload: bool = False
    max_structure: Optional[int] = None
    one_per_user: bool = False


@dataclass(frozen=True)
class JsonRule:
    """What JsonBodyGuard checks of a JSON body."""
    max_bytes: int
    max_structure: int
    one_per_user: bool


BODY_LIMITS: tuple[BodyLimit, ...] = (
    # Projects
    BodyLimit("PUT", "/api/projects/{project_id}/scene", SCENE_SAVE_MAX_BODY_BYTES,
              "the scene as the browser sends it (compact JSON), plus the lists of files the save copies",
              max_structure=JSON_STRUCTURE_MAX_SCENE, one_per_user=True),
    BodyLimit("PUT", "/api/uploads/{upload_id}/parts/{n}", MODEL_UPLOAD_PART_BYTES,
              "one part of a chunked model or project-file upload", upload=True),
    BodyLimit("POST", "/api/projects/{project_id}/scene/audio", SCENE_AUDIO_MAX_BYTES,
              "a sound kept with the project (multipart, capped_form)", upload=True),
    BodyLimit("POST", "/api/projects/{project_id}/scene/image", SCENE_IMAGE_MAX_BYTES,
              "a reference image kept with the project (multipart, capped_form)", upload=True),
    # Audio tools (multipart, capped_form)
    BodyLimit("POST", "/api/calibrate-audio", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound to calibrate", upload=True),
    BodyLimit("POST", "/api/audio/post-process", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound for the FX panel",
              upload=True),
    BodyLimit("POST", "/api/analyze-sound-events", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound for SED", upload=True),
    BodyLimit("POST", "/api/extract-sed-segments", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound to cut into segments",
              upload=True),
    BodyLimit("POST", "/api/stable-audio/transform", AUDIO_UPLOAD_MAX_BYTES, "the source clip of a transform",
              upload=True),
    BodyLimit("POST", "/api/impulse-responses/upload", IR_UPLOAD_MAX_BYTES, "an uploaded impulse response",
              upload=True),
    BodyLimit("POST", "/api/me/directivities/inspect", DIRECTIVITY_MAX_UPLOAD_BYTES,
              "a measured directivity file (SOFA and others) to inspect", upload=True),
    BodyLimit("POST", "/api/me/directivities/import", DIRECTIVITY_MAX_UPLOAD_BYTES,
              "a measured directivity file to import", upload=True),
    # Agents that read reference images (data URIs in the JSON)
    BodyLimit("POST", "/api/analyze-3dmodel", _IMAGES, "the model's objects plus REFERENCE_IMAGES_USED screenshots"),
    BodyLimit("POST", "/api/scenarist", _IMAGES, "the scene request plus REFERENCE_IMAGES_USED reference images"),
    # Identity, reports
    BodyLimit("POST", "/api/bug-reports", _BUG_REPORT,
              "the description, the diagnostics context and one screenshot as a data URI"),
    BodyLimit("POST", "/api/webhooks/clerk", CLERK_WEBHOOK_MAX_BYTES, "one Clerk event (capped_body)"),
    # Public (no identity)
    BodyLimit("POST", "/api/public/client-diagnostics", CLIENT_DIAGNOSTICS_MAX_BODY_BYTES,
              "one crash or emergency event of a browser"),
    BodyLimit("POST", "/api/public/share/{share_id}/report", SHARE_REPORT_MAX_BODY_BYTES,
              "a visitor's report of a shared project (capped_body)"),
    BodyLimit("POST", "/api/public/share/{share_id}/model/meshes", MODEL_MAX_OBJECTS * BODY_LIMIT_MESH_HASH_BYTES,
              "the mesh hashes of a whole shared model, one request for a model of small meshes"),
)


def _pattern(path: str) -> re.Pattern:
    parts = [r"[^/]+" if p.startswith("{") and p.endswith("}") else re.escape(p) for p in path.split("/")]
    return re.compile("^" + "/".join(parts) + "$")


def _compile(limits: tuple[BodyLimit, ...]) -> tuple[tuple[str, re.Pattern, BodyLimit], ...]:
    return tuple((entry.method, _pattern(entry.path), entry) for entry in limits)


_table = _compile(BODY_LIMITS)


def _entry(method: str, path: str) -> Optional[BodyLimit]:
    for entry_method, pattern, entry in _table:
        if entry_method == method and pattern.match(path):
            return entry
    return None


def body_limit(method: str, path: str) -> int:
    """Bytes the body of this request may have."""
    entry = _entry(method, path)
    if entry is not None:
        return entry.max_bytes
    if path == PUBLIC_API_PREFIX or path.startswith(PUBLIC_API_PREFIX + "/"):
        return BODY_LIMIT_PUBLIC_BYTES
    return BODY_LIMIT_DEFAULT_BYTES


def json_rule(method: str, path: str) -> Optional[JsonRule]:
    """What a JSON body of this request may hold; None for a file upload, which nothing parses as JSON."""
    entry = _entry(method, path)
    if entry is not None and entry.upload:
        return None
    max_structure = entry.max_structure if entry is not None and entry.max_structure else JSON_STRUCTURE_MAX_DEFAULT
    return JsonRule(body_limit(method, path), max_structure, entry is not None and entry.one_per_user)
