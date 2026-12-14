"""Identity endpoints: liveness probe and the current user."""

from typing import Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel

from services.metadata_store import metadata_store

router = APIRouter(prefix="/api", tags=["identity"])


@router.get("/healthz")
async def healthz() -> dict:
    """Liveness probe for the local supervisor/watchdog.

    Deliberately unauthenticated and DB-free: the supervisor runs on the same
    host and must be able to poll it even when Cloudflare Access enforcement is
    on (the middleware exempts this path).
    """
    return {"status": "ok"}


class CurrentUser(BaseModel):
    email: Optional[str] = None
    user_id: Optional[str] = None
    display_name: Optional[str] = None


@router.get("/me", response_model=CurrentUser)
async def get_me(request: Request) -> CurrentUser:
    """Return the verified identity for the current session.

    `email` is populated from the Cloudflare Access JWT (or the dev bypass);
    anonymous fallback sessions report a synthetic `anon+…@local` address.
    """
    user_hash = getattr(request.state, "user_hash", None)
    user: Optional[dict] = metadata_store.get_user(user_hash) if user_hash else None
    return CurrentUser(
        email=getattr(request.state, "user_email", None),
        user_id=user_hash,
        display_name=(user or {}).get("display_name"),
    )
