"""Run by tests/test_access_policy.py in a child process: ``python -m tests.fixtures.main_app_probe <report.json>``.

It imports the real ``main.app`` (so a broken import fails the test) and asks it what the access policy needs to know:
every route with its methods and whether it runs ``enforce_access``, what a signed-in free Clerk account gets from each
members-only route, and what a member of dev mode gets. A child process, because importing main loads the .env files
into the environment, injects services into the routers and loads the model libraries: none of that may leak into
the other tests of the session.
"""

import inspect
import json
import sys
from pathlib import Path

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

import main
import middleware.session as session
from config.access_policy import ROUTE_ACCESS, Level
from routers import auth
from services import plan_service
from services.auth_session_service import AuthSessionService
from services.generation_credits import GenerationCredits
from services.metadata_store import MetadataStore
from services.rate_limiter import ClientRateLimiter
from tests.fixtures.clerk import ORIGIN, FakeClerk

# Routes a free account must still reach, without a database or a queue behind them.
OPEN_TO_FREE = (("GET", "/api/me"), ("GET", "/api/acoustics/engines"))


def _filled(path: str) -> str:
    """The path with "1" for every parameter: the policy answers before the parameters are read."""
    return "/".join("1" if part.startswith("{") else part for part in path.split("/"))


# A route that reads its body itself, past FastAPI's parameters (and so past its default limits)
_OWN_BODY_READERS = ("capped_form(", "capped_body(", ".stream()", ".body()", ".form()")


def _body(route: APIRoute) -> str | None:
    """How the route reads a body: "own" (by itself), "params" (FastAPI's body parameters) or None."""
    if any(reader in inspect.getsource(route.endpoint) for reader in _OWN_BODY_READERS):
        return "own"
    return "params" if route.body_field is not None else None


def _routes() -> list[dict]:
    return [
        {"method": method, "path": route.path, "body": _body(route),
         "checked": plan_service.enforce_access in [d.call for d in route.dependant.dependencies]}
        for route in main.app.routes if isinstance(route, APIRoute) for method in sorted(route.methods)
    ]


def _use_store(patch: pytest.MonkeyPatch, folder: str) -> MetadataStore:
    metadata = MetadataStore(str(Path(folder) / "app.db"))
    metadata.init_db()
    for module in (session, auth):
        patch.setattr(module, "metadata_store", metadata)
    for module in (auth, plan_service):
        patch.setattr(module, "_credits", GenerationCredits(metadata))
    patch.setattr(session, "_user_limiter", ClientRateLimiter(10_000, 100_000, 60))
    return metadata


def _as_free_account(folder: str) -> dict:
    patch = pytest.MonkeyPatch()
    try:
        clerk = FakeClerk().install(patch)
        clerk.add_user("user_free", "free@example.com")
        metadata = _use_store(patch, folder)
        patch.setattr(auth, "_service", AuthSessionService(metadata))
        patch.setattr(auth, "_exchange_limiter", ClientRateLimiter(1000, 100_000, 60))
        patch.setattr(auth, "_subject_limiter", ClientRateLimiter(1000, 100_000, 60))
        browser = TestClient(main.app, base_url="https://testserver", headers={"origin": ORIGIN})
        token = clerk.token("user_free", "sess_free")
        plan = browser.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"}).json().get("plan")
        refusals = {}
        for (method, path), rule in ROUTE_ACCESS.items():
            if rule.level is Level.MEMBER:
                response = browser.request(method, _filled(path))
                refusals[f"{method} {path}"] = {"status": response.status_code, **response.json()}
        open_routes = {f"{m} {p}": browser.request(m, p).status_code for m, p in OPEN_TO_FREE}
        return {"plan": plan, "refusals": refusals, "open": open_routes}
    finally:
        patch.undo()


def _as_dev_member(folder: str) -> dict:
    patch = pytest.MonkeyPatch()
    try:
        patch.setenv("AUTH_MODE", "dev")
        patch.setattr(session, "cf_configured", lambda: False)
        _use_store(patch, folder)
        client = TestClient(main.app)
        return {"plan": client.get("/api/me").json().get("plan"),
                "library_search": client.post("/api/library/search", json={}).status_code}
    finally:
        patch.undo()


def main_probe(report_path: str) -> None:
    """The databases go beside the report, in the test's own temporary folder."""
    folder = Path(report_path).parent
    report = {"routes": _routes(), "middleware": [m.cls.__name__ for m in main.app.user_middleware],
              "free": _as_free_account(str(folder / "free")),
              "dev": _as_dev_member(str(folder / "dev"))}
    Path(report_path).write_text(json.dumps(report), encoding="utf-8")


if __name__ == "__main__":
    main_probe(sys.argv[1])
