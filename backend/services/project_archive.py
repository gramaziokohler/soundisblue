"""Project files (.sibproj): what they hold, and the export (docs/reference/project-file.md).

A ZIP with ``project.json`` and the project folder: the files of the scene, the manifest of the newest model revision
and the meshes it names. ``project_archive_reader.py`` reads one back. Both ends use the rules of this module, and the
export refuses what the import would refuse, so that every exported file can be imported.

A project file is made to be passed on. The space id of its author and the old access token of a scene therefore never
leave the server: ids in JSON files are replaced by placeholders, which the import fills with those of the new project.
"""

import json
import logging
import os
import re
import stat
import time
import zipfile
import zlib
from datetime import datetime, timezone
from itertools import islice
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Callable, Iterable, Iterator, NamedTuple, Optional

from config.constants import (
    APP_PACKAGE_JSON,
    ATOMIC_JSON_RESULT_RETRIES,
    ATOMIC_JSON_RETRY_DELAY_S,
    PROJECT_ARCHIVE_EXTENSION,
    PROJECT_ARCHIVE_HEADER,
    PROJECT_ARCHIVE_MAX_BYTES,
    PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES,
    PROJECT_ARCHIVE_MAX_ENTRIES,
    PROJECT_ARCHIVE_MAX_JSON_BYTES,
    PROJECT_ARCHIVE_MAX_NAME_CHARS,
    PROJECT_ARCHIVE_MAX_RATIO,
    PROJECT_ARCHIVE_MAX_UNPACKED_BYTES,
    PROJECT_ARCHIVE_PROJECT_TOKEN,
    PROJECT_ARCHIVE_RATIO_MIN_BYTES,
    PROJECT_ARCHIVE_SPACE_TOKEN,
    PROJECT_DOWNLOAD_NAME_FALLBACK,
    PROJECT_DOWNLOAD_NAME_MAX_CHARS,
    PROJECT_EXPORT_ATTEMPTS,
    PROJECT_EXPORT_MESH_BATCH,
    PROJECT_EXPORT_SKIPPED_MAX,
    PROJECT_SCENE_FOLDERS,
    SIMULATION_RESULTS_FILE_PREFIXES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    SOUNDSCAPE_JSON_FILENAME,
)
from models.schemas import ModelManifest, ProjectArchiveHeader
from services.metadata_store import MetadataStore
from services.model_content import sizes_of
from services.model_store import ModelStore
from services.model_versions import MissingBlobsError, ProjectNotFoundError, RevisionNotFoundError
from services.paths import export_path, project_dir
from services.upload_sessions import check_disk
from utils.atomic_json import replace_file
from utils.model_mesh import mesh_hash

logger = logging.getLogger(__name__)

Progress = Callable[[int, str], None]

_UNSAFE_CHARS = re.compile(r'[\x00-\x1f\x7f<>:"|?*\\]')
_UNSAFE_IN_DOWNLOAD = re.compile(r'[\x00-\x1f\x7f<>:"|?*\\/]')
_MODEL_FOLDER = "model"
_TEMP_SUFFIX = ".tmp"


class ProjectArchiveError(Exception):
    """The project cannot be exported, or the file not be imported; the text is for the user."""


# ── what an archive holds ────────────────────────────────────────────────
def manifest_entry(revision: int) -> str:
    return f"{_MODEL_FOLDER}/revisions/{revision}.json"


def mesh_entry(name: str) -> str:
    return f"{_MODEL_FOLDER}/meshes/{name[:2]}/{name}.bin"


def is_safe_path(name: str) -> bool:
    """A relative path with ``/`` that names the same file, inside the folder, on every system."""
    return all(
        0 < len(part) <= PROJECT_ARCHIVE_MAX_NAME_CHARS and part[-1] not in ". " and not _UNSAFE_CHARS.search(part)
        and not PureWindowsPath(part).is_reserved()
        for part in name.split("/"))


def is_scene_file(name: str) -> bool:
    """Does this path of a project folder belong to its scene? (``name`` is a safe path.)"""
    folder, *below = name.split("/")
    if not below:
        return name == SOUNDSCAPE_JSON_FILENAME or (
            name.startswith(SIMULATION_RESULTS_FILE_PREFIXES) and name.endswith(SIMULATION_RESULTS_FILE_SUFFIX))
    levels, extensions = PROJECT_SCENE_FOLDERS.get(folder, (0, ()))
    return len(below) == levels + 1 and PurePosixPath(name).suffix.lower() in extensions


def is_json(name: str) -> bool:
    return name.lower().endswith(".json")


def megabytes(n_bytes: int) -> str:
    return f"{n_bytes / 1024**2:,.0f} MB"


def download_name(project_name: str) -> str:
    """The project's name as a file name that every system accepts."""
    name = _UNSAFE_IN_DOWNLOAD.sub("_", project_name)[:PROJECT_DOWNLOAD_NAME_MAX_CHARS].strip(" ._")
    if PureWindowsPath(name).is_reserved():
        name = f"_{name}"
    return (name or PROJECT_DOWNLOAD_NAME_FALLBACK) + PROJECT_ARCHIVE_EXTENSION


# ── export ───────────────────────────────────────────────────────────────
class _SceneFile(NamedTuple):
    name: str
    path: Path
    size: int


class _Content(NamedTuple):
    """Everything that goes into the archive, as found at one moment."""
    soundscape: Optional[bytes]
    files: list[_SceneFile]
    skipped: list[str]
    project: dict
    manifest: Optional[ModelManifest]

    def mesh_sizes(self) -> dict[str, int]:
        return sizes_of(self.manifest.objects) if self.manifest else {}


def export_project(
    metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str, export_id: str, progress: Progress
) -> dict:
    """Write ``export_path(space_id, export_id)`` from what is saved now; returns the job's result.

    The project can be saved or get a new model meanwhile. The scene is read before the files and the model it refers
    to, and those never change, so the only conflict is one that disappears: the export then starts over.
    """
    target = export_path(space_id, export_id)
    target.parent.mkdir(parents=True, exist_ok=True)
    staged = target.with_name(target.name + _TEMP_SUFFIX)
    highest = 0

    def forward(value: int, status: str) -> None:  # a second attempt does not count back
        nonlocal highest
        if value > highest:
            highest = value
            progress(value, status)

    try:
        for attempt in range(1, PROJECT_EXPORT_ATTEMPTS + 1):
            try:
                content = _collect(metadata, store, space_id, project_id)
                _write(staged, content, store, space_id, forward)
                break
            except (FileNotFoundError, MissingBlobsError, RevisionNotFoundError) as exc:
                logger.info("export of project %s, attempt %d: %s", project_id, attempt, exc)
        else:
            raise ProjectArchiveError("The project keeps changing. Try again in a moment.")
        size = staged.stat().st_size
        if not replace_file(str(staged), str(target), ATOMIC_JSON_RESULT_RETRIES):
            raise PermissionError(f"{target} stayed locked by another process")
    finally:
        staged.unlink(missing_ok=True)
    return {
        "status": "exported", "export_id": export_id, "file_name": download_name(content.project["name"]),
        "size_bytes": size, "n_skipped": len(content.skipped),
        "skipped": content.skipped[:PROJECT_EXPORT_SKIPPED_MAX],
    }


def _too_large(what: str, actual: str, limit: str) -> ProjectArchiveError:
    return ProjectArchiveError(f"The project is too large for one file: {what} {actual}, the limit is {limit}.")


def _collect(metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str) -> _Content:
    if metadata.get_project(space_id, project_id) is None:
        raise ProjectNotFoundError(project_id)
    folder = project_dir(space_id, project_id)
    soundscape = _read_soundscape(folder / SOUNDSCAPE_JSON_FILENAME)
    files, skipped = _scene_files(folder)
    project = metadata.get_project(space_id, project_id)
    if project is None:
        raise ProjectNotFoundError(project_id)
    revision = project["model_revision"]
    manifest = store.read_manifest(space_id, project_id, revision) if revision else None
    content = _Content(soundscape, files, skipped, project, manifest)
    _check_limits(content)
    return content


def _scene_files(folder: Path) -> tuple[list[_SceneFile], list[str]]:
    """The scene's files except soundscape.json, and the paths that stay behind because they belong to no scene."""
    files, skipped = [], []
    for current, folders, names in os.walk(folder):
        if Path(current) == folder and _MODEL_FOLDER in folders:
            folders.remove(_MODEL_FOLDER)
        for path in (Path(current, n) for n in names):
            name = path.relative_to(folder).as_posix()
            if name == SOUNDSCAPE_JSON_FILENAME or name.endswith(_TEMP_SUFFIX):
                continue
            info = path.lstat()
            if stat.S_ISREG(info.st_mode) and is_safe_path(name) and is_scene_file(name):
                files.append(_SceneFile(name, path, info.st_size))
            else:
                skipped.append(name)
    if skipped:
        logger.warning("%d file(s) of %s are not exported, first: %s", len(skipped), folder.name, skipped[0])
    return sorted(files), sorted(skipped)


def _read_soundscape(path: Path) -> Optional[bytes]:
    """None when the project was never saved."""
    if not path.exists():
        return None
    content = _read_json(path)
    scene = json.loads(content) if content else None
    if not isinstance(scene, dict):
        raise ProjectArchiveError("The saved scene of this project cannot be read. Save it again, then export.")
    # Scenes saved with a Speckle model hold an access token.
    return dump_json({**scene, "auth_token": ""}) if scene.get("auth_token") else content


def _read_json(path: Path) -> Optional[bytes]:
    """None when it is not valid: a crashed run left half a file, and the import would refuse the whole project for
    it. Read again before giving up, because it may just be being written."""
    for attempt in range(PROJECT_EXPORT_ATTEMPTS):
        time.sleep(ATOMIC_JSON_RETRY_DELAY_S * attempt)
        content = path.read_bytes()
        try:
            json.loads(content)
            return content
        except (ValueError, RecursionError):
            continue
    return None


def _check_limits(content: _Content) -> None:
    """Before the work; ``_check_written`` has the last word."""
    meshes = content.mesh_sizes()
    n_entries = len(content.files) + len(meshes) + 3  # project.json, soundscape.json, manifest
    if n_entries > PROJECT_ARCHIVE_MAX_ENTRIES:
        raise _too_large("number of files", f"{n_entries:,}", f"{PROJECT_ARCHIVE_MAX_ENTRIES:,}")
    size = sum(f.size for f in content.files) + len(content.soundscape or b"") + sum(meshes.values())
    if size > PROJECT_ARCHIVE_MAX_UNPACKED_BYTES:
        raise _too_large("content", megabytes(size), megabytes(PROJECT_ARCHIVE_MAX_UNPACKED_BYTES))
    check_disk(size)


def _check_written(archive: zipfile.ZipFile, file_bytes: int) -> None:
    """What the import will measure, on the finished archive."""
    for what, actual, limit in (
        ("project file", file_bytes, PROJECT_ARCHIVE_MAX_BYTES),
        ("content", sum(info.file_size for info in archive.infolist()), PROJECT_ARCHIVE_MAX_UNPACKED_BYTES),
        ("file list", file_bytes - archive.start_dir, PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES),
    ):
        if actual > limit:
            raise _too_large(what, megabytes(actual), megabytes(limit))


def _write(staged: Path, content: _Content, store: ModelStore, space_id: str, progress: Progress) -> None:
    project_id = content.project["project_id"]
    meshes = content.mesh_sizes()
    total = max(1, sum(f.size for f in content.files) + sum(meshes.values()))
    done = 0

    def advance(n_bytes: int) -> None:
        nonlocal done
        done += n_bytes
        progress(5 + int(90 * done / total), "Writing the project file...")

    advance(0)
    with zipfile.ZipFile(staged, "w", strict_timestamps=False) as archive:
        if content.soundscape is not None:
            _add_json(archive, SOUNDSCAPE_JSON_FILENAME, _without_ids(content.soundscape, space_id, project_id))
        for file in content.files:
            if is_json(file.name):
                document = _read_json(file.path)
                if document is None:
                    content.skipped.append(file.name)
                else:
                    _add_json(archive, file.name, _without_ids(document, space_id, project_id))
            else:
                archive.write(file.path, file.name, zipfile.ZIP_STORED)  # sounds and .npz hardly get smaller
            advance(file.size)
        if content.manifest:
            for batch in _batches(meshes, PROJECT_EXPORT_MESH_BATCH):
                for name, blob in store.read_blobs(space_id, project_id, batch).items():
                    if mesh_hash(blob) != name:
                        raise ProjectArchiveError(
                            "A mesh of this project is damaged on the server. Upload the model again, then export.")
                    _add(archive, mesh_entry(name), blob)
                advance(sum(meshes[name] for name in batch))
            _add_json(archive, manifest_entry(content.manifest.revision), content.manifest.model_dump_json().encode())
        _add_json(archive, PROJECT_ARCHIVE_HEADER, _header(content).model_dump_json().encode())
    _check_written(archive, staged.stat().st_size)


def _batches(items: Iterable[str], size: int) -> Iterator[list[str]]:
    iterator = iter(items)
    while batch := list(islice(iterator, size)):
        yield batch


def _header(content: _Content) -> ProjectArchiveHeader:
    return ProjectArchiveHeader(
        app_version=_app_version(), exported_at=datetime.now(timezone.utc).isoformat(), name=content.project["name"],
        model_revision=content.manifest.revision if content.manifest else None,
        import_units=content.project["import_units"], import_up_axis=content.project["import_up_axis"])


def _app_version() -> str:
    """For support only: nothing depends on it."""
    try:
        return json.loads(APP_PACKAGE_JSON.read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError):
        return "unknown"


def _add_json(archive: zipfile.ZipFile, name: str, content: bytes) -> None:
    if len(content) > PROJECT_ARCHIVE_MAX_JSON_BYTES:
        raise _too_large(name, megabytes(len(content)), megabytes(PROJECT_ARCHIVE_MAX_JSON_BYTES))
    _add(archive, name, content)


def _add(archive: zipfile.ZipFile, name: str, content: bytes) -> None:
    """Compressed, unless that works so well that the import would take the entry for a zip bomb."""
    method = zipfile.ZIP_DEFLATED
    if len(content) > PROJECT_ARCHIVE_RATIO_MIN_BYTES:
        # Half the limit: the two compressors need not agree to the byte.
        if len(content) > len(zlib.compress(content)) * PROJECT_ARCHIVE_MAX_RATIO / 2:
            method = zipfile.ZIP_STORED
    archive.writestr(name, content, method)


# ── ids and secrets ──────────────────────────────────────────────────────
def _without_ids(content: bytes, space_id: str, project_id: str) -> bytes:
    """Both ids are long random hex strings: wherever they stand in the text, they are the ids."""
    return content.replace(space_id.encode(), PROJECT_ARCHIVE_SPACE_TOKEN.encode()).replace(
        project_id.encode(), PROJECT_ARCHIVE_PROJECT_TOKEN.encode())


def with_ids(value: Any, space_id: str, project_id: str, *, is_url: bool = False) -> Any:
    """The import's counterpart of ``_without_ids``, on parsed JSON. The space id is filled into fields named
    ``…url`` only: a file made for it could otherwise put it into a name, which people see and share."""
    if isinstance(value, dict):
        return {
            key: with_ids(item, space_id, project_id, is_url=key.lower().endswith("url"))
            for key, item in value.items()}
    if isinstance(value, list):
        return [with_ids(item, space_id, project_id, is_url=is_url) for item in value]
    if not isinstance(value, str):
        return value
    value = value.replace(PROJECT_ARCHIVE_PROJECT_TOKEN, project_id)
    return value.replace(PROJECT_ARCHIVE_SPACE_TOKEN, space_id) if is_url else value


def dump_json(scene: dict) -> bytes:
    """As saving a scene writes it."""
    return json.dumps(scene, indent=2, ensure_ascii=False).encode("utf-8")
