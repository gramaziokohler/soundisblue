"""
Sound generation endpoints.

POST /api/generate-sounds
  Validates input, builds a flat clip plan, enqueues a "sound" job on the
  Redis job store (services/job_store.py), returns {job_id, position, total}
  immediately. Poll/cancel via GET/POST /api/jobs/{job_id}(/cancel) — see
  routers/jobs.py. Generation itself runs in a resident GPU worker process
  (workers/gpu_runner.py), not a per-request subprocess.

  A free account generates sounds only within a scene generation (``scenario_id``): each sound is built from the
  allowed fields only (``_free_config``: prompt, level, duration, copies, position; the model's own settings take
  their defaults), cut to the free limits; the default model; the clips counted per generation
  (services/generation_credits.py), the job in the free queue, behind every members' job.

  Everyone: the clip plans hold hard limits on steps, guidance, duration and Stable Audio 3's padding
  (SOUND_*_MIN/MAX), and refuse a number that is not finite, with 400. Their multipliers are checked for every sound
  before anything is built (``_check_multipliers``): copies (whole, 1 to SOUND_SEED_COPIES_MAX), the clips of the
  request (SOUND_CLIPS_PER_REQUEST_MAX) and the texts each clip repeats (SOUND_TEXT_MAX_CHARS). The plan itself is
  built in a thread.

  A sound's level is dB(A) at 1 m (``level_dba``); the legacy ``dbfs`` (= level_dba - SPL_AT_0_DBFS) is still read
  when it is given, and each clip echoes both (``level_dba``, ``volume_dbfs``).

POST /api/sounds/level-profiles
  The level profile of sound files of the caller's space (services/level_profile_service.py), measured on the decode
  pool.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
import tempfile
import traceback
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from starlette.datastructures import UploadFile as FormFile

from routers.model_deps import SpaceId, capped_form, form_file, form_value, number_or_400
from services.api_errors import ApiError
from services.audio_decode import run_decode
from services.audio_service import AudioService
from services.generation_credits import GenerationCredits
from services.level_profile_service import LevelProfileService
from services.job_store import job_store, GpuQueueFullError
from services.media_quota import media_quota
from services.plan_service import Account, account_of
from services.paths import user_sounds_dir
from utils.audio_processing import compute_noise_trim_region_from_file
from utils.request_numbers import BadNumber, clamped, finite, within
from utils.safe_path import file_in
from models.schemas import (
    SoundGenerationRequest,
    DeleteGeneratedSoundsRequest,
    JobEnqueueResponse,
    LevelProfilesRequest,
    LevelProfilesResponse,
)
from config.constants import (
    API_ERROR_MEMBERS_ONLY,
    AUDIO_UPLOAD_MAX_BYTES,
    DBFS_MAX,
    DBFS_MIN,
    FREE_CLIP_MAX_DURATION_S,
    FREE_PROMPT_MAX_CHARS,
    FREE_SEED_COPIES_MAX,
    GENERATION_COUNTER_CLIPS,
    INTERVAL_MAX,
    LEVEL_DBA_MAX,
    LEVEL_DBA_MIN,
    NOISE_REDUCTION_STRENGTH_MAX,
    NOISE_REDUCTION_STRENGTH_MIN,
    REGENERATION_TOKEN_MAX_CHARS,
    SOUND_CLIP_MAX_DURATION_S,
    SOUND_CLIP_MIN_DURATION_S,
    SOUND_CLIPS_PER_REQUEST_MAX,
    SOUND_SEED_COPIES_MAX,
    SOUND_TEXT_MAX_CHARS,
    SOUND_DURATION_PADDING_MAX_S,
    SOUND_GUIDANCE_MAX,
    SOUND_GUIDANCE_MIN,
    SOUND_STEPS_MAX,
    SOUND_STEPS_MIN,
    SPL_AT_0_DBFS,
    USAGE_CLIPS,
    GENERATED_SOUND_URL_PREFIX,
    DEFAULT_DBFS,
    DENOISING_REDUCTION_STRENGTH,
    DEFAULT_AUDIO_MODEL,
    DEFAULT_DURATION_SECONDS,
    DEFAULT_GUIDANCE_SCALE,
    DEFAULT_DIFFUSION_STEPS,
    DEFAULT_SEED_COPIES,
    DEFAULT_INTERVAL_BETWEEN_SOUNDS,
    FILENAME_MAX_LENGTH,
    PARAM_HASH_LENGTH,
    WINDOWS_ILLEGAL_FILENAME_CHARS,
    JOB_TYPE_SOUND,
    JOB_TYPE_SA3,
    AUDIO_MODEL_SA3,
    AUDIO_MODEL_TANGOFLUX,
    STABLE_AUDIO_DEFAULT_STEPS,
    STABLE_AUDIO_DEFAULT_GUIDANCE,
    STABLE_AUDIO_DEFAULT_DURATION_PADDING_S,
    STABLE_AUDIO_DEFAULT_SAMPLER,
    STABLE_AUDIO_MODE_TEXT,
)

router = APIRouter()

# Injected by main.py
audio_service = None
_credits: GenerationCredits | None = None
_level_profiles: LevelProfileService | None = None


def init_sounds_router(service: AudioService, credits: GenerationCredits, level_profiles: LevelProfileService):
    global audio_service, _credits, _level_profiles
    audio_service = service
    _credits = credits
    _level_profiles = level_profiles


def _free_config(cfg: dict) -> dict:
    """A free account's sound, built from the fields the interface sends that the clip plans read, and nothing else:
    the model's own settings (steps, guidance, sampler, padding) take their defaults. Texts are cut, numbers must be
    finite (BadNumber) and are cut to the free limits; a duration below the plan's minimum is refused there."""
    free: dict = {}
    for key in ("prompt", "negative_prompt", "display_name"):
        if isinstance(cfg.get(key), str):
            free[key] = cfg[key][:FREE_PROMPT_MAX_CHARS]
    for key in ("duration_seconds", "duration"):
        if cfg.get(key) is not None:
            free[key] = min(finite(cfg[key], key), FREE_CLIP_MAX_DURATION_S)
    if cfg.get("seed_copies") is not None:
        free["seed_copies"] = int(clamped(cfg["seed_copies"], 1, FREE_SEED_COPIES_MAX, "seed_copies"))
    if cfg.get("dbfs") is not None:
        free["dbfs"] = clamped(cfg["dbfs"], DBFS_MIN, DBFS_MAX, "dbfs")
    if cfg.get("level_dba") is not None:
        free["level_dba"] = clamped(cfg["level_dba"], LEVEL_DBA_MIN, LEVEL_DBA_MAX, "level_dba")
    if cfg.get("interval_seconds") is not None:
        free["interval_seconds"] = clamped(cfg["interval_seconds"], 0, INTERVAL_MAX, "interval_seconds")
    if cfg.get("one_shot"):
        free["one_shot"] = True
    if cfg.get("_regeneration_ts") is not None:
        free["_regeneration_ts"] = str(cfg["_regeneration_ts"])[:REGENERATION_TOKEN_MAX_CHARS]
    entity = cfg.get("entity")
    position = entity.get("position") if isinstance(entity, dict) else None
    if isinstance(position, list) and len(position) == 3:
        free["entity"] = {"position": [finite(v, "position") for v in position]}
        if isinstance(entity.get("index"), int) and not isinstance(entity.get("index"), bool):
            free["entity"]["index"] = entity["index"]
    return free


def _limited(cfg: dict, key: str, default, low: float, high: float):
    """``cfg[key]`` (``default`` when absent), within the hard limits [low, high] (BadNumber outside)."""
    value = cfg.get(key)
    if value is None:
        return default
    within(value, low, high, key)
    return value


def _copies(cfg: dict) -> int:
    """``seed_copies``: a whole number from 1 to SOUND_SEED_COPIES_MAX (BadNumber else)."""
    value = cfg.get("seed_copies", DEFAULT_SEED_COPIES)
    number = within(value, 1, SOUND_SEED_COPIES_MAX, "seed_copies")
    if number != int(number):
        raise BadNumber("seed_copies must be a whole number")
    return int(number)


def _check_multipliers(sound_configs: list[dict]) -> None:
    """Before a plan is built: every sound's copies and texts, and the clips of the whole request (BadNumber)."""
    clips = 0
    for cfg in sound_configs:
        for key in ("prompt", "negative_prompt", "display_name"):
            text = cfg.get(key)
            if text is not None and (not isinstance(text, str) or len(text) > SOUND_TEXT_MAX_CHARS):
                raise BadNumber(f"{key} must be a text of at most {SOUND_TEXT_MAX_CHARS} characters")
        clips += _copies(cfg)
    if clips > SOUND_CLIPS_PER_REQUEST_MAX:
        raise BadNumber(f"A request may generate at most {SOUND_CLIPS_PER_REQUEST_MAX} clips")


def _clip_duration(cfg: dict):
    duration = cfg.get("duration_seconds") or cfg.get("duration", DEFAULT_DURATION_SECONDS)
    within(duration, SOUND_CLIP_MIN_DURATION_S, SOUND_CLIP_MAX_DURATION_S, "duration")
    return duration


def _level(cfg: dict, calibration_dbfs: float) -> tuple[float, float]:
    """(dB(A) at 1 m, legacy dBFS) of a sound: ``dbfs`` when given (a client that sends only it, or both), else
    ``level_dba`` - SPL_AT_0_DBFS, else the calibration level; the dB(A) is ``level_dba`` when given, else the
    dBFS + SPL_AT_0_DBFS. BadNumber when either is not finite."""
    level_dba = finite(cfg["level_dba"], "level_dba") if cfg.get("level_dba") is not None else None
    if cfg.get("dbfs") is not None:
        dbfs = finite(cfg["dbfs"], "dbfs")
    else:
        dbfs = level_dba - SPL_AT_0_DBFS if level_dba is not None else calibration_dbfs
    return (level_dba if level_dba is not None else dbfs + SPL_AT_0_DBFS), dbfs


def _interval(cfg: dict):
    interval = cfg.get("interval_seconds", DEFAULT_INTERVAL_BETWEEN_SOUNDS)
    if interval is not None:
        finite(interval, "interval_seconds")
    return interval


async def _give_back_clips(generation_id: str | None, n: int) -> None:
    if generation_id is not None and n:
        await asyncio.to_thread(_credits.give_back, generation_id, GENERATION_COUNTER_CLIPS, n)


async def _free_generation(account: Account, scenario_id: str | None) -> str | None:
    """The generation a free account's sounds belong to (403 without one, 404 when it is not theirs); None for a
    member."""
    if not account.free:
        return None
    if not scenario_id:
        raise ApiError(403, "Sounds outside a generated scene are part of full accounts.", API_ERROR_MEMBERS_ONLY)
    return await asyncio.to_thread(_credits.generation_of, account, scenario_id)


def _calibration_dbfs(base_dbfs: float | None) -> float:
    """Level every generated file is calibrated to: the global base anchor.

    A clip's own `dbfs` (card level / orchestrator SPL) is NOT baked into the
    file — it is returned as `volume_dbfs` and applied at playback as
    (volume_dbfs - base). Baking it in too applied that offset twice, unlike
    uploaded / library / catalog files, which are calibrated to the anchor.
    """
    return base_dbfs if base_dbfs is not None else DEFAULT_DBFS


def _build_clip_plan(sound_configs: list[dict], apply_denoising: bool, audio_model: str, base_dbfs: float | None) -> list[dict]:
    """Flatten sound_configs (one entry per prompt, seed_copies>=1) into one
    descriptor per individual audio file ("clip") to generate.

    Filenames embed a per-request unique token, so a new generation NEVER
    reuses a previous request's artifact — even for an identical prompt. This
    is what makes "send to sounds / regenerate" produce genuinely fresh audio
    instead of silently returning the old file (the deterministic hash alone
    caused cross-run and cross-model reuse).
    """
    clips: list[dict] = []
    # One token per plan → unique filenames for every clip in this request.
    run_token = uuid.uuid4().hex[:8]
    calibration_dbfs = _calibration_dbfs(base_dbfs)
    for idx, cfg in enumerate(sound_configs):
        prompt = cfg.get("prompt", "")
        if not prompt:
            continue
        duration = _clip_duration(cfg)
        guidance_scale = _limited(cfg, "guidance_scale", DEFAULT_GUIDANCE_SCALE, SOUND_GUIDANCE_MIN, SOUND_GUIDANCE_MAX)
        seed_copies = _copies(cfg)
        steps = _limited(cfg, "steps", DEFAULT_DIFFUSION_STEPS, SOUND_STEPS_MIN, SOUND_STEPS_MAX)
        level_dba, dbfs = _level(cfg, calibration_dbfs)
        interval_seconds = _interval(cfg)
        negative_prompt = cfg.get("negative_prompt", "")
        display_name = cfg.get("display_name") or prompt

        short_prompt = prompt[:FILENAME_MAX_LENGTH]
        for char in WINDOWS_ILLEGAL_FILENAME_CHARS:
            short_prompt = short_prompt.replace(char, "_")
        short_prompt = short_prompt.replace(" ", "_")

        param_string = f"{prompt}_{duration}_{guidance_scale}_{steps}_{apply_denoising}_{audio_model}"
        regeneration_ts = cfg.get("_regeneration_ts", "")
        if regeneration_ts:
            param_string += f"_{regeneration_ts}"
        param_hash = hashlib.md5(param_string.encode()).hexdigest()[:PARAM_HASH_LENGTH]

        entity = cfg.get("entity")
        if entity and entity.get("position"):
            position = entity["position"]
            entity_index = entity.get("index")
        else:
            position = [0, 0, 0]
            entity_index = None

        for copy_idx in range(seed_copies):
            clips.append({
                "id": f"generated_{idx}_{copy_idx}",
                "prompt": prompt,
                "prompt_index": idx,
                "display_name": display_name,
                "duration": duration,
                "guidance_scale": guidance_scale,
                "steps": steps,
                "dbfs": dbfs,
                "level_dba": level_dba,
                "calibration_dbfs": calibration_dbfs,
                "copy_index": copy_idx,
                "total_copies": seed_copies,
                "position": position,
                "entity_index": entity_index,
                "interval_seconds": interval_seconds,
                # LLM-labelled one-shot (impact, knock): trim the silence around it.
                "trim_silence": bool(cfg.get("one_shot")),
                "negative_prompt": negative_prompt,
                "filename": f"{short_prompt}_{param_hash}_{run_token}_copy{copy_idx}.wav",
            })
    return clips


def _build_sa3_clip_plan(sound_configs: list[dict], base_dbfs: float | None) -> list[dict]:
    """Stable Audio 3 text-to-audio clip plan.

    Mirrors `_build_clip_plan` but emits SA3-specific fields (cfg_scale,
    sampler_type, duration_padding_sec) and starts from a unique run token so a
    new request never reuses a previous artifact.
    """
    clips: list[dict] = []
    run_token = uuid.uuid4().hex[:8]
    calibration_dbfs = _calibration_dbfs(base_dbfs)
    for idx, cfg in enumerate(sound_configs):
        prompt = cfg.get("prompt", "")
        if not prompt:
            continue
        duration = _clip_duration(cfg)
        # Stable Audio 3 uses the app-wide diffusion steps (advanced settings) and
        # its own guidance (= CFG scale, 0-1). Falls back to the model defaults at
        # 25 steps / 0.9 guidance.
        cfg_scale = _limited(cfg, "guidance_scale", STABLE_AUDIO_DEFAULT_GUIDANCE, SOUND_GUIDANCE_MIN,
                             SOUND_GUIDANCE_MAX)
        seed_copies = _copies(cfg)
        steps = _limited(cfg, "steps", STABLE_AUDIO_DEFAULT_STEPS, SOUND_STEPS_MIN, SOUND_STEPS_MAX)
        level_dba, dbfs = _level(cfg, calibration_dbfs)
        interval_seconds = _interval(cfg)
        negative_prompt = cfg.get("negative_prompt", "")
        display_name = cfg.get("display_name") or prompt
        sampler_type = cfg.get("sampler_type", STABLE_AUDIO_DEFAULT_SAMPLER)
        duration_padding_sec = _limited(cfg, "duration_padding_sec", STABLE_AUDIO_DEFAULT_DURATION_PADDING_S, 0,
                                        SOUND_DURATION_PADDING_MAX_S)

        short_prompt = prompt[:FILENAME_MAX_LENGTH]
        for char in WINDOWS_ILLEGAL_FILENAME_CHARS:
            short_prompt = short_prompt.replace(char, "_")
        short_prompt = short_prompt.replace(" ", "_")

        param_string = f"{prompt}_{duration}_{cfg_scale}_{steps}_{AUDIO_MODEL_SA3}"
        regeneration_ts = cfg.get("_regeneration_ts", "")
        if regeneration_ts:
            param_string += f"_{regeneration_ts}"
        param_hash = hashlib.md5(param_string.encode()).hexdigest()[:PARAM_HASH_LENGTH]

        entity = cfg.get("entity")
        if entity and entity.get("position"):
            position = entity["position"]
            entity_index = entity.get("index")
        else:
            position = [0, 0, 0]
            entity_index = None

        for copy_idx in range(seed_copies):
            clips.append({
                "id": f"generated_{idx}_{copy_idx}",
                "prompt": prompt,
                "prompt_index": idx,
                "display_name": display_name,
                "duration": duration,
                "steps": steps,
                "cfg_scale": cfg_scale,
                "dbfs": dbfs,
                "level_dba": level_dba,
                "calibration_dbfs": calibration_dbfs,
                "copy_index": copy_idx,
                "total_copies": seed_copies,
                "position": position,
                "entity_index": entity_index,
                "interval_seconds": interval_seconds,
                "negative_prompt": negative_prompt,
                # LLM-labelled one-shot (impact, knock): trim the silence around it.
                "trim_silence": bool(cfg.get("one_shot")),
                "generation_mode": STABLE_AUDIO_MODE_TEXT,
                "sampler_type": sampler_type,
                "duration_padding_sec": duration_padding_sec,
                "filename": f"{short_prompt}_{param_hash}_{run_token}_copy{copy_idx}.wav",
            })
    return clips


# ─── Generate sounds (async) ──────────────────────────────────────────────────

@router.post("/api/generate-sounds", response_model=JobEnqueueResponse)
async def generate_sounds(request: SoundGenerationRequest, space_id: SpaceId, http_request: Request):
    """
    Enqueue ML sound generation on the GPU job queue. Returns {job_id, position,
    total} immediately. Poll GET /api/jobs/{job_id} for progress/partials/result.

    A free account: 403 "members_only" without ``scenario_id``, 403 "generation_limit" past the clips of one
    generation. Everyone: 400 for a number outside the hard limits or not finite.
    """
    account = account_of(http_request)
    try:
        ml_configs = [s for s in request.sounds if isinstance(s.get("prompt"), str) and s["prompt"].strip()]
        if not ml_configs:
            raise HTTPException(status_code=400, detail="No valid sound prompts provided")
        generation_id = await _free_generation(account, request.scenario_id)
        audio_model = request.audio_model or DEFAULT_AUDIO_MODEL
        base_dbfs = finite(request.base_dbfs, "base_dbfs")
        if account.free:
            ml_configs = [_free_config(cfg) for cfg in ml_configs]
            audio_model = DEFAULT_AUDIO_MODEL
            base_dbfs = clamped(base_dbfs, DBFS_MIN, DBFS_MAX, "base_dbfs")

        # The caller's own output folder
        sounds_out = user_sounds_dir(space_id)
        sounds_out.mkdir(parents=True, exist_ok=True)
        url_prefix = f"{GENERATED_SOUND_URL_PREFIX}/{space_id}"

        _check_multipliers(ml_configs)
        if audio_model == AUDIO_MODEL_SA3:
            clips = await asyncio.to_thread(_build_sa3_clip_plan, ml_configs, base_dbfs)
            job_type = JOB_TYPE_SA3
        else:
            if audio_model != AUDIO_MODEL_TANGOFLUX:
                # Removed or unknown models (e.g. a stale client sending "audioldm2") run as TangoFlux:
                # normalise the name so the cache key and the job payload say what was generated.
                print(f"Unknown audio model {audio_model!r}: generating with {AUDIO_MODEL_TANGOFLUX}")
                audio_model = AUDIO_MODEL_TANGOFLUX
            clips = await asyncio.to_thread(_build_clip_plan, ml_configs, request.apply_denoising, audio_model,
                                            base_dbfs)
            job_type = JOB_TYPE_SOUND
        if not clips:
            raise HTTPException(status_code=400, detail="No valid sound prompts provided")
        await asyncio.to_thread(media_quota.check_room, space_id, account.plan)  # 403 "storage_limit"
        if generation_id is not None:
            await asyncio.to_thread(_credits.charge, generation_id, GENERATION_COUNTER_CLIPS, len(clips))

        payload = {
            "clips": clips,
            "total_clips": len(clips),
            "completed_sounds": [],
            "apply_denoising": request.apply_denoising,
            "trim_silence": request.trim_silence,
            "audio_model": audio_model,
            "output_dir": str(sounds_out),
            "url_prefix": url_prefix,
        }

        try:
            job_id = await job_store.enqueue(job_type, space_id, payload, free=account.free)
        except GpuQueueFullError as exc:
            await _give_back_clips(generation_id, len(clips))
            raise HTTPException(status_code=429, detail=str(exc))
        except BaseException:
            await _give_back_clips(generation_id, len(clips))
            raise
        await asyncio.to_thread(_credits.record, account, USAGE_CLIPS, len(clips))

        view = await job_store.get(job_id)
        print(f"Sound generation {job_id} queued at position {view.position} of {view.total}")
        return JobEnqueueResponse(job_id=job_id, position=view.position or 1, total=view.total or 1)

    except HTTPException:
        raise
    except BadNumber as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except Exception:
        print(f"Sound generation setup error: {traceback.format_exc()}")
        raise HTTPException(status_code=500, detail="Sound generation setup failed")


# ─── Other sound endpoints ─────────────────────────────────────────────────────

def _too_large() -> str:
    return (f"The audio file is larger than {AUDIO_UPLOAD_MAX_BYTES // 1024**2} MB. "
            "Use a shorter or compressed file.")


def _spool(upload: FormFile) -> str:
    """Copy an uploaded file to a temporary file of its own (the caller deletes it); returns its path."""
    ext = os.path.splitext(upload.filename or "audio.wav")[1] or ".wav"
    with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
        shutil.copyfileobj(upload.file, tmp)
    return tmp.name


@router.post("/api/cleanup-generated-sounds")
async def cleanup_generated_sounds(space_id: SpaceId):
    try:
        audio_service.cleanup_generated_sounds(output_dir=str(user_sounds_dir(space_id)))
        media_quota.forget(space_id)
        return {"message": "Cleanup successful"}
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Cleanup failed")


@router.post("/api/delete-generated-sounds")
async def delete_generated_sounds(request: DeleteGeneratedSoundsRequest, space_id: SpaceId):
    """
    Delete specific generated sound files by their static URLs (session-scoped).

    Called when a scenario's child sound scene is replaced — without removing the
    old files, regenerating the same foley/speech prompts would dedup to the
    existing files (deterministic filename hash) and return the old audio.
    Only files inside the caller's own folder are touched.
    """
    session_dir = user_sounds_dir(space_id)
    deleted = 0
    for url in request.urls:
        target = file_in(session_dir, os.path.basename(url.split("?", 1)[0]))
        try:
            if target is not None and target.is_file():
                target.unlink()
                deleted += 1
        except OSError:
            continue
    media_quota.forget(space_id)
    return {"deleted": deleted}


@router.post("/api/sounds/level-profiles", response_model=LevelProfilesResponse)
async def level_profiles(request: LevelProfilesRequest, space_id: SpaceId):
    """Level profile of each sound file of the caller's space, by the URL or file name the client plays it from;
    null for a file that is not the caller's, is missing, silent or not audio. Measured on the decode pool (429 when
    the caller has too many decodes waiting)."""
    profiles = await run_decode(space_id, _level_profiles.profiles, space_id, request.files)
    return LevelProfilesResponse(profiles=profiles)


@router.post("/api/calibrate-audio")
async def calibrate_audio(req: Request, space_id: SpaceId):
    """
    Loudness-calibrate any uploaded audio file (gated LUFS + true-peak limiter).
    Returns a static URL to the calibrated WAV file.

    Multipart: the file ``audio`` and ``dbfs``, ``apply_denoising``, ``trim_silence``; at most
    AUDIO_UPLOAD_MAX_BYTES in all (cut off while it streams in).
    """
    tmp_input = None
    plan = account_of(req).plan
    try:
        await asyncio.to_thread(media_quota.check_room, space_id, plan)  # 403 "storage_limit"
        async with capped_form(req, AUDIO_UPLOAD_MAX_BYTES, _too_large()) as form:
            audio = form_file(form, "audio")
            dbfs = number_or_400(finite, form_value(form, "dbfs", float, DEFAULT_DBFS), "dbfs")
            if account_of(req).free:
                dbfs = clamped(dbfs, DBFS_MIN, DBFS_MAX, "dbfs")
            apply_denoising = form_value(form, "apply_denoising", bool, False)
            trim_silence = form_value(form, "trim_silence", bool, False)
            tmp_input = await run_in_threadpool(_spool, audio)

        out_dir = user_sounds_dir(space_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        filename = f"calibrated_{uuid.uuid4().hex}_{int(dbfs)}dBFS.wav"
        output_path = str(out_dir / filename)

        await run_decode(space_id,  # 413 "too_large" above the decode limits (utils/audio_guard.py)
            audio_service.calibrate_audio_file,
            tmp_input,
            output_path,
            target_dbfs=dbfs,
            apply_denoising=apply_denoising,
        )
        media_quota.added(space_id, os.path.getsize(output_path))

        response: dict = {"url": f"{GENERATED_SOUND_URL_PREFIX}/{space_id}/{filename}"}
        if trim_silence:
            response["noise_trim"] = await run_decode(space_id, compute_noise_trim_region_from_file, output_path)
        return response

    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Calibration failed")

    finally:
        if tmp_input and os.path.exists(tmp_input):
            os.unlink(tmp_input)


@router.post("/api/audio/post-process")
async def post_process_audio(req: Request, space_id: SpaceId):
    """
    Apply FX-panel post-effects (noise reduction and/or trim silence) to an
    uploaded audio file, returning a static URL to the processed WAV.

    Deliberately does NOT calibrate loudness — the FX editor's Save
    path calibrates the final bounced result, so a post-effect placed mid-chain
    must not alter the level. Reuses the same DSP as generation-time denoising
    and trim-silence detection.

    Multipart: the file ``audio`` and ``apply_noise_reduction``, ``noise_reduction_strength``, ``trim_silence``; at
    most AUDIO_UPLOAD_MAX_BYTES in all (cut off while it streams in).
    """
    tmp_input = None
    plan = account_of(req).plan
    try:
        await asyncio.to_thread(media_quota.check_room, space_id, plan)  # 403 "storage_limit"
        async with capped_form(req, AUDIO_UPLOAD_MAX_BYTES, _too_large()) as form:
            audio = form_file(form, "audio")
            apply_noise_reduction = form_value(form, "apply_noise_reduction", bool, False)
            noise_reduction_strength = number_or_400(finite, form_value(
                form, "noise_reduction_strength", float, DENOISING_REDUCTION_STRENGTH
            ), "noise_reduction_strength")
            if account_of(req).free:
                noise_reduction_strength = clamped(noise_reduction_strength, NOISE_REDUCTION_STRENGTH_MIN,
                                                   NOISE_REDUCTION_STRENGTH_MAX, "noise_reduction_strength")
            trim_silence = form_value(form, "trim_silence", bool, False)
            tmp_input = await run_in_threadpool(_spool, audio)

        out_dir = user_sounds_dir(space_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        filename = f"fx_process_{uuid.uuid4().hex}.wav"

        await run_decode(space_id,  # 413 "too_large" above the decode limits (utils/audio_guard.py)
            audio_service.apply_post_effects_file,
            tmp_input,
            str(out_dir / filename),
            apply_noise_reduction=apply_noise_reduction,
            noise_reduction_strength=noise_reduction_strength,
            trim_silence=trim_silence,
        )
        media_quota.added(space_id, os.path.getsize(out_dir / filename))

        return {"url": f"{GENERATED_SOUND_URL_PREFIX}/{space_id}/{filename}"}

    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Post-processing failed")

    finally:
        if tmp_input and os.path.exists(tmp_input):
            os.unlink(tmp_input)


@router.get("/api/sample-audio")
async def get_sample_audio():
    sample_audio_path = os.path.join("data", "Le Corbeau et le Renard (french).wav")
    if not os.path.exists(sample_audio_path):
        raise HTTPException(status_code=404, detail="Sample audio file not found")
    return FileResponse(
        path=sample_audio_path,
        media_type="audio/wav",
        filename="Le Corbeau et le Renard (french).wav",
    )
