"""Signing keys of Cloudflare Access and Clerk (services/jwks_cache.py): an unknown key id cannot make the server
download the key set on every request, and the middleware verifies Access tokens off the event loop."""

import asyncio

import jwt
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import middleware.session as session
from config import constants
from services import access_service, clerk_service, jwks_cache
from services.metadata_store import MetadataStore
from tests.fixtures.clerk import FakeClerk


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clerk(monkeypatch):
    fake = FakeClerk().install(monkeypatch)
    fake.downloads = 0

    def fetch(_client):
        fake.downloads += 1
        return fake.jwks

    monkeypatch.setattr(jwt.PyJWKClient, "fetch_data", fetch)
    return fake


def test_an_unknown_key_id_downloads_the_keys_at_most_once_per_interval(clerk, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(jwks_cache, "_clock", clock)
    assert clerk_service.verify_token(clerk.token()) is not None
    assert clerk.downloads == 1
    for _ in range(50):
        assert clerk_service.verify_token(clerk.token(kid="made-up")) is None
    assert clerk.downloads == 1  # the keys were just downloaded: no other download within the interval
    clock.now += constants.JWKS_MIN_DOWNLOAD_INTERVAL_S + 1
    for _ in range(50):
        assert clerk_service.verify_token(clerk.token(kid=f"other-{_}")) is None
    assert clerk.downloads == 2  # one try for all those ids
    assert clerk_service.verify_token(clerk.token()) is not None  # the known key is served from memory
    assert clerk.downloads == 2


def test_unknown_key_ids_are_remembered_briefly_and_in_bounded_number(clerk, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(jwks_cache, "_clock", clock)
    monkeypatch.setattr(jwks_cache, "JWKS_UNKNOWN_KIDS_MAX", 5)
    for i in range(20):
        clerk_service.verify_token(clerk.token(kid=f"kid-{i}"))
    keys = clerk_service._jwks_clients[clerk_service.issuer()]
    assert len(keys._unknown) <= 5


def test_a_new_key_is_found_once_the_interval_passed(clerk, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(jwks_cache, "_clock", clock)
    assert clerk_service.verify_token(clerk.token()) is not None
    rotated = FakeClerk()
    new_jwk = dict(rotated.jwks["keys"][0], kid="rotated")
    clerk.jwks = {"keys": [clerk.jwks["keys"][0], new_jwk]}
    token = jwt.encode(clerk.claims(), rotated.key, algorithm="RS256", headers={"kid": "rotated"})
    clock.now += constants.JWKS_MIN_DOWNLOAD_INTERVAL_S + 1
    assert clerk_service.verify_token(token) is not None  # past the interval, one download finds it


def test_a_failed_download_keeps_the_keys_already_known(clerk, monkeypatch):
    clock = Clock()
    monkeypatch.setattr(jwks_cache, "_clock", clock)
    assert clerk_service.verify_token(clerk.token()) is not None
    clock.now += constants.CLERK_JWKS_CACHE_TTL_S + 1

    def down(_client):
        raise jwt.PyJWKClientConnectionError("down")

    monkeypatch.setattr(jwt.PyJWKClient, "fetch_data", down)
    assert clerk_service.verify_token(clerk.token()) is not None


# ── Cloudflare Access in the middleware ──────────────────────────────────
@pytest.fixture
def cloudflare_app(tmp_path, monkeypatch):
    metadata = MetadataStore(str(tmp_path / "app.db"))
    metadata.init_db()
    monkeypatch.setattr(session, "metadata_store", metadata)
    monkeypatch.setattr(session, "cf_configured", lambda: True)
    monkeypatch.setattr(access_service, "cf_configured", lambda: True)
    monkeypatch.setattr(session, "CF_ACCESS_REQUIRE", True)
    monkeypatch.setenv("AUTH_MODE", "cloudflare")
    app = FastAPI()
    app.add_middleware(session.SessionMiddleware)

    @app.get("/api/who")
    async def who(request: Request) -> dict:
        return {"email": request.state.user_email}

    @app.post(constants.CLERK_WEBHOOK_PATH)
    async def hook(request: Request) -> dict:
        return {"space": request.state.session_id}

    app.metadata = metadata
    return app


def test_the_access_token_is_verified_off_the_event_loop(cloudflare_app, monkeypatch):
    calls = []

    def claims(token):
        try:
            asyncio.get_running_loop()
            calls.append("on the loop")
        except RuntimeError:
            calls.append("in a thread")
        return {"email": "ada@example.com"}

    monkeypatch.setattr(access_service, "_verify_cf_claims", claims)
    response = TestClient(cloudflare_app).get("/api/who", headers={constants.CF_ACCESS_JWT_HEADER: "t"})
    assert response.json() == {"email": "ada@example.com"}
    assert calls and set(calls) == {"in a thread"}


@pytest.mark.parametrize("mode", ["cloudflare", "dev"])
def test_the_webhook_path_skips_identity_in_every_mode(cloudflare_app, monkeypatch, mode):
    monkeypatch.setenv("AUTH_MODE", mode)
    if mode == "dev":
        monkeypatch.setattr(access_service, "cf_configured", lambda: False)

    def no_verification(token):
        raise AssertionError("no token is verified for the webhook")

    monkeypatch.setattr(access_service, "_verify_cf_claims", no_verification)
    response = TestClient(cloudflare_app).post(constants.CLERK_WEBHOOK_PATH, json={})
    assert response.status_code == 200 and response.json() == {"space": ""}
    assert "soundisblue_session" not in response.cookies
