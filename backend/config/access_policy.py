"""Who may call each route: one table, read by the app-wide dependency ``services.plan_service.enforce_access``.

Levels:
  PUBLIC     no account needed (the middleware lets these paths through without a session).
  SIGNED_IN  any account, free ones included.
  SCENE      any account; a free one only within a scene generation, which the route counts
             (services/generation_credits.py).
  MEMBER     members only: a free account gets 403 "members_only" with the text of the route's feature.
  ADMIN      administrators only (``access_service.is_admin``); anyone else gets the 404 of a path without a route.
             Every /api/admin route, GET included, needs this entry: an unlisted GET would be SIGNED_IN.

A GET or HEAD route without an entry is SIGNED_IN; a route of any other method without an entry is refused as
MEMBER, and tests/test_access_policy.py fails until it has one. A GET that spends money or CPU needs an entry too.
``metered``: a free account may call it FREE_AUDIO_TOOLS_PER_DAY times a day, all such routes together.

In the cloudflare and dev modes every account is a member: nothing here changes what they may do.
"""

from dataclasses import dataclass
from enum import Enum
from typing import Optional


class Level(str, Enum):
    PUBLIC = "public"
    SIGNED_IN = "signed_in"
    SCENE = "scene"
    MEMBER = "member"
    ADMIN = "admin"


class Feature(str, Enum):
    """What a members-only route belongs to: it picks the text of the refusal."""

    IMPORT = "import"
    SIMULATION = "simulation"
    LIBRARY = "library"
    TOOL = "tool"


@dataclass(frozen=True)
class Rule:
    level: Level
    feature: Optional[Feature] = None
    metered: bool = False


MEMBERS_ONLY_TEXT = {
    Feature.IMPORT: "Importing models and project files, and model analysis, are part of full accounts.",
    Feature.SIMULATION: "Acoustic simulations, impulse responses and source directivities are part of full accounts.",
    Feature.LIBRARY: "The sound library is part of full accounts.",
    Feature.TOOL: "This tool is part of full accounts.",
}

SAFE_METHODS = ("GET", "HEAD")
UNLISTED_READ = Rule(Level.SIGNED_IN)
UNLISTED_CHANGE = Rule(Level.MEMBER, Feature.TOOL)

_PUBLIC = Rule(Level.PUBLIC)
_SIGNED_IN = Rule(Level.SIGNED_IN)
_METERED = Rule(Level.SIGNED_IN, metered=True)
_SCENE = Rule(Level.SCENE)
_IMPORT = Rule(Level.MEMBER, Feature.IMPORT)
_SIMULATION = Rule(Level.MEMBER, Feature.SIMULATION)
_LIBRARY = Rule(Level.MEMBER, Feature.LIBRARY)
_TOOL = Rule(Level.MEMBER, Feature.TOOL)
_ADMIN = Rule(Level.ADMIN)

# (method, route path template as FastAPI holds it) -> rule
ROUTE_ACCESS: dict[tuple[str, str], Rule] = {
    # ── no account ───────────────────────────────────────────────────────
    ("GET", "/"): _PUBLIC,
    ("GET", "/api/healthz"): _PUBLIC,
    ("GET", "/api/public/auth-config"): _PUBLIC,
    ("POST", "/api/auth/session"): _PUBLIC,
    ("POST", "/api/auth/logout"): _PUBLIC,
    ("POST", "/api/webhooks/clerk"): _PUBLIC,
    ("POST", "/api/public/client-diagnostics"): _PUBLIC,
    ("GET", "/api/public/share/{share_id}"): _PUBLIC,
    ("GET", "/api/public/share/{share_id}/model"): _PUBLIC,
    ("POST", "/api/public/share/{share_id}/model/meshes"): _PUBLIC,
    ("GET", "/api/public/share/{share_id}/audio/{filename}"): _PUBLIC,
    ("GET", "/api/public/share/{share_id}/ir/{filename}"): _PUBLIC,
    ("GET", "/api/public/share/{share_id}/materials"): _PUBLIC,
    ("GET", "/api/public/share/{share_id}/results/{simulation_id}"): _PUBLIC,
    ("POST", "/api/public/share/{share_id}/report"): _PUBLIC,  # rate limited per address, stores no identity
    # ── any account ──────────────────────────────────────────────────────
    ("POST", "/api/auth/accept-terms"): _SIGNED_IN,
    ("DELETE", "/api/me"): _SIGNED_IN,  # clerk mode only, with a fresh login
    ("POST", "/api/access-request"): _SIGNED_IN,
    ("GET", "/api/versions"): _SIGNED_IN,  # imports the services' libraries
    ("PUT", "/api/me/preferences"): _SIGNED_IN,
    ("POST", "/api/me/materials"): _SIGNED_IN,
    ("PUT", "/api/me/materials/{material_id}"): _SIGNED_IN,
    ("DELETE", "/api/me/materials/{material_id}"): _SIGNED_IN,
    ("PUT", "/api/me/directivities/{directivity_id}"): _SIGNED_IN,  # rename or delete what one has
    ("DELETE", "/api/me/directivities/{directivity_id}"): _SIGNED_IN,
    ("POST", "/api/bug-reports"): _SIGNED_IN,
    ("POST", "/api/projects"): _SIGNED_IN,  # FREE_PROJECTS_MAX, in services/project_service.py
    ("PATCH", "/api/projects/{project_id}"): _SIGNED_IN,
    ("DELETE", "/api/projects/{project_id}"): _SIGNED_IN,
    ("DELETE", "/api/uploads/{upload_id}"): _SIGNED_IN,
    ("POST", "/api/projects/{project_id}/model/meshes"): _SIGNED_IN,  # reads the project's own geometry
    ("DELETE", "/api/projects/{project_id}/model/versions/{version}"): _SIGNED_IN,
    ("PUT", "/api/projects/{project_id}/scene"): _SIGNED_IN,  # autosave: never counted
    ("POST", "/api/projects/{project_id}/scene/audio"): _METERED,
    ("POST", "/api/projects/{project_id}/scene/image"): _METERED,
    ("POST", "/api/projects/{project_id}/scene/send-scenes"): _SIGNED_IN,
    ("POST", "/api/projects/{project_id}/export"): _METERED,
    ("POST", "/api/projects/{project_id}/share"): _SIGNED_IN,
    ("POST", "/api/projects/{project_id}/share/regenerate"): _SIGNED_IN,
    ("DELETE", "/api/projects/{project_id}/share"): _SIGNED_IN,
    ("POST", "/api/storage/free"): _SIGNED_IN,
    ("POST", "/api/cleanup-generated-sounds"): _SIGNED_IN,
    ("POST", "/api/delete-generated-sounds"): _SIGNED_IN,
    ("POST", "/api/calibrate-audio"): _METERED,
    ("POST", "/api/audio/post-process"): _METERED,
    ("POST", "/api/reprocess-sounds"): _METERED,
    ("POST", "/api/analyze-loop"): _METERED,
    ("DELETE", "/api/extract-sed-segments/{filename}"): _SIGNED_IN,
    ("DELETE", "/api/impulse-responses/{ir_id}"): _SIGNED_IN,
    ("POST", "/api/tokens"): _SIGNED_IN,  # administrators only, by access_service.may_change_api_keys
    ("POST", "/api/tts/resolve-language"): _SIGNED_IN,  # local lookup, needed for the speech of a scene
    ("DELETE", "/api/tts/custom-voices/{voice_id}"): _SIGNED_IN,
    ("POST", "/api/jobs/{job_id}/meta"): _SIGNED_IN,
    ("POST", "/api/jobs/{job_id}/cancel"): _SIGNED_IN,
    # ── a scene generation ───────────────────────────────────────────────
    ("POST", "/api/scenarist"): _SCENE,
    ("POST", "/api/foley-artist"): _SCENE,
    ("POST", "/api/speech-agent"): _SCENE,
    ("POST", "/api/orchestrate"): _SCENE,
    ("POST", "/api/scenarios/{scenario_id}/duplicate"): _SCENE,
    ("POST", "/api/generate-sounds"): _SCENE,
    ("POST", "/api/generate-tts"): _SCENE,
    # ── members: import and model analysis ───────────────────────────────
    ("POST", "/api/uploads"): _IMPORT,
    ("PUT", "/api/uploads/{upload_id}/parts/{n}"): _IMPORT,
    ("POST", "/api/uploads/{upload_id}/complete"): _IMPORT,
    ("POST", "/api/projects/{project_id}/model/reimport"): _IMPORT,
    ("POST", "/api/projects/{project_id}/model/versions/{version}/restore"): _IMPORT,
    ("POST", "/api/projects/{project_id}/model/impact"): _IMPORT,
    ("POST", "/api/analyze-3dmodel"): _IMPORT,
    ("PATCH", "/api/analyze-3dmodel-result/{analysis_id}/objects/{object_index}"): _IMPORT,
    # ── members: simulations, impulse responses, directivities ───────────
    ("POST", "/api/simulation/preflight"): _SIMULATION,
    ("POST", "/api/pyroomacoustics/run-simulation"): _SIMULATION,
    ("POST", "/api/pyroomacoustics/run-simulation-geometry"): _SIMULATION,
    ("POST", "/api/pyroomacoustics/grid-point-ir"): _SIMULATION,
    ("POST", "/api/pffdtd/run-simulation"): _SIMULATION,
    ("POST", "/api/pffdtd/animation"): _SIMULATION,
    ("POST", "/api/pffdtd/voxel-preview"): _SIMULATION,
    ("POST", "/api/pffdtd/free-ir"): _SIMULATION,
    ("GET", "/api/pffdtd/gpu-memory"): _SIMULATION,  # runs nvidia-smi
    ("POST", "/api/hybrid/run-simulation"): _SIMULATION,
    ("POST", "/api/impulse-responses/upload"): _SIMULATION,
    ("POST", "/api/me/directivities/inspect"): _SIMULATION,
    ("POST", "/api/me/directivities/import"): _SIMULATION,
    # ── members: the sound library ───────────────────────────────────────
    ("POST", "/api/library/search"): _LIBRARY,
    ("POST", "/api/library/download"): _LIBRARY,
    # ── members: other tools ─────────────────────────────────────────────
    ("POST", "/api/generate-prompts-stream"): _TOOL,
    ("POST", "/api/scene-edit"): _TOOL,
    ("POST", "/api/tts/custom-voices"): _TOOL,
    ("POST", "/api/stable-audio/transform"): _TOOL,
    ("POST", "/api/analyze-sound-events"): _TOOL,
    ("POST", "/api/extract-sed-segments"): _TOOL,
    ("POST", "/api/elevenlabs/sound-effects"): _TOOL,
    # ── administrators ───────────────────────────────────────────────────
    ("GET", "/api/admin/overview"): _ADMIN,
    ("GET", "/api/admin/users"): _ADMIN,
    ("PATCH", "/api/admin/users/{user_id}"): _ADMIN,
    ("GET", "/api/admin/reports"): _ADMIN,
    ("POST", "/api/admin/reports/{report_id}/close"): _ADMIN,
}
