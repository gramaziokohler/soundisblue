"""In-app bug reports — the bottom-bar bug button posts here.

Reports are stored durably (SQLite + ``data/bug_reports/``) with the caller's
verified identity, unless the reporter opted to send anonymously. There is intentionally no listing endpoint: reports are
read on the server with ``python scripts/list_bug_reports.py``.

Limits: BUG_REPORTS_PER_MINUTE and BUG_REPORTS_PER_DAY per sender (its account, else its address), in this process;
an anonymous report counts for its sender like any other, and only the limiter's memory knows who that was. A report
is refused (503) while the server's disk is down to its reserve, and its screenshot has a cap
(BUG_REPORT_MAX_SCREENSHOT_BYTES).
"""

import asyncio

from fastapi import APIRouter, HTTPException, Request

from config.constants import (
    API_ERROR_RATE_LIMITED,
    AUTH_RATE_MAX_CLIENTS,
    BUG_REPORTS_ALL_PER_DAY,
    BUG_REPORTS_ALL_PER_MINUTE,
    BUG_REPORTS_DAY_S,
    BUG_REPORTS_PER_DAY,
    BUG_REPORTS_PER_MINUTE,
)
from models.schemas import BugReportCreate, BugReportCreated
from services.api_errors import ApiError
from services.bug_report_service import bug_report_service
from services.rate_limiter import ClientRateLimiter
from services.upload_sessions import DiskFullError, check_disk
from utils.client_address import client_ip

router = APIRouter(prefix="/api", tags=["bug-reports"])

_MINUTE_S = 60.0
_per_minute = ClientRateLimiter(BUG_REPORTS_PER_MINUTE, BUG_REPORTS_ALL_PER_MINUTE, _MINUTE_S, AUTH_RATE_MAX_CLIENTS)
_per_day = ClientRateLimiter(BUG_REPORTS_PER_DAY, BUG_REPORTS_ALL_PER_DAY, BUG_REPORTS_DAY_S, AUTH_RATE_MAX_CLIENTS)


def _sender(request: Request) -> str:
    """Who the limits count: the account, else the address. Never stored with the report."""
    user_hash = getattr(request.state, "user_hash", None)
    return f"user:{user_hash}" if user_hash else f"ip:{client_ip(request)}"


@router.post("/bug-reports", response_model=BugReportCreated)
async def create_bug_report(payload: BugReportCreate, request: Request) -> BugReportCreated:
    """Persist a bug report and return its reference id."""
    if not payload.description.strip():
        raise HTTPException(status_code=400, detail="Please describe the problem")
    sender = _sender(request)
    if not _per_minute.allow(sender) or not _per_day.allow(sender):
        raise ApiError(429, "You have sent many reports in a short time. Try again later.", API_ERROR_RATE_LIMITED)
    try:
        await asyncio.to_thread(check_disk, len(payload.screenshot or ""))
    except DiskFullError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    # Anonymous reports drop every identity field before they reach storage.
    identity = {"user_hash": None, "user_email": None, "space_id": None}
    if not payload.anonymous:
        identity = {
            "user_hash": getattr(request.state, "user_hash", None),
            "user_email": getattr(request.state, "user_email", None),
            "space_id": getattr(request.state, "session_id", None) or None,
        }
    try:
        row = await asyncio.to_thread(bug_report_service.save, payload, **identity)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return BugReportCreated(id=row["id"], created_at=row["created_at"])
