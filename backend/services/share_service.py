"""Public read-only share links of projects: build the filtered soundscape a
`/share/<id>` viewer receives, and decide which media files and meshes that
viewer may fetch.

The designer's selection lives in ``soundscape.json`` → ``share_config``
(``sceneIds`` / ``simulationIds`` / ``listenerIds`` / ``links``), saved by the
normal autosave, so a share is always *live*. Filtering here never mutates the
saved file and has no session side effects (no temp restore) — anonymous
viewers have no identity at all, and never learn the owner's space id.

Index-based references (``parent_usage_original_index``,
``sound_config_indices``, ``prompt_index``) are kept valid by *redacting*
non-shared scenes and sound configs into stubs instead of removing them.
"""

import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Optional

from config.constants import (
    PROJECT_AUDIO_SUBDIR,
    PROJECT_IR_SUBDIR,
    PUBLIC_SHARE_PREFIX,
    SHARE_PRIVATE_URL_PREFIXES,
    SHARE_RESULTS_FILE_PREFIXES,
    SHARE_OWNER_ONLY_SCENE_KEYS,
    SHARE_SCENE_CONFIG_TYPES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    SOUNDSCAPE_JSON_FILENAME,
    TEMP_SIMULATIONS_DIR,
)
from models.schemas import ShareLinkResponse, SharedProject, SoundscapeData
from services.metadata_store import MetadataStore
from services.model_versions import ProjectNotFoundError
from services.paths import is_plain_name, project_dir
from services.project_service import ProjectService
from services.scene_transfer_core import PROMPT_INDEX_BASE
from utils.acoustic_paths import filter_paths_receivers

logger = logging.getLogger(__name__)

# An address under a private mount, or a path on the server's disk.
_PRIVATE_LOCATION = re.compile(
    rf"(https?://[^/]*)?({'|'.join(map(re.escape, SHARE_PRIVATE_URL_PREFIXES))})/|[A-Za-z]:[\\/]")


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


def _listener_allowed(receiver_id: str, receiver_ids: set[str], grid_ids: set[str]) -> bool:
    """Receiver keys in IR mappings are single-listener ids or grid point ids
    (``${gridId}-${index}``)."""
    if receiver_id in receiver_ids:
        return True
    return any(receiver_id.startswith(f"{gid}-") for gid in grid_ids)


def _is_scene_config(config: dict) -> bool:
    """Mirrors frontend utils/scene-id.ts isSceneConfig (freeform needs a parent)."""
    if config.get("type") not in SHARE_SCENE_CONFIG_TYPES:
        return False
    return config.get("type") != "freeform" or config.get("parentContextOriginalIndex") is not None


def _stub_analysis_config(config: dict) -> dict:
    """Keep only what keeps indices and card lineage valid; no prompts leak."""
    stub = {
        "type": config.get("type"),
        "share_hidden": True,
    }
    for key in ("scene_id", "parentContextOriginalIndex", "sound_config_indices"):
        if key in config:
            stub[key] = config[key]
    return stub


def _context_config(config: dict) -> dict:
    """Non-scene (context) cards: only their title is useful to a viewer."""
    kept = {
        "type": config.get("type"),
        "display_name": config.get("display_name"),
    }
    for key in ("parentContextOriginalIndex", "sound_config_indices"):
        if key in config:
            kept[key] = config[key]
    title = (config.get("analysisResult") or {}).get("spaceTitle")
    if title:
        kept["analysisResult"] = {"analysisId": "", "architecturalObjects": [], "spaceTitle": title}
    return kept


def _stub_sound_config(config: dict) -> dict:
    return {
        "index": config.get("index"),
        "config_id": config.get("config_id"),
        "type": config.get("type"),
        "duration": config.get("duration", 0),
        "parent_usage_original_index": config.get("parent_usage_original_index"),
    }


def _event_card_index(event: dict) -> Optional[int]:
    idx = event.get("prompt_index")
    if not isinstance(idx, int):
        return None
    return idx // PROMPT_INDEX_BASE if idx >= PROMPT_INDEX_BASE else idx


def _without_private_text(value: Any, space_id: str) -> Any:
    """``value`` with every text that names the owner's space or a private location emptied: a net under the filter
    for fields that keep the address a file was loaded from."""
    if isinstance(value, dict):
        return {k: _without_private_text(v, space_id) for k, v in value.items()}
    if isinstance(value, list):
        return [_without_private_text(v, space_id) for v in value]
    if isinstance(value, str) and (space_id in value or _PRIVATE_LOCATION.match(value)):
        return ""
    return value


def filter_soundscape(data: dict) -> tuple[dict, set[str], set[str]]:
    """Return ``(filtered_data, allowed_audio_filenames, allowed_ir_filenames)``."""
    cfg = data.get("share_config") or {}
    scene_ids = set(cfg.get("sceneIds") or [])
    sim_ids = set(cfg.get("simulationIds") or [])
    listener_ids = set(cfg.get("listenerIds") or [])

    out = dict(data)

    # ── Scenes (analysis configs) ────────────────────────────────────────
    analysis = dict(data.get("analysis_state") or {})
    shared_scene_indices: set[int] = set()
    configs: list[dict] = []
    for i, config in enumerate(analysis.get("configs") or []):
        if _is_scene_config(config):
            if config.get("scene_id") in scene_ids:
                shared_scene_indices.add(i)
                configs.append({k: v for k, v in config.items() if k not in SHARE_OWNER_ONLY_SCENE_KEYS})
            else:
                configs.append(_stub_analysis_config(config))
        else:
            configs.append(_context_config(config))
    analysis["configs"] = configs
    out["analysis_state"] = analysis

    # ── Sound configs + events of shared scenes ──────────────────────────
    shared_config_ids: set[str] = set()
    shared_config_indices: set[int] = set()
    sound_configs: list[dict] = []
    for config in data.get("sound_configs") or []:
        # Directivity balloons are served by an authenticated route; share
        # viewers hear sources omnidirectionally.
        config = {k: v for k, v in config.items() if k != "directivity"}
        if config.get("parent_usage_original_index") in shared_scene_indices:
            if config.get("config_id"):
                shared_config_ids.add(config["config_id"])
            if config.get("index") is not None:
                shared_config_indices.add(config["index"])
            sound_configs.append(config)
        else:
            sound_configs.append(_stub_sound_config(config))
    out["sound_configs"] = sound_configs

    audio_files: set[str] = set()
    events: list[dict] = []
    for event in data.get("sound_events") or []:
        cid = event.get("config_id")
        shared = cid in shared_config_ids if cid else _event_card_index(event) in shared_config_indices
        if not shared:
            continue
        events.append({k: v for k, v in event.items() if k != "directivity"})
        for key in ("audio_filename", "fx_audio_filename"):
            if event.get(key):
                audio_files.add(event[key])
    out["sound_events"] = events

    # ── Listeners ────────────────────────────────────────────────────────
    receivers = [r for r in data.get("receivers") or [] if r.get("id") in listener_ids]
    grids = [g for g in data.get("grid_listeners") or [] if g.get("id") in listener_ids]
    receiver_ids = {r["id"] for r in receivers}
    grid_ids = {g["id"] for g in grids}
    out["receivers"] = receivers
    out["grid_listeners"] = grids
    if not _listener_allowed(data.get("selected_receiver_id") or "", receiver_ids, grid_ids):
        out["selected_receiver_id"] = None

    # ── Simulations (IRs pruned to shared listeners) ─────────────────────
    ir_files: set[str] = set()
    simulations: list[dict] = []
    for sim in data.get("simulation_configs") or []:
        if sim.get("id") not in sim_ids:
            continue
        sim = dict(sim)
        mapping = sim.get("source_receiver_ir_mapping") or {}
        pruned: dict = {}
        for pos_key, by_receiver in mapping.items():
            # The client builds the address from the file name; ``url`` is where the owner loaded it from.
            kept = {
                rid: {**ir, "url": ""} for rid, ir in (by_receiver or {}).items()
                if _listener_allowed(rid, receiver_ids, grid_ids)
            }
            if kept:
                pruned[pos_key] = kept
                ir_files.update(ir.get("filename") for ir in kept.values() if ir.get("filename"))
        if mapping:
            sim["source_receiver_ir_mapping"] = pruned
        if sim.get("receiver_positions"):
            sim["receiver_positions"] = {
                rid: p for rid, p in sim["receiver_positions"].items()
                if _listener_allowed(rid, receiver_ids, grid_ids)
            }
        simulations.append(sim)
    out["simulation_configs"] = simulations
    out["active_simulation_index"] = None
    shared_sim_ids = {s["id"] for s in simulations}

    # ── Never leak owner data / tokens ───────────────────────────────────
    out.pop("auth_token", None)
    # Only the custom materials a shared simulation uses (to color the acoustic view).
    used_materials = {
        material_id
        for sim in simulations
        for material_id in (sim.get("speckle_material_assignments") or {}).values()
    }
    out["custom_materials"] = [m for m in data.get("custom_materials") or [] if m.get("id") in used_materials]
    out["directivities"] = []

    shared_scene_ids = {configs[i].get("scene_id") for i in shared_scene_indices}
    all_listener_ids = receiver_ids | grid_ids
    links = [
        link for link in cfg.get("links") or []
        if (not link.get("sceneId") or link["sceneId"] in shared_scene_ids)
        and (not link.get("simulationId") or link["simulationId"] in shared_sim_ids)
        and (not link.get("listenerId") or link["listenerId"] in all_listener_ids)
    ]
    out["share_config"] = {
        "sceneIds": sorted(shared_scene_ids),
        "simulationIds": sorted(shared_sim_ids),
        "listenerIds": sorted(all_listener_ids),
        "links": links,
    }
    return out, audio_files, ir_files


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

    def create(self, space_id: str, project_id: str) -> ShareLinkResponse:
        """The project's link, made now if it has none."""
        with self._metadata.transaction():
            self._own(space_id, project_id)
            return _link_info(self._metadata.get_or_create_project_share(project_id))

    def regenerate(self, space_id: str, project_id: str) -> ShareLinkResponse:
        """Another link; the old one stops working."""
        with self._metadata.transaction():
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
            mtime, data = 0, SoundscapeData(model_id=project_id, model_name=project["name"]).model_dump()
        payload, audio_files, ir_files = filter_soundscape(data)
        payload = _without_private_text(payload, space_id)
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
        for directory in (project_dir(share.space_id, share.project_id), Path(TEMP_SIMULATIONS_DIR)):
            path = directory / filename
            if path.is_file():
                break
        else:
            return None
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        data["results"] = [
            r for r in data.get("results") or []
            if _listener_allowed(r.get("receiver_id") or "", share.receiver_ids, share.grid_ids)
        ]
        if data.get("paths"):
            data["paths"] = filter_paths_receivers(
                data["paths"], lambda rid: _listener_allowed(rid, share.receiver_ids, share.grid_ids))
        return _without_private_text(data, share.space_id)

    @staticmethod
    def media_base_urls(share_id: str) -> tuple[str, str]:
        base = f"{PUBLIC_SHARE_PREFIX}/{share_id}"
        return f"{base}/audio", f"{base}/ir"


def _link_info(share: Optional[dict]) -> ShareLinkResponse:
    return ShareLinkResponse(share_id=share["share_id"], created_at=share["created_at"]) if share else ShareLinkResponse()
