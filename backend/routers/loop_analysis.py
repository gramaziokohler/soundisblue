"""
Loop Analysis Router

POST /api/analyze-loop
  Detects a seamless loop region for an existing generated sound. Enqueues a
  "loop" job on the Redis job store and returns {job_id, position, total}
  immediately. Poll via GET /api/jobs/{job_id} — see routers/jobs.py.
  Result shape: {start, end} fractions, matching the trim_silence
  noise_trim contract.
"""

import os
import uuid

from fastapi import APIRouter, HTTPException

from services.audio_decode import run_decode
from services.job_store import job_store
from utils.audio_guard import check_header
from services.paths import project_file_from_url, user_sounds_dir
from routers.model_deps import SpaceId
from utils.safe_path import file_in
from models.schemas import LoopAnalysisRequest, JobEnqueueResponse
from config.constants import JOB_TYPE_LOOP

router = APIRouter()


def _resolve_audio_path(sound_url: str, space_id: str) -> str:
    """Resolve a sound URL to a disk path: a sound saved with one of the caller's projects
    (/project-files/…), else the generated one of that name (/static/sounds/generated/<space_id>/<file>.wav). Never a
    file outside the caller's space (the shared root of older builds is not searched).
    """
    filename = os.path.basename(sound_url)
    if not filename:
        raise HTTPException(status_code=400, detail="Invalid sound_url")

    candidates: list[str] = []
    if saved := project_file_from_url(sound_url, space_id):
        candidates.append(str(saved))
    if own := file_in(user_sounds_dir(space_id), filename):
        candidates.append(str(own))

    for path in candidates:
        if os.path.exists(path):
            return path

    raise HTTPException(status_code=404, detail=f"Audio file not found: {filename}")


@router.post("/api/analyze-loop", response_model=JobEnqueueResponse)
async def analyze_loop(request: LoopAnalysisRequest, space_id: SpaceId):
    analysis_id = str(uuid.uuid4())

    audio_path = _resolve_audio_path(request.sound_url, space_id)
    await run_decode(space_id, check_header, audio_path)  # 413 now for a file above the decode limits

    payload = {
        "variant": "loop",
        "kwargs": dict(task_id=analysis_id, audio_file_path=audio_path),
    }

    job_id = await job_store.enqueue(JOB_TYPE_LOOP, space_id, payload)
    view = await job_store.get(job_id)
    print(f"[loop-analysis] {job_id} queued at position {view.position} of {view.total} (file={audio_path})")
    return JobEnqueueResponse(job_id=job_id, position=view.position or 1, total=view.total or 1)

