"""Router for POST /api/reprocess-sounds: re-applies or removes denoising and silence trimming on saved sounds."""

from fastapi import APIRouter, HTTPException
from services.audio_decode import run_decode
from services.audio_service import AudioService
from services.paths import project_file_from_url, user_sounds_dir
from routers.model_deps import SpaceId
from utils.audio_processing import compute_noise_trim_region_from_file
from utils.safe_path import file_in
from pydantic import BaseModel, Field
from config.constants import REPROCESS_SOUNDS_MAX
import os
import traceback

router = APIRouter()

audio_service = None


def init_reprocess_router(service: AudioService):
    global audio_service
    audio_service = service


class ReprocessRequest(BaseModel):
    sound_urls: list[str] = Field(max_length=REPROCESS_SOUNDS_MAX)  # each one is decoded
    apply_denoising: bool
    trim_silence: bool = False


@router.post("/api/reprocess-sounds")
async def reprocess_sounds(request: ReprocessRequest, space_id: SpaceId):
    """
    Reprocess existing sounds to add or remove denoising.
    Takes a list of sound URLs and applies/removes noise reduction.
    """
    try:
        sounds_dir = user_sounds_dir(space_id)

        reprocessed_sounds = []
        reprocessed_trims = {}

        for url in request.sound_urls:
            filename = os.path.basename(url)
            # A sound saved with a project is changed there, else the generated one of this space.
            path = project_file_from_url(url, space_id) or file_in(sounds_dir, filename)
            if path is None or not path.is_file():
                print(f"Warning: File not found: {filename}")
                continue
            file_path = str(path)

            try:
                await run_decode(audio_service.reprocess_audio_file, file_path, request.apply_denoising)
                if request.trim_silence:
                    reprocessed_trims[url] = await run_decode(compute_noise_trim_region_from_file, file_path)
                reprocessed_sounds.append(url)
            except HTTPException:
                raise  # 413: above the decode limits
            except Exception as e:
                print(f"Error reprocessing {filename}: {str(e)}")
                continue

        return {
            "success": True,
            "reprocessed_count": len(reprocessed_sounds),
            "sounds": reprocessed_sounds,
            "noise_trims": reprocessed_trims,
        }

    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Error reprocessing sounds")
