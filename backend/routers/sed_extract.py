"""
SED Audio Segment Extraction Router

Extracts, calibrates, and optionally denoises audio segments identified
by YAMNet sound event detection. Returns pre-processed WAV files that
can be directly used as upload-type sound cards.
"""

import os
import json
import shutil
import traceback
import uuid
import soundfile as sf
from pathlib import Path
from typing import Annotated
from fastapi import APIRouter, Query, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from utils.audio_guard import read_mono
from services.audio_decode import run_decode
from services.paths import GENERATED_SOUNDS_PARENT, project_dir, user_sounds_dir
from config.constants import (
    AUDIO_UPLOAD_MAX_BYTES,
    GENERATED_SOUND_URL_PREFIX,
    PROJECT_AUDIO_SUBDIR,
    PROJECT_ID_PATTERN,
    SED_EXTRACT_SEGMENTS_MAX,
    TEMP_UPLOADS_DIR,
)
from routers.model_deps import SpaceId, capped_form, form_file, form_value

router = APIRouter()

# Global audio_service reference (set by init)
_audio_service = None


def init_sed_extract_router(audio_service):
    global _audio_service
    _audio_service = audio_service


@router.post("/api/extract-sed-segments")
async def extract_sed_segments(req: Request, space_id: SpaceId):
    """
    Extract audio segments identified by SED analysis, calibrate them, and return URLs.

    For each detected sound event, this endpoint:
      1. Slices the original audio at each detection segment's timestamps
      2. Calibrates the slice to target_dbfs via calibrate_audio_file
      3. Optionally applies noise reduction
      4. Saves the processed slice to the caller's generated-sounds folder
      5. Returns a URL for each variant

    Request (multipart, at most AUDIO_UPLOAD_MAX_BYTES in all, cut off while it streams in):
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
    if _audio_service is None:
        raise HTTPException(status_code=503, detail="Audio service not initialized")

    os.makedirs(TEMP_UPLOADS_DIR, exist_ok=True)
    # SED segments are written into the caller's generated dir (not a
    # global pool) so they can never collide with or be served to another user.
    seg_out_dir = user_sounds_dir(space_id)
    os.makedirs(seg_out_dir, exist_ok=True)

    run_token = uuid.uuid4().hex[:8]
    source_path = None
    too_large = (f"The audio file is larger than {AUDIO_UPLOAD_MAX_BYTES // 1024**2} MB. "
                 "Use a shorter or compressed file.")
    try:
        async with capped_form(req, AUDIO_UPLOAD_MAX_BYTES, too_large) as form:
            file = form_file(form, "file")
            segments_json = form_value(form, "segments_json", str, None)
            if segments_json is None:
                raise HTTPException(status_code=422, detail="The request needs segments_json")
            apply_noise_reduction = form_value(form, "apply_noise_reduction", bool, False)
            target_dbfs = form_value(form, "target_dbfs", float, -18.0)
            try:
                segments_list = json.loads(segments_json)
            except json.JSONDecodeError:
                raise HTTPException(status_code=400, detail="Invalid segments_json")
            if not isinstance(segments_list, list) or not all(isinstance(s, dict) for s in segments_list):
                raise HTTPException(status_code=400, detail="Invalid segments_json")
            # Every segment is calibrated: one request may not ask for more than the interface ever sends
            if sum(len(s.get("detection_segments") or []) for s in segments_list) > SED_EXTRACT_SEGMENTS_MAX:
                raise HTTPException(status_code=400,
                                    detail=f"At most {SED_EXTRACT_SEGMENTS_MAX} segments can be extracted at once.")
            # Only the extension of the client's name: the name itself could lead out of the folder.
            source_path = os.path.join(
                TEMP_UPLOADS_DIR, f"sed_source_{run_token}{Path(file.filename or '').suffix}"
            )
            with open(source_path, "wb") as f_out:
                await run_in_threadpool(shutil.copyfileobj, file.file, f_out)

        # Read audio once for slicing: mono float in [-1, 1], formats libsndfile cannot decode (m4a/aac) through
        # ffmpeg, and 413 above the decode limits (utils/audio_guard.py)
        audio_np, sample_rate = await run_decode(space_id, read_mono, source_path)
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
                    await run_decode(space_id,
                        _audio_service.calibrate_audio_file,
                        input_path=temp_seg_path,
                        output_path=out_path,
                        target_dbfs=target_dbfs,
                        apply_denoising=apply_noise_reduction,
                    )
                    duration = float(end_sec - start_sec)
                    variants.append({
                        "url": f"{GENERATED_SOUND_URL_PREFIX}/{space_id}/{out_filename}",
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
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Extraction failed")
    finally:
        if source_path and os.path.exists(source_path):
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

    candidates = [Path(GENERATED_SOUNDS_PARENT) / space_id / filename]
    if project_id:
        candidates.append(project_dir(space_id, project_id) / PROJECT_AUDIO_SUBDIR / filename)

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
