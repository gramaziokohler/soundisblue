"""POST /api/public/client-diagnostics — browser crash / emergency log (JSONL)."""

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import services.client_diagnostics_service as service_module
from routers import client_diagnostics


@pytest.fixture
def log_path(tmp_path, monkeypatch):
    path = tmp_path / "logs" / "client_diagnostics.jsonl"
    monkeypatch.setattr(service_module, "CLIENT_DIAGNOSTICS_LOG", path)
    return path


def _app() -> FastAPI:
    app = FastAPI()
    app.include_router(client_diagnostics.router)
    return app


@pytest.fixture
def client():
    """Behind nginx or the tunnel: the peer is this computer, which sets CF-Connecting-IP."""
    return TestClient(_app(), client=("127.0.0.1", 50000))


def _event(**overrides):
    event = {
        "kind": "crash",
        "page": "/share/abc",
        "share_id": "abc",
        "client_session_id": "s1",
        "occurred_at": "2026-11-20T12:00:00Z",
        "details": {"memoryMB": 1650},
    }
    event.update(overrides)
    return event


def test_appends_one_json_line_per_event(client, log_path):
    assert client.post("/api/public/client-diagnostics", json=_event()).status_code == 204
    assert client.post("/api/public/client-diagnostics", json=_event(kind="emergency")).status_code == 204
    lines = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines()]
    assert [line["kind"] for line in lines] == ["crash", "emergency"]
    assert lines[0]["share_id"] == "abc"
    assert lines[0]["details"] == {"memoryMB": 1650}


def test_rejects_unknown_kinds(client, log_path):
    assert client.post("/api/public/client-diagnostics", json=_event(kind="nope")).status_code == 422
    assert not log_path.exists()


def test_truncates_oversized_details(client, log_path):
    client.post("/api/public/client-diagnostics", json=_event(details={"blob": "x" * 40000}))
    line = json.loads(log_path.read_text(encoding="utf-8"))
    assert line["details"]["truncated"] is True


def test_rotates_past_the_size_cap(client, log_path, monkeypatch):
    monkeypatch.setattr(service_module, "CLIENT_DIAGNOSTICS_MAX_LOG_BYTES", 10)
    client.post("/api/public/client-diagnostics", json=_event())
    client.post("/api/public/client-diagnostics", json=_event(kind="emergency"))
    rotated = log_path.with_suffix(".jsonl.1")
    assert rotated.exists()
    assert json.loads(log_path.read_text(encoding="utf-8"))["kind"] == "emergency"


def test_a_client_flooding_the_log_gets_429_and_others_still_get_through(client, log_path, monkeypatch):
    from services.rate_limiter import ClientRateLimiter

    monkeypatch.setattr(client_diagnostics, "_limiter", ClientRateLimiter(per_client=2, overall=4, window_s=60))
    url = "/api/public/client-diagnostics"
    a, b, c = ({"CF-Connecting-IP": ip} for ip in ("1.1.1.1", "2.2.2.2", "3.3.3.3"))
    assert [client.post(url, json=_event(), headers=a).status_code for _ in range(3)] == [204, 204, 429]
    assert client.post(url, json=_event(), headers=b).status_code == 204
    assert client.post(url, json=_event(), headers=b).status_code == 204
    # Forged addresses do not help past the overall cap.
    assert client.post(url, json=_event(), headers=c).status_code == 429
    assert len(log_path.read_text(encoding="utf-8").splitlines()) == 4


def test_the_window_frees_a_client_again():
    from services.rate_limiter import ClientRateLimiter

    now = [0.0]
    limiter = ClientRateLimiter(per_client=1, overall=10, window_s=60, clock=lambda: now[0])
    assert limiter.allow("a") and not limiter.allow("a")
    now[0] = 61.0
    assert limiter.allow("a")


def test_the_limiter_forgets_the_oldest_clients_beyond_its_size():
    from services.rate_limiter import ClientRateLimiter

    limiter = ClientRateLimiter(per_client=1, overall=100, window_s=60, max_clients=2)
    assert limiter.allow("a") and limiter.allow("b") and limiter.allow("c")
    assert len(limiter._clients) == 2


def test_a_visitor_reaching_the_server_directly_cannot_choose_its_address(log_path, monkeypatch):
    from services.rate_limiter import ClientRateLimiter

    monkeypatch.setattr(client_diagnostics, "_limiter", ClientRateLimiter(per_client=2, overall=100, window_s=60))
    direct = TestClient(_app(), client=("203.0.113.9", 50000))
    url = "/api/public/client-diagnostics"
    codes = [direct.post(url, json=_event(), headers={"CF-Connecting-IP": f"10.0.0.{i}"}).status_code
             for i in range(3)]
    assert codes == [204, 204, 429]


def _nested(depth: int) -> dict:
    node: dict = {"leaf": 1}
    for _ in range(depth):
        node = {"child": node}
    return node


def test_details_nested_too_deep_or_too_many_are_replaced_by_a_marker(client, log_path):
    url = "/api/public/client-diagnostics"
    assert client.post(url, json=_event(details=_nested(200))).status_code == 204
    assert client.post(url, json=_event(details={"values": list(range(5000))})).status_code == 204
    assert client.post(url, json=_event(details=_nested(3))).status_code == 204
    lines = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines()]
    assert lines[0]["details"]["truncated"] is True and lines[1]["details"]["truncated"] is True
    assert lines[2]["details"] == _nested(3)
