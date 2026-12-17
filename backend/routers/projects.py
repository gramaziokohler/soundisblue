"""Projects, chunked uploads, model geometry, versions and the event stream (plan §2.5 of local models).

Every route acts in the caller's private space (``SpaceId``); blocking service calls run in a thread.
"""

from functools import partial
from typing import Annotated, Optional

from fastapi import APIRouter, Path, Query, Request
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask

from config.constants import MODEL_REVISION_MAX
from middleware.session import still_signed_in
from models.schemas import (
    ModelManifest,
    ModelMeshesRequest,
    ModelReimportRequest,
    ModelReimportResponse,
    ModelRevisionImpactRequest,
    ModelRevisionImpactResponse,
    ProjectCreateRequest,
    ProjectInfo,
    ProjectRevisionInfo,
    ProjectUpdateRequest,
    StorageFreeResponse,
    UploadCompleteResponse,
    UploadStartRequest,
    UploadStartResponse,
    UploadStatusResponse,
)
from routers.model_deps import SpaceId, http_errors, in_thread
from services.auth_session_service import account_changes
from services.media_quota import media_quota
from services.plan_service import account_of
from services.model_store import ModelStore
from services.model_version_impact_service import ModelVersionImpactService, Region, Tolerance
from services.project_events import ProjectEvents, StreamLimitError, busy_frame
from services.project_service import ProjectService
from services.upload_sessions import UploadSessions

router = APIRouter(prefix="/api", tags=["projects"])

_service: ProjectService
_store: ModelStore
_uploads: UploadSessions
_events: ProjectEvents
_impact: ModelVersionImpactService

Version = Annotated[int, Path(ge=1, le=MODEL_REVISION_MAX)]


def init_projects_router(
    service: ProjectService, store: ModelStore, uploads: UploadSessions, events: ProjectEvents,
    impact: ModelVersionImpactService,
) -> None:
    global _service, _store, _uploads, _events, _impact
    _service, _store, _uploads, _events, _impact = service, store, uploads, events, impact


# ── projects ─────────────────────────────────────────────────────────────
@router.get("/projects", response_model=list[ProjectInfo])
async def list_projects(space_id: SpaceId) -> list[ProjectInfo]:
    """The caller's projects, the most recently changed first."""
    return await in_thread(_service.list_projects, space_id)


@router.post("/projects", response_model=ProjectInfo, status_code=201)
async def create_project(body: ProjectCreateRequest, request: Request, space_id: SpaceId) -> ProjectInfo:
    return await in_thread(_service.create, space_id, body.name, account_of(request).plan)


@router.patch("/projects/{project_id}", response_model=ProjectInfo)
async def update_project(project_id: str, body: ProjectUpdateRequest, space_id: SpaceId) -> ProjectInfo:
    """Rename, or set the units and up axis the next uploads are read with."""
    return await in_thread(_service.update, space_id, project_id, body.model_dump(exclude_unset=True))


@router.delete("/projects/{project_id}", response_model=StorageFreeResponse)
async def delete_project(project_id: str, space_id: SpaceId) -> StorageFreeResponse:
    """Delete the project and everything in it. There is no way back."""
    freed = await in_thread(_service.delete, space_id, project_id)
    media_quota.forget(space_id)
    return StorageFreeResponse(freed_bytes=freed)


# ── uploads ──────────────────────────────────────────────────────────────
@router.post("/uploads", response_model=UploadStartResponse, status_code=201)
async def start_upload(body: UploadStartRequest, request: Request, space_id: SpaceId) -> UploadStatusResponse:
    return await in_thread(_uploads.start, space_id, body, account_of(request).plan)


@router.get("/uploads/{upload_id}", response_model=UploadStatusResponse)
async def get_upload(upload_id: str, space_id: SpaceId) -> UploadStatusResponse:
    """Which parts have arrived, to resume; and the job, for a client that lost the answer of ``complete``."""
    return await in_thread(_uploads.status, space_id, upload_id)


@router.delete("/uploads/{upload_id}", status_code=204)
async def discard_upload(upload_id: str, space_id: SpaceId) -> None:
    """Delete an upload nobody will complete. A project that ``complete`` created for it stays."""
    with http_errors():
        await _uploads.discard(space_id, upload_id)


@router.put("/uploads/{upload_id}/parts/{n}", response_model=UploadStatusResponse)
async def put_upload_part(upload_id: str, n: int, request: Request, space_id: SpaceId) -> UploadStatusResponse:
    """Raw body: the bytes of part ``n``. Any order; a part can be sent again."""
    with http_errors():
        return await _uploads.put_part(space_id, upload_id, n, request.stream())


@router.post("/uploads/{upload_id}/complete", response_model=UploadCompleteResponse)
async def complete_upload(upload_id: str, request: Request, space_id: SpaceId) -> UploadCompleteResponse:
    """Queue the import (poll ``GET /api/jobs/{job_id}``). Call it again after the job said ``needs_space``."""
    with http_errors():
        return await _uploads.complete(space_id, upload_id, account_of(request).plan)


# ── model ────────────────────────────────────────────────────────────────
@router.get("/projects/{project_id}/model", response_model=ModelManifest)
async def get_model(
    project_id: str, space_id: SpaceId,
    revision: Annotated[Optional[int], Query(ge=1, le=MODEL_REVISION_MAX)] = None,
) -> Response:
    """Manifest of a revision, the head by default. 404 while the project has no model."""
    manifest = await in_thread(_service.manifest_json, space_id, project_id, revision)
    return Response(manifest, media_type="application/json")


@router.post("/projects/{project_id}/model/meshes", response_class=Response)
async def get_model_meshes(project_id: str, body: ModelMeshesRequest, space_id: SpaceId) -> Response:
    """Mesh blobs as ``application/octet-stream``: per blob 16 raw hash bytes, uint32 little-endian length, blob.

    Paging: a response ends before the blob that would take it past 64 MB (MODEL_MESH_BATCH_BYTES, frame headers
    included) but holds at least one, always in the order asked. The client removes what it received from its list
    and asks again until the list is empty, or plans requests below the limit from the sizes in the manifest. One
    hash that is in no version of this project refuses the whole request with 404.
    """
    batch = await in_thread(_service.mesh_batch, space_id, project_id, body.hashes)
    return Response(batch, media_type="application/octet-stream")


@router.get("/projects/{project_id}/model/versions", response_model=list[ProjectRevisionInfo])
async def list_versions(project_id: str, space_id: SpaceId) -> list[ProjectRevisionInfo]:
    """Newest first. Those with ``geometry_deleted`` can be neither opened nor restored."""
    return await in_thread(_store.list_versions, space_id, project_id)


@router.post("/projects/{project_id}/model/versions/{version}/restore", response_model=ProjectRevisionInfo)
async def restore_version(project_id: str, version: Version, space_id: SpaceId) -> ProjectRevisionInfo:
    """Make an older version the latest: a new version with the same meshes."""
    return await in_thread(_service.restore, space_id, project_id, version)


@router.delete("/projects/{project_id}/model/versions/{version}", response_model=StorageFreeResponse)
async def delete_version(project_id: str, version: Version, space_id: SpaceId) -> StorageFreeResponse:
    """Delete an older version; the latest one goes only with its project (409)."""
    freed = await in_thread(_store.delete_version, space_id, project_id, version)
    media_quota.forget(space_id)
    return StorageFreeResponse(freed_bytes=freed)


@router.post("/projects/{project_id}/model/impact", response_model=ModelRevisionImpactResponse)
async def get_revision_impact(
    project_id: str, body: ModelRevisionImpactRequest, space_id: SpaceId
) -> dict:
    """What changed between two revisions above the tolerance, and which listeners and sounds it affects.

    A thread is enough: the first report on a model of 21,000 objects and 4 million triangles takes 16 s, later ones up
    to 5 s, because each revision is measured once.
    """
    region = body.region
    return await in_thread(
        _impact.compute_revision_impact, space_id, project_id, body.from_revision, body.to_revision,
        Tolerance(**body.tolerance.model_dump()),
        Region(whole_model=True, ids=set(), layers=[]) if region is None else Region(
            whole_model=region.whole_model, ids=set(region.ids), layers=region.layers),
        [point.model_dump() for point in body.points])


@router.post("/projects/{project_id}/model/reimport", response_model=ModelReimportResponse)
async def reimport_model(
    project_id: str, body: ModelReimportRequest, request: Request, space_id: SpaceId
) -> ModelReimportResponse:
    """Queue another import of the file uploaded last, with other units or another up axis, as a new version. 404 when
    the project keeps no uploaded file. Poll the job like that of an upload."""
    with http_errors():
        return await _uploads.reimport(
            space_id, project_id, body.model_dump(exclude_unset=True), account_of(request).plan)


# ── events ───────────────────────────────────────────────────────────────
_EVENT_STREAM = "text/event-stream"
_EVENT_STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}  # nginx must not buffer it


@router.get("/projects/{project_id}/events", response_class=StreamingResponse)
async def project_event_stream(project_id: str, request: Request, space_id: SpaceId) -> Response:
    """Server-sent events: ``model.head`` (ModelHeadEvent) at once, then ``model.revision`` (ModelRevisionEvent)
    whenever the head moves; a comment every 15 s keeps proxies from closing the connection.

    Past PROJECT_EVENTS_STREAMS_PER_USER open streams of the user, the server's total or the share of all free accounts
    the answer is still 200 ``text/event-stream``, because an EventSource cannot read the status of a refused request:
    one ``busy`` event (ProjectBusyEvent: ``reason`` "too_many_tabs" or "server_busy", ``retry_ms``), then the response
    ends. It holds no place. The stream ends when its caller may no longer be served (signed out, blocked, being
    deleted): services/project_events.py.
    """
    read_head = partial(_service.head, space_id, project_id)
    await in_thread(read_head)  # 404 before the stream starts
    try:
        lease = _events.lease(getattr(request.state, "user_hash", None) or space_id, free=account_of(request).free)
    except StreamLimitError as exc:
        return Response(busy_frame(exc.reason), media_type=_EVENT_STREAM, headers=_EVENT_STREAM_HEADERS)
    return StreamingResponse(
        _events.stream(project_id, read_head, partial(still_signed_in, request), account_changes, lease),
        media_type=_EVENT_STREAM,
        headers=_EVENT_STREAM_HEADERS,
        background=BackgroundTask(lease.release),  # also when the stream never started
    )
