"""In-app bug reports — the bottom-bar bug button posts here.

Reports are stored durably (SQLite + ``data/bug_reports/``) with the caller's
verified identity, unless the reporter opted to send anonymously. There is intentionally no listing endpoint: reports are
read on the server with ``python scripts/list_bug_reports.py``.

Limits: BUG_REPORTS_PER_MINUTE and BUG_REPORTS_PER_DAY per sender (its account, else its address), in this process;
an anonymous report counts for its sender like any other, and only the limiter's memory knows who that was. No limit
over all senders. An address may have at most BUG_REPORTS_OPEN_PER_ADDRESS anonymous reports still open (the ids of
its reports are kept in memory only, ``OpenReports``). A report is refused (503) while the server's disk is down to its
reserve, and its screenshot has a cap (BUG_REPORT_MAX_SCREENSHOT_BYTES).
"""

import asyncio
import threading
import uuid
from collections import OrderedDict

from fastapi import APIRouter, HTTPException, Request

from config.constants import (
    API_ERROR_RATE_LIMITED,
    AUTH_RATE_MAX_CLIENTS,
    BUG_REPORTS_DAY_S,
    BUG_REPORTS_OPEN_PER_ADDRESS,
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
_per_minute = ClientRateLimiter(BUG_REPORTS_PER_MINUTE, None, _MINUTE_S, AUTH_RATE_MAX_CLIENTS)
_per_day = ClientRateLimiter(BUG_REPORTS_PER_DAY, None, BUG_REPORTS_DAY_S, AUTH_RATE_MAX_CLIENTS)
_TOO_MANY = "You have sent many reports in a short time. Try again later."


class OpenReports:
    """The anonymous reports of each address, in this process only (never stored with them): at most
    BUG_REPORTS_OPEN_PER_ADDRESS of them still open. The least recently seen of AUTH_RATE_MAX_CLIENTS addresses are
    forgotten."""

    def __init__(self) -> None:
        self._ids: OrderedDict[str, list[str]] = OrderedDict()
        self._lock = threading.Lock()

    def reserve(self, address: str, still_open: set[str]) -> str | None:
        """A place for one more report (a token to ``settle``), or None when the address has its open reports."""
        with self._lock:
            ids = [i for i in self._ids.get(address, []) if i in still_open or i.startswith("pending:")]
            if len(ids) >= BUG_REPORTS_OPEN_PER_ADDRESS:
                self._ids[address] = ids
                return None
            token = f"pending:{uuid.uuid4().hex}"
            self._ids[address] = [*ids, token]
            self._ids.move_to_end(address)
            while len(self._ids) > AUTH_RATE_MAX_CLIENTS:
                self._ids.popitem(last=False)
            return token

    def known(self, address: str) -> list[str]:
        with self._lock:
            return [i for i in self._ids.get(address, []) if not i.startswith("pending:")]

    def settle(self, address: str, token: str, report_id: str | None) -> None:
        """The report was stored as ``report_id`` (None: it was not)."""
        with self._lock:
            ids = self._ids.get(address, [])
            if token in ids:
                ids.remove(token)
                if report_id is not None:
                    ids.append(report_id)


_anonymous_open = OpenReports()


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
        raise ApiError(429, _TOO_MANY, API_ERROR_RATE_LIMITED)
    address = client_ip(request)
    token = None
    if payload.anonymous:
        still_open = await asyncio.to_thread(bug_report_service.still_open, _anonymous_open.known(address))
        token = _anonymous_open.reserve(address, still_open)
        if token is None:
            raise ApiError(429, _TOO_MANY, API_ERROR_RATE_LIMITED)
    try:
        created = await _store(payload, request)
    except BaseException:
        if token is not None:
            _anonymous_open.settle(address, token, None)
        raise
    if token is not None:
        _anonymous_open.settle(address, token, created.id)
    return created


async def _store(payload: BugReportCreate, request: Request) -> BugReportCreated:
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
