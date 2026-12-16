"""Reads an uploaded project file (.sibproj) that anybody may have made (docs/reference/project-file.md).

``read_archive`` checks everything before the import writes to ``data/``: the ZIP itself (paths, links, sizes,
compression), that it holds a project and nothing else, the manifest, and every mesh against its hash. What it unpacks
goes into the upload's folder under numbered names, so a path of the archive is never used before it was checked.

``save_unpacked`` / ``load_unpacked`` keep the result there while the import waits for storage space.
"""

import json
import re
import shutil
import stat
import uuid
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Callable, Iterator, Optional

from pydantic import ValidationError

from config.constants import (
    MODEL_MAX_OBJECTS,
    MODEL_MAX_TRIANGLES,
    MODEL_REVISION_NOT_IN_PROJECT,
    PROJECT_ARCHIVE_PROJECT_TOKEN,
    PROJECT_ARCHIVE_CHUNK_BYTES,
    PROJECT_ARCHIVE_FORMAT,
    PROJECT_ARCHIVE_HEADER,
    PROJECT_ARCHIVE_MAX_BYTES,
    PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES,
    PROJECT_ARCHIVE_MAX_ENTRIES,
    PROJECT_ARCHIVE_MAX_JSON_BYTES,
    PROJECT_ARCHIVE_MAX_RATIO,
    PROJECT_ARCHIVE_MAX_UNPACKED_BYTES,
    PROJECT_ARCHIVE_RATIO_MIN_BYTES,
    PROJECT_SCENE_FOLDERS,
    SIMULATION_ID_PATTERN,
    SIMULATION_RESULTS_FILE_PREFIXES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    GRID_HEATMAP_SAVED_DIRNAME,
    SOUNDSCAPE_JSON_FILENAME,
)
from models.schemas import ConvertedModel, ModelManifest, ProjectArchiveHeader
from services.model_content import check_blobs, check_content, sizes_of
from services.model_import import ImportOptions
from services.model_import.converted import load_converted, save_converted
from services.project_archive import (
    Progress,
    ProjectArchiveError,
    dump_json,
    is_json,
    is_safe_path,
    is_scene_file,
    manifest_entry,
    megabytes,
    mesh_entry,
    with_ids,
)
from services.upload_sessions import check_disk
from utils.atomic_json import write_json

_NOT_A_PROJECT = "This is not a project file of Sound is blue, or it is incomplete."
_DAMAGED = "The project file is damaged: {} cannot be read."
_BAD_MODEL = "The model in this project file cannot be read."
_MESH_ENTRY = re.compile(r"model/meshes/[0-9a-f]{2}/[0-9a-f]{32}\.bin")
_MODEL_FOLDERS = re.compile(r"model(/revisions|/meshes(/[0-9a-f]{2})?)?")
_ENCRYPTED = 0x1  # flag bit of a ZIP entry
_SCENE_FOLDER = "scene"
_ASSEMBLED_FOLDER = "assembled"
_INDEX = "unpacked.json"
_RUN_FILE = re.compile(
    rf"(?:{'|'.join(map(re.escape, SIMULATION_RESULTS_FILE_PREFIXES))})({SIMULATION_ID_PATTERN})"
    rf"{re.escape(SIMULATION_RESULTS_FILE_SUFFIX)}|{re.escape(GRID_HEATMAP_SAVED_DIRNAME)}/({SIMULATION_ID_PATTERN})/.+")
_RUN_ID = re.compile(SIMULATION_ID_PATTERN)


@dataclass
class UnpackedProject:
    """A checked project. ``files``: path in the project folder and size of ``folder/scene/<position>``."""
    folder: Path
    header: ProjectArchiveHeader
    files: list[tuple[str, int]]
    model: Optional[ConvertedModel]
    blobs: dict[str, bytes]

    def assemble(self) -> Optional[Path]:
        """A folder with the scene under its real names, to be moved into place; None without any file. It is made
        here, under temp/, so that a job killed while copying leaves nothing behind in data/."""
        if not self.files:
            return None
        target = self.folder / _ASSEMBLED_FOLDER
        shutil.rmtree(target, ignore_errors=True)
        for n, (name, _) in enumerate(self.files):
            path = target / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(_scene_file(self.folder, n), path)
        return target


def _scene_file(folder: Path, n: int) -> Path:
    return folder / _SCENE_FOLDER / str(n)


# ── while the import waits for space ─────────────────────────────────────
def save_unpacked(project: UnpackedProject) -> None:
    """The index comes last: it only exists next to everything it names."""
    if project.model:
        save_converted(project.folder, project.model, project.blobs)
    write_json(str(project.folder / _INDEX), {"header": project.header.model_dump(), "files": project.files})


def load_unpacked(folder: Path) -> Optional[UnpackedProject]:
    """None unless every file is still there: the janitor deletes them one by one."""
    try:
        index = json.loads((folder / _INDEX).read_text(encoding="utf-8"))
        files = [(name, size) for name, size in index["files"]]
        if any(_scene_file(folder, n).stat().st_size != size for n, (_, size) in enumerate(files)):
            return None
    except FileNotFoundError:
        return None
    header = ProjectArchiveHeader(**index["header"])
    if header.model_revision is None:
        return UnpackedProject(folder, header, files, None, {})
    saved = load_converted(folder, ImportOptions(header.import_units, header.import_up_axis))
    return UnpackedProject(folder, header, files, *saved) if saved else None


# ── reading ──────────────────────────────────────────────────────────────
def read_archive(file: Path, folder: Path, space_id: str, project_id: str, progress: Progress) -> UnpackedProject:
    """Check the file and unpack it into ``folder``; ProjectArchiveError when anything is wrong with it. The two ids
    are those of the project it will become."""
    (folder / _INDEX).unlink(missing_ok=True)
    shutil.rmtree(folder / _SCENE_FOLDER, ignore_errors=True)
    size = file.stat().st_size
    if size > PROJECT_ARCHIVE_MAX_BYTES:
        raise _over("The file", megabytes(size), megabytes(PROJECT_ARCHIVE_MAX_BYTES))
    with open(file, "rb") as raw, _open_zip(raw) as archive:
        return _read(archive, folder, space_id, project_id, progress)


def _over(what: str, actual: str, limit: str) -> ProjectArchiveError:
    return ProjectArchiveError(f"{what} has {actual}; the limit is {limit}.")


def _open_zip(raw: BinaryIO) -> zipfile.ZipFile:
    try:
        # ZipFile reads the whole directory into memory, so its size is checked first, as ZipFile itself finds it.
        end = zipfile._EndRecData(raw)
        if not end:
            raise ProjectArchiveError(_NOT_A_PROJECT)
        if end[zipfile._ECD_SIZE] > PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES:
            raise _over("The file list", megabytes(end[zipfile._ECD_SIZE]),
                        megabytes(PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES))
        return zipfile.ZipFile(raw)
    except (zipfile.BadZipFile, NotImplementedError, OSError, ValueError):
        raise ProjectArchiveError(_NOT_A_PROJECT) from None


def _read(
    archive: zipfile.ZipFile, folder: Path, space_id: str, project_id: str, progress: Progress
) -> UnpackedProject:
    entries = _checked_entries(archive)
    if PROJECT_ARCHIVE_HEADER not in entries:
        raise ProjectArchiveError(_NOT_A_PROJECT)
    header = _read_header(_content(archive, entries.pop(PROJECT_ARCHIVE_HEADER)))
    manifest_name = manifest_entry(header.model_revision) if header.model_revision else None
    for name in entries:
        if name != manifest_name and not _MESH_ENTRY.fullmatch(name) and not is_scene_file(name):
            raise _unexpected(name)

    total = max(1, sum(info.file_size for info in entries.values()))
    check_disk(2 * total)  # unpacked here, then copied for the project
    done, reported = 0, 0

    def advance(info: zipfile.ZipInfo) -> None:
        nonlocal done, reported
        done += info.file_size
        percent = 5 + 70 * done // total
        if percent > reported:
            reported = percent
            progress(percent, "Checking the project file...")

    model, blobs = None, {}
    if manifest_name:
        if manifest_name not in entries:
            raise ProjectArchiveError("The model is missing from this project file.")
        info = entries.pop(manifest_name)
        manifest = _read_manifest(_content(archive, info), header)
        advance(info)
        blobs = _read_meshes(archive, entries, manifest, advance)
        model = _converted(manifest, header)
    leftover = next((name for name in entries if _MESH_ENTRY.fullmatch(name)), None)
    if leftover:
        raise _unexpected(leftover)

    (folder / _SCENE_FOLDER).mkdir(parents=True)
    runs = _new_run_ids(archive, entries)
    files = []
    for n, (name, info) in enumerate(entries.items()):
        path = _scene_file(folder, n)
        if is_json(name):
            path.write_bytes(_renamed(_scene_json(name, _content(archive, info), header, space_id, project_id), runs))
        else:
            with open(path, "wb") as target:
                for chunk in _chunks(archive, info):
                    target.write(chunk)
        files.append((_renamed(name, runs), path.stat().st_size))
        advance(info)
    return UnpackedProject(folder, header, files, model, blobs)


def _new_run_ids(archive: zipfile.ZipFile, entries: dict[str, zipfile.ZipInfo]) -> dict[str, str]:
    """Every run of the file, by the id it has there, with a fresh id for the imported project.

    A project file may name any run id, also one of another space whose files wait in temp/. With its own ids an
    imported run never shares a name with one there, so loading the project claims nothing of anybody else
    (``project_scene_service._claim_saved_runs``). Runs are the ids the server gives (uuid4) of a results file, a grid
    folder or a card's ``current_simulation_id``; ids are the same length, so no path grows.
    """
    found = {run for name in entries if (match := _RUN_FILE.fullmatch(name)) for run in match.groups() if run}
    if SOUNDSCAPE_JSON_FILENAME in entries:
        try:
            scene = json.loads(_content(archive, entries[SOUNDSCAPE_JSON_FILENAME]))
            simulations = scene.get("simulation_configs") if isinstance(scene, dict) else None
            for simulation in simulations if isinstance(simulations, list) else []:
                run = simulation.get("current_simulation_id") if isinstance(simulation, dict) else None
                if isinstance(run, str) and _RUN_ID.fullmatch(run):
                    found.add(run)
        except (ValueError, RecursionError):
            pass  # _scene_json says what is wrong with it
    return {run: str(uuid.uuid4()) for run in found}


def _renamed(value, runs: dict[str, str]):
    """``value`` (a path, or the bytes of a JSON file) with every old run id replaced by the new one."""
    for old, new in runs.items():
        value = value.replace(old, new) if isinstance(value, str) else value.replace(old.encode(), new.encode())
    return value


def _unexpected(name: str) -> ProjectArchiveError:
    return ProjectArchiveError(f"The project file holds something that does not belong in one: {name[:100]!r}.")


# ── the ZIP ──────────────────────────────────────────────────────────────
def _checked_entries(archive: zipfile.ZipFile) -> dict[str, zipfile.ZipInfo]:
    """The files of the archive by path. Nothing has been unpacked when one of them is refused."""
    infos = archive.infolist()
    if len(infos) > PROJECT_ARCHIVE_MAX_ENTRIES:
        raise _over("The project file", f"{len(infos):,} entries", f"{PROJECT_ARCHIVE_MAX_ENTRIES:,}")
    size = sum(info.file_size for info in infos)
    if size > PROJECT_ARCHIVE_MAX_UNPACKED_BYTES:
        raise _over("The project", megabytes(size), megabytes(PROJECT_ARCHIVE_MAX_UNPACKED_BYTES))
    entries: dict[str, zipfile.ZipInfo] = {}
    seen: set[str] = set()
    for info in infos:
        name = info.orig_filename  # ``filename`` is already cleaned: \ became / on Windows, a NUL cut it off
        is_folder = name.endswith("/")
        if not is_safe_path(name[:-1] if is_folder else name) or not _is_plain(info, is_folder):
            raise ProjectArchiveError(f"The project file holds an unsafe entry: {name[:100]!r}.")
        if is_folder:
            if not _is_known_folder(name[:-1]):
                raise _unexpected(name)
            continue
        _check_compression(info)
        if name.lower() in seen:  # one file on Windows
            raise ProjectArchiveError(f"The project file holds one file twice: {name[:100]!r}.")
        seen.add(name.lower())
        entries[name] = info
    return entries


def _is_plain(info: zipfile.ZipInfo, is_folder: bool) -> bool:
    """Not a link, a device or anything else that Unix zip programs can store. Others leave the type at 0."""
    kind = stat.S_IFMT(info.external_attr >> 16)
    return kind in (0, stat.S_IFDIR if is_folder else stat.S_IFREG)


def _is_known_folder(name: str) -> bool:
    top, *below = name.split("/")
    if top in PROJECT_SCENE_FOLDERS:
        return len(below) <= PROJECT_SCENE_FOLDERS[top][0]
    return _MODEL_FOLDERS.fullmatch(name) is not None


def _check_compression(info: zipfile.ZipInfo) -> None:
    if info.flag_bits & _ENCRYPTED or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise ProjectArchiveError("The project file uses a compression or encryption that is not supported.")
    if info.file_size > PROJECT_ARCHIVE_RATIO_MIN_BYTES and (
            info.file_size > info.compress_size * PROJECT_ARCHIVE_MAX_RATIO):
        raise ProjectArchiveError(f"The project file is compressed more than any project: {info.filename[:100]!r}.")


def _chunks(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> Iterator[bytes]:
    """The content of an entry, checked against the size and checksum it announces. Read piece by piece:
    ``ZipFile.read`` unpacks an entry that lies about its size completely before it cuts it off."""
    damaged = ProjectArchiveError(_DAMAGED.format(repr(info.filename[:100])))
    size = 0
    try:
        with archive.open(info) as entry:
            while chunk := entry.read(PROJECT_ARCHIVE_CHUNK_BYTES):
                size += len(chunk)
                yield chunk
    except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError):
        raise damaged from None
    if size != info.file_size:
        raise damaged


def _content(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> bytes:
    if is_json(info.filename) and info.file_size > PROJECT_ARCHIVE_MAX_JSON_BYTES:
        raise _over(info.filename[:100], megabytes(info.file_size), megabytes(PROJECT_ARCHIVE_MAX_JSON_BYTES))
    return b"".join(_chunks(archive, info))


# ── project.json ─────────────────────────────────────────────────────────
def _read_header(content: bytes) -> ProjectArchiveHeader:
    try:
        values = json.loads(content)
    except (ValueError, RecursionError):
        raise ProjectArchiveError(_NOT_A_PROJECT) from None
    found = values.get("format") if isinstance(values, dict) else None
    if type(found) is not int or found < PROJECT_ARCHIVE_FORMAT:
        raise ProjectArchiveError(_NOT_A_PROJECT)
    if found > PROJECT_ARCHIVE_FORMAT:
        raise ProjectArchiveError("This project file was made by a newer version of Sound is blue.")
    try:
        return ProjectArchiveHeader.model_validate(values)
    except ValidationError as exc:
        field = ".".join(str(part) for part in exc.errors()[0]["loc"])
        raise ProjectArchiveError(f"This project file has an invalid project.json ({field}).") from None


# ── model ────────────────────────────────────────────────────────────────
def _read_manifest(content: bytes, header: ProjectArchiveHeader) -> ModelManifest:
    try:
        manifest = ModelManifest.model_validate_json(content)
    except ValidationError:
        raise ProjectArchiveError(_BAD_MODEL) from None
    if manifest.revision != header.model_revision:
        raise ProjectArchiveError(_BAD_MODEL)
    n_objects, n_triangles = len(manifest.objects), sum(o.n_triangles for o in manifest.objects)
    if n_objects > MODEL_MAX_OBJECTS:
        raise _over("The model", f"{n_objects:,} objects", f"{MODEL_MAX_OBJECTS:,}")
    if n_triangles > MODEL_MAX_TRIANGLES:
        raise _over("The model", f"{n_triangles:,} triangles", f"{MODEL_MAX_TRIANGLES:,}")
    # Every vertex of a stored mesh belongs to a triangle, which bounds the memory for the meshes.
    if any(o.n_vertices > 3 * o.n_triangles for o in manifest.objects):
        raise ProjectArchiveError(_BAD_MODEL)
    return manifest


def _read_meshes(
    archive: zipfile.ZipFile, entries: dict[str, zipfile.ZipInfo], manifest: ModelManifest,
    advance: Callable[[zipfile.ZipInfo], None],
) -> dict[str, bytes]:
    """The meshes the manifest names, taken out of ``entries`` and checked as a commit checks them."""
    blobs = {}
    for name, size in sizes_of(manifest.objects).items():
        info = entries.pop(mesh_entry(name), None)
        if info is None:
            raise ProjectArchiveError("A mesh of the model is missing from this project file.")
        if info.file_size != size:
            raise ProjectArchiveError(_DAMAGED.format("a mesh"))
        blobs[name] = _content(archive, info)
        advance(info)
    try:
        counts = check_blobs(blobs)
    except ValueError:
        raise ProjectArchiveError(_DAMAGED.format("a mesh")) from None
    try:
        check_content(manifest.layers, manifest.objects, counts, manifest.materials)
    except ValueError:
        raise ProjectArchiveError(_BAD_MODEL) from None
    return blobs


def _converted(manifest: ModelManifest, header: ProjectArchiveHeader) -> ConvertedModel:
    return ConvertedModel(
        source=manifest.source.model_copy(update={"kind": "import"}), import_units=header.import_units,
        import_up_axis=header.import_up_axis, layers=manifest.layers, objects=manifest.objects,
        materials=manifest.materials, derived_ids=False, warnings=manifest.warnings, n_skipped=manifest.stats.n_skipped)


# ── scene ────────────────────────────────────────────────────────────────
def _scene_json(name: str, content: bytes, header: ProjectArchiveHeader, space_id: str, project_id: str) -> bytes:
    damaged = ProjectArchiveError(_DAMAGED.format(repr(name)))
    try:
        values = json.loads(content)
        if name != SOUNDSCAPE_JSON_FILENAME and PROJECT_ARCHIVE_PROJECT_TOKEN.encode() not in content:
            return content  # byte for byte
        values = with_ids(values, space_id, project_id)
        if name != SOUNDSCAPE_JSON_FILENAME:
            return dump_json(values)
    except (ValueError, RecursionError):
        raise damaged from None
    simulations = values.get("simulation_configs", []) if isinstance(values, dict) else None
    if not isinstance(simulations, list) or not all(isinstance(s, dict) for s in simulations):
        raise damaged
    _rebase_simulations(simulations, header.model_revision)
    return dump_json(values)


def _rebase_simulations(simulations: list[dict], head: Optional[int]) -> None:
    """The archive's head becomes revision 1; older revisions are not in it, so what ran on one is outdated.

    The only place that knows how a saved simulation names its revision: ``simulated_revision`` (a number, plan §4),
    and ``simulated_version_id`` (text) until that field is renamed. No value means unknown, and stays.
    """
    for simulation in simulations:
        for field, as_stored in (("simulated_revision", int), ("simulated_version_id", str)):
            ran_on = simulation.get(field)
            if ran_on is not None:
                simulation[field] = as_stored(1 if str(ran_on) == str(head) else MODEL_REVISION_NOT_IN_PROJECT)
