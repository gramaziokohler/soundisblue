"""AUTH_MODE unset and no Cloudflare Access: an implicit dev mode, which serves this computer only.

A production server that lost its AUTH_MODE would otherwise be open to anyone (dev mode lets anyone change the server's
API keys). So it answers 403 "not_local" to a request that does not come from loopback by a loopback name, or that came
through Cloudflare. AUTH_MODE=dev, set on purpose, keeps serving other devices (LAN tests).
"""

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import middleware.session as session
from services import access_service
from services.metadata_store import MetadataStore
from utils import client_address


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setattr(session, "request_is_local", client_address.request_is_local)  # conftest: always local
    monkeypatch.delenv("AUTH_MODE", raising=False)
    monkeypatch.setattr(access_service, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    metadata = MetadataStore(str(tmp_path / "app.db"))
    metadata.init_db()
    monkeypatch.setattr(session, "metadata_store", metadata)
    app = FastAPI()
    app.add_middleware(session.SessionMiddleware)

    @app.get("/api/who")
    @app.get("/api/public/who")
    async def who(request: Request) -> dict:
        return {"space": bool(request.state.session_id)}

    return app


def local(app, host: str = "localhost:8000", peer: str = "127.0.0.1") -> TestClient:
    """A browser at ``peer`` asking for ``host`` (as the Host header: the test transport cannot parse "[::1]")."""
    return TestClient(app, base_url="http://localhost:8000", client=(peer, 50000), headers={"host": host})


@pytest.mark.parametrize("host,peer", [("localhost:8000", "127.0.0.1"), ("127.0.0.1:8000", "127.0.0.1"),
                                       ("[::1]:8000", "::1"), ("localhost", "::1")])
def test_this_computer_is_served(app, host, peer):
    assert local(app, host, peer).get("/api/who").status_code == 200


@pytest.mark.parametrize("host,peer", [("soundisblue.example.com", "127.0.0.1"), ("localhost:8000", "192.168.1.20"),
                                       ("192.168.1.5:8000", "192.168.1.20")])
def test_another_device_or_a_public_name_is_refused(app, host, peer):
    response = local(app, host, peer).get("/api/who")
    assert response.status_code == 403
    body = response.json()
    assert body["code"] == "not_local" and "AUTH_MODE=dev" in body["detail"]
    assert local(app, host, peer).get("/api/public/who").status_code == 403


@pytest.mark.parametrize("header", ["Cf-Ray", "CF-Connecting-IP"])
def test_a_request_through_cloudflare_is_refused(app, header):
    assert local(app).get("/api/who", headers={header: "1"}).status_code == 403


def test_an_explicit_dev_mode_serves_other_devices(app, monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "dev")
    assert local(app, "192.168.1.5:8000", "192.168.1.20").get("/api/who").status_code == 200


def test_the_start_up_message_says_what_to_set(monkeypatch, capsys):
    monkeypatch.delenv("AUTH_MODE", raising=False)
    monkeypatch.setattr(access_service, "cf_configured", lambda: False)
    assert access_service.implicit_dev_mode()
    assert access_service.check_auth_config() == "dev"
    assert "AUTH_MODE=dev" in capsys.readouterr().err
    monkeypatch.setenv("AUTH_MODE", "dev")
    assert not access_service.implicit_dev_mode()
