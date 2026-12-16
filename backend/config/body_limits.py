"""The largest request body each route accepts: one table, read by ``middleware/body_limit.py`` for every request.

Every route has a limit: BODY_LIMIT_PUBLIC_BYTES under /api/public, BODY_LIMIT_DEFAULT_BYTES everywhere else (JSON).
A route that needs another one is listed below with the reason, computed from the caps it already has; a route that
reads its body itself (``capped_form``, ``capped_body``, ``request.stream()``) must be listed, which
tests/test_access_policy.py checks on the real app. The route's own cap still applies inside this one.

``path`` is the route as declared: a ``{parameter}`` stands for one path segment.
"""

import re
from dataclasses import dataclass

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
    MODEL_MAX_OBJECTS,
    MODEL_UPLOAD_PART_BYTES,
    PUBLIC_API_PREFIX,
    REFERENCE_IMAGE_MAX_BYTES,
    REFERENCE_IMAGES_USED,
    SCENE_AUDIO_MAX_BYTES,
    SCENE_IMAGE_MAX_BYTES,
    SCENE_JSON_MAX_BYTES,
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


BODY_LIMITS: tuple[BodyLimit, ...] = (
    # Projects
    BodyLimit("PUT", "/api/projects/{project_id}/scene", SCENE_JSON_MAX_BYTES + BODY_LIMIT_DEFAULT_BYTES,
              "the scene JSON (SCENE_JSON_MAX_BYTES) plus the lists of files the save copies"),
    BodyLimit("PUT", "/api/uploads/{upload_id}/parts/{n}", MODEL_UPLOAD_PART_BYTES,
              "one part of a chunked model or project-file upload"),
    BodyLimit("POST", "/api/projects/{project_id}/scene/audio", SCENE_AUDIO_MAX_BYTES,
              "a sound kept with the project (multipart, capped_form)"),
    BodyLimit("POST", "/api/projects/{project_id}/scene/image", SCENE_IMAGE_MAX_BYTES,
              "a reference image kept with the project (multipart, capped_form)"),
    # Audio tools (multipart, capped_form)
    BodyLimit("POST", "/api/calibrate-audio", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound to calibrate"),
    BodyLimit("POST", "/api/audio/post-process", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound for the FX panel"),
    BodyLimit("POST", "/api/analyze-sound-events", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound for SED"),
    BodyLimit("POST", "/api/extract-sed-segments", AUDIO_UPLOAD_MAX_BYTES, "an uploaded sound to cut into segments"),
    BodyLimit("POST", "/api/stable-audio/transform", AUDIO_UPLOAD_MAX_BYTES, "the source clip of a transform"),
    BodyLimit("POST", "/api/impulse-responses/upload", IR_UPLOAD_MAX_BYTES, "an uploaded impulse response"),
    BodyLimit("POST", "/api/me/directivities/inspect", DIRECTIVITY_MAX_UPLOAD_BYTES,
              "a measured directivity file (SOFA and others) to inspect"),
    BodyLimit("POST", "/api/me/directivities/import", DIRECTIVITY_MAX_UPLOAD_BYTES,
              "a measured directivity file to import"),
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


def _compile(limits: tuple[BodyLimit, ...]) -> tuple[tuple[str, re.Pattern, int], ...]:
    return tuple((entry.method, _pattern(entry.path), entry.max_bytes) for entry in limits)


_table = _compile(BODY_LIMITS)


def body_limit(method: str, path: str) -> int:
    """Bytes the body of this request may have."""
    for entry_method, pattern, max_bytes in _table:
        if entry_method == method and pattern.match(path):
            return max_bytes
    if path == PUBLIC_API_PREFIX or path.startswith(PUBLIC_API_PREFIX + "/"):
        return BODY_LIMIT_PUBLIC_BYTES
    return BODY_LIMIT_DEFAULT_BYTES
