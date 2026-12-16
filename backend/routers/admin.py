"""Administration: /api/admin/* (services/admin_service.py).

Level ADMIN in config/access_policy.py: ``enforce_access`` answers anyone but an administrator (``ADMIN_EMAILS``, and
in clerk mode also a valid Cloudflare Access login when Access is configured) with the 404 of a path that has no
route, before any of these handlers runs. Works in every login mode.
"""

import asyncio
from typing import Optional

from fastapi import APIRouter, Request, Response

from config.constants import API_ERROR_NOT_FOUND
from models.schemas import AdminOverview, AdminReportClose, AdminReports, AdminUser, AdminUserChange, AdminUsersPage
from services.admin_service import AdminService
from services.api_errors import ApiError

router = APIRouter(prefix="/api/admin", tags=["admin"])

_service: Optional[AdminService] = None


def init_admin_router(service: AdminService) -> None:
    global _service
    _service = service


def _admin() -> AdminService:
    if _service is None:  # main.py injects it
        raise ApiError(404, "Not found.", API_ERROR_NOT_FOUND)
    return _service


def _admin_hash(request: Request) -> str:
    return getattr(request.state, "user_hash", None) or ""


@router.get("/overview", response_model=AdminOverview)
async def admin_overview() -> AdminOverview:
    """Accounts by plan and status, and today's (UTC) generations, sound clips, speech lines and sign-ups."""
    return await asyncio.to_thread(_admin().overview)


@router.get("/users", response_model=AdminUsersPage)
async def admin_users(q: str = "", cursor: Optional[str] = None) -> AdminUsersPage:
    """Pages of ADMIN_USERS_PAGE_SIZE accounts: open access requests first, then newest. ``q`` matches the email or
    the name; ``cursor`` is the previous page's ``next_cursor`` (400 "bad_cursor" for anything else)."""
    return await asyncio.to_thread(_admin().users, q, cursor)


@router.patch("/users/{user_id}", response_model=AdminUser)
async def admin_update_user(user_id: str, change: AdminUserChange, request: Request) -> AdminUser:
    """Change the plan, the status (active | blocked) or the granted generations (0..ADMIN_EXTRA_GENERATIONS_MAX);
    takes effect on the account's next request. 404 for an unknown account, 409 "own_account" for blocking or
    demoting oneself, 409 "deleting" for an account being deleted."""
    return await _admin().update_user(_admin_hash(request), user_id, change)


@router.get("/reports", response_model=AdminReports)
async def admin_reports() -> AdminReports:
    """Reports of shared projects, open ones first, at most ADMIN_REPORTS_MAX."""
    return await asyncio.to_thread(_admin().reports)


@router.post("/reports/{report_id}/close", status_code=204)
async def admin_close_report(report_id: str, body: AdminReportClose, request: Request) -> Response:
    """Close a report; ``revoke_share`` also revokes its link and keeps the project from being shared again."""
    await asyncio.to_thread(_admin().close_report, _admin_hash(request), report_id, body.revoke_share)
    return Response(status_code=204)
