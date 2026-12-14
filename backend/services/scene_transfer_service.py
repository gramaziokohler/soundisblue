"""Filesystem side of a sound-scene transfer between two saved scenes.

The pure merge (re-indexing, fresh ids, entity stripping) lives in
``services/scene_transfer_core.py``; this module plans and copies the media,
writes the merged scene as a new save of the target project.

Used by ``POST /api/projects/{project_id}/scene/send-scenes``; the admin CLI for
the old per-workspace storage, ``scripts/transfer_scenes.py``, shares
``plan_audio`` and ``write_json_atomic``.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import uuid
from pathlib import Path
from typing import Callable, Optional

from config.constants import (
    PROJECT_AUDIO_SUBDIR,
    SCENE_TRANSFER_ATTEMPTS,
    SCENE_TRANSFER_RENAME_HEX_LEN,
)
from models.schemas import SendScenesRequest, SendScenesResponse, SoundscapeData
from services.paths import is_plain_name, project_dir
from services.project_scene_files import ANALYSIS_SUBDIR
from services.project_scene_service import ProjectSceneService, SceneConflictError
from services.scene_transfer_core import (
    apply_audio_renames,
    extract_package,
    list_scenes,
    merge_package,
    package_analysis_files,
    package_audio_files,
)

logger = logging.getLogger(__name__)

_HASH_CHUNK_BYTES = 1 << 20


# ── media / io helpers (shared with scripts/transfer_scenes.py) ─────────────


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(_HASH_CHUNK_BYTES), b""):
            h.update(chunk)
    return h.hexdigest()


def plan_audio(
    find_source: Callable[[str], Optional[Path]], dst_dir: Path, names: list[str]
) -> tuple[dict, dict, set]:
    """``(copies {dest_name: source_path}, renames {old: new}, missing)``; ``find_source`` gives a name's file.

    A file already in the target with identical content is reused; a different
    file with the same name gets a short random suffix instead of overwriting it.
    """
    copies: dict[str, Path] = {}
    renames: dict[str, str] = {}
    missing: set[str] = set()
    for name in names:
        source = find_source(name)
        if source is None:
            missing.add(name)
            continue
        dest_name = name
        dest = dst_dir / dest_name
        if dest.is_file() and _sha256(dest) == _sha256(source):
            continue  # identical file already there — reuse it
        stem, ext = os.path.splitext(name)
        while (dst_dir / dest_name).exists() or dest_name in copies:
            dest_name = f"{stem}_{uuid.uuid4().hex[:SCENE_TRANSFER_RENAME_HEX_LEN]}{ext}"
        copies[dest_name] = source
        if dest_name != name:
            renames[name] = dest_name
    return copies, renames, missing


def write_json_atomic(path: Path, data: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


class SceneTransferError(Exception):
    """The scenes cannot be sent; the message says why."""


class SceneTransferService:
    """Copies sound scenes between two projects of one space."""

    def __init__(self, scenes: ProjectSceneService):
        self._scenes = scenes

    def send_scenes(self, space_id: str, source_id: str, request: SendScenesRequest) -> SendScenesResponse:
        """Append copies of the source's saved scenes to the target's.

        The copies get fresh ids and lose their object links (the target has other geometry); positions are reset
        unless ``keep_positions``. The target's save revision moves on, so a tab that has it open is told at its
        next save. SceneConflictError when the source was saved again since ``base_revision``.
        """
        target_id = request.target_project_id
        self._scenes.check_revision(space_id, source_id, request.base_revision)
        self._scenes.project(space_id, target_id)
        if source_id == target_id:
            raise SceneTransferError("Pick another project as the target.")
        source_scene = self._scenes.read(space_id, source_id)
        if source_scene is None:
            raise SceneTransferError("Save this project before sending its scenes.")
        source = source_scene.model_dump()
        number_by_usage = {s["usage_index"]: s["number"] for s in list_scenes(source)}
        if not request.usage_indices or any(u not in number_by_usage for u in request.usage_indices):
            raise SceneTransferError("Pick at least one sound scene of the saved project.")
        numbers = sorted({number_by_usage[u] for u in request.usage_indices})

        for _ in range(SCENE_TRANSFER_ATTEMPTS):
            try:
                return self._append(space_id, source_id, source, numbers, request)
            except SceneConflictError:
                continue  # the target was saved between our read and our write: merge with that
        raise SceneTransferError("The target project keeps changing. Close its other tabs and try again.")

    def _append(
        self, space_id: str, source_id: str, source: dict, numbers: list[int], request: SendScenesRequest
    ) -> SendScenesResponse:
        target_id = request.target_project_id
        revision = self._scenes.project(space_id, target_id)["save_revision"]
        target = self._scenes.read(space_id, target_id) or SoundscapeData(model_id=target_id)
        source_dir, target_dir = project_dir(space_id, source_id), project_dir(space_id, target_id)

        package = extract_package(source, numbers, strip_entities=True, reset_positions=not request.keep_positions)
        copies, renames, missing = plan_audio(
            lambda name: _existing(source_dir / PROJECT_AUDIO_SUBDIR, name),
            target_dir / PROJECT_AUDIO_SUBDIR, package_audio_files(package))
        apply_audio_renames(package, renames, missing)
        merged = SoundscapeData(**merge_package(target.model_dump(), package))

        for name, path in copies.items():
            _copy_new(path, target_dir / PROJECT_AUDIO_SUBDIR / name)
        for name in package_analysis_files(package):
            if path := _existing(source_dir / ANALYSIS_SUBDIR, name):
                _copy_new(path, target_dir / ANALYSIS_SUBDIR / name)
        self._scenes.write(space_id, target_id, merged, revision)

        logger.info("Sent %d scene(s) from project %s to %s", len(numbers), source_id, target_id)
        return SendScenesResponse(
            scenes_sent=len(numbers),
            sounds_sent=len(package["sound_configs"]),
            events_sent=len(package["events"]),
            audio_files_copied=len(copies),
            missing_audio_filenames=sorted(missing),
        )


def _existing(folder: Path, name: str) -> Optional[Path]:
    return folder / name if is_plain_name(name) and (folder / name).is_file() else None


def _copy_new(source: Path, dest: Path) -> None:
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, dest)
