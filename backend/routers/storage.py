"""Model storage of the caller's space: what uses it, and deleting a selection (plan §2.13 of local models)."""

from dataclasses import asdict

from fastapi import APIRouter

from models.schemas import StorageFreeRequest, StorageFreeResponse, StorageUsageResponse
from routers.model_deps import SpaceId, in_thread
from services.media_quota import media_quota
from services.model_store import ModelStore

router = APIRouter(prefix="/api/storage", tags=["storage"])

_store: ModelStore


def init_storage_router(store: ModelStore) -> None:
    global _store
    _store = store


@router.get("", response_model=StorageUsageResponse)
async def get_storage(space_id: SpaceId) -> dict:
    """Usage per project and version, the largest project first."""
    return asdict(await in_thread(_store.usage, space_id))


@router.post("/free", response_model=StorageFreeResponse)
async def free_storage(body: StorageFreeRequest, space_id: SpaceId) -> StorageFreeResponse:
    """Delete versions and whole projects, all or nothing; with ``dry_run`` only say how many bytes that frees."""
    freed = await in_thread(
        _store.free, space_id, versions=[(v.project_id, v.version) for v in body.versions],
        project_ids=body.project_ids, dry_run=body.dry_run)
    if not body.dry_run:
        media_quota.forget(space_id)
    return StorageFreeResponse(freed_bytes=freed)
