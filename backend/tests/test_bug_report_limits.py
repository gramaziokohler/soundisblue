"""POST /api/bug-reports: a few per user (per minute and per day), the server's disk reserve, a screenshot cap; an
anonymous report counts against its sender's limits, yet nothing of the sender is stored."""

import base64
import sqlite3

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from config import constants
from routers import bug_reports
from services import bug_report_service as service_module
from services.api_errors import ApiError, api_error_handler
from services.metadata_store import MetadataStore
from services.rate_limiter import ClientRateLimiter
from services.upload_sessions import DiskFullError

PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode()


@pytest.fixture
def env(tmp_path, monkeypatch):
    metadata = MetadataStore(str(tmp_path / "app.db"))
    metadata.init_db()
    monkeypatch.setattr(service_module, "metadata_store", metadata)
    monkeypatch.setattr(service_module, "BUG_REPORTS_DIR", tmp_path / "bug_reports")
    monkeypatch.setattr(service_module, "_backend_version", lambda: None)
    monkeypatch.setattr(bug_reports, "check_disk", lambda needed=0: None)
    monkeypatch.setattr(bug_reports, "_per_minute", ClientRateLimiter(constants.BUG_REPORTS_PER_MINUTE, 1000, 60.0))
    monkeypatch.setattr(bug_reports, "_per_day", ClientRateLimiter(constants.BUG_REPORTS_PER_DAY, 1000, 86400.0))
    app = FastAPI()
    app.add_exception_handler(ApiError, api_error_handler)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.user_hash = request.headers.get("x-user")
        request.state.user_email = f"{request.headers.get('x-user')}@example.com"
        request.state.session_id = "space-" + (request.headers.get("x-user") or "")
        return await call_next(request)

    app.include_router(bug_reports.router)
    client = TestClient(app)
    client.db = str(tmp_path / "app.db")
    return client


def report(env, user="u1", **fields):
    body = {"category": "bug", "description": "It broke", "context": {}, **fields}
    return env.post("/api/bug-reports", json=body, headers={"x-user": user})


def rows(env) -> list[tuple]:
    con = sqlite3.connect(env.db)
    try:
        return con.execute("SELECT user_hash, user_email, workspace_id FROM bug_reports").fetchall()
    finally:
        con.close()


def test_a_user_sends_a_few_reports_a_minute(env):
    codes = [report(env).status_code for _ in range(constants.BUG_REPORTS_PER_MINUTE + 1)]
    assert codes[:-1] == [200] * constants.BUG_REPORTS_PER_MINUTE
    refused = report(env)
    assert refused.status_code == 429 and refused.json()["code"] == "rate_limited"
    assert report(env, user="u2").status_code == 200  # someone else is not held up


def test_a_user_sends_a_few_reports_a_day(env, monkeypatch):
    monkeypatch.setattr(bug_reports, "_per_minute", ClientRateLimiter(1000, 1000, 60.0))
    codes = [report(env).status_code for _ in range(constants.BUG_REPORTS_PER_DAY + 1)]
    assert codes[-1] == 429 and codes.count(200) == constants.BUG_REPORTS_PER_DAY


def test_anonymous_reports_count_for_their_sender_but_store_nobody(env):
    for _ in range(constants.BUG_REPORTS_PER_MINUTE):
        assert report(env, anonymous=True).status_code == 200
    assert report(env, anonymous=True).status_code == 429
    assert report(env).status_code == 429  # the same sender, named or not
    assert set(rows(env)) == {(None, None, None)}


def test_a_full_disk_refuses_the_report(env, monkeypatch):
    def full(needed=0):
        raise DiskFullError("The server's disk is nearly full, so it stores no new files now. Tell the administrator.")

    monkeypatch.setattr(bug_reports, "check_disk", full)
    response = report(env, screenshot=PNG)
    assert response.status_code == 503 and "disk" in response.json()["detail"]
    assert rows(env) == []


def test_the_screenshot_cap_fits_what_the_interface_sends():
    """A JPEG of the window at pixel ratio 1 and quality 0.8 (frontend BUG_REPORT): a few MB at most, even on 5K."""
    assert constants.BUG_REPORT_MAX_SCREENSHOT_BYTES <= 4 * 1024 * 1024
