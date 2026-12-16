"""Public read-only share links of projects: who may open one, and which media files and meshes a
`/share/<id>` visitor may fetch. What of the saved scene reaches the visitor is ``share_filter.py``.

Nothing here has session side effects (no temp restore): anonymous visitors have no identity at all, and
never learn the owner's space id.
"""

import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Optional

from config.constants import (
    API_ERROR_SHARE_BLOCKED,
    PROJECT_AUDIO_SUBDIR,
    PROJECT_IR_SUBDIR,
    PUBLIC_SHARE_PREFIX,
    SHARE_REPORTS_OPEN_PER_SHARE_MAX,
    SHARE_RESULTS_FILE_PREFIXES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    SOUNDSCAPE_JSON_FILENAME,
    TEMP_SIMULATIONS_DIR,
)
from models.schemas import ShareLinkResponse, SharedProject, SoundscapeData
from services.api_errors import ApiError
from services.metadata_store import MetadataStore
from services.model_versions import ProjectNotFoundError
from services.paths import project_dir
from services.project_service import ProjectService
from services import simulation_owners
from services.share_filter import filter_results, filter_soundscape, without_private_text
from utils.safe_path import is_plain_name

logger = logging.getLogger(__name__)


class ShareNotFound(Exception):
    """Unknown or revoked link, or its project was deleted."""


@dataclass
class PublicShare:
    payload: dict
    audio_files: set[str] = field(default_factory=set)
    ir_files: set[str] = field(default_factory=set)
    space_id: str = ""
    project_id: str = ""
    # Simulation run id (``current_simulation_id``) → engine, for the results JSON.
    result_runs: dict[str, str] = field(default_factory=dict)
    receiver_ids: set[str] = field(default_factory=set)
    grid_ids: set[str] = field(default_factory=set)


class ShareService:
    """The links of projects, and what their visitors may read. All methods block: call them in a thread."""

    def __init__(self, metadata: MetadataStore, projects: ProjectService) -> None:
        self._metadata = metadata
        self._projects = projects
        self._cache: dict[str, tuple[int, PublicShare]] = {}  # per soundscape.json mtime

    # ── owner ────────────────────────────────────────────────────────────
    def _own(self, space_id: str, project_id: str) -> None:
        if self._metadata.get_project(space_id, project_id) is None:
            raise ProjectNotFoundError(project_id)

    def link(self, space_id: str, project_id: str) -> ShareLinkResponse:
        self._own(space_id, project_id)
        return _link_info(self._metadata.get_project_share(project_id))

    def _not_blocked(self, project_id: str) -> None:
        if self._metadata.project_share_blocked(project_id):
            raise ApiError(403, "An administrator stopped the sharing of this project after a report.",
                           API_ERROR_SHARE_BLOCKED)

    def create(self, space_id: str, project_id: str) -> ShareLinkResponse:
        """The project's link, made now if it has none; 403 "share_blocked" once an administrator revoked one."""
        with self._metadata.transaction():
            self._own(space_id, project_id)
            self._not_blocked(project_id)
            return _link_info(self._metadata.get_or_create_project_share(project_id))

    def regenerate(self, space_id: str, project_id: str) -> ShareLinkResponse:
        """Another link; the old one stops working. 403 "share_blocked" like ``create``."""
        with self._metadata.transaction():
            self._own(space_id, project_id)
            self._not_blocked(project_id)
            self.revoke(space_id, project_id)
            return _link_info(self._metadata.get_or_create_project_share(project_id))

    def revoke(self, space_id: str, project_id: str) -> ShareLinkResponse:
        with self._metadata.transaction():
            self._own(space_id, project_id)
            self._metadata.revoke_project_share(project_id)
            return _link_info(None)

    # ── visitor ──────────────────────────────────────────────────────────
    def project(self, share_id: str) -> dict:
        """Row of the shared project; it holds the space id, so it never goes into an answer as it is."""
        project = self._metadata.resolve_share(share_id)
        if project is None:
            raise ShareNotFound(share_id)
        return project

    def report(self, share_id: str, reason: str, details: str) -> bool:
        """A visitor reports a live link (ShareNotFound otherwise); False when the link has
        SHARE_REPORTS_OPEN_PER_SHARE_MAX open reports already: nothing more is stored. Nothing of the visitor is."""
        with self._metadata.transaction():
            project = self.project(share_id)
            if self._metadata.count_open_share_reports(share_id) >= SHARE_REPORTS_OPEN_PER_SHARE_MAX:
                return False
            self._metadata.add_share_report(share_id, project["project_id"], reason, details)
        logger.info("Share %s reported (%s)", share_id, reason)
        return True

    def shared_project(self, share_id: str) -> SharedProject:
        return SharedProject(**{k: v for k, v in self.project(share_id).items() if k in SharedProject.model_fields})

    def manifest_json(self, share_id: str) -> str:
        """Manifest of the project's latest model revision."""
        project = self.project(share_id)
        return self._projects.manifest_json(project["space_id"], project["project_id"], None)

    def mesh_batch(self, share_id: str, hashes: Iterable[str]) -> bytes:
        """Like the owner's, for the meshes of the latest revision only: no older one is shared."""
        project = self.project(share_id)
        return self._projects.mesh_batch(project["space_id"], project["project_id"], hashes, only_head=True)

    def get_public_share(self, share_id: str) -> PublicShare:
        project = self.project(share_id)
        space_id, project_id = project["space_id"], project["project_id"]
        path = project_dir(space_id, project_id) / SOUNDSCAPE_JSON_FILENAME
        try:
            mtime = path.stat().st_mtime_ns
            cached = self._cache.get(share_id)
            if cached and cached[0] == mtime:
                return cached[1]
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:  # nothing saved yet: the model alone
            mtime, data = 0, SoundscapeData(project_id=project_id, model_name=project["name"]).model_dump()
        payload, audio_files, ir_files = filter_soundscape(data)
        payload = without_private_text(payload, space_id)
        result = PublicShare(
            payload=payload,
            audio_files=audio_files,
            ir_files=ir_files,
            space_id=space_id,
            project_id=project_id,
            result_runs={
                sim["current_simulation_id"]: sim["type"]
                for sim in payload.get("simulation_configs") or []
                if sim.get("current_simulation_id") and sim.get("type") in SHARE_RESULTS_FILE_PREFIXES
            },
            receiver_ids={r["id"] for r in payload.get("receivers") or []},
            grid_ids={g["id"] for g in payload.get("grid_listeners") or []},
        )
        self._cache[share_id] = (mtime, result)
        return result

    def media_path(self, share_id: str, kind: str, filename: str) -> Optional[Path]:
        """Disk path of a shared media file (``kind``: audio or ir), or None when it is not part of the
        share (or the name tries to escape the project folder)."""
        share = self.get_public_share(share_id)
        files, folder = {
            "audio": (share.audio_files, PROJECT_AUDIO_SUBDIR),
            "ir": (share.ir_files, PROJECT_IR_SUBDIR),
        }[kind]
        if filename not in files or not is_plain_name(filename):
            return None
        path = project_dir(share.space_id, share.project_id) / folder / filename
        return path if path.is_file() else None

    def simulation_results(self, share_id: str, simulation_id: str) -> Optional[dict]:
        """Results JSON (acoustic metrics) of a shared simulation run, with its
        per-pair results pruned to the shared listeners. None when the run is
        not part of the share or its file is gone."""
        share = self.get_public_share(share_id)
        engine = share.result_runs.get(simulation_id)
        if not engine or not is_plain_name(simulation_id):
            return None
        filename = f"{SHARE_RESULTS_FILE_PREFIXES[engine]}{simulation_id}{SIMULATION_RESULTS_FILE_SUFFIX}"
        path = project_dir(share.space_id, share.project_id) / filename
        if not path.is_file():
            # Not saved yet: temp/ holds every space's runs, and the scene may name any id, so only one of this space.
            path = Path(TEMP_SIMULATIONS_DIR) / filename
            if not path.is_file() or not simulation_owners.owns(simulation_id, share.space_id):
                return None
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return without_private_text(filter_results(data, share.receiver_ids, share.grid_ids), share.space_id)

    @staticmethod
    def media_base_urls(share_id: str) -> tuple[str, str]:
        base = f"{PUBLIC_SHARE_PREFIX}/{share_id}"
        return f"{base}/audio", f"{base}/ir"


def _link_info(share: Optional[dict]) -> ShareLinkResponse:
    return ShareLinkResponse(share_id=share["share_id"], created_at=share["created_at"]) if share else ShareLinkResponse()
