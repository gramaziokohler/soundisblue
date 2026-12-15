"""Rhino plugin API (docs/reference/plugin-protocol.md): pairing, devices, the live session and the revision push.

Two kinds of caller:
- the plugin, with ``Authorization: Bearer <device token>``; ``middleware/session.py`` maps the token to its user's
  space and sets ``request.state.plugin_device`` (``Device`` below). ``/api/plugin/pair`` alone has no identity;
- the signed-in user in the browser (``Owner``): pairing codes, devices, and the live-session state of a project.

Every refusal answers ``{"code", "detail", ...}`` (``PluginError``); ``plugin_error_response`` is registered on the app.
Blocking work runs in a thread.
"""

import asyncio
import re
from typing import Annotated, Callable, ParamSpec, TypeVar

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response

from config.constants import PLUGIN_BLOB_BATCH_BYTES, PLUGIN_DEVICE_ID_PATTERN, PLUGIN_SESSION_ID_PATTERN
from models.schemas import (
    LiveSessionInfo,
    PluginBlobsResponse,
    PluginDevice,
    PluginHashesRequest,
    PluginHeadResponse,
    PluginMissingResponse,
    PluginPairingCodeResponse,
    PluginPairRequest,
    PluginPairResponse,
    PluginRevisionRequest,
    PluginRevisionResponse,
    PluginSessionRequest,
    PluginSessionResponse,
    ProjectCreateRequest,
    ProjectInfo,
)
from routers.model_deps import SpaceId
from services.plugin_errors import UNAUTHORIZED, PluginError, from_service_error
from services.plugin_pairing import PluginIdentity, PluginPairing
from services.plugin_sessions import PluginSessions
from services.plugin_sync import PluginSync
from services.project_service import ProjectService

P = ParamSpec("P")
T = TypeVar("T")

router = APIRouter(prefix="/api", tags=["plugin"])

_pairing: PluginPairing
_sessions: PluginSessions
_sync: PluginSync
_projects: ProjectService


def init_plugin_router(
    pairing: PluginPairing, sessions: PluginSessions, sync: PluginSync, projects: ProjectService
) -> None:
    global _pairing, _sessions, _sync, _projects
    _pairing, _sessions, _sync, _projects = pairing, sessions, sync, projects


async def plugin_error_response(_request: Request, exc: PluginError) -> JSONResponse:
    return JSONResponse(exc.body(), status_code=exc.status)


async def _run(work: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    """A blocking service call off the event loop; errors of the store, SQLite and Redis become PluginErrors."""
    try:
        return await asyncio.to_thread(work, *args, **kwargs)
    except Exception as exc:
        mapped = from_service_error(exc)
        if mapped is None:
            raise
        raise mapped from exc


# ── who is calling ───────────────────────────────────────────────────────
async def _device(request: Request) -> PluginIdentity:
    device = getattr(request.state, "plugin_device", None)
    if device is None:
        raise PluginError(401, "unauthorized", UNAUTHORIZED)
    return device


async def _owner(request: Request) -> str:
    """The signed-in user (not a device): their user hash."""
    if getattr(request.state, "plugin_device", None) is not None:
        raise PluginError(403, "owner_only", "Devices cannot manage pairing; use the app.")
    if not request.state.user_hash:
        raise PluginError(401, "unauthorized", "No identity for this request.")
    return request.state.user_hash


Device = Annotated[PluginIdentity, Depends(_device)]
Owner = Annotated[str, Depends(_owner)]


# ── pairing and devices ──────────────────────────────────────────────────
@router.post("/plugin/pairing-codes", response_model=PluginPairingCodeResponse, status_code=201)
async def create_pairing_code(user_hash: Owner) -> PluginPairingCodeResponse:
    """A single-use code the user types in Rhino, valid PLUGIN_PAIRING_CODE_TTL_S."""
    return await _run(_pairing.create_code, user_hash)


@router.post("/plugin/pair", response_model=PluginPairResponse, status_code=201)
async def pair_device(body: PluginPairRequest) -> PluginPairResponse:
    """No identity: the code is the credential. The token in the answer is shown once."""
    return await _run(_pairing.pair, body.code, body.device_name)


@router.get("/plugin/devices", response_model=list[PluginDevice])
async def list_devices(user_hash: Owner) -> list[PluginDevice]:
    return await _run(_pairing.list_devices, user_hash)


@router.delete("/plugin/devices/{device_id}", status_code=204)
async def revoke_device(device_id: str, user_hash: Owner) -> Response:
    if not _matches(PLUGIN_DEVICE_ID_PATTERN, device_id):
        raise PluginError(404, "not_found", "This device does not exist.")
    await _run(_pairing.revoke, user_hash, device_id)
    return Response(status_code=204)


# ── projects ─────────────────────────────────────────────────────────────
@router.get("/plugin/projects", response_model=list[ProjectInfo])
async def list_plugin_projects(device: Device) -> list[ProjectInfo]:
    return await _run(_projects.list_projects, device.space_id)


@router.post("/plugin/projects", response_model=ProjectInfo, status_code=201)
async def create_plugin_project(body: ProjectCreateRequest, device: Device) -> ProjectInfo:
    return await _run(_projects.create, device.space_id, body.name)


# ── live session ─────────────────────────────────────────────────────────
@router.post("/plugin/projects/{project_id}/session", response_model=PluginSessionResponse)
async def open_session(project_id: str, body: PluginSessionRequest, device: Device) -> PluginSessionResponse:
    """Start the project's live session, or renew it (every PLUGIN_SESSION_HEARTBEAT_S)."""
    await _run(_sync.require_project, device.space_id, project_id)
    return await _run(
        _sessions.open, project_id, body.session_id, device.device_id, device.device_name, body.doc_name)


@router.delete("/plugin/projects/{project_id}/session/{session_id}", status_code=204)
async def end_session(project_id: str, session_id: str, device: Device) -> Response:
    await _run(_sync.require_project, device.space_id, project_id)
    if _matches(PLUGIN_SESSION_ID_PATTERN, session_id):
        await _run(_sessions.end, project_id, session_id)
    return Response(status_code=204)


@router.get("/projects/{project_id}/live-session", response_model=LiveSessionInfo)
async def get_live_session(project_id: str, space_id: SpaceId) -> LiveSessionInfo:
    """For the browser: whether Rhino is live on the project, and which device."""
    await _run(_sync.require_project, space_id, project_id)
    return await _run(_sessions.live, project_id)


# ── model ────────────────────────────────────────────────────────────────
@router.get("/plugin/projects/{project_id}/model/head", response_model=PluginHeadResponse)
async def get_head(project_id: str, device: Device) -> PluginHeadResponse:
    return await _run(_sync.head, device.space_id, project_id)


@router.post("/plugin/projects/{project_id}/model/blobs/missing", response_model=PluginMissingResponse)
async def find_missing_blobs(project_id: str, body: PluginHashesRequest, device: Device) -> PluginMissingResponse:
    return PluginMissingResponse(missing=await _run(_sync.missing, device.space_id, project_id, body.hashes))


@router.put("/plugin/projects/{project_id}/model/blobs", response_model=PluginBlobsResponse)
async def put_blobs(project_id: str, request: Request, device: Device) -> PluginBlobsResponse:
    """Framed SBM1 blobs (16 hash bytes, uint32 length, blob), at most PLUGIN_BLOB_BATCH_BYTES in all."""
    await _run(_sync.require_project, device.space_id, project_id)
    body = await _read_body(request, PLUGIN_BLOB_BATCH_BYTES)
    return await _run(_sync.store_blobs, device.space_id, project_id, body)


@router.post("/plugin/projects/{project_id}/model/revisions", response_model=PluginRevisionResponse, status_code=201)
async def push_revision(project_id: str, body: PluginRevisionRequest, device: Device) -> PluginRevisionResponse:
    return await _run(_sync.push, device.space_id, project_id, device.device_id, body)


# ── helpers ──────────────────────────────────────────────────────────────
def _matches(pattern: str, value: str) -> bool:
    return re.fullmatch(pattern, value) is not None


async def _read_body(request: Request, limit: int) -> bytes:
    """The request body, refused with 413 as soon as it exceeds ``limit``."""
    too_large = PluginError(
        413, "batch_too_large", f"An upload may have at most {limit:,} bytes: send the meshes in several calls.",
        limit_bytes=limit)
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise too_large
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise too_large
        chunks.append(chunk)
    return b"".join(chunks)
