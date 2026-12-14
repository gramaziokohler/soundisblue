"""Public read-only share links of projects (`/share/<share_id>`).

Two routers:
  * ``router`` — **unauthenticated** (``/api/public/share``). The session
    middleware skips identity and cookies for ``PUBLIC_API_PREFIX`` and
    Cloudflare Access bypasses it, so embeds work without a login. Every route
    answers 404 with the same text for an unknown and for a revoked link, and
    no answer names the owner's space.
  * ``owner_router`` — read / create / regenerate / revoke a project's link, in
    the caller's own space.
"""

from typing import Any, Callable, Coroutine, ParamSpec, TypeVar

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response
from fastapi.routing import APIRoute

from config.constants import PUBLIC_SHARE_PREFIX
from models.schemas import ModelManifest, ModelMeshesRequest, PublicShareResponse, ShareLinkResponse, SoundscapeData
from routers.model_deps import SpaceId, in_thread
from routers.pyroomacoustics import get_materials as get_pyroomacoustics_materials
from services.model_versions import ProjectNotFoundError
from services.share_service import ShareNotFound, ShareService


class _NoStoreRoute(APIRoute):
    """Neither a browser nor Cloudflare may keep an answer: it would outlive a revoked link."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def no_store(request: Request) -> Response:
            response = await handler(request)
            response.headers["Cache-Control"] = "no-store"
            return response

        return no_store


router = APIRouter(prefix=PUBLIC_SHARE_PREFIX, tags=["share"], route_class=_NoStoreRoute)
owner_router = APIRouter(prefix="/api/projects/{project_id}/share", tags=["share"])

P = ParamSpec("P")
T = TypeVar("T")

_shares: ShareService


def init_share_router(shares: ShareService) -> None:
    global _shares
    _shares = shares


async def _public(work: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """``in_thread`` for a visitor: a project deleted meanwhile is an unknown link too."""

    def run() -> T:
        try:
            return work(*args, **kwargs)
        except (ShareNotFound, ProjectNotFoundError) as e:
            raise HTTPException(404, "This share link does not exist or was revoked.") from e

    return await in_thread(run)


# ── Visitor ──────────────────────────────────────────────────────────────
def _share_response(share_id: str) -> PublicShareResponse:
    share = _shares.get_public_share(share_id)
    audio_base_url, ir_base_url = _shares.media_base_urls(share_id)
    return PublicShareResponse(
        project=_shares.shared_project(share_id),
        soundscape_data=SoundscapeData(**share.payload),
        audio_base_url=audio_base_url,
        ir_base_url=ir_base_url,
        share_config=share.payload.get("share_config") or {},
    )


@router.get("/{share_id}", response_model=PublicShareResponse)
async def get_public_share(share_id: str) -> PublicShareResponse:
    return await _public(_share_response, share_id)


@router.get("/{share_id}/model", response_model=ModelManifest)
async def get_share_model(share_id: str) -> Response:
    """Manifest of the latest model revision; visitors get no other one. 404 while the project has no model."""
    return Response(await _public(_shares.manifest_json, share_id), media_type="application/json")


@router.post("/{share_id}/model/meshes", response_class=Response)
async def get_share_model_meshes(share_id: str, body: ModelMeshesRequest) -> Response:
    """Same frames, paging and limits as the owner's route. One hash that is not in the manifest of
    ``GET …/model`` refuses the whole request with 404: ask for the manifest again."""
    batch = await _public(_shares.mesh_batch, share_id, body.hashes)
    return Response(batch, media_type="application/octet-stream")


async def _serve_media(share_id: str, kind: str, filename: str) -> FileResponse:
    path = await _public(_shares.media_path, share_id, kind, filename)
    if not path:
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(str(path))


@router.get("/{share_id}/audio/{filename}")
async def get_share_audio(share_id: str, filename: str):
    return await _serve_media(share_id, "audio", filename)


@router.get("/{share_id}/ir/{filename}")
async def get_share_ir(share_id: str, filename: str):
    return await _serve_media(share_id, "ir", filename)


@router.get("/{share_id}/materials")
async def get_share_materials(share_id: str):
    """Built-in absorption database — colors the acoustic view. The custom
    materials a shared simulation uses travel in the payload's snapshot."""
    await _public(_shares.project, share_id)
    return await get_pyroomacoustics_materials()


@router.get("/{share_id}/results/{simulation_id}")
async def get_share_simulation_results(share_id: str, simulation_id: str) -> dict:
    """Results JSON of a shared simulation run (acoustic metrics of shared listeners)."""
    data = await _public(_shares.simulation_results, share_id, simulation_id)
    if data is None:
        raise HTTPException(status_code=404, detail="Simulation results not found")
    return data


# ── Owner ────────────────────────────────────────────────────────────────
@owner_router.get("", response_model=ShareLinkResponse)
async def get_share_link(project_id: str, space_id: SpaceId) -> ShareLinkResponse:
    return await in_thread(_shares.link, space_id, project_id)


@owner_router.post("", response_model=ShareLinkResponse)
async def create_share_link(project_id: str, space_id: SpaceId) -> ShareLinkResponse:
    """The project's link; a project that is shared already keeps the one it has."""
    return await in_thread(_shares.create, space_id, project_id)


@owner_router.post("/regenerate", response_model=ShareLinkResponse)
async def regenerate_share_link(project_id: str, space_id: SpaceId) -> ShareLinkResponse:
    return await in_thread(_shares.regenerate, space_id, project_id)


@owner_router.delete("", response_model=ShareLinkResponse)
async def revoke_share_link(project_id: str, space_id: SpaceId) -> ShareLinkResponse:
    return await in_thread(_shares.revoke, space_id, project_id)
