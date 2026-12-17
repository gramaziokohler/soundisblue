"""
Sound Event Detection (SED) Analysis Router

POST /api/analyze-sound-events
  Saves uploaded file, enqueues a "sed" job on the Redis job store, returns
  {job_id, position, total} immediately. Poll/cancel via
  GET/POST /api/jobs/{job_id}(/cancel) — see routers/jobs.py.
"""

import os
import shutil
import traceback
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from routers.model_deps import SpaceId, capped_form, form_file, form_value
from services.audio_decode import run_decode
from services.job_store import job_store
from utils.audio_guard import check_header
from models.schemas import JobEnqueueResponse
from config.constants import (
    AUDIO_UPLOAD_MAX_BYTES,
    TEMP_UPLOADS_DIR,
    JOB_TYPE_SED,
)

router = APIRouter()


@router.post("/api/analyze-sound-events", response_model=JobEnqueueResponse)
async def analyze_sound_events(req: Request, space_id: SpaceId):
    """Multipart: the file ``file`` and ``num_sounds``, ``analyze_amplitudes``, ``analyze_durations``,
    ``top_n_classes``; at most AUDIO_UPLOAD_MAX_BYTES in all (cut off while it streams in)."""
    task_id = str(uuid.uuid4())

    # Save uploaded file before enqueuing (file stream must be consumed in this request)
    os.makedirs(TEMP_UPLOADS_DIR, exist_ok=True)
    too_large = (f"The audio file is larger than {AUDIO_UPLOAD_MAX_BYTES // 1024**2} MB. "
                 "Use a shorter or compressed file.")
    async with capped_form(req, AUDIO_UPLOAD_MAX_BYTES, too_large) as form:
        file = form_file(form, "file")
        num_sounds = form_value(form, "num_sounds", int, 10)
        analyze_amplitudes = form_value(form, "analyze_amplitudes", bool, True)
        analyze_durations = form_value(form, "analyze_durations", bool, True)
        top_n_classes = form_value(form, "top_n_classes", int, 100)
        # Only the extension of the client's name: the name itself could lead out of the folder.
        audio_path = os.path.join(TEMP_UPLOADS_DIR, f"sed_upload_{task_id}{Path(file.filename or '').suffix}")
        try:
            with open(audio_path, "wb") as f:
                await run_in_threadpool(shutil.copyfileobj, file.file, f)
        except OSError:
            traceback.print_exc()
            raise HTTPException(status_code=500, detail="Failed to save uploaded file")
    try:
        await run_decode(space_id, check_header, audio_path)  # 413 now for a file above the decode limits
    except HTTPException:
        os.remove(audio_path)
        raise

    payload = {
        "variant": "sed",
        "kwargs": dict(
            task_id=task_id,
            audio_file_path=audio_path,
            num_sounds=num_sounds,
            top_n_classes=top_n_classes,
            analyze_amplitudes=analyze_amplitudes,
            analyze_durations=analyze_durations,
        ),
    }

    job_id = await job_store.enqueue(JOB_TYPE_SED, space_id, payload)
    view = await job_store.get(job_id)
    print(f"SED analysis {job_id} queued at position {view.position} of {view.total}")
    return JobEnqueueResponse(job_id=job_id, position=view.position or 1, total=view.total or 1)

