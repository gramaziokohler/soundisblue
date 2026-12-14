"""Router for POST /api/reprocess-sounds: re-applies or removes denoising and silence trimming on saved sounds."""

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from services.audio_service import AudioService
from services.paths import project_file_from_url, user_sounds_dir
from routers.model_deps import SpaceId
from utils.audio_processing import compute_noise_trim_region_from_file
from pydantic import BaseModel
from config.constants import GENERATED_SOUNDS_DIR
import os

router = APIRouter()

audio_service = None


def init_reprocess_router(service: AudioService):
    global audio_service
    audio_service = service


class ReprocessRequest(BaseModel):
    sound_urls: list[str]
    apply_denoising: bool
    trim_silence: bool = False


@router.post("/api/reprocess-sounds")
async def reprocess_sounds(request: ReprocessRequest, req: Request, space_id: SpaceId):
    """
    Reprocess existing sounds to add or remove denoising.
    Takes a list of sound URLs and applies/removes noise reduction.
    """
    try:
        session_id = getattr(getattr(req, "state", None), "session_id", None)
        if session_id:
            sounds_dir = str(user_sounds_dir(session_id))
        else:
            sounds_dir = GENERATED_SOUNDS_DIR

        reprocessed_sounds = []
        reprocessed_trims = {}

        for url in request.sound_urls:
            filename = os.path.basename(url)
            # A sound saved with a project is changed there, else the generated one of this session.
            file_path = str(project_file_from_url(url, space_id) or os.path.join(sounds_dir, filename))

            if not os.path.exists(file_path):
                print(f"Warning: File not found: {file_path}")
                continue

            try:
                await run_in_threadpool(
                    audio_service.reprocess_audio_file, file_path, request.apply_denoising
                )
                if request.trim_silence:
                    reprocessed_trims[url] = await run_in_threadpool(
                        compute_noise_trim_region_from_file, file_path
                    )
                reprocessed_sounds.append(url)
            except Exception as e:
                print(f"Error reprocessing {filename}: {str(e)}")
                continue

        return {
            "success": True,
            "reprocessed_count": len(reprocessed_sounds),
            "sounds": reprocessed_sounds,
            "noise_trims": reprocessed_trims,
        }

    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Error reprocessing sounds: {str(e)}")
