"""
Text / LLM generation endpoints.

Prompt streaming (generate-prompts-stream) still uses SSE.
Agent jobs (analyze-3dmodel, scenarist, foley, speech, orchestrate) enqueue
as IO jobs -- poll GET /api/jobs/{id} for thought-summary progress.

A free account generates scenes on credits (services/generation_credits.py): the scenarist reserves one and spends
it once its scenario exists; foley, speech and orchestrate need a scenario of the caller's own spent generation and
are counted per generation. A credit or count is given back only when the server failed (an error event, an
exception, no result, FREE_AGENT_JOB_TIMEOUT_S, a restart) or when the job was cancelled before its model call
started; a step cancelled later keeps its count, and a scene cancelled later without a scenario gets its credit back
but its partial text is cleared. Free jobs run in the free pool of services/io_jobs.py. Free requests run the default
models, with the prompt, the numbers and the reference images cut to the free limits. Members are not counted.
"""
from __future__ import annotations

import asyncio
import functools
import json
import re as _re
import traceback
import uuid
from pathlib import Path
from typing import Awaitable, Callable, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from routers.model_deps import SpaceId
from services.generation_credits import GenerationCredits
from services.llm_service import LLMService, LLMCancelled
from services.paths import analysis_dir
from services.io_jobs import start_io_job
from services.job_store import job_store
from services.plan_service import Account, account_of
from models.schemas import (
    UnifiedPromptGenerationRequest,
    ScenaristStreamRequest,
    FoleyArtistRequest,
    SharedBedsRequest,
    SpeechAgentRequest,
    JobEnqueueResponse,
    ScenarioDuplicateResponse,
)
from config.constants import (
    DEFAULT_AUDIO_MODEL,
    DEFAULT_LLM_MODEL,
    FREE_AGENT_INPUT_MAX_CHARS,
    FREE_AGENT_JOB_TIMEOUT_S,
    FREE_PROMPT_MAX_CHARS,
    FREE_REFERENCE_IMAGE_MAX_BYTES,
    FREE_REFERENCE_IMAGES_MAX,
    FREE_SCENARIO_DURATION_MAX_S,
    FREE_SCENARIO_PEOPLE_MAX,
    SCENARIO_DURATION_MIN_S,
    SCENARIO_LIKELINESS_MAX,
    SCENARIO_LIKELINESS_MIN,
    GENERATION_COUNTER_FOLEY,
    GENERATION_COUNTER_ORCHESTRATE,
    GENERATION_COUNTER_SPEECH,
    REFERENCE_IMAGE_MAX_BYTES,
    REFERENCE_IMAGES_USED,
    JOB_TYPE_LLM,
    LLM_PROGRESS_THINKING_MIN,
    LLM_PROGRESS_THINKING_MAX,
    LLM_PROGRESS_WRITING_MIN,
    LLM_PROGRESS_WRITING_MAX,
    VIRTUAL_ROOM_BOUNDS,
    ROOM_SOURCE_DEFAULT,
    ROOM_SOURCE_MODEL,
    ROOM_SOURCE_REQUEST,
    ROOM_SOURCE_SCENARIO,
)
from utils.client_address import client_ip
from utils.llm_errors import llm_error_message
from utils.request_numbers import clamped
from utils.safe_path import file_in
from utils.spatial import scenario_room_bounds

router = APIRouter()

# Injected by main.py
llm_service = None
_credits: Optional[GenerationCredits] = None


def init_generation_router(service: LLMService, credits: GenerationCredits):
    global llm_service, _credits
    llm_service = service
    _credits = credits


def _cut(text: str | None, max_chars: int) -> str | None:
    return text[:max_chars] if text else text


def _reference_images(images: list[str] | None, account: Account) -> list[str]:
    """The reference images the agents get: the first REFERENCE_IMAGES_USED (they read no more; fewer for a free
    account), each within the size limit (413). Sizes are those of the decoded data URI."""
    count = min(REFERENCE_IMAGES_USED, FREE_REFERENCE_IMAGES_MAX) if account.free else REFERENCE_IMAGES_USED
    max_bytes = FREE_REFERENCE_IMAGE_MAX_BYTES if account.free else REFERENCE_IMAGE_MAX_BYTES
    kept = list(images or [])[:count]
    for image in kept:
        if len(image.split(",", 1)[-1]) * 3 // 4 > max_bytes:
            raise HTTPException(status_code=413,
                                detail=f"A reference image is larger than {max_bytes / 1024**2:.0f} MB.")
    return kept


def _check_agent_input(data: dict | None, label: str, account: Account) -> None:
    """A free account's scene data sent to an agent stays within FREE_AGENT_INPUT_MAX_CHARS (413)."""
    if account.free and data is not None and len(json.dumps(data)) > FREE_AGENT_INPUT_MAX_CHARS:
        raise HTTPException(status_code=413, detail=f"The {label} is too large for a free account.")


def _step_give_back(generation_id: str | None, counter: str) -> Callable[[], object] | None:
    return functools.partial(_credits.give_back, generation_id, counter, 1) if generation_id else None


_TOO_LONG = "This step took too long and was stopped. Try again."


class _Run:
    """What an agent job tells ``_start_counted``: whether its model call started, and whether it completed."""

    def __init__(self) -> None:
        self.model_started = False
        self.completed = False


async def _model_may_start(job_id: str, run: _Run) -> bool:
    """Right before the model call: False (the job marked cancelled, nothing spent) when it was cancelled already."""
    if await job_store.is_cancel_requested(job_id):
        await job_store.mark_cancelled(job_id)
        return False
    run.model_started = True
    return True


async def _cancel_requested(job_id: str) -> bool:
    try:
        return await job_store.is_cancel_requested(job_id)
    except Exception:  # noqa: BLE001 - Redis unreachable: the server failed, the count goes back
        return False


async def _start_counted(
    space_id: str,
    run: Callable[[str, _Run], Awaitable[None]],
    give_back: Callable[[], object] | None,
    *,
    scene: bool = False,
) -> str:
    """Start an agent job (``give_back`` None: a member's, run as before). For a free account the job runs in the
    free pool, at most FREE_AGENT_JOB_TIMEOUT_S, and ``give_back`` (blocking) undoes its count once when it does not
    complete because the server failed (error, exception, no result, the timeout), when it was cancelled before its
    model call started, or when it never starts. A step cancelled later keeps its count. ``scene`` (the scenarist):
    a cancel after the model started gives the credit back too, and clears the job's partial text."""
    if give_back is None:
        return await start_io_job(JOB_TYPE_LLM, space_id, lambda job_id: run(job_id, _Run()))

    async def counted(job_id: str) -> None:
        state = _Run()
        try:
            async with asyncio.timeout(FREE_AGENT_JOB_TIMEOUT_S) as deadline:
                await run(job_id, state)
        except TimeoutError:
            if not deadline.expired():
                raise
            await job_store.fail(job_id, _TOO_LONG)
        finally:
            if not state.completed:
                cancelled = await _cancel_requested(job_id)
                if cancelled and scene:
                    await job_store.clear_partial(job_id)
                if not cancelled or not state.model_started or scene:
                    await asyncio.to_thread(give_back)

    async def not_run(_job_id: str) -> None:
        await asyncio.to_thread(give_back)

    try:
        return await start_io_job(JOB_TYPE_LLM, space_id, counted, free=True, not_run=not_run)
    except BaseException:
        await asyncio.to_thread(give_back)
        raise


_UUID_RE = _re.compile(r"^[0-9a-f-]+$")


def _analysis_file(space_id: str, prefix: str, file_id: str) -> Path | None:
    """``<prefix>_<file_id>.json`` in the caller's analysis folder, or None for an id that is not a uuid.

    Only the caller's folder is looked at: an id of another space is as unknown as an id that never existed.
    """
    if not _UUID_RE.match(file_id):
        return None
    return file_in(analysis_dir(space_id), f"{prefix}_{file_id}.json")


def _load_analysis_groups(space_id: str, analysis_id: str) -> tuple[list[dict], str]:
    """Load the full 3D model analysis JSON and project it into linkable groups.

    Returns (entities, space_description). Each group entity carries its whole
    group — name/description/material and ALL Speckle object ids + union bounds —
    so a generated sound can link to every object in the group.
    """
    analysis_file = _analysis_file(space_id, "analysis", analysis_id)
    if analysis_file is None or not analysis_file.exists():
        return [], ""

    try:
        with open(analysis_file, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as load_err:
        print(f"[generate-prompts] failed to load analysis {analysis_id}: {load_err}")
        return [], ""

    space_description = raw.get("space_description") or ""
    total_bounds = (raw.get("meta") or {}).get("total_bounds")

    entities: list[dict] = []
    for i, obj in enumerate(raw.get("objects", []) or []):
        object_ids = obj.get("object_ids")
        if isinstance(object_ids, dict):
            ids = [k for k in object_ids.keys()]
            per_obj_bounds = [v for v in object_ids.values() if isinstance(v, dict)]
        elif isinstance(object_ids, list):
            ids = [str(k) for k in object_ids]
            per_obj_bounds = []
        else:
            ids = []
            per_obj_bounds = []

        # Union the per-object bounds into a single group bounds (if available).
        mins = [b.get("min_bounds") for b in per_obj_bounds if b.get("min_bounds")]
        maxs = [b.get("max_bounds") for b in per_obj_bounds if b.get("max_bounds")]
        bounds = None
        if mins and maxs:
            mn = [min(v[i] for v in mins) for i in range(3)]
            mx = [max(v[i] for v in maxs) for i in range(3)]
            bounds = {"min": mn, "max": mx, "center": [(mn[i] + mx[i]) / 2 for i in range(3)]}

        entities.append({
            "index": i,
            "type": "architectural object",
            "speckle_type": "architectural object",
            "name": obj.get("name") or obj.get("description") or f"Object {i + 1}",
            "description": obj.get("description") or "",
            "material": obj.get("material") or "",
            "quantity": obj.get("quantity"),
            "layer": "",
            "object_ids": ids,
            "bounds": bounds,
            "total_bounds": total_bounds,
        })

    return entities, space_description


def _llm_progress_value(phase: str, thought: str) -> int:
    n = min(len(thought or ""), 800)
    frac = n / 800.0
    if phase == "thinking":
        lo, hi = LLM_PROGRESS_THINKING_MIN, LLM_PROGRESS_THINKING_MAX
    else:
        lo, hi = LLM_PROGRESS_WRITING_MIN, LLM_PROGRESS_WRITING_MAX
    return lo + int((hi - lo) * frac)


def _make_on_progress(job_id: str, partial: dict):
    async def on_progress(evt: dict) -> None:
        if await job_store.is_cancel_requested(job_id):
            raise LLMCancelled()
        partial["thinking"] = evt.get("thought") or ""
        partial["phase"] = evt.get("phase") or "thinking"
        text = evt.get("text") or "Thinking…"
        value = _llm_progress_value(str(partial["phase"]), str(partial["thinking"]))
        await job_store.set_progress(job_id, value, text, partial=partial)

    return on_progress


def _normalize_total_bounds(bounds: dict | None) -> dict | None:
    """Normalize a {min, max} bounds dict into the total_bounds shape used by
    the scenario agents (adds width/depth/height when missing).

    Returns None when the input does not carry a usable min/max pair.
    """
    if not isinstance(bounds, dict):
        return None
    mn = bounds.get("min") or bounds.get("min_bounds")
    mx = bounds.get("max") or bounds.get("max_bounds")
    if not (isinstance(mn, (list, tuple)) and isinstance(mx, (list, tuple))):
        return None
    if len(mn) < 3 or len(mx) < 3:
        return None
    try:
        mn = [float(mn[0]), float(mn[1]), float(mn[2])]
        mx = [float(mx[0]), float(mx[1]), float(mx[2])]
    except (TypeError, ValueError):
        return None
    return {
        "min": [round(v, 3) for v in mn],
        "max": [round(v, 3) for v in mx],
        "width": round(mx[0] - mn[0], 3),
        "depth": round(mx[1] - mn[1], 3),
        "height": round(mx[2] - mn[2], 3),
    }


def _load_furniture_list(
    space_id: str,
    analysis_id: str | None,
    bounding_box: dict | None = None,
    scenario_data: dict | None = None,
) -> dict:
    """Load the (optional) analysis result as a furniture list for the scenario
    agents.

    Always returns a dict whose ``meta.total_bounds`` is the room the agents
    place sounds in, by precedence: the analysis result's extents, the
    request ``bounding_box`` (live model / uploaded geometry), the room size
    the scenarist read from the prompt or image (``scenario_data``), and
    finally the virtual room. ``meta.room_source`` names the one used.
    """
    raw: dict | None = None
    analysis_file = _analysis_file(space_id, "analysis", analysis_id) if analysis_id else None
    if analysis_file is not None:
        if analysis_file.exists():
            try:
                with open(analysis_file, "r", encoding="utf-8") as f:
                    raw = json.load(f)
            except Exception as load_err:
                print(f"[generation] failed to load analysis {analysis_id}: {load_err}")

    total_bounds = (raw.get("meta") or {}).get("total_bounds") if raw else None
    room_source = ROOM_SOURCE_MODEL
    if not total_bounds:
        total_bounds, room_source = _normalize_total_bounds(bounding_box), ROOM_SOURCE_REQUEST
    if not total_bounds:
        total_bounds, room_source = scenario_room_bounds(scenario_data), ROOM_SOURCE_SCENARIO
    if not total_bounds:
        total_bounds, room_source = VIRTUAL_ROOM_BOUNDS, ROOM_SOURCE_DEFAULT

    furniture_list: dict = {"architecturalObjects": (raw or {}).get("objects", [])}
    furniture_list["meta"] = {"total_bounds": total_bounds, "room_source": room_source}
    return furniture_list


def _load_json_id_file(space_id: str, prefix: str, file_id: str, label: str) -> dict:
    """An agent result of the caller's space; 404 for an unknown id and for an id of another space alike."""
    if not _UUID_RE.match(file_id):
        raise HTTPException(status_code=400, detail=f"Invalid {label}")
    path = _analysis_file(space_id, prefix, file_id)
    if path is None or not path.exists():
        raise HTTPException(status_code=404, detail=f"{label} not found")
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Failed to load {label}")


@router.post("/api/scenarios/{scenario_id}/duplicate", response_model=ScenarioDuplicateResponse)
def duplicate_scenario(scenario_id: str, space_id: SpaceId, http_request: Request):
    """Clone a scenario file under a new id (a duplicated sound scene).

    The copy gets its own id so re-running foley / orchestration on one scene
    never groups with — or overwrites — the other scene's sounds. A free account's copy belongs to the same
    generation as the original (whose caps it shares).
    """
    scenario_data = _load_json_id_file(space_id, "scenarios", scenario_id, "scenario_id")
    generation_id = _credits.generation_of(account_of(http_request), scenario_id)
    new_id = str(uuid.uuid4())
    out_file = analysis_dir(space_id) / f"scenarios_{new_id}.json"
    try:
        with open(out_file, "w", encoding="utf-8") as f:
            json.dump({**scenario_data, "scenario_id": new_id}, f, indent=2)
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Failed to duplicate scenario")
    if generation_id is not None:
        _credits.link_scenario(generation_id, new_id)
    return ScenarioDuplicateResponse(scenario_id=new_id)


def _total_bounds_from_entities(entities: list[dict]) -> dict | None:
    try:
        xs_min, ys_min, zs_min = [], [], []
        xs_max, ys_max, zs_max = [], [], []
        for _e in entities:
            _b = _e.get("bounds")
            if not _b:
                continue
            _mn = _b.get("min") or []
            _mx = _b.get("max") or []
            if len(_mn) >= 3 and len(_mx) >= 3:
                xs_min.append(_mn[0]); ys_min.append(_mn[1]); zs_min.append(_mn[2])
                xs_max.append(_mx[0]); ys_max.append(_mx[1]); zs_max.append(_mx[2])
        if not xs_min:
            return None
        min_x, min_y, min_z = min(xs_min), min(ys_min), min(zs_min)
        max_x, max_y, max_z = max(xs_max), max(ys_max), max(zs_max)
        return {
            "min": [round(min_x, 3), round(min_y, 3), round(min_z, 3)],
            "max": [round(max_x, 3), round(max_y, 3), round(max_z, 3)],
            "width": round(max_x - min_x, 3),
            "depth": round(max_y - min_y, 3),
            "height": round(max_z - min_z, 3),
        }
    except Exception:
        return None


@router.post("/api/generate-prompts-stream")
async def generate_prompts_stream(request: UnifiedPromptGenerationRequest, space_id: SpaceId):
    """SSE endpoint: yields one sound object per event as the LLM generates them.

    Each event is `data: <JSON>\\n\\n` where JSON has a `type` field:
      - `{"type": "entities", "entities": [...]}` — the resolved entity list (entity path only)
      - `{"type": "sound", ...soundFields}` — a single sound dict
      - `{"type": "error", "message": "..."}` — a fatal error
      - `data: [DONE]` — stream complete
    """
    async def event_generator():
        try:
            context = request.context
            entities = request.entities

            # Analysis-driven path: project the full analysis result through the shared
            # `_create_base_sound_prompt` text strategy (whole-group ENTITY mapping).
            if request.analysis_id:
                groups, space_description = _load_analysis_groups(space_id, request.analysis_id)
                if groups:
                    yield f"data: {json.dumps({'type': 'entities', 'entities': groups})}\n\n"
                    async for sound in llm_service.stream_generate_analysis_prompts(
                        groups,
                        space_description,
                        request.context,
                        request.num_sounds,
                        llm_model=request.llm_model,
                    ):
                        sound["type"] = "sound"
                        yield f"data: {json.dumps(sound)}\n\n"
                    return

            if entities and len(entities) > 0:
                entities_to_use = entities
                if len(entities) > request.num_sounds * 1.5:
                    entities_to_use = await llm_service.select_diverse_entities(
                        entities, request.num_sounds, llm_model=request.llm_model
                    )
                yield f"data: {json.dumps({'type': 'entities', 'entities': entities_to_use})}\n\n"
                async for sound in llm_service.stream_generate_prompts_for_entities(
                    entities_to_use, request.num_sounds, context, llm_model=request.llm_model
                ):
                    # Resolve entity_indices → fully-hydrated entities list so the frontend
                    # doesn't need to re-resolve from an index cache.
                    entity_indices = sound.get("entity_indices", [])
                    sound["entities"] = [
                        entities_to_use[i]
                        for i in entity_indices
                        if 0 <= i < len(entities_to_use)
                    ]
                    sound["type"] = "sound"
                    yield f"data: {json.dumps(sound)}\n\n"

            elif context and context.strip():
                async for sound in llm_service.stream_generate_text_based_prompts(
                    context, request.num_sounds, llm_model=request.llm_model
                ):
                    sound["type"] = "sound"
                    yield f"data: {json.dumps(sound)}\n\n"

            else:
                yield f"data: {json.dumps({'type': 'error', 'message': 'Either context or entities must be provided'})}\n\n"

        except Exception as e:
            traceback.print_exc()
            yield f"data: {json.dumps({'type': 'error', 'message': llm_error_message(e)})}\n\n"

        finally:
            yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ─── 3D Model Analysis (pollable IO job) ───────────────────────────────────────


class AnalyzeModelRequest(BaseModel):
    entities: list[dict]
    screenshots: list[str] = []
    user_context: str = ""
    llm_model: str = DEFAULT_LLM_MODEL


@router.post("/api/analyze-3dmodel", response_model=JobEnqueueResponse)
async def analyze_3dmodel(request: AnalyzeModelRequest, space_id: SpaceId):
    """Enqueue 3D-model analysis. Poll GET /api/jobs/{job_id} for thought progress
    and incremental objects in ``partial.items``.
    """
    analysis_id = str(uuid.uuid4())
    entities = list(request.entities)
    screenshots = list(request.screenshots or [])
    user_context = request.user_context or ""
    llm_model = request.llm_model

    async def _run(job_id: str) -> None:
        objects: list[dict] = []
        zones: list[dict] = []
        space_title = ""
        space_description = ""
        partial: dict = {
            "kind": "analyze_3dmodel",
            "analysis_id": analysis_id,
            "thinking": "",
            "phase": "thinking",
            "items": objects,
            "space_title": "",
            "space_description": "",
        }
        await job_store.set_progress(job_id, 5, "Analyzing 3D model…", partial=partial)
        on_progress = _make_on_progress(job_id, partial)
        try:
            stream = llm_service.stream_analyze_3dmodel(
                entities,
                screenshots=screenshots or None,
                user_context=user_context or None,
                llm_model=llm_model,
                on_progress=on_progress,
            )
            async for event in stream:
                if await job_store.is_cancel_requested(job_id):
                    raise LLMCancelled()
                etype = event.get("type")
                if etype == "space_title":
                    space_title = event.get("text", "")
                    partial["space_title"] = space_title
                    await job_store.set_progress(
                        job_id, 40,
                        "Writing JSON…", partial=partial,
                    )
                elif etype == "space_description":
                    space_description = event.get("text", "")
                    partial["space_description"] = space_description
                    await job_store.set_progress(job_id, 45, "Writing JSON…", partial=partial)
                elif etype == "zones":  # 2+ functional areas, outlined in code (utils/scene_zones.py)
                    zones = list(event.get("zones") or [])
                else:
                    obj = {k: v for k, v in event.items() if k != "type"}
                    objects.append(obj)
                    await job_store.set_progress(
                        job_id,
                        min(40 + len(objects) * 3, 90),
                        f"Identified {len(objects)} object{'s' if len(objects) != 1 else ''}…",
                        partial=partial,
                    )
        except LLMCancelled:
            await job_store.mark_cancelled(job_id)
            return

        total_bounds = _total_bounds_from_entities(entities)
        payload: dict = {
            "kind": "analyze_3dmodel",
            "analysis_id": analysis_id,
            "objects": objects,
        }
        if space_title:
            payload["space_title"] = space_title
        if space_description:
            payload["space_description"] = space_description
        if zones:
            payload["zones"] = zones
        if total_bounds:
            payload["meta"] = {"total_bounds": total_bounds}
        try:
            folder = analysis_dir(space_id)
            folder.mkdir(parents=True, exist_ok=True)
            result_file = folder / f"analysis_{analysis_id}.json"
            tmp_file = result_file.with_suffix(".tmp")
            with open(tmp_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
            tmp_file.replace(result_file)
        except Exception as save_err:
            print(f"[analyze-3dmodel] Failed to save result: {save_err}")

        await job_store.complete(job_id, payload)

    job_id = await start_io_job(JOB_TYPE_LLM, space_id, _run)
    return JobEnqueueResponse(job_id=job_id, position=1, total=1)


class UpdateAnalysisObjectRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    material: str | None = None



@router.patch("/api/analyze-3dmodel-result/{analysis_id}/objects/{object_index}")
async def update_analysis_object(
    analysis_id: str,
    object_index: int,
    request: UpdateAnalysisObjectRequest,
    space_id: SpaceId,
):
    """Update a single object in an analysis result file of the caller's space."""
    if not _UUID_RE.match(analysis_id):
        raise HTTPException(status_code=400, detail="Invalid analysis_id")

    result_file = _analysis_file(space_id, "analysis", analysis_id)
    if result_file is None or not result_file.exists():
        raise HTTPException(status_code=404, detail="Analysis result not found")

    try:
        with open(result_file, "r", encoding="utf-8") as f:
            data = json.load(f)

        objects = data.get("objects", [])
        if object_index < 0 or object_index >= len(objects):
            raise HTTPException(status_code=404, detail="Object index out of range")

        obj = objects[object_index]
        if request.name is not None:
            obj["name"] = request.name
        if request.description is not None:
            obj["description"] = request.description
        if request.material is not None:
            obj["material"] = request.material

        tmp_file = result_file.with_suffix(".tmp")
        with open(tmp_file, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        tmp_file.replace(result_file)

        return obj

    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Failed to update object")


@router.post("/api/scenarist", response_model=JobEnqueueResponse)
async def scenarist(request: ScenaristStreamRequest, space_id: SpaceId, http_request: Request):
    """Enqueue scenarist agent. Poll GET /api/jobs/{job_id} for thought progress.

    A free account's scene reserves a generation (403 "no_credits", 409 "generation_running", 429 "daily_limit" or "network_limit"),
    spent when the scenario exists, before the job reports it; refunded when the job ends otherwise."""
    account = account_of(http_request)
    screenshots = _reference_images(request.screenshots, account)
    furniture_list = _load_furniture_list(space_id, request.analysis_id, request.bounding_box)
    user_context = request.user_context
    llm_model = request.llm_model
    if account.free:
        user_context = _cut(user_context, FREE_PROMPT_MAX_CHARS)
        llm_model = DEFAULT_LLM_MODEL
    duration = request.duration
    people_count = request.people_count
    likeliness = request.likeliness
    if account.free:  # integers (the schema): cut into the ranges the interface offers
        duration = int(clamped(duration, SCENARIO_DURATION_MIN_S, FREE_SCENARIO_DURATION_MAX_S, "duration"))
        if people_count is not None:
            people_count = int(clamped(people_count, 0, FREE_SCENARIO_PEOPLE_MAX, "people_count"))
        likeliness = int(clamped(likeliness, SCENARIO_LIKELINESS_MIN, SCENARIO_LIKELINESS_MAX, "likeliness"))
    liveliness = request.liveliness
    scope = request.scope.model_dump() if request.scope else None
    if scope and account.free:  # the photo viewpoint and zones are member features
        scope["viewpoint"] = None
        scope["zone"] = None
    generation_id = await asyncio.to_thread(_credits.reserve, account, client_ip(http_request))

    async def _run(job_id: str, run: _Run) -> None:
        partial: dict = {"kind": "scenarist", "thinking": "", "phase": "thinking", "items": []}
        await job_store.set_progress(job_id, 5, "Imagining usage scenarios…", partial=partial)
        on_progress = _make_on_progress(job_id, partial)
        done: dict | None = None
        if not await _model_may_start(job_id, run):
            return
        try:
            stream = llm_service.stream_scenarist_agent(
                space_id=space_id,
                user_context=user_context,
                llm_model=llm_model,
                furniture_list=furniture_list,
                duration=duration,
                people_count=people_count,
                likeliness=likeliness,
                liveliness=liveliness,
                screenshots=screenshots or None,
                on_progress=on_progress,
                scope=scope,
            )
            async for event in stream:
                etype = event.get("type")
                if etype == "done":  # the scenario is written: a cancel from now on comes too late
                    done = event
                    continue
                if await job_store.is_cancel_requested(job_id):
                    raise LLMCancelled()
                if etype == "error":
                    await job_store.fail(job_id, event.get("message") or "Scenarist failed")
                    return
                if etype in ("scenario", "event"):
                    partial.setdefault("items", []).append(event)
                    await job_store.set_progress(job_id, 90, "Writing JSON…", partial=partial)
        except LLMCancelled:
            if done is None:
                await job_store.mark_cancelled(job_id)
                return

        scenario_id = (done or {}).get("scenario_id")
        if not done or (generation_id is not None and not scenario_id):
            await job_store.fail(job_id, "Scenarist produced no result")
            return
        # The credit is spent before anyone can read the scenario. False: the reservation was settled meanwhile
        # (settle_stale_reservations), so the scenario is not handed out.
        if generation_id is not None and not await asyncio.to_thread(_credits.spend, generation_id, scenario_id):
            await job_store.mark_cancelled(job_id)
            return
        result = done.get("result") or {}
        payload = {
            "kind": "scenarist",
            "scenario_id": scenario_id,
            **result,
        }
        try:
            await job_store.complete(job_id, payload)
        except Exception:
            if generation_id is not None:  # spent, but nobody can receive the scenario: the credit goes back
                await asyncio.to_thread(_credits.unspend, generation_id, scenario_id)
            raise
        run.completed = True

    give_back = functools.partial(_credits.refund, generation_id) if generation_id else None
    job_id = await _start_counted(space_id, _run, give_back, scene=True)
    if generation_id is not None:
        await asyncio.to_thread(_credits.attach_job, generation_id, job_id)
    return JobEnqueueResponse(job_id=job_id, position=1, total=1)


@router.post("/api/foley-artist", response_model=JobEnqueueResponse)
async def foley_artist(request: FoleyArtistRequest, space_id: SpaceId, http_request: Request):
    """Enqueue foley artist. Poll GET /api/jobs/{job_id} for thought progress."""
    account = account_of(http_request)
    scenario_data = _load_json_id_file(space_id, "scenarios", request.scenario_id, "scenario_id")
    furniture_list = _load_furniture_list(space_id, request.analysis_id, request.bounding_box, scenario_data)
    sound_detail = request.sound_detail
    liveliness = request.liveliness
    llm_model = request.llm_model
    audio_model = request.audio_model
    if account.free:
        llm_model, audio_model = DEFAULT_LLM_MODEL, DEFAULT_AUDIO_MODEL
    generation_id = await asyncio.to_thread(
        _credits.start_step, account, request.scenario_id, GENERATION_COUNTER_FOLEY)

    async def _run(job_id: str, run: _Run) -> None:
        partial: dict = {"kind": "foley", "thinking": "", "phase": "thinking", "items": []}
        await job_store.set_progress(job_id, 5, "Crafting foley prompts…", partial=partial)
        on_progress = _make_on_progress(job_id, partial)
        done: dict | None = None
        if not await _model_may_start(job_id, run):
            return
        try:
            stream = llm_service.stream_foley_artist(
                space_id=space_id,
                scenarist_agent_result=scenario_data,
                furniture_list=furniture_list,
                sound_detail=sound_detail,
                liveliness=liveliness,
                audio_model=audio_model,
                llm_model=llm_model,
                on_progress=on_progress,
            )
            async for event in stream:
                if await job_store.is_cancel_requested(job_id):
                    raise LLMCancelled()
                etype = event.get("type")
                if etype == "error":
                    await job_store.fail(job_id, event.get("message") or "Foley artist failed")
                    return
                if etype == "done":
                    done = event
                    continue
                if etype == "sound":
                    partial.setdefault("items", []).append(event.get("sound"))
                    await job_store.set_progress(
                        job_id, 90,
                        f"Identified {len(partial['items'])} foley sound{'s' if len(partial['items']) != 1 else ''}…",
                        partial=partial,
                    )
        except LLMCancelled:
            await job_store.mark_cancelled(job_id)
            return

        if not done:
            await job_store.fail(job_id, "Foley artist produced no result")
            return
        sounds = (done.get("result") or {}).get("sounds") or partial.get("items") or []
        title = ((scenario_data.get("scenarios") or [{}])[0].get("title")) or "Scenario"
        payload = {
            "kind": "foley",
            "foley_id": done.get("foley_id"),
            "sounds": sounds,
            "scenarios": [{"scenario_title": title, "sound_events": sounds}],
            # Crowd voices choice (catalogue name or prompt); used by the frontend crowd bed.
            "crowd": (done.get("result") or {}).get("crowd"),
        }
        run.completed = await job_store.complete(job_id, payload)

    job_id = await _start_counted(space_id, _run, _step_give_back(generation_id, GENERATION_COUNTER_FOLEY))
    return JobEnqueueResponse(job_id=job_id, position=1, total=1)


@router.post("/api/shared-beds", response_model=JobEnqueueResponse)
async def shared_beds(request: SharedBedsRequest, space_id: SpaceId):
    """Enqueue the shared-beds agent: the global beds of a scene split into zones (its Shared group).
    Members only (config/access_policy.py). Poll GET /api/jobs/{job_id}; the result is a SharedBedsResult."""
    furniture_list = _load_furniture_list(space_id, request.analysis_id)

    async def _run(job_id: str) -> None:
        partial: dict = {"kind": "shared_beds", "thinking": "", "phase": "thinking"}
        await job_store.set_progress(job_id, 5, "Choosing the shared background…", partial=partial)
        try:
            result = await llm_service.async_shared_beds(
                user_context=request.user_context,
                space_typology=request.space_typology,
                liveliness=request.liveliness,
                people_count=request.people_count,
                furniture_list=furniture_list,
                llm_model=request.llm_model,
                on_progress=_make_on_progress(job_id, partial),
            )
        except LLMCancelled:
            await job_store.mark_cancelled(job_id)
            return
        await job_store.complete(job_id, {**result, "kind": "shared_beds"})

    job_id = await start_io_job(JOB_TYPE_LLM, space_id, _run)
    return JobEnqueueResponse(job_id=job_id, position=1, total=1)


@router.post("/api/speech-agent", response_model=JobEnqueueResponse)
async def speech_agent(request: SpeechAgentRequest, space_id: SpaceId, http_request: Request):
    """Enqueue speech agent. Poll GET /api/jobs/{job_id} for thought progress."""
    account = account_of(http_request)
    scenario_data = _load_json_id_file(space_id, "scenarios", request.scenario_id, "scenario_id")
    furniture_list = _load_furniture_list(space_id, request.analysis_id, request.bounding_box, scenario_data)
    llm_model = DEFAULT_LLM_MODEL if account.free else request.llm_model
    language = _cut(request.language, FREE_PROMPT_MAX_CHARS) if account.free else request.language
    liveliness = request.liveliness
    generation_id = await asyncio.to_thread(
        _credits.start_step, account, request.scenario_id, GENERATION_COUNTER_SPEECH)

    async def _run(job_id: str, run: _Run) -> None:
        partial: dict = {"kind": "speech", "thinking": "", "phase": "thinking", "items": []}
        await job_store.set_progress(job_id, 5, "Writing dialogue…", partial=partial)
        on_progress = _make_on_progress(job_id, partial)
        done: dict | None = None
        if not await _model_may_start(job_id, run):
            return
        try:
            stream = llm_service.stream_speech_agent(
                space_id=space_id,
                scenarist_agent_result=scenario_data,
                furniture_list=furniture_list,
                llm_model=llm_model,
                language=language,
                liveliness=liveliness,
                on_progress=on_progress,
            )
            async for event in stream:
                if await job_store.is_cancel_requested(job_id):
                    raise LLMCancelled()
                etype = event.get("type")
                if etype == "error":
                    await job_store.fail(job_id, event.get("message") or "Speech agent failed")
                    return
                if etype == "done":
                    done = event
                    continue
                if etype == "speech":
                    partial.setdefault("items", []).append(event.get("speech"))
                    await job_store.set_progress(
                        job_id, 90,
                        f"Drafted {len(partial['items'])} speech block{'s' if len(partial['items']) != 1 else ''}…",
                        partial=partial,
                    )
        except LLMCancelled:
            await job_store.mark_cancelled(job_id)
            return

        if not done:
            await job_store.fail(job_id, "Speech agent produced no result")
            return
        speeches = (done.get("result") or {}).get("speeches") or partial.get("items") or []
        payload = {
            "kind": "speech",
            "speech_id": done.get("speech_id"),
            "speeches": speeches,
        }
        run.completed = await job_store.complete(job_id, payload)

    job_id = await _start_counted(space_id, _run, _step_give_back(generation_id, GENERATION_COUNTER_SPEECH))
    return JobEnqueueResponse(job_id=job_id, position=1, total=1)


class OrchestrateRequest(BaseModel):
    scenario_id: str
    foley_id: str | None = None
    speech_id: str | None = None
    foley_data: dict | None = None
    speech_data: dict | None = None
    llm_model: str = DEFAULT_LLM_MODEL
    # "initial" for the first orchestration of a scenario, "reorchestrate" for a
    # re-run on the user's edited scene (adds re-orchestration prompt guidance).
    mode: str = "initial"
    # Scene edit chat: the user's latest request, honoured by a "reorchestrate" run.
    edit_instruction: str | None = None


@router.post("/api/orchestrate", response_model=JobEnqueueResponse)
async def orchestrate(request: OrchestrateRequest, space_id: SpaceId, http_request: Request):
    """Enqueue orchestrate agent. Poll GET /api/jobs/{job_id} for thought progress."""
    account = account_of(http_request)
    _check_agent_input(request.foley_data, "foley data", account)
    _check_agent_input(request.speech_data, "speech data", account)
    scenario_data = _load_json_id_file(space_id, "scenarios", request.scenario_id, "scenario_id")
    if request.foley_data is not None:
        foley_data = request.foley_data
    else:
        if not request.foley_id:
            raise HTTPException(status_code=400, detail="Invalid foley_id")
        foley_data = _load_json_id_file(space_id, "foley", request.foley_id, "foley_id")
    if request.speech_data is not None:
        speech_data = request.speech_data
    else:
        if not request.speech_id:
            raise HTTPException(status_code=400, detail="Invalid speech_id")
        speech_data = _load_json_id_file(space_id, "speech", request.speech_id, "speech_id")
    llm_model = request.llm_model
    edit_instruction = request.edit_instruction
    if account.free:
        llm_model, edit_instruction = DEFAULT_LLM_MODEL, _cut(edit_instruction, FREE_PROMPT_MAX_CHARS)
    generation_id = await asyncio.to_thread(
        _credits.start_step, account, request.scenario_id, GENERATION_COUNTER_ORCHESTRATE)

    async def _run(job_id: str, run: _Run) -> None:
        partial: dict = {"kind": "orchestrate", "thinking": "", "phase": "thinking", "items": []}
        await job_store.set_progress(job_id, 5, "Orchestrating timeline…", partial=partial)
        on_progress = _make_on_progress(job_id, partial)
        done: dict | None = None
        if not await _model_may_start(job_id, run):
            return
        try:
            stream = llm_service.stream_orchestrate_agent(
                space_id=space_id,
                scenarist_agent_result=scenario_data,
                foley_result=foley_data,
                speech_result=speech_data,
                llm_model=llm_model,
                on_progress=on_progress,
                mode=request.mode,
                edit_instruction=edit_instruction,
            )
            async for event in stream:
                if await job_store.is_cancel_requested(job_id):
                    raise LLMCancelled()
                etype = event.get("type")
                if etype == "error":
                    await job_store.fail(job_id, event.get("message") or "Orchestrate failed")
                    return
                if etype == "done":
                    done = event
                    continue
                if etype == "entry":
                    partial.setdefault("items", []).append(event.get("entry"))
                    n = len(partial["items"])
                    await job_store.set_progress(
                        job_id, 90,
                        f"Orchestrating timeline… {n} sound{'s' if n != 1 else ''}",
                        partial=partial,
                    )
        except LLMCancelled:
            await job_store.mark_cancelled(job_id)
            return

        if not done:
            await job_store.fail(job_id, "Orchestrate produced no result")
            return
        playlist = (done.get("result") or {}).get("playlist") or partial.get("items") or []
        payload = {
            "kind": "orchestrate",
            "orchestrate_id": done.get("orchestrate_id"),
            "playlist": playlist,
        }
        run.completed = await job_store.complete(job_id, payload)

    job_id = await _start_counted(space_id, _run, _step_give_back(generation_id, GENERATION_COUNTER_ORCHESTRATE))
    return JobEnqueueResponse(job_id=job_id, position=1, total=1)
