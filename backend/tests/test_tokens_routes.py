"""/api/tokens: only an administrator (a verified Access email in ADMIN_EMAILS) replaces the server's API keys.

Without Cloudflare Access (local development) everyone may, as before. Once Access is configured, a request whose
identity is not a verified Access email (anonymous fallback, load-test token) is refused, whatever it sends.
"""

import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from routers import tokens
from services import access_service
from services.metadata_store import MetadataStore

ADMIN = "admin@example.com"


@pytest.fixture
def env(tmp_path, monkeypatch):
    metadata = MetadataStore(str(tmp_path / "app.db"))
    metadata.init_db()
    monkeypatch.setattr(session, "metadata_store", metadata)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    monkeypatch.setattr(session, "CF_ACCESS_REQUIRE", False)
    monkeypatch.setattr(session, "extract_loadtest_email", lambda request: None)
    monkeypatch.setattr(tokens, "_reset_google_client", lambda: None)
    monkeypatch.setenv("OPENAI_API_KEY", "server-key")
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    app = FastAPI()
    app.add_middleware(session.SessionMiddleware)
    app.include_router(tokens.router)
    return TestClient(app)


def _access(monkeypatch, email):
    """Cloudflare Access configured; the request's verified email is ``email`` (None: no valid token)."""
    monkeypatch.setattr(session, "cf_configured", lambda: True)
    monkeypatch.setattr(access_service, "cf_configured", lambda: True)
    monkeypatch.setattr(session, "extract_email", lambda request: email)


def _no_access(monkeypatch):
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(access_service, "cf_configured", lambda: False)


def test_without_access_local_development_may_change_the_keys(env, monkeypatch):
    _no_access(monkeypatch)
    assert env.get("/api/tokens").json()["can_edit"] is True
    response = env.post("/api/tokens", json={"openai_api_key": "new"})
    assert response.status_code == 200
    assert os.environ["OPENAI_API_KEY"] == "new"


def test_an_administrator_may_change_the_keys(env, monkeypatch):
    _access(monkeypatch, ADMIN)
    monkeypatch.setenv("ADMIN_EMAILS", " Other@x.org , ADMIN@Example.com ")
    assert env.get("/api/tokens").json()["can_edit"] is True
    assert env.post("/api/tokens", json={"openai_api_key": "new"}).status_code == 200
    assert os.environ["OPENAI_API_KEY"] == "new"


@pytest.mark.parametrize("email, admins", [
    ("user@example.com", ADMIN),   # signed in, not an administrator
    (ADMIN, ""),                   # no administrator named
    (None, ADMIN),                 # Access configured, no valid token: anonymous fallback
])
def test_anyone_else_is_refused_and_the_key_stays(env, monkeypatch, email, admins):
    _access(monkeypatch, email)
    monkeypatch.setenv("ADMIN_EMAILS", admins)
    assert env.get("/api/tokens").json()["can_edit"] is False
    response = env.post("/api/tokens", json={"openai_api_key": "stolen"}, headers={"X-User-Email": ADMIN})
    assert response.status_code == 403
    assert "administrator" in response.json()["detail"]
    assert os.environ["OPENAI_API_KEY"] == "server-key"


def test_an_anonymous_email_in_the_list_does_not_count_once_access_is_configured(env, monkeypatch):
    """The anonymous fallback's email is not a verified identity, even if someone lists it."""
    _access(monkeypatch, None)
    env.cookies.set("soundisblue_session", "t" * 32)
    monkeypatch.setenv("ADMIN_EMAILS", f"anon+{'t' * 32}@local")
    assert env.post("/api/tokens", json={"openai_api_key": "stolen"}).status_code == 403


def test_the_status_never_holds_a_key_value(env, monkeypatch):
    _no_access(monkeypatch)
    body = env.get("/api/tokens").json()
    assert "server-key" not in str(body)
    assert body["openai_api_key_set"] is True
