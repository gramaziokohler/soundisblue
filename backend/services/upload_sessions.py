"""Chunked uploads: from the first request to the queued import job (plan §2.5, §2.13 of local models).

``temp/uploads/<space_id>/<upload_id>/`` holds ``meta.json`` and ``part-00000``…; ``complete`` joins the parts into
``model.<ext>``, where the job (services/model_import_worker.py) expects the file. What has arrived is read from the
files themselves, so an upload survives a restart of the API and a client can resume it. The client's file name is
shown to the user and gives the extension; it is never part of a path. The janitor removes what is 24 h old.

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
    MODEL_DISK_MIN_FREE_GB,
    MODEL_FILE_EXTENSIONS,
    MODEL_MAX_FILE_BYTES,
    MODEL_UPLOAD_PART_BYTES,
    PROJECT_NAME_MAX_CHARS,
    PROJECTS_DATA_DIR,
)
from models.schemas import UploadCompleteResponse, UploadStartRequest, UploadStatusResponse
from services.job_store import AsyncJobStore, JobNotFoundError
from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from services.model_versions import ProjectNotFoundError
from services.paths import upload_dir, upload_model_path
from utils.atomic_json import replace_file, write_json

_META = "meta.json"
_GB = 1024**3


class UploadError(Exception):
    """Base of every refusal here; the text is for the user."""


class UploadNotFoundError(UploadError):
    """Unknown, expired, already imported, or somebody else's."""

    def __init__(self) -> None:
        super().__init__("This upload does not exist any more. Upload the file again.")


class UploadKindError(UploadError):
    """A kind of upload the server does not handle yet."""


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


@dataclass
class _Upload:
    """``meta.json``. ``chunk_bytes`` is kept per upload, so a new default does not break the ones under way."""
    space_id: str
    upload_id: str
    file_name: str
    size: int
    chunk_bytes: int
    project_id: Optional[str]
    job_id: Optional[str] = None

    @property
    def n_parts(self) -> int:
        return -(-self.size // self.chunk_bytes)

    @property
    def folder(self) -> Path:
        return upload_dir(self.space_id, self.upload_id)

    @property
    def model_file(self) -> Path:
        return upload_model_path(self.space_id, self.upload_id, self.file_name)

    def part_size(self, n: int) -> int:
        return min(self.chunk_bytes, self.size - n * self.chunk_bytes)

    def part_file(self, n: int) -> Path:
        return self.folder / f"part-{n:05d}"

    def is_joined(self) -> bool:
        return _size(self.model_file) == self.size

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


def _check_disk() -> None:
    if free_disk_bytes() < MODEL_DISK_MIN_FREE_GB * _GB:
        raise DiskFullError("The server's disk is nearly full, so it accepts no uploads now. Tell the administrator.")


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
        if request.kind != "model":
            raise UploadKindError("Project files cannot be imported yet.")
        file_name = _display_name(request.file_name)
        if Path(file_name).suffix.lower() not in MODEL_FILE_EXTENSIONS:
            raise UploadTypeError(f"This file type is not supported. Use {', '.join(MODEL_FILE_EXTENSIONS)}.")
        if request.size > MODEL_MAX_FILE_BYTES:
            raise UploadTooLargeError(
                f"The file has {request.size / 1024**2:,.0f} MB; the limit is {MODEL_MAX_FILE_BYTES / 1024**2:,.0f} MB.")
        self._check_project(space_id, request.project_id)
        self._store.check_not_full(space_id)
        _check_disk()
        upload = _Upload(
            space_id, uuid.uuid4().hex, file_name, request.size, MODEL_UPLOAD_PART_BYTES, request.project_id)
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

    async def complete(self, space_id: str, session_id: str, upload_id: str) -> UploadCompleteResponse:
        """Join the parts and queue the import, in a new project when none was named. After ``needs_space`` or a
        failed job the same call queues the job again. ``session_id``: whose job list shows the job."""
        async with self._lock(upload_id):
            upload = await asyncio.to_thread(self._load, space_id, upload_id)
            if upload.job_id and await self._is_active(upload.job_id):
                raise UploadConflictError("This upload is being imported already.")
            await asyncio.to_thread(self._prepare, upload)
            # The id was saved first: whatever fails from here on, no second job can start beside this one.
            job_id = await self._jobs.enqueue(
                JOB_TYPE_MODEL_IMPORT, session_id,
                {"variant": "model_import", "kwargs": {
                    "space_id": space_id, "project_id": upload.project_id, "upload_id": upload_id,
                    "file_name": upload.file_name}},
                job_id=upload.job_id)
            view = await self._jobs.get(job_id)
        return UploadCompleteResponse(
            job_id=job_id, position=view.position or 1, total=view.total or 1, project_id=upload.project_id)

    # ── steps ────────────────────────────────────────────────────────────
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
        _check_disk()
        staged = f"{upload.part_file(n)}.tmp"
        Path(staged).write_bytes(content)
        _publish(staged, upload.part_file(n))
        return upload.status()

    def _prepare(self, upload: _Upload) -> None:
        """Everything before the queue: one file, an existing project, the id of the coming job."""
        missing = upload.n_parts - len(upload.received())
        if missing:
            raise UploadConflictError(f"{missing} of {upload.n_parts} parts have not arrived yet.")
        self._check_project(upload.space_id, upload.project_id)
        if not upload.is_joined():
            _check_disk()
            self._join(upload)
        os.utime(upload.model_file)  # the janitor counts 24 h from now
        if upload.project_id is None:
            name = Path(upload.file_name).stem[:PROJECT_NAME_MAX_CHARS]
            upload.project_id = self._metadata.create_project(upload.space_id, name)["project_id"]
        upload.job_id = uuid.uuid4().hex
        upload.save()

    @staticmethod
    def _join(upload: _Upload) -> None:
        staged = f"{upload.model_file}.tmp"
        with open(staged, "wb") as target:
            for n in range(upload.n_parts):
                with open(upload.part_file(n), "rb") as source:
                    shutil.copyfileobj(source, target)
        _publish(staged, upload.model_file)
        for n in range(upload.n_parts):
            upload.part_file(n).unlink(missing_ok=True)


def _publish(staged: str, path: Path) -> None:
    if not replace_file(staged, str(path), ATOMIC_JSON_RESULT_RETRIES):
        raise PermissionError(f"{path} stayed locked by another process")
