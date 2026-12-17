"""/api/library: the BBC library routes serve only a request that has a space (a signed-in or identified user)."""

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from routers import library_search


@pytest.fixture
def client(monkeypatch):
    calls = []
    monkeypatch.setattr(library_search, "search_sounds", lambda prompt, n: calls.append(prompt) or [])
    monkeypatch.setattr(library_search, "download_sound", lambda location, path: calls.append(location) or False)
    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):  # stands in for middleware/session.py
        request.state.session_id = request.headers.get("x-test-space", "")
        return await call_next(request)

    app.include_router(library_search.router)
    client = TestClient(app)
    client.calls = calls
    return client


@pytest.mark.parametrize("path, body", [
    ("/api/library/search", {"prompt": "rain"}),
    ("/api/library/download", {"location": "07001001", "description": "rain"}),
])
def test_a_request_without_a_space_is_refused_before_the_library_is_asked(client, path, body):
    assert client.post(path, json=body).status_code == 401
    assert client.calls == []
    assert client.post(path, json=body, headers={"x-test-space": "a" * 32}).status_code in (200, 404)
    assert len(client.calls) == 1
