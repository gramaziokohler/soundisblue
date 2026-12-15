"""Chunked uploads: from the first request to the queued import job (plan §2.5, §2.13 of local models).

``temp/uploads/<space_id>/<upload_id>/`` holds ``meta.json`` and ``part-00000``…; ``complete`` joins the parts into
``model.<ext>``, ``project.sibproj`` or ``simulation.zip``, where the job (services/model_import_worker.py,
project_archive_worker.py, simulation_import_worker.py) expects the file. What has arrived is read from the files themselves, so an upload survives a restart of the API and a
client can resume it. The client's file name is shown to the user and gives the extension; it is never part of a path.
The janitor removes what is 24 h old.

State changes of one upload happen one at a time, under a lock of this process: the API runs as one process
(deploy/PRODUCTION.md).
"""

import asyncio
import json
import os
import re
import shutil
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import AsyncIterator, Optional
from weakref import WeakValueDictionary

from config.constants import (
    ATOMIC_JSON_RESULT_RETRIES,
    JOB_STATUS_QUEUED,
    JOB_STATUS_RUNNING,
    JOB_TYPE_MODEL_IMPORT,
    JOB_TYPE_PROJECT_IMPORT,
    JOB_TYPE_SIMULATION_IMPORT,
    MODEL_DISK_MIN_FREE_GB,
    MODEL_FILE_EXTENSIONS,
    MODEL_MAX_FILE_BYTES,
    MODEL_UPLOAD_PART_BYTES,
    PROJECT_ARCHIVE_EXTENSION,
    PROJECT_ARCHIVE_MAX_BYTES,
    PROJECT_NAME_MAX_CHARS,
    PROJECTS_DATA_DIR,
    SIMULATION_BUNDLE_EXTENSIONS,
    SIMULATION_BUNDLE_MAX_BYTES,
    TEMP_JANITOR_MAX_AGE_H,
    UPLOADS_OPEN_PER_SPACE_MAX,
    UPLOADS_OPEN_PER_SPACE_MAX_BYTES,
)
from models.schemas import ModelReimportResponse, UploadCompleteResponse, UploadStartRequest, UploadStatusResponse
from services.job_store import AsyncJobStore, JobNotFoundError
from services.metadata_store import MetadataStore, new_project_id
from services.model_store import ModelStore
from services.model_versions import ProjectNotFoundError
from services.paths import (
    space_uploads_dir,
    upload_dir,
    upload_model_path,
    upload_project_path,
    upload_simulation_path,
)
from services.project_service import set_import_options
from utils.atomic_json import replace_file, write_json

_META = "meta.json"
_GB = 1024**3
# Kind of upload -> file types and the largest file
_ACCEPTED: dict[str, tuple[tuple[str, ...], int]] = {
    "model": (MODEL_FILE_EXTENSIONS, MODEL_MAX_FILE_BYTES),
    "project": ((PROJECT_ARCHIVE_EXTENSION,), PROJECT_ARCHIVE_MAX_BYTES),
    "simulation": (SIMULATION_BUNDLE_EXTENSIONS, SIMULATION_BUNDLE_MAX_BYTES),
}


class UploadError(Exception):
    """Base of every refusal here; the text is for the user."""


class UploadNotFoundError(UploadError):
    """Unknown, expired, already imported, or somebody else's."""

    def __init__(self) -> None:
        super().__init__("This upload does not exist any more. Upload the file again.")


class SourceNotKeptError(UploadError):
    """The project has no uploaded file: no model yet, or it came out of a project file."""

    def __init__(self) -> None:
        super().__init__("This project has no uploaded model file to import again. Upload the file as a new version.")


class UploadTypeError(UploadError):
    """A file format the app cannot import."""


class UploadTooLargeError(UploadError):
    """The file or the part is larger than allowed or announced."""


class UploadPartError(UploadError):
    """A part that does not exist, or that arrived incomplete."""


class UploadConflictError(UploadError):
    """Not possible in the upload's present state."""


class DiskFullError(UploadError):
    """The server's disk is nearly full, whoever filled it."""


class OpenUploadsLimitError(UploadError):
    """The space has too many unfinished uploads, or too many bytes announced in them."""


@dataclass
class _Upload:
    """``meta.json``. ``chunk_bytes`` is kept per upload, so a new default does not break the ones under way.
    ``project_id`` of a project file is reserved for the project its import creates."""
    space_id: str
    upload_id: str
    file_name: str
    size: int
    chunk_bytes: int
    project_id: Optional[str]
    job_id: Optional[str] = None
    kind: str = "model"

    @property
    def n_parts(self) -> int:
        return -(-self.size // self.chunk_bytes)

    @property
    def folder(self) -> Path:
        return upload_dir(self.space_id, self.upload_id)

    @property
    def file(self) -> Path:
        if self.kind == "project":
            return upload_project_path(self.space_id, self.upload_id)
        if self.kind == "simulation":
            return upload_simulation_path(self.space_id, self.upload_id)
        return upload_model_path(self.space_id, self.upload_id, self.file_name)

    def part_size(self, n: int) -> int:
        return min(self.chunk_bytes, self.size - n * self.chunk_bytes)

    def part_file(self, n: int) -> Path:
        return self.folder / f"part-{n:05d}"

    def is_joined(self) -> bool:
        return _size(self.file) == self.size

    def received(self) -> list[int]:
        everything = range(self.n_parts)
        return list(everything) if self.is_joined() else [
            n for n in everything if _size(self.part_file(n)) == self.part_size(n)]

    def save(self) -> None:
        write_json(str(self.folder / _META), asdict(self))

    def status(self) -> UploadStatusResponse:
        return UploadStatusResponse(
            upload_id=self.upload_id, chunk_bytes=self.chunk_bytes, n_parts=self.n_parts, file_name=self.file_name,
            size=self.size, received=self.received(), project_id=self.project_id, job_id=self.job_id)


def _size(path: Path) -> Optional[int]:
    try:
        return path.stat().st_size
    except FileNotFoundError:
        return None


def free_disk_bytes() -> int:
    """Free space on the disk that holds the projects (their folder appears with the first one)."""
    folder = Path(PROJECTS_DATA_DIR)
    while not folder.exists():
        folder = folder.parent
    return shutil.disk_usage(folder).free


def check_disk(needed_bytes: int = 0) -> None:
    """DiskFullError unless the reserve stays free after ``needed_bytes`` more were written."""
    if free_disk_bytes() - needed_bytes < MODEL_DISK_MIN_FREE_GB * _GB:
        raise DiskFullError("The server's disk is nearly full, so it stores no new files now. Tell the administrator.")


def _check_open_uploads(space_id: str, size: int) -> None:
    """OpenUploadsLimitError when the space has the most unfinished uploads it may have, or ``size`` more bytes would
    take their announced sizes past the cap. Counted from ``meta.json`` of each upload folder: a completed import has
    removed its folder, and one that is being discarded has lost its ``meta.json`` first."""
    count, announced = 0, 0
    for meta in space_uploads_dir(space_id).glob(f"*/{_META}"):
        try:
            announced += json.loads(meta.read_text(encoding="utf-8"))["size"]
        except FileNotFoundError:  # discarded meanwhile
            continue
        count += 1
    if count >= UPLOADS_OPEN_PER_SPACE_MAX or announced + size > UPLOADS_OPEN_PER_SPACE_MAX_BYTES:
        raise OpenUploadsLimitError(
            f"You have {count} unfinished uploads ({announced / _GB:,.1f} GB), so the server takes no new one now. "
            f"Cancel the uploads you no longer need, or wait: unfinished uploads expire after "
            f"{TEMP_JANITOR_MAX_AGE_H} h.")


def _display_name(file_name: str) -> str:
    """The client's file name without folders and without characters that cannot be shown."""
    return "".join(c for c in re.split(r"[\\/]", file_name)[-1] if c.isprintable()).strip()


class UploadSessions:
    """One per API process. The plain methods block: call them in a thread."""

    def __init__(self, metadata: MetadataStore, store: ModelStore, jobs: AsyncJobStore):
        self._metadata = metadata
        self._store = store
        self._jobs = jobs
        self._locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()

    def start(self, space_id: str, request: UploadStartRequest) -> UploadStatusResponse:
        extensions, max_bytes = _ACCEPTED[request.kind]
        file_name = _display_name(request.file_name)
        if Path(file_name).suffix.lower() not in extensions:
            raise UploadTypeError(f"This file type is not supported. Use {', '.join(extensions)}.")
        if request.size > max_bytes:
            raise UploadTooLargeError(
                f"The file has {request.size / 1024**2:,.0f} MB; the limit is {max_bytes / 1024**2:,.0f} MB.")
        _check_open_uploads(space_id, request.size)
        self._check_project(space_id, request.project_id)
        self._store.check_not_full(space_id)
        check_disk()
        upload = _Upload(
            space_id, uuid.uuid4().hex, file_name, request.size, MODEL_UPLOAD_PART_BYTES, request.project_id,
            kind=request.kind)
        upload.folder.mkdir(parents=True)
        upload.save()
        return upload.status()

    def status(self, space_id: str, upload_id: str) -> UploadStatusResponse:
        return self._load(space_id, upload_id).status()

    async def put_part(
        self, space_id: str, upload_id: str, n: int, body: AsyncIterator[bytes]
    ) -> UploadStatusResponse:
        """Store part ``n``; sending it again replaces it. The body is read no further than the part may be long."""
        upload = await asyncio.to_thread(self._load, space_id, upload_id)
        if not 0 <= n < upload.n_parts:
            raise UploadPartError(f"This upload has the parts 0 to {upload.n_parts - 1}.")
        expected, content = upload.part_size(n), bytearray()
        async for chunk in body:
            content += chunk
            if len(content) > expected:
                raise UploadTooLargeError(f"Part {n} must have {expected} bytes.")
        if len(content) < expected:
            raise UploadPartError(f"Part {n} arrived incomplete ({len(content)} of {expected} bytes). Send it again.")
        async with self._lock(upload_id):
            return await asyncio.to_thread(self._store_part, space_id, upload_id, n, content)

    async def complete(self, space_id: str, upload_id: str) -> UploadCompleteResponse:
        """Join the parts and queue the import, in a new project when none was named or the file is a project file.
        After ``needs_space`` or a failed job the same call queues the job again."""
        async with self._lock(upload_id):
            upload = await asyncio.to_thread(self._load, space_id, upload_id)
            if upload.job_id and await self._is_active(upload.job_id):
                raise UploadConflictError("This upload is being imported already.")
            await asyncio.to_thread(self._prepare, upload)
            # The id was saved first: whatever fails from here on, no second job can start beside this one.
            job_type, payload = _import_job(upload)
            job_id = await self._jobs.enqueue(job_type, space_id, payload, job_id=upload.job_id)
            view = await self._jobs.get(job_id)
        return UploadCompleteResponse(
            job_id=job_id, position=view.position or 1, total=view.total or 1, project_id=upload.project_id)

    async def discard(self, space_id: str, upload_id: str) -> None:
        """Delete everything that has arrived. Not while its import job is queued or running: the job reads the files."""
        async with self._lock(upload_id):
            upload = await asyncio.to_thread(self._load, space_id, upload_id)
            if upload.job_id and await self._is_active(upload.job_id):
                raise UploadConflictError("This upload is being imported. Cancel the import first.")
            await asyncio.to_thread(self._remove, upload)

    async def reimport(self, space_id: str, project_id: str, options: dict) -> ModelReimportResponse:
        """Import the project's kept file again as a new version, read with ``options`` (the given ones of
        ``import_units`` and ``import_up_axis``), which later uploads keep. From here on it is an upload like any
        other, whose parts have all arrived."""
        upload_id = await asyncio.to_thread(self._stage_kept_source, space_id, project_id, options)
        job = await self.complete(space_id, upload_id)
        return ModelReimportResponse(upload_id=upload_id, **job.model_dump())

    # ── steps ────────────────────────────────────────────────────────────
    def _stage_kept_source(self, space_id: str, project_id: str, options: dict) -> str:
        project = self._metadata.get_project(space_id, project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        source = self._store.source_file(space_id, project_id)
        if source is None:
            raise SourceNotKeptError()
        size = source.stat().st_size
        check_disk(size)
        upload = _Upload(
            space_id, uuid.uuid4().hex, self._source_name(project, source), size, MODEL_UPLOAD_PART_BYTES, project_id)
        upload.folder.mkdir(parents=True)
        shutil.copyfile(source, upload.file)
        upload.save()
        set_import_options(self._metadata, project, options)
        return upload.upload_id

    def _source_name(self, project: dict, source: Path) -> str:
        """The name the kept file was uploaded with: that of the newest upload, unless its version was removed."""
        rows = self._metadata.list_project_revisions(project["project_id"])
        for expected, row in zip(range(project["model_revision"] or 0, 0, -1), rows):
            if row["revision"] != expected:
                break  # a removed version: it may have been the upload
            if row["source_kind"] == "upload" and row["file_name"]:
                return row["file_name"]
        return f"{project['name']}{source.suffix}"

    def _lock(self, upload_id: str) -> asyncio.Lock:
        lock = self._locks.get(upload_id)
        if lock is None:
            lock = self._locks[upload_id] = asyncio.Lock()
        return lock

    def _load(self, space_id: str, upload_id: str) -> _Upload:
        try:
            folder = upload_dir(space_id, upload_id)
        except ValueError:  # not an upload id
            raise UploadNotFoundError() from None
        try:
            return _Upload(**json.loads((folder / _META).read_text(encoding="utf-8")))
        except FileNotFoundError:
            raise UploadNotFoundError() from None

    def _check_project(self, space_id: str, project_id: Optional[str]) -> None:
        if project_id is not None and self._metadata.get_project(space_id, project_id) is None:
            raise ProjectNotFoundError(project_id)

    async def _is_active(self, job_id: str) -> bool:
        try:
            return (await self._jobs.get(job_id)).status in (JOB_STATUS_QUEUED, JOB_STATUS_RUNNING)
        except JobNotFoundError:  # never queued, or finished long ago
            return False

    def _store_part(self, space_id: str, upload_id: str, n: int, content: bytearray) -> UploadStatusResponse:
        upload = self._load(space_id, upload_id)  # again: it may have been completed while the body arrived
        if upload.is_joined():
            raise UploadConflictError("This upload is complete already.")
        check_disk()
        staged = f"{upload.part_file(n)}.tmp"
        Path(staged).write_bytes(content)
        _publish(staged, upload.part_file(n))
        return upload.status()

    def _prepare(self, upload: _Upload) -> None:
        """Everything before the queue: one file, the project or its id, the id of the coming job."""
        missing = upload.n_parts - len(upload.received())
        if missing:
            raise UploadConflictError(f"{missing} of {upload.n_parts} parts have not arrived yet.")
        if upload.kind in ("model", "simulation"):
            self._check_project(upload.space_id, upload.project_id)
        if not upload.is_joined():
            check_disk()
            self._join(upload)
        os.utime(upload.file)  # the janitor counts 24 h from now
        if upload.project_id is None and upload.kind == "project":
            upload.project_id = new_project_id()
        elif upload.project_id is None:
            name = Path(upload.file_name).stem[:PROJECT_NAME_MAX_CHARS]
            upload.project_id = self._metadata.create_project(upload.space_id, name)["project_id"]
        upload.job_id = uuid.uuid4().hex
        upload.save()

    @staticmethod
    def _remove(upload: _Upload) -> None:
        """``meta.json`` goes first: without it the upload does not exist any more. The janitor takes what a worker
        that was just cancelled still holds open."""
        (upload.folder / _META).unlink(missing_ok=True)
        shutil.rmtree(upload.folder, ignore_errors=True)

    @staticmethod
    def _join(upload: _Upload) -> None:
        staged = f"{upload.file}.tmp"
        with open(staged, "wb") as target:
            for n in range(upload.n_parts):
                with open(upload.part_file(n), "rb") as source:
                    shutil.copyfileobj(source, target)
        _publish(staged, upload.file)
        for n in range(upload.n_parts):
            upload.part_file(n).unlink(missing_ok=True)


def _import_job(upload: _Upload) -> tuple[str, dict]:
    """Job type and payload."""
    kwargs = {"space_id": upload.space_id, "project_id": upload.project_id, "upload_id": upload.upload_id}
    if upload.kind == "project":
        return JOB_TYPE_PROJECT_IMPORT, {"variant": "project_import", "kwargs": kwargs}
    if upload.kind == "simulation":
        return JOB_TYPE_SIMULATION_IMPORT, {
            "variant": "simulation_import", "kwargs": {**kwargs, "file_name": upload.file_name}}
    return JOB_TYPE_MODEL_IMPORT, {
        "variant": "model_import", "kwargs": {**kwargs, "file_name": upload.file_name}}


def _publish(staged: str, path: Path) -> None:
    if not replace_file(staged, str(path), ATOMIC_JSON_RESULT_RETRIES):
        raise PermissionError(f"{path} stayed locked by another process")
