# backend/routers/speckle.py
# Speckle Project & Model Browsing Endpoints

"""Router for Speckle model browsing: latest-version readiness, version history, version impact, ingestion status."""

import logging
from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool

from services.speckle_service import SpeckleService
from services.speckle_version_service import list_model_versions
from services.model_version_impact_service import ModelVersionImpactService, Region, Tolerance
from models.schemas import (
    ModelVersionImpactRequest,
    ModelVersionImpactResponse,
    SpeckleIngestionStatusResponse,
    SpeckleLatestReadyResponse,
    SpeckleModelVersionsResponse,
)


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/speckle", tags=["speckle"])

# Initialize Speckle service (singleton pattern – same instance as upload.py)
speckle_service = SpeckleService()
# Version comparison (caches per-version object statistics in process)
version_impact_service = ModelVersionImpactService(speckle_service)


def _ensure_authenticated() -> None:
    """Authenticate and initialise the Speckle project if not already done."""
    from services.runtime_config import speckle_token_is_set
    if not speckle_service.client:
        if not speckle_service.authenticate():
            if not speckle_token_is_set():
                raise HTTPException(
                    status_code=503,
                    detail="SPECKLE_TOKEN is not configured. Get a token at app.speckle.systems and add it in Advanced Settings."
                )
            raise HTTPException(
                status_code=503,
                detail="Failed to authenticate with Speckle. Your token may be invalid or expired — update it in Advanced Settings."
            )
        speckle_service.get_or_create_project()

    if not speckle_service.project_id:
        speckle_service.get_or_create_project()
        if not speckle_service.project_id:
            raise HTTPException(status_code=503, detail="Speckle project not available")


@router.post("/models/{model_id}/ensure-ready")
async def ensure_model_ready(model_id: str):
    """
    Ensure a model's latest version is loadable by the pinned viewer.

    Models uploaded through the app are bundle-only and are re-materialized into a
    legacy version by the ingestion flow. Copies created before the displayValue
    applicationId fix are broken (missing instanced geometry), so this re-materializes
    them from the underlying bundle. Returns the current ``{version_id, object_id}``.
    """
    _ensure_authenticated()

    result = await run_in_threadpool(speckle_service.ensure_model_ready, model_id)

    if result is None:
        raise HTTPException(status_code=502, detail="Failed to prepare the model for the viewer")

    return result


@router.get("/models/{model_id}/latest")
async def get_model_latest_version(model_id: str):
    """
    Read-only: latest version summary for a model.

    Used by the frontend version watcher to detect that a newer commit was
    published, without triggering `ensure-ready`'s materialization side-effects.
    """
    _ensure_authenticated()

    result = await run_in_threadpool(
        speckle_service.get_model_latest_version, model_id
    )

    if result is None:
        raise HTTPException(status_code=404, detail="Model version not available")

    return result


@router.post("/models/{model_id}/prepare-latest", response_model=SpeckleLatestReadyResponse)
async def prepare_model_latest_version(model_id: str):
    """
    Non-blocking readiness probe for the model's latest version.

    Returns ``ready`` with the viewer-loadable version ids, or ``preparing``
    while a fresh bundle upload is materialized in the background (started by
    this call when nothing else did). The version watcher and the
    "load new version" flow poll it until ``ready`` before reloading.
    """
    _ensure_authenticated()

    result = await run_in_threadpool(speckle_service.prepare_latest_version, model_id)

    if result is None:
        raise HTTPException(status_code=404, detail="Model version not available")

    return result


@router.get("/models/{model_id}/versions", response_model=SpeckleModelVersionsResponse)
async def get_model_versions(model_id: str):
    """
    Read-only: the model's version history, newest first, one entry per
    user-visible version (an app upload's bundle + legacy copy count once).
    """
    _ensure_authenticated()

    result = await run_in_threadpool(list_model_versions, speckle_service, model_id)

    if result is None:
        raise HTTPException(status_code=404, detail="Model versions not available")

    return result


@router.post("/version-impact", response_model=ModelVersionImpactResponse)
async def get_version_impact(request: ModelVersionImpactRequest):
    """
    What changed between two versions of the open model (above tolerance) and
    what it impacts: acoustic-region objects, region totals, and listeners /
    free sounds now outside the room or inside a solid. Geometry is fetched in
    a worker thread and cached per version.
    """
    _ensure_authenticated()

    region = request.region
    result = await run_in_threadpool(
        version_impact_service.compute_impact,
        speckle_service.project_id,
        request.from_version_id,
        request.to_version_id,
        Tolerance(
            distance_m=request.tolerance.distance_m,
            angle_deg=request.tolerance.angle_deg,
            area_ratio=request.tolerance.area_ratio,
        ),
        Region(
            whole_model=region is None or region.whole_model,
            ids=set(region.ids) if region else set(),
            layers=list(region.layers) if region else [],
        ),
        [p.model_dump() for p in request.points],
    )

    if result is None:
        raise HTTPException(status_code=502, detail="Could not read the geometry of both versions")

    return result


@router.get("/ingestion/{ingestion_id}", response_model=SpeckleIngestionStatusResponse)
async def get_ingestion_status(ingestion_id: str):
    """
    Poll the status of an asynchronous Speckle file ingestion.

    `POST /api/upload` triggers `startFileIngestion`, which creates the model
    version asynchronously. Clients poll this until ``status == "success"`` to get
    the resolved ``version_id`` / ``object_id`` (needed both to load the model in
    the viewer and to run acoustic simulations), or until a terminal failure.
    """
    _ensure_authenticated()

    status = await run_in_threadpool(speckle_service.get_ingestion_status, ingestion_id)

    if status is None:
        raise HTTPException(status_code=502, detail="Failed to query Speckle ingestion status")

    return status
