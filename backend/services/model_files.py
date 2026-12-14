"""Files of one project's model: mesh blobs, revision manifests and the kept source file.

Plain file access without any rule about which files are needed: ``model_store.py`` decides that under the
database write lock. Every file appears complete or not at all (temp file, then rename).
"""

import os
import shutil
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable, Iterable, NamedTuple, Optional, TypeVar

from config.constants import (
    MODEL_BLOB_IO_CHUNK,
    MODEL_BLOB_IO_THREADS,
    MODEL_FILE_EXTENSIONS,
    MODEL_REPLACE_RETRIES,
)
from models.schemas import ModelManifest
from services.model_versions import MissingBlobsError
from services.paths import model_dir, model_mesh_path, model_revision_path, model_source_path
from utils.atomic_json import replace_file

_TEMP_SUFFIX = ".tmp"
T = TypeVar("T")


class BlobStat(NamedTuple):
    size: int
    modified: float


def _in_threads(work: Callable[[str], T], items: list[str]) -> list[T]:
    """``[work(item), …]``, overlapping the per-file waits of the disk and the virus scanner."""
    if len(items) <= MODEL_BLOB_IO_CHUNK:
        return [work(i) for i in items]
    with ThreadPoolExecutor(MODEL_BLOB_IO_THREADS) as pool:
        return list(pool.map(work, items, chunksize=MODEL_BLOB_IO_CHUNK))


def _temp_path(path: Path) -> Path:
    return path.with_name(f"{path.name}.{uuid.uuid4().hex}{_TEMP_SUFFIX}")


def publish(staged: Path, path: Path) -> None:
    """Rename a staged file onto its final name."""
    if not replace_file(str(staged), str(path), MODEL_REPLACE_RETRIES):
        raise PermissionError(f"{path} stayed locked by another process")


def remove_files(files: Iterable[Path]) -> None:
    """Delete files; one that is open in another process stays for the next sweep."""
    for path in files:
        try:
            path.unlink(missing_ok=True)
        except PermissionError:
            pass


class ModelFiles:
    def __init__(self, space_id: str, project_id: str):
        self._ids = (space_id, project_id)
        self.dir = model_dir(space_id, project_id)

    # ── mesh blobs ───────────────────────────────────────────────────────
    def blob_path(self, mesh_hash: str) -> Path:
        return model_mesh_path(*self._ids, mesh_hash)

    def blobs(self) -> dict[str, BlobStat]:
        """Every stored blob. One listing is far cheaper than asking for each file."""
        found: dict[str, BlobStat] = {}
        try:
            folders = [entry.path for entry in os.scandir(self.dir / "meshes")]
        except FileNotFoundError:
            return found
        for folder in folders:
            for entry in os.scandir(folder):
                name, extension = os.path.splitext(entry.name)
                if extension != ".bin":
                    continue
                try:
                    stat = entry.stat()
                except FileNotFoundError:
                    continue  # removed by another process since it was listed
                found[name] = BlobStat(stat.st_size, stat.st_mtime)
        return found

    def write_blobs(self, blobs: dict[str, bytes]) -> set[str]:
        """Store the blobs that are not there yet and return their hashes. A truncated file counts as absent."""
        stored = self.blobs()
        new = [h for h, blob in blobs.items() if h not in stored or stored[h].size != len(blob)]
        for folder in {self.blob_path(h).parent for h in new}:
            folder.mkdir(parents=True, exist_ok=True)

        def write(mesh_hash: str) -> None:
            path = self.blob_path(mesh_hash)
            staged = _temp_path(path)
            staged.write_bytes(blobs[mesh_hash])
            try:
                publish(staged, path)
            except PermissionError:
                # Another process stored the same blob first and someone is reading it: nothing left to do.
                if not path.is_file() or path.stat().st_size != len(blobs[mesh_hash]):
                    raise

        _in_threads(write, new)
        return set(new)

    def read_blobs(self, hashes: Iterable[str]) -> dict[str, bytes]:
        def read(mesh_hash: str) -> Optional[bytes]:
            try:
                return self.blob_path(mesh_hash).read_bytes()
            except FileNotFoundError:
                return None

        unique = list(dict.fromkeys(hashes))
        found = dict(zip(unique, _in_threads(read, unique)))
        missing = [h for h, blob in found.items() if blob is None]
        if missing:
            raise MissingBlobsError(missing)
        return found

    # ── manifests ────────────────────────────────────────────────────────
    def manifest_path(self, revision: int) -> Path:
        return model_revision_path(*self._ids, revision)

    def stage_manifest(self, manifest: ModelManifest) -> Path:
        """Write the manifest under a temporary name: two commits can be preparing the same revision number."""
        path = self.manifest_path(manifest.revision)
        path.parent.mkdir(parents=True, exist_ok=True)
        staged = _temp_path(path)
        with open(staged, "w", encoding="utf-8", newline="\n") as f:
            f.write(manifest.model_dump_json())
            f.flush()
            os.fsync(f.fileno())  # an unreadable manifest would block every later commit of the project
        return staged

    def read_manifest(self, revision: int) -> ModelManifest:
        return ModelManifest.model_validate_json(self.manifest_path(revision).read_bytes())

    def manifest_revisions(self) -> set[int]:
        return {int(p.stem) for p in (self.dir / "revisions").glob("*.json") if p.stem.isdecimal()}

    # ── source file ──────────────────────────────────────────────────────
    def source(self) -> Optional[Path]:
        """The last uploaded file. Two can exist for a moment after the format changed: the newer one counts."""
        files = [p for p in (self.dir / "source").glob("latest.*") if p.suffix in MODEL_FILE_EXTENSIONS]
        return max(files, key=lambda p: p.stat().st_mtime, default=None)

    def outdated_sources(self) -> list[Path]:
        current = self.source()
        return [p for p in (self.dir / "source").glob("latest.*") if p != current and p.suffix != _TEMP_SUFFIX]

    def source_path(self, file: Path) -> Path:
        return model_source_path(*self._ids, file.suffix.lower())

    def stage_source(self, file: Path) -> Path:
        path = self.source_path(file)
        path.parent.mkdir(parents=True, exist_ok=True)
        staged = _temp_path(path)
        shutil.copyfile(file, staged)
        return staged

    # ── cleaning ─────────────────────────────────────────────────────────
    def stale_temp_files(self, modified_before: float) -> list[Path]:
        """Temp files left by a process that died."""
        stale = []
        for folder, _, names in os.walk(self.dir):
            for path in (Path(folder, n) for n in names if n.endswith(_TEMP_SUFFIX)):
                try:
                    if path.stat().st_mtime < modified_before:
                        stale.append(path)
                except FileNotFoundError:
                    continue  # renamed by its commit since it was listed
        return stale
