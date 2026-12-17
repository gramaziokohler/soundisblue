"""A project's scene: load, save, its media, sending sound scenes to another project (plan §2.5 of local models).

Every route acts in the caller's private space (``SpaceId``); blocking service calls run in a thread. What the space
may hold is checked by services/media_quota.py (403 "storage_limit"), by the caller's plan (``request.state.plan``).
"""

import asyncio
import os
from contextlib import contextmanager
from typing import Iterator

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from starlette.datastructures import UploadFile as FormFile

from config.constants import SCENE_AUDIO_EXTENSIONS, SCENE_AUDIO_MAX_BYTES, SCENE_IMAGE_MAX_BYTES, SCENE_IMAGE_TYPES
from models.schemas import (
    ProjectStats,
    SceneLoadResponse,
    SceneSaveRequest,
    SceneSaveResponse,
    SendScenesRequest,
    SendScenesResponse,
)
from routers.model_deps import SpaceId, capped_form, in_thread
from services.media_quota import media_quota
from services.project_scene_service import (
    ProjectSceneService,
    SceneConflictError,
    SceneTooLargeError,
    SceneUnreadableError,
)
from services.scene_transfer_service import SceneTransferError, SceneTransferService
from services.upload_sessions import DiskFullError, check_disk

router = APIRouter(prefix="/api/projects/{project_id}", tags=["project scene"])

_scenes: ProjectSceneService
_transfers: SceneTransferService


def init_project_scene_router(scenes: ProjectSceneService, transfers: SceneTransferService) -> None:
    global _scenes, _transfers
    _scenes, _transfers = scenes, transfers


@contextmanager
def _scene_errors() -> Iterator[None]:
    try:
        yield
    except SceneConflictError as e:
        raise HTTPException(409, {"message": str(e), "save_revision": e.save_revision}) from e
    except SceneTransferError as e:
        raise HTTPException(400, str(e)) from e
    except SceneTooLargeError as e:
        raise HTTPException(413, str(e)) from e
    except SceneUnreadableError as e:
        raise HTTPException(500, str(e)) from e


def _plan(request: Request) -> str | None:
    return getattr(request.state, "plan", None)


async def _check_media_room(space_id: str, project_id: str, max_bytes: int, plan: str | None) -> None:
    """404 for a project of another space, 403 "storage_limit" when the space is full, 507 when the server's
    free-disk reserve would not hold ``max_bytes`` more (the reserve model uploads keep, ``upload_sessions.check_disk``);
    all before the body is read."""
    await in_thread(_scenes.project, space_id, project_id)
    await asyncio.to_thread(media_quota.check_room, space_id, plan)
    try:
        await asyncio.to_thread(check_disk, max_bytes)  # not in_thread: that answers 503 for a full disk
    except DiskFullError as e:
        raise HTTPException(507, str(e)) from e


@router.get("/scene", response_model=SceneLoadResponse)
async def load_scene(project_id: str, space_id: SpaceId) -> Response:
    """The saved scene, with the base URLs its sounds, images and impulse responses are served under."""
    with _scene_errors():
        scene = await in_thread(_scenes.load_json, space_id, project_id)
    return Response(scene, media_type="application/json")


@router.put("/scene", response_model=SceneSaveResponse)
async def save_scene(
    project_id: str, body: SceneSaveRequest, request: Request, space_id: SpaceId
) -> SceneSaveResponse:
    """Replace the saved scene and copy the files it refers to into the project.

    409 ``{message, save_revision}``, with nothing saved, when ``base_revision`` is not the last save.
    """
    with _scene_errors():
        return await in_thread(_scenes.save, space_id, project_id, request.state.user_hash, body, plan=_plan(request))


@router.post("/scene/audio")
async def upload_scene_audio(project_id: str, request: Request, space_id: SpaceId) -> dict[str, str]:
    """Keep a sound that exists only in the browser (library and uploaded sounds). The scene refers to it by the
    returned ``filename``. Multipart: ``sound_id`` and the file ``audio``, at most SCENE_AUDIO_MAX_BYTES in all."""
    await _check_media_room(space_id, project_id, SCENE_AUDIO_MAX_BYTES, _plan(request))
    too_large = f"The sound file is larger than {SCENE_AUDIO_MAX_BYTES // 1024**2} MB. Use a shorter or compressed file."
    async with capped_form(request, SCENE_AUDIO_MAX_BYTES, too_large) as form:
        sound_id, audio = form.get("sound_id"), form.get("audio")
        if not isinstance(sound_id, str) or not sound_id or not isinstance(audio, FormFile):
            raise HTTPException(422, "A sound upload needs a sound_id and an audio file")
        extension = os.path.splitext(audio.filename or "")[1].lower() or ".wav"
        if extension not in SCENE_AUDIO_EXTENSIONS:
            raise HTTPException(415, f"Unsupported sound file; use one of {', '.join(SCENE_AUDIO_EXTENSIONS)}")
        return {"filename": await in_thread(_scenes.add_audio, space_id, project_id, sound_id, extension, audio.file,
                                            plan=_plan(request))}


@router.post("/scene/image")
async def upload_scene_image(project_id: str, request: Request, space_id: SpaceId) -> dict[str, str]:
    """Keep a sound scene's reference image; it is served under the scene's ``audio_base_url``. Multipart: the file
    ``image``, at most SCENE_IMAGE_MAX_BYTES in all (cut off while it streams in)."""
    await _check_media_room(space_id, project_id, SCENE_IMAGE_MAX_BYTES, _plan(request))
    too_large = f"The image is larger than {SCENE_IMAGE_MAX_BYTES // 1024**2} MB. Use a smaller image."
    async with capped_form(request, SCENE_IMAGE_MAX_BYTES, too_large) as form:
        image = form.get("image")
        if not isinstance(image, FormFile):
            raise HTTPException(422, "An image upload needs an image file")
        extension = SCENE_IMAGE_TYPES.get((image.content_type or "").lower())
        if not extension:
            raise HTTPException(415, f"Unsupported image type; use one of {', '.join(SCENE_IMAGE_TYPES)}")
        return {"filename": await in_thread(_scenes.add_image, space_id, project_id, extension, image.file,
                                            plan=_plan(request))}


@router.post("/scene/send-scenes", response_model=SendScenesResponse)
async def send_scenes(
    project_id: str, body: SendScenesRequest, request: Request, space_id: SpaceId
) -> SendScenesResponse:
    """Copy sound scenes of this project, as last saved, into another project of the same user."""
    with _scene_errors():
        return await in_thread(_transfers.send_scenes, space_id, project_id, body, plan=_plan(request))


@router.get("/stats", response_model=ProjectStats)
async def get_project_stats(project_id: str, space_id: SpaceId) -> ProjectStats:
    with _scene_errors():
        return await in_thread(_scenes.stats, space_id, project_id)
