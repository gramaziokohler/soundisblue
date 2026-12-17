"""Request bodies have a size limit on every route (config/body_limits.py, middleware/body_limit.py): refused with 413
"too_large" by a declared length before the app runs, and while a body without one streams in. The walk over the
routes of the real app is in tests/test_access_policy.py (it shares the probe of main.app)."""

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import BaseModel

from config import body_limits
from config.body_limits import BODY_LIMITS, body_limit
from config.constants import (
    BODY_LIMIT_DEFAULT_BYTES,
    BODY_LIMIT_PUBLIC_BYTES,
    MODEL_UPLOAD_PART_BYTES,
    SCENE_SAVE_MAX_BODY_BYTES,
)
from middleware.body_limit import BodyLimitMiddleware
from services.api_errors import ApiError, api_error_handler


def test_the_table_has_a_limit_and_a_reason_for_every_entry():
    for entry in BODY_LIMITS:
        assert entry.max_bytes > 0 and len(entry.reason) > 10, entry


def test_limits_by_route():
    assert body_limit("POST", "/api/public/client-diagnostics") <= BODY_LIMIT_PUBLIC_BYTES
    assert body_limit("GET", "/api/public/share/abc") == BODY_LIMIT_PUBLIC_BYTES
    assert body_limit("POST", "/api/projects") == BODY_LIMIT_DEFAULT_BYTES
    assert body_limit("PUT", "/api/projects/0123456789abcdef/scene") == SCENE_SAVE_MAX_BODY_BYTES
    assert body_limit("PUT", "/api/uploads/abc/parts/3") == MODEL_UPLOAD_PART_BYTES
    # A parameter is one segment: nothing longer matches an entry by accident
    assert body_limit("PUT", "/api/projects/a/b/scene") == BODY_LIMIT_DEFAULT_BYTES
    assert body_limit("GET", "/api/projects/0123456789abcdef/scene") == BODY_LIMIT_DEFAULT_BYTES


class Item(BaseModel):
    text: str


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(body_limits, "BODY_LIMIT_DEFAULT_BYTES", 1000)
    monkeypatch.setattr(body_limits, "_table", body_limits._compile(BODY_LIMITS))
    app = FastAPI()
    app.add_exception_handler(ApiError, api_error_handler)
    app.add_middleware(BodyLimitMiddleware)
    seen = []

    @app.post("/api/items")
    async def items(item: Item) -> dict:
        seen.append(item.text)
        return {"length": len(item.text)}

    @app.post("/api/raw")
    async def raw(request: Request) -> dict:
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
        return {"length": total}

    client = TestClient(app)
    client.seen = seen
    return client


def test_a_body_within_the_limit_passes(client):
    assert client.post("/api/items", json={"text": "x" * 500}).json() == {"length": 500}


def test_a_declared_length_above_the_limit_is_refused_before_the_route_runs(client):
    response = client.post("/api/items", json={"text": "x" * 5000})
    assert response.status_code == 413
    assert response.json()["code"] == "too_large" and "too large" in response.json()["detail"]
    assert client.seen == []


def test_a_streamed_body_without_a_length_is_cut_off(client):
    def chunks():
        for _ in range(20):
            yield b"y" * 100

    response = client.post("/api/raw", content=chunks())  # chunked: no Content-Length
    assert response.status_code == 413 and response.json()["code"] == "too_large"
    response = client.post("/api/items", content=chunks(), headers={"content-type": "application/json"})
    assert response.status_code == 413


def test_a_false_length_is_refused(client):
    response = client.post("/api/items", content=b'{"text": "x"}', headers={"content-length": "abc"})
    assert response.status_code in (400, 413)
