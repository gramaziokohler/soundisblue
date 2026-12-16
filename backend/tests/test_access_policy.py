"""The access policy (config/access_policy.py, services/plan_service.py): one table names who may call each route.

The walk imports the real ``main.app`` (in a child process, tests/fixtures/main_app_probe.py, so that its .env files,
injected services and model libraries stay out of this one): a route added without an entry, or a broken import,
fails here. A free account is refused every members-only route of the real app; members (every user of the
cloudflare and dev modes) are not.
"""

import json
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from config.access_policy import ROUTE_ACCESS, SAFE_METHODS, Level
from config.constants import PLAN_FREE, PLAN_MEMBER
from services.api_errors import ApiError, api_error_handler
from services.plan_service import enforce_access, rule_for

BACKEND = Path(__file__).resolve().parents[1]
PROBE_TIMEOUT_S = 600


@pytest.fixture(scope="module")
def probe(tmp_path_factory) -> dict:
    report = tmp_path_factory.mktemp("probe") / "report.json"
    done = subprocess.run(
        [sys.executable, "-m", "tests.fixtures.main_app_probe", str(report)], cwd=BACKEND, capture_output=True,
        text=True, encoding="utf-8", errors="replace", timeout=PROBE_TIMEOUT_S)
    assert done.returncode == 0, f"importing main.app failed:\n{done.stdout[-4000:]}\n{done.stderr[-4000:]}"
    return json.loads(report.read_text(encoding="utf-8"))


# ── the walk ─────────────────────────────────────────────────────────────
def test_every_route_that_changes_something_has_an_entry(probe):
    missing = sorted({(r["method"], r["path"]) for r in probe["routes"]
                      if r["method"] not in SAFE_METHODS and (r["method"], r["path"]) not in ROUTE_ACCESS})
    assert missing == [], "Give these routes a level in config/access_policy.py"


def test_every_entry_names_a_route_that_exists(probe):
    present = {(r["method"], r["path"]) for r in probe["routes"]}
    assert sorted(set(ROUTE_ACCESS) - present) == []


def test_every_route_runs_the_access_check(probe):
    assert [r["path"] for r in probe["routes"] if not r["checked"]] == []


def test_every_route_with_a_body_has_a_size_limit(probe):
    """config/body_limits.py: a route that reads its body itself needs an entry (the default would cut it off below
    its own cap without anyone deciding); every other one has the default; every entry names a route."""
    from config.body_limits import BODY_LIMITS, body_limit

    with_body = [r for r in probe["routes"] if r["body"]]
    assert all(body_limit(r["method"], r["path"]) > 0 for r in with_body)
    listed = {(e.method, e.path) for e in BODY_LIMITS}
    assert sorted((r["method"], r["path"]) for r in with_body if r["body"] == "own"
                  and (r["method"], r["path"]) not in listed) == []
    present = {(r["method"], r["path"]) for r in probe["routes"]}
    assert sorted(listed - present) == []


def test_the_body_limit_sees_every_request_before_the_identity(probe):
    """Inside CORS (so the browser can read a refusal), outside everything that may read a body."""
    order = probe["middleware"]  # outermost first
    assert order.index("BodyLimitMiddleware") < order.index("SessionMiddleware")
    assert order[0] in ("CORSMiddleware", "BodyLimitMiddleware")
    # What a JSON body holds is read only for a caller the identity let through, before any route parses it
    assert order.index("SessionMiddleware") < order.index("JsonBodyGuard") == len(order) - 1


def test_an_unlisted_change_counts_as_members_only_and_an_unlisted_read_as_signed_in():
    assert rule_for("POST", "/api/not-in-the-table").level is Level.MEMBER
    assert rule_for("DELETE", None).level is Level.MEMBER
    assert rule_for("GET", "/api/not-in-the-table").level is Level.SIGNED_IN
    assert rule_for("HEAD", "/api/projects").level is Level.SIGNED_IN


# ── the real app ─────────────────────────────────────────────────────────
MEMBER_ROUTES = sorted(f"{method} {path}" for (method, path), rule in ROUTE_ACCESS.items() if rule.level is Level.MEMBER)


@pytest.mark.parametrize("route", MEMBER_ROUTES)
def test_a_free_account_is_refused_every_members_only_route(probe, route):
    assert probe["free"]["plan"] == PLAN_FREE
    refusal = probe["free"]["refusals"][route]
    assert refusal["status"] == 403, refusal
    assert refusal["code"] == "members_only" and "full accounts" in refusal["detail"]


def test_a_free_account_still_reaches_the_routes_open_to_it(probe):
    assert set(probe["free"]["open"].values()) == {200}


def test_a_member_of_dev_mode_is_not_refused(probe):
    assert probe["dev"]["plan"] == PLAN_MEMBER
    assert probe["dev"]["library_search"] == 422  # past the policy: the empty body is refused


# ── at run time ──────────────────────────────────────────────────────────
def _small_app(plan):
    app = FastAPI(dependencies=[Depends(enforce_access)])
    app.add_exception_handler(ApiError, api_error_handler)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.session_id, request.state.user_hash, request.state.plan = "s" * 32, "u", plan
        return await call_next(request)

    @app.post("/api/not-in-the-table")
    async def unlisted() -> dict:
        return {"ok": True}

    @app.get("/api/read-anything")
    async def read() -> dict:
        return {"ok": True}

    return TestClient(app)


def test_an_unlisted_change_is_refused_to_a_free_user_at_run_time():
    response = _small_app(PLAN_FREE).post("/api/not-in-the-table")
    assert response.status_code == 403 and response.json()["code"] == "members_only"
    assert _small_app(PLAN_FREE).get("/api/read-anything").status_code == 200
    assert _small_app(PLAN_MEMBER).post("/api/not-in-the-table").status_code == 200


def test_a_request_without_a_plan_is_never_a_member():
    response = _small_app(None).post("/api/not-in-the-table")
    assert response.status_code == 401 and response.json()["code"] == "signed_out"
