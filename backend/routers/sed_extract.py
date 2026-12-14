"""
SED Audio Segment Extraction Router

Extracts, calibrates, and optionally denoises audio segments identified
by YAMNet sound event detection. Returns pre-processed WAV files that
can be directly used as upload-type sound cards.
"""

import os
import json
import uuid
import soundfile as sf
import librosa
from pathlib import Path
from typing import Annotated
from fastapi import APIRouter, File, Query, UploadFile, HTTPException, Form, Request
from fastapi.concurrency import run_in_threadpool
from utils.audio_processing import ensure_mono
from services.paths import GENERATED_SOUNDS_PARENT, project_dir, user_sounds_dir
from config.constants import PROJECT_AUDIO_SUBDIR, PROJECT_ID_PATTERN
from routers.model_deps import SpaceId

router = APIRouter()

# Global audio_service reference (set by init)
_audio_service = None


def init_sed_extract_router(audio_service):
    global _audio_service
    _audio_service = audio_service


@router.post("/api/extract-sed-segments")
async def extract_sed_segments(
    req: Request,
    file: UploadFile = File(...),
    segments_json: str = Form(...),
    apply_noise_reduction: bool = Form(False),
    target_dbfs: float = Form(-18.0),
):
    """
    Extract audio segments identified by SED analysis, calibrate them, and return URLs.

    For each detected sound event, this endpoint:
      1. Slices the original audio at each detection segment's timestamps
      2. Calibrates the slice to target_dbfs via calibrate_audio_file
      3. Optionally applies noise reduction
      4. Saves the processed slice to GENERATED_SOUNDS_DIR
      5. Returns a URL for each variant

    Request:
        - file: Original audio file (wav, mp3, etc.)
        - segments_json: JSON list of {name, detection_segments: [{start_sec, end_sec}]}
        - apply_noise_reduction: Whether to apply denoising (default False)
        - target_dbfs: Target volume in dBFS (default -18)

    Response:
        {
          "sounds": [
            {
              "name": "Bouncing",
              "variants": [
                {"url": "/static/sounds/generated/sed_Bouncing_0_xxx.wav", "duration": 1.5},
                {"url": "/static/sounds/generated/sed_Bouncing_1_xxx.wav", "duration": 0.9}
              ]
            },
            ...
          ]
        }
    """
    from config.constants import TEMP_UPLOADS_DIR, GENERATED_SOUND_URL_PREFIX

    if _audio_service is None:
        raise HTTPException(status_code=503, detail="Audio service not initialized")

    workspace_id = getattr(getattr(req, "state", None), "session_id", None)
    if not workspace_id:
        raise HTTPException(status_code=400, detail="No session cookie")

    os.makedirs(TEMP_UPLOADS_DIR, exist_ok=True)
    # SED segments are written into the caller's workspace generated dir (not a
    # global pool) so they can never collide with or be served to another user.
    seg_out_dir = user_sounds_dir(workspace_id)
    os.makedirs(seg_out_dir, exist_ok=True)

    # Parse segments JSON
    try:
        segments_list = json.loads(segments_json)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"Invalid segments_json: {e}")

    # Save uploaded file
    run_token = uuid.uuid4().hex[:8]
    source_name = os.path.basename(file.filename or "audio")
    source_path = os.path.join(TEMP_UPLOADS_DIR, f"sed_source_{run_token}_{source_name}")
    try:
        content = await file.read()
        with open(source_path, "wb") as f_out:
            f_out.write(content)

        # Read audio once for slicing — librosa handles formats libsndfile
        # cannot decode (m4a/aac/mp3), and returns mono float in [-1, 1]
        audio_np, sample_rate = await run_in_threadpool(
            librosa.load, source_path, sr=None, mono=True
        )
        audio_np = ensure_mono(audio_np)
        total_samples = audio_np.shape[0]

        output_sounds = []

        for sound_entry in segments_list:
            name = sound_entry.get("name", "sound")
            detection_segments = sound_entry.get("detection_segments", [])

            variants = []
            for seg_idx, seg in enumerate(detection_segments):
                start_sec = float(seg.get("start_sec", 0))
                end_sec = float(seg.get("end_sec", 0))
                if end_sec <= start_sec:
                    continue

                # Clamp to audio bounds
                start_sample = max(0, int(start_sec * sample_rate))
                end_sample = min(total_samples, int(end_sec * sample_rate))
                if end_sample <= start_sample:
                    continue

                # Slice audio (always mono now)
                segment_audio = audio_np[start_sample:end_sample]

                # Write raw segment to temp file
                safe_name = "".join(c for c in name if c.isalnum() or c in "_- ")[:30].strip().replace(" ", "_")
                temp_seg_path = os.path.join(
                    TEMP_UPLOADS_DIR,
                    f"sed_seg_{run_token}_{safe_name}_{seg_idx}.wav"
                )
                sf.write(temp_seg_path, segment_audio, sample_rate)

                # Calibrate (optional denoise + gated loudness + true-peak limiter)
                out_filename = f"sed_{safe_name}_{seg_idx}_{run_token}.wav"
                out_path = os.path.join(str(seg_out_dir), out_filename)
                try:
                    await run_in_threadpool(
                        _audio_service.calibrate_audio_file,
                        input_path=temp_seg_path,
                        output_path=out_path,
                        target_dbfs=target_dbfs,
                        apply_denoising=apply_noise_reduction,
                    )
                    duration = float(end_sec - start_sec)
                    variants.append({
                        "url": f"{GENERATED_SOUND_URL_PREFIX}/{workspace_id}/{out_filename}",
                        "duration": round(duration, 3),
                    })
                except Exception as e:
                    print(f"[SED Extract] Failed to calibrate segment {seg_idx} for '{name}': {e}")
                finally:
                    # Clean up raw temp segment
                    if os.path.exists(temp_seg_path):
                        try:
                            os.remove(temp_seg_path)
                        except Exception:
                            pass

            if variants:
                output_sounds.append({"name": name, "variants": variants})

        return {"sounds": output_sounds}

    except HTTPException:
        raise
    except Exception as e:
        print(f"[SED Extract] Error: {e}")
        raise HTTPException(status_code=500, detail=f"Extraction failed: {str(e)}")
    finally:
        if os.path.exists(source_path):
            try:
                os.remove(source_path)
            except Exception:
                pass


@router.delete("/api/extract-sed-segments/{filename}")
async def delete_sed_segment(
    filename: str, request: Request, space_id: SpaceId, project_id: Annotated[str | None, Query(pattern=PROJECT_ID_PATTERN)] = None
):
    """
    Delete a single extracted SED segment audio file.

    Called by the frontend when the user deletes a variant of an audio-analysis
    (SED-extracted) sound card. Removes the WAV from both candidate locations:
      1. The copy saved with the project ``project_id``. Another project may hold a file of the same name.
      2. The live generated-sounds directory where extraction wrote it.

    Only files created by this extraction router (`sed_*.wav`) can be deleted
    here — ML-generated, uploaded, library and TTS files are never touched.

    Response:
        { "deleted": ["sed_….wav"] }
    """
    # Guard against path traversal and non-SED files.
    if os.path.basename(filename) != filename:
        raise HTTPException(status_code=400, detail="Invalid segment filename")
    if not filename.startswith("sed_") or not filename.endswith(".wav"):
        raise HTTPException(status_code=400, detail="Only extracted SED segment files can be deleted")

    session_id = getattr(getattr(request, "state", None), "session_id", None)

    candidates: list[Path] = []
    if session_id:
        candidates.append(Path(GENERATED_SOUNDS_PARENT) / session_id / filename)
    if project_id:
        candidates.append(project_dir(space_id, project_id) / PROJECT_AUDIO_SUBDIR / filename)
    # Legacy global root (pre-workspace-scoping extractions).
    candidates.append(Path(GENERATED_SOUNDS_PARENT) / filename)

    removed: list[str] = []
    for candidate in candidates:
        try:
            if candidate.is_file():
                candidate.unlink()
                removed.append(candidate.name)  # not the path: it holds the private space id
        except Exception as e:
            print(f"[SED Extract] Failed to delete {candidate}: {e}")

    if not removed:
        raise HTTPException(status_code=404, detail="Segment file not found")

    return {"deleted": removed}
