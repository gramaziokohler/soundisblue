"""Project files: export a project and download the result (plan §2.10 of local models).

The way back in is an upload of kind ``project`` (``routers/projects.py``).
"""

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse

from models.schemas import JobEnqueueResponse
from routers.model_deps import SpaceId, http_errors, in_thread
from services.project_exports import ProjectExports

router = APIRouter(prefix="/api", tags=["projects"])

_exports: ProjectExports


def init_project_archive_router(exports: ProjectExports) -> None:
    global _exports
    _exports = exports


@router.post("/projects/{project_id}/export", response_model=JobEnqueueResponse)
async def export_project(project_id: str, request: Request, space_id: SpaceId) -> JobEnqueueResponse:
    """Queue the export of what is saved now; a client with unsaved changes saves first. The result of the job
    (``GET /api/jobs/{job_id}``) has the ``export_id``."""
    await in_thread(_exports.check, space_id, project_id)
    with http_errors():
        return await _exports.enqueue(space_id, request.state.session_id, project_id)


@router.get("/projects/exports/{export_id}", response_class=FileResponse)
async def download_export(export_id: str, space_id: SpaceId) -> FileResponse:
    """The exported file, for 24 h."""
    path, name = await in_thread(_exports.find, space_id, export_id)
    # Not application/zip: some browsers unpack those by themselves.
    return FileResponse(
        path, filename=name, media_type="application/octet-stream", headers={"Cache-Control": "private, no-store"})
