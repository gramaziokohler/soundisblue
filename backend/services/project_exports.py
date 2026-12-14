"""Starts exports of projects and finds the finished files (what the routes need; the job is
``project_archive_worker.py``)."""

import json
import uuid
import zipfile
from pathlib import Path

from config.constants import JOB_TYPE_PROJECT_EXPORT, PROJECT_ARCHIVE_HEADER
from models.schemas import JobEnqueueResponse
from services.job_store import AsyncJobStore
from services.metadata_store import MetadataStore
from services.model_versions import ProjectNotFoundError
from services.paths import export_path
from services.project_archive import download_name
from services.upload_sessions import check_disk


class ExportNotFoundError(Exception):
    """Unknown, not finished, expired, or somebody else's; the text is for the user."""

    def __init__(self) -> None:
        super().__init__("This export does not exist any more. Export the project again.")


class ProjectExports:
    """``check`` and ``find`` block: call them in a thread."""

    def __init__(self, metadata: MetadataStore, jobs: AsyncJobStore):
        self._metadata = metadata
        self._jobs = jobs

    def check(self, space_id: str, project_id: str) -> None:
        if self._metadata.get_project(space_id, project_id) is None:
            raise ProjectNotFoundError(project_id)
        check_disk()

    async def enqueue(self, space_id: str, session_id: str, project_id: str) -> JobEnqueueResponse:
        """``session_id``: whose job list shows the job. The export's id is in the job's result."""
        job_id = await self._jobs.enqueue(
            JOB_TYPE_PROJECT_EXPORT, session_id,
            {"variant": "project_export", "kwargs": {
                "space_id": space_id, "project_id": project_id, "export_id": uuid.uuid4().hex}})
        view = await self._jobs.get(job_id)
        return JobEnqueueResponse(job_id=job_id, position=view.position or 1, total=view.total or 1)

    @staticmethod
    def find(space_id: str, export_id: str) -> tuple[Path, str]:
        """The file and its download name. The project can be gone by now, so the name comes from the file."""
        try:
            path = export_path(space_id, export_id)
            with zipfile.ZipFile(path) as archive:
                return path, download_name(json.loads(archive.read(PROJECT_ARCHIVE_HEADER))["name"])
        except (ValueError, FileNotFoundError):
            raise ExportNotFoundError() from None
