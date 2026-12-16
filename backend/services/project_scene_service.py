"""A project's scene: ``soundscape.json`` and the files it refers to, in ``data/projects/<space_id>/<project_id>/``.

All methods block (files, SQLite): the routes call them in a thread. ``space_id`` is always the caller's own, and a
project outside it raises ProjectNotFoundError, like one that does not exist.

``projects.save_revision`` counts the saves. Every save names the one it is based on; when another tab has saved
since, the save is refused with SceneConflictError and nothing of it is kept.
"""

import json
import logging
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO, Iterable, Optional

from config.constants import (
    DIRECTIVITY_SOUNDSCAPE_SUBDIR,
    SCENE_JSON_MAX_BYTES,
    PROJECT_AUDIO_SUBDIR,
    PROJECT_FILES_URL_PREFIX,
    PROJECT_IR_SUBDIR,
    SCENE_REPLACE_RETRIES,
    SCENE_IMAGE_FILENAME_PREFIX,
    SIMULATION_RESULTS_FILE_PREFIXES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    SOUNDSCAPE_JSON_FILENAME,
)
from models.schemas import ProjectStats, SceneLoadResponse, SceneSaveRequest, SceneSaveResponse, SoundscapeData
from services import project_scene_files as files
from services import simulation_owners
from services.directivity_service import copy_library_files_to_project
from services.grid_heatmap_store import drop_other_grids, restore_grids, save_grids, saved_bytes, saved_root
from services.media_quota import media_quota
from services.metadata_store import MetadataStore
from services.model_versions import ModelStoreBusyError, ProjectNotFoundError
from services.paths import project_dir
from utils.atomic_json import replace_file

logger = logging.getLogger(__name__)


class SceneConflictError(Exception):
    """The project was saved again since the revision this change is based on."""

    def __init__(self, save_revision: int):
        super().__init__("This project was saved from another tab or device since you last loaded it.")
        self.save_revision = save_revision


class SceneTooLargeError(Exception):
    """The scene's JSON is larger than SCENE_JSON_MAX_BYTES."""

    def __init__(self) -> None:
        super().__init__(f"This scene is too large to save (more than {SCENE_JSON_MAX_BYTES // 1024**2} MB).")


class SceneUnreadableError(Exception):
    """``soundscape.json`` exists but cannot be read. Never taken for "nothing saved": a save would replace it."""

    def __init__(self) -> None:
        super().__init__("The saved scene of this project could not be read. Nothing was changed.")


class ProjectSceneService:
    def __init__(self, metadata: MetadataStore):
        self._metadata = metadata

    def project(self, space_id: str, project_id: str) -> dict:
        project = self._metadata.get_project(space_id, project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        return project

    # ── load ─────────────────────────────────────────────────────────────
    def read(self, space_id: str, project_id: str) -> Optional[SoundscapeData]:
        """The saved scene; None when nothing has been saved yet."""
        path = project_dir(space_id, project_id) / SOUNDSCAPE_JSON_FILENAME
        try:
            return SoundscapeData(**json.loads(path.read_text(encoding="utf-8")))
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as e:  # ValueError: broken JSON, or pydantic's ValidationError
            logger.error("Unreadable scene of project %s: %s", project_id, e)
            raise SceneUnreadableError() from e

    def load_json(self, space_id: str, project_id: str) -> str:
        """The answer of ``GET …/scene``, serialised in the caller's thread: results make it megabytes long.

        Also puts the files the session reads from ``temp/`` back there.
        """
        # Before the file: a save in between then makes this client's next save stale, never silently lost.
        revision = self.project(space_id, project_id)["save_revision"]
        folder = project_dir(space_id, project_id)
        scene = self.read(space_id, project_id)
        missing: list[str] = []
        if scene is not None:
            with files.counting_copies() as copied:
                missing = files.recover_audio(folder, scene, space_id)
                files.restore_irs(folder, space_id)
            media_quota.added(space_id, copied.nbytes)
            files.restore_analyses(folder, space_id)
            try:
                restore_grids(folder)
            except OSError as e:
                logger.warning("Could not restore the grid heatmaps of project %s: %s", project_id, e)
            _claim_saved_runs(space_id, folder, scene)
        media = f"{PROJECT_FILES_URL_PREFIX}/{space_id}/{project_id}"
        return SceneLoadResponse(
            soundscape_data=scene,
            save_revision=revision,
            audio_base_url=f"{media}/{PROJECT_AUDIO_SUBDIR}",
            ir_base_url=f"{media}/{PROJECT_IR_SUBDIR}",
            missing_audio_filenames=missing,
        ).model_dump_json()

    # ── save ─────────────────────────────────────────────────────────────
    def save(
        self, space_id: str, project_id: str, user_hash: str, request: SceneSaveRequest, *, plan: Optional[str]
    ) -> SceneSaveResponse:
        """Save the scene. A space that is full (services/media_quota.py, by ``plan``) still saves its JSON, without
        copying more media into the project; SceneTooLargeError above SCENE_JSON_MAX_BYTES."""
        self.check_revision(space_id, project_id, request.base_revision)
        # Copied before the transaction, which must stay short. Files only add up: if the save turns out to be
        # stale after all, they are extra copies that no scene refers to.
        media_skipped = not media_quota.has_room(space_id, plan)
        if not media_skipped:
            with files.counting_copies() as copied:
                audio, irs = self._copy_media(space_id, project_id, user_hash, request)
            media_quota.added(space_id, copied.nbytes)
        else:
            logger.info("Space %s is full: the scene of project %s is saved without copying its media",
                        space_id, project_id)
            audio, irs = 0, 0
        revision = self.write(space_id, project_id, request.soundscape_data, request.base_revision)
        # Only now that the scene which no longer refers to them is the saved one.
        drop_other_grids(project_dir(space_id, project_id), _simulation_ids(request.soundscape_data))
        return SceneSaveResponse(save_revision=revision, audio_files_copied=audio, ir_files_copied=irs,
                                 media_skipped=media_skipped)

    def check_revision(self, space_id: str, project_id: str, base_revision: int) -> dict:
        """The project's row, if ``base_revision`` is its last save."""
        project = self.project(space_id, project_id)
        if project["save_revision"] != base_revision:
            raise SceneConflictError(project["save_revision"])
        return project

    def write(self, space_id: str, project_id: str, scene: SoundscapeData, base_revision: int) -> int:
        """Replace the scene file if ``base_revision`` is still the last save; returns the new save revision."""
        folder = project_dir(space_id, project_id)
        folder.mkdir(parents=True, exist_ok=True)
        scene.project_id = project_id
        scene.created_at = scene.created_at or datetime.now(timezone.utc).isoformat()
        path = folder / SOUNDSCAPE_JSON_FILENAME
        tmp = folder / f"{SOUNDSCAPE_JSON_FILENAME}.{uuid.uuid4().hex}.tmp"
        try:
            scene.model_name = self.project(space_id, project_id)["name"]
            # Streamed to the file: the indented text of a large scene is millions of pieces, never held at once.
            with open(tmp, "w", encoding="utf-8", newline="\n") as f:
                json.dump(scene.model_dump(), f, indent=2, ensure_ascii=False)
            if tmp.stat().st_size > SCENE_JSON_MAX_BYTES:
                raise SceneTooLargeError()
            with self._metadata.transaction():
                self.check_revision(space_id, project_id, base_revision)
                revision = self._metadata.advance_save_revision(space_id, project_id)
                if not replace_file(str(tmp), str(path), SCENE_REPLACE_RETRIES):
                    raise ModelStoreBusyError(f"{path.name} stayed locked by another process")
            return revision
        except ProjectNotFoundError:
            shutil.rmtree(folder, ignore_errors=True)  # deleted meanwhile: do not bring its folder back
            raise
        finally:
            tmp.unlink(missing_ok=True)

    def _copy_media(
        self, space_id: str, project_id: str, user_hash: str, request: SceneSaveRequest
    ) -> tuple[int, int]:
        """Copy what the scene refers to into the project; returns the numbers of sounds and impulse responses."""
        folder = project_dir(space_id, project_id)
        audio = files.copy_audio(folder, request.audio_urls, space_id)
        irs = files.copy_irs(folder, request.ir_urls, space_id)
        # Only runs of this space: a scene may name any id, and the files of another space's run are not the caller's.
        runs = [s for s in _simulation_ids(request.soundscape_data) if s and simulation_owners.owns(s, space_id)]
        files.copy_results(folder, runs)
        files.copy_analyses(folder, space_id, request.analysis_ids, request.scenario_ids)
        try:
            save_grids(folder, runs)
            copy_library_files_to_project(user_hash, folder / DIRECTIVITY_SOUNDSCAPE_SUBDIR, request.directivity_ids)
        except OSError as e:
            logger.warning("Could not copy the grids or directivities of project %s: %s", project_id, e)
        return audio, irs

    # ── media uploads ────────────────────────────────────────────────────
    def add_audio(self, space_id: str, project_id: str, sound_id: str, extension: str, content: BinaryIO, *,
                  plan: Optional[str]) -> str:
        """Keep a sound that exists only in the browser; returns its file name. Each upload gets its own name, so two
        cards never overwrite each other's. 403 "storage_limit" when it does not fit in the space."""
        safe_id = "".join(c if c.isalnum() or c in "-_" else "_" for c in sound_id)
        return self._add_media(space_id, project_id, f"{safe_id}_{uuid.uuid4().hex[:8]}{extension}", content, plan)

    def add_image(self, space_id: str, project_id: str, extension: str, content: BinaryIO, *,
                  plan: Optional[str]) -> str:
        """Keep a scene's reference image, beside the sounds so that one base URL serves both."""
        name = f"{SCENE_IMAGE_FILENAME_PREFIX}_{uuid.uuid4().hex}{extension}"
        return self._add_media(space_id, project_id, name, content, plan)

    def _add_media(self, space_id: str, project_id: str, name: str, content: BinaryIO, plan: Optional[str]) -> str:
        self.project(space_id, project_id)
        size = content.seek(0, 2)
        content.seek(0)
        with media_quota.check(space_id, plan, size) as room:  # released if the write fails
            folder = project_dir(space_id, project_id) / PROJECT_AUDIO_SUBDIR
            folder.mkdir(parents=True, exist_ok=True)
            with open(folder / name, "wb") as f:
                shutil.copyfileobj(content, f)
            room.done(size)
        return name

    # ── stats ────────────────────────────────────────────────────────────
    def stats(self, space_id: str, project_id: str) -> ProjectStats:
        """Counts of the saved scene and sizes of its files. The model's storage is ``GET /api/storage``."""
        self.project(space_id, project_id)
        folder = project_dir(space_id, project_id)
        scene = self.read(space_id, project_id)
        path = folder / SOUNDSCAPE_JSON_FILENAME
        audio = _files(folder / PROJECT_AUDIO_SUBDIR)
        irs = _files(folder / PROJECT_IR_SUBDIR)
        analyses = _files(folder / files.ANALYSIS_SUBDIR)
        results = files.results_files(folder)
        scene_file = [path] if path.is_file() else []
        everything = [*scene_file, *audio, *irs, *analyses, *results]
        modified = max((f.stat().st_mtime for f in everything), default=None)
        return ProjectStats(
            found=scene is not None,
            sound_configs=len(scene.sound_configs) if scene else 0,
            sound_events=len(scene.sound_events) if scene else 0,
            receivers=len(scene.receivers) if scene else 0,
            simulation_configs=len(scene.simulation_configs) if scene else 0,
            analysis_cards=len((scene.analysis_state or {}).get("configs") or []) if scene else 0,
            audio_files=len(audio),
            audio_size_bytes=_size(audio),
            ir_files=len(irs),
            ir_size_bytes=_size(irs),
            analysis_files=len(analyses),
            simulation_result_files=len(results),
            total_size_bytes=_size(everything) + saved_bytes(folder),
            created_at=scene.created_at if scene else None,
            last_modified=datetime.fromtimestamp(modified, tz=timezone.utc).isoformat() if modified else None,
        )


def _simulation_ids(scene: SoundscapeData) -> list[Optional[str]]:
    return [config.current_simulation_id for config in scene.simulation_configs]


def _claim_saved_runs(space_id: str, folder: Path, scene: SoundscapeData) -> None:
    """Make the space an owner again of the runs whose files the project holds, once the temp records of their owners
    have been pruned (``services/simulation_owners.py``).

    Safe because only the server puts a run's files into a project folder, under an id that is the space's: a save
    copies only runs the space owns, a project file's runs get fresh ids on import
    (``project_archive_reader._new_run_ids``), and ``scripts/import_shared_scene.py`` brings the share owner's own runs
    into that owner's space. A new way of writing run files into a project must keep that true."""
    saved = {path.name for path in files.results_files(folder)}
    grids = saved_root(folder)
    for simulation_id in filter(None, _simulation_ids(scene)):
        names = (f"{prefix}{simulation_id}{SIMULATION_RESULTS_FILE_SUFFIX}" for prefix in SIMULATION_RESULTS_FILE_PREFIXES)
        if any(name in saved for name in names) or (grids / simulation_id).is_dir():
            try:
                simulation_owners.claim(simulation_id, space_id)
            except ValueError:  # an id no run has
                continue


def _files(folder: Path) -> list[Path]:
    return [f for f in folder.rglob("*") if f.is_file()]


def _size(paths: Iterable[Path]) -> int:
    return sum(f.stat().st_size for f in paths)
