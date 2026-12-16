"""Anechoic sample recordings offered as single sound sources."""

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from config.constants import ANECHOIC_SOUND_MEDIA_TYPE
from models.schemas import AnechoicSoundList
from services.anechoic_sound_service import AnechoicSoundService

router = APIRouter(prefix="/api/anechoic-sounds", tags=["anechoic-sounds"])

_service: AnechoicSoundService


def init_anechoic_sounds_router(service: AnechoicSoundService) -> None:
    global _service
    _service = service


@router.get("", response_model=AnechoicSoundList)
def list_anechoic_sounds() -> dict:
    # Plain def: FastAPI runs it in its thread pool, off the event loop (it reads WAV headers).
    return {"sounds": _service.list_sounds()}


@router.get("/{sound_id}")
async def get_anechoic_sound(sound_id: str) -> FileResponse:
    path = _service.sound_path(sound_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Unknown sound")
    return FileResponse(path, media_type=ANECHOIC_SOUND_MEDIA_TYPE)
