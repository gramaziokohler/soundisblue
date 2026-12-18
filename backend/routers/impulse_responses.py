"""API router for impulse response management"""

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from typing import Optional
import asyncio
import json
import os
import shutil
import tempfile
import traceback

from config.constants import IR_UPLOAD_MAX_BYTES
from models.schemas import (
    ImpulseResponseMetadata,
    ImpulseResponseListResponse
)
from routers.model_deps import SpaceId, capped_form, form_file, form_value
from services.impulse_response_service import ImpulseResponseService
from services.media_quota import media_quota
from services.plan_service import account_of
from services.audio_decode import run_decode

# Router will be initialized in main.py
router = APIRouter()
ir_service: Optional[ImpulseResponseService] = None


def init_impulse_response_router(service: ImpulseResponseService):
    """Initialize router with service instance"""
    global ir_service
    ir_service = service


@router.post("/api/impulse-responses/upload", response_model=ImpulseResponseMetadata)
async def upload_impulse_response(req: Request, space_id: SpaceId):
    """
    Upload an impulse response file

    Multipart: ``file``, ``name``, ``acoustic_metrics``, ``measure`` (False: no acoustic analysis, for a grid point's
    on-demand IR: the heatmap has them); at most IR_UPLOAD_MAX_BYTES in all (cut off while it streams in).

    Accepts WAV files with 1, 2, 4, or 16+ channels.
    Files with >16 channels will be truncated to first 16 channels (TOA).
    Files with 5-15 channels will be truncated to first 4 channels (FOA).

    Args:
        file: WAV file upload
        name: User-provided name for the IR
        acoustic_metrics: Optional JSON ``{"acoustic_parameters": {...}, "acoustic_parameters_bands": {...},
            "speech_transfer": {...}}``
            of an IR imported from a simulation run (measured on its untrimmed response); stored as-is
            instead of measuring the uploaded file again.

    Returns:
        Metadata for the processed IR
    """
    if not ir_service:
        raise HTTPException(status_code=500, detail="IR service not initialized")
    await asyncio.to_thread(media_quota.check_room, space_id, account_of(req).plan)  # 403 "storage_limit"

    too_large = f"The impulse response file is larger than {IR_UPLOAD_MAX_BYTES // 1024**2} MB."
    tmp_path = None
    try:
        async with capped_form(req, IR_UPLOAD_MAX_BYTES, too_large) as form:
            file = form_file(form, "file")
            name = form_value(form, "name", str, None)
            acoustic_metrics = form_value(form, "acoustic_metrics", str, None)
            measure = form_value(form, "measure", bool, True)
            if name is None:
                raise HTTPException(status_code=422, detail="The request needs a name")

            # Validate file type
            if not (file.filename or "").endswith('.wav'):
                raise HTTPException(
                    status_code=400,
                    detail="Only WAV files are supported"
                )
            known_metrics = None
            if acoustic_metrics:
                try:
                    parsed = json.loads(acoustic_metrics)
                except json.JSONDecodeError:
                    raise HTTPException(status_code=400, detail="acoustic_metrics must be JSON")
                if not isinstance(parsed, dict):
                    raise HTTPException(status_code=400, detail="acoustic_metrics must be an object")
                known_metrics = {k: v for k, v in parsed.items()
                                 if k in ("acoustic_parameters", "acoustic_parameters_bands", "speech_transfer")
                                 and isinstance(v, dict)}

            # Save uploaded file to temporary location
            with tempfile.NamedTemporaryFile(delete=False, suffix='.wav') as tmp_file:
                tmp_path = tmp_file.name
                await run_in_threadpool(shutil.copyfileobj, file.file, tmp_file)

        # Process IR file (into the caller's space); measuring it is CPU work, off the event loop
        metadata, output_path = await run_decode(space_id,  # 413 "too_large" above the decode limits
            ir_service.process_ir_file, tmp_path, name, space_id, known_metrics, measure,
        )
        media_quota.added(space_id, os.path.getsize(output_path))  # the cached sum of the space follows it
        return metadata

    except HTTPException:
        raise
    except ValueError as e:  # the file's channel layout: no path in these messages
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Error processing IR file")
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.unlink(tmp_path)


@router.get("/api/impulse-responses", response_model=ImpulseResponseListResponse)
async def list_impulse_responses(space_id: SpaceId):
    """
    List all available impulse responses
    
    Returns:
        List of IR metadata objects
    """
    if not ir_service:
        raise HTTPException(status_code=500, detail="IR service not initialized")
    
    try:
        irs = ir_service.list_impulse_responses(space_id)
        return ImpulseResponseListResponse(impulse_responses=irs)
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Error listing impulse responses")


@router.delete("/api/impulse-responses/{ir_id}")
async def delete_impulse_response(ir_id: str, space_id: SpaceId):
    """
    Delete an impulse response
    
    Args:
        ir_id: ID of the IR to delete
        
    Returns:
        Success message
    """
    if not ir_service:
        raise HTTPException(status_code=500, detail="IR service not initialized")
    
    try:
        deleted = ir_service.delete_impulse_response(ir_id, space_id)
    except Exception:  # its ValueError holds the file's path
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Error deleting impulse response")
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Impulse response '{ir_id}' not found")
    media_quota.forget(space_id)
    return {"message": f"Impulse response '{ir_id}' deleted successfully"}
