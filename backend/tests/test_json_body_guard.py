"""What a JSON body may hold (middleware/body_limit.JsonBodyGuard, utils/json_shape.py), checked in the raw bytes before
anything parses it: structure characters and nesting per route, one scene save per user at a time, bodies being
parsed sharing a budget, and validation errors (422) that never echo their input and never pile up by the million.

The peaks are measured with tracemalloc through the real middleware, FastAPI's parsing and validation and, for the
scene, the real save (services/project_scene_service.py), for the worst bodies the caps let through.
"""

import asyncio
import gc
import json
import threading
import time
import tracemalloc

import pytest
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from pydantic import BaseModel

from config import body_limits, constants
from config.body_limits import BODY_LIMITS, BodyLimit, body_limit, json_rule
from middleware import body_limit as guard_module
from middleware.body_limit import BodyLimitMiddleware, JsonBodyGuard
from services.api_errors import ApiError, api_error_handler, cap_validation_errors, validation_error_handler
from services.fair_gate import FairGate
from tests.test_project_scene import Env
from utils.json_shape import nesting_depth, structure_count

MB = 1024**2
# The largest real scene (dev PC, 2026-12-16): 4.2 MB on disk, 1.3 MB as the browser sends it, 106,480 structure
# characters, nested 11 deep.
LARGEST_REAL_COUNT = 106_480
LARGEST_REAL_DEPTH = 11
SCENE_PEAK_MAX = 300 * MB
OTHER_PEAK_MAX = 150 * MB


# ── the measures ─────────────────────────────────────────────────────────
def test_structure_and_depth_are_read_from_the_bytes():
    assert structure_count(b'{"a":[1,2,{"b":[]}]}') == 6
    assert nesting_depth(b'{"a":[1,2,{"b":[]}]}') == 4
    assert nesting_depth(b'{"a":"[[[[[[[[[[[[[["}') == 1  # brackets in strings are text
    assert nesting_depth(b'["\\"[[[[", [[]]]') == 3  # an escaped quote does not end the string
    assert nesting_depth(b'["]]]]]]]]]",' + b"[" * 100 + b"]" * 100 + b"]") == 101  # nor hides real brackets
    assert nesting_depth(b"") == 0


def test_the_caps_leave_room_for_real_scenes():
    assert constants.JSON_STRUCTURE_MAX_SCENE >= 8 * LARGEST_REAL_COUNT
    assert constants.JSON_DEPTH_MAX >= 4 * LARGEST_REAL_DEPTH
    # The default covers the longest lists other routes take: region ids, layers, mesh hashes
    assert constants.JSON_STRUCTURE_MAX_DEFAULT >= (constants.MODEL_REQUEST_MAX_REGION_IDS
                                                    + constants.MODEL_REQUEST_MAX_REGION_LAYERS)
    assert json_rule("PUT", "/api/projects/0123456789abcdef/scene").max_structure == constants.JSON_STRUCTURE_MAX_SCENE
    assert json_rule("PUT", "/api/projects/0123456789abcdef/scene").one_per_user
    assert json_rule("POST", "/api/projects").max_structure == constants.JSON_STRUCTURE_MAX_DEFAULT
    assert json_rule("POST", "/api/projects/0123456789abcdef/scene/audio") is None  # a file upload
    assert json_rule("PUT", "/api/uploads/abc/parts/1") is None


# ── the guard on a small app ─────────────────────────────────────────────
class Item(BaseModel):
    text: str


def small_app(monkeypatch, *, scene_structure=50, default_structure=20, depth=5):
    monkeypatch.setattr(body_limits, "JSON_STRUCTURE_MAX_DEFAULT", default_structure)
    monkeypatch.setattr(guard_module, "JSON_DEPTH_MAX", depth)
    monkeypatch.setattr(body_limits, "_table", body_limits._compile((
        BodyLimit("PUT", "/api/projects/{project_id}/scene", 100_000, "a scene", max_structure=scene_structure,
                  one_per_user=True),
        BodyLimit("POST", "/api/upload", 100_000, "a file", upload=True),
    )))
    monkeypatch.setattr(guard_module, "_one_per_user", FairGate(None, per_owner=1))
    monkeypatch.setattr(guard_module, "_parse_budget", FairGate(10**9))
    app = FastAPI()
    app.add_exception_handler(ApiError, api_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_middleware(JsonBodyGuard)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.user_hash = request.headers.get("x-user")
        return await call_next(request)

    app.add_middleware(BodyLimitMiddleware)
    app.state.seen = []
    app.state.release = threading.Event()

    @app.post("/api/items")
    async def items(item: Item) -> dict:
        return {"length": len(item.text)}

    @app.post("/api/anything")
    async def anything(body: dict) -> dict:
        return {"keys": len(body)}

    @app.put("/api/projects/{project_id}/scene")
    async def scene(project_id: str, body: dict, request: Request) -> dict:
        app.state.seen.append(request.headers.get("x-user"))
        if body.get("hold"):
            await asyncio.to_thread(app.state.release.wait, 10)
        return {"ok": True}

    @app.post("/api/upload")
    async def upload(request: Request) -> dict:
        return {"length": len(await request.body())}

    return app


@pytest.fixture
def app(monkeypatch):
    return small_app(monkeypatch)


def test_a_body_within_the_caps_reaches_the_route_unchanged(app):
    client = TestClient(app)
    assert client.post("/api/items", json={"text": "[[[,,,"}).json() == {"length": 6}
    assert client.post("/api/anything", json={"a": [1, 2, 3]}).json() == {"keys": 1}


@pytest.mark.parametrize("content_type", ["application/json", None, "text/plain", "multipart/form-data"])
def test_too_many_items_are_refused_before_parsing_whatever_the_content_type(app, content_type):
    body = json.dumps({"a": list(range(30))}).encode()  # 31 structure characters, the default allows 20
    headers = {"content-type": content_type} if content_type else {}
    response = TestClient(app).post("/api/anything", content=body, headers=headers)
    assert response.status_code == 413 and response.json()["code"] == "too_large"
    assert "too many items" in response.json()["detail"]


def test_the_scene_has_its_own_cap(app):
    client = TestClient(app)
    assert client.put("/api/projects/p/scene", json={"a": list(range(30))}).status_code == 200
    assert client.put("/api/projects/p/scene", json={"a": list(range(60))}).status_code == 413


def test_too_deep_a_body_is_refused(app):
    client = TestClient(app)
    deep = {"a": [[[[[[1]]]]]]}
    response = client.post("/api/anything", json=deep)
    assert response.status_code == 413 and "nested too deeply" in response.json()["detail"]
    assert client.post("/api/anything", json={"a": "[[[[[[[[[["}).status_code == 200


def test_a_file_upload_is_never_counted(app):
    body = b"[" * 1000 + b"," * 1000
    assert TestClient(app).post("/api/upload", content=body, headers={"content-type": "application/json"}).json() == {
        "length": 2000}


def test_a_streamed_body_is_still_cut_off_at_its_byte_limit(app):
    def chunks():
        for _ in range(20):
            yield b"x" * 10_000

    response = TestClient(app).put("/api/projects/p/scene", content=chunks())
    assert response.status_code == 413 and response.json()["code"] == "too_large"


def test_one_scene_save_per_user_the_second_waits_then_429(app, monkeypatch):
    monkeypatch.setattr(guard_module, "SCENE_SAVE_WAIT_S", 0.3)
    results = {}

    def first():
        results["first"] = TestClient(app).put("/api/projects/p/scene", json={"hold": True},
                                               headers={"x-user": "alice"}).status_code

    thread = threading.Thread(target=first)
    thread.start()
    deadline = time.monotonic() + 5
    while app.state.seen != ["alice"]:
        assert time.monotonic() < deadline
        time.sleep(0.01)
    started = time.monotonic()
    second = TestClient(app).put("/api/projects/p/scene", json={}, headers={"x-user": "alice"})
    assert second.status_code == 429 and second.json()["code"] == "rate_limited"
    assert time.monotonic() - started >= 0.3
    assert TestClient(app).put("/api/projects/p/scene", json={}, headers={"x-user": "bob"}).status_code == 200
    app.state.release.set()
    thread.join(10)
    assert results["first"] == 200
    assert TestClient(app).put("/api/projects/p/scene", json={}, headers={"x-user": "alice"}).status_code == 200


def test_a_waiting_save_goes_through_once_the_first_ends(app, monkeypatch):
    monkeypatch.setattr(guard_module, "SCENE_SAVE_WAIT_S", 5)
    codes = []

    def save(hold):
        codes.append(TestClient(app).put("/api/projects/p/scene", json={"hold": hold},
                                         headers={"x-user": "alice"}).status_code)

    first = threading.Thread(target=save, args=(True,))
    first.start()
    while not app.state.seen:
        time.sleep(0.01)
    second = threading.Thread(target=save, args=(False,))
    second.start()
    time.sleep(0.2)
    assert app.state.seen == ["alice"]  # waiting
    app.state.release.set()
    first.join(10)
    second.join(10)
    assert codes == [200, 200]


# ── validation errors ────────────────────────────────────────────────────
def test_a_validation_error_never_echoes_its_input(app):
    secret = "s3cret-" + "x" * 1000
    response = TestClient(app).post("/api/items", json={"text": 5, "other": secret, secret: 1})
    assert response.status_code == 422
    assert secret[:20] not in response.text
    (problem,) = response.json()["detail"]
    assert set(problem) == {"type", "loc", "msg"} and problem["loc"] == ["body", "text"]


def test_a_million_errors_are_answered_as_one(monkeypatch):
    cap_validation_errors()
    app = small_app(monkeypatch, default_structure=10**7)

    class Strings(BaseModel):
        items: list[str]

    @app.post("/api/strings")
    async def strings(body: Strings) -> dict:
        return {}

    body = ('{"items":[' + ",".join(["0"] * 300_000) + "]}").encode()
    response = TestClient(app).post("/api/strings", content=body, headers={"content-type": "application/json"})
    assert response.status_code == 422
    (problem,) = response.json()["detail"]
    assert problem["type"] == "too_many_errors" and "300,000" in problem["msg"]
    few = TestClient(app).post("/api/strings", json={"items": [0, 1]})
    assert [p["loc"] for p in few.json()["detail"]] == [["body", "items", 0], ["body", "items", 1]]


# ── the fair budget ──────────────────────────────────────────────────────
def test_the_budget_serves_waiting_users_in_turn():
    gate = FairGate(10)
    order = []

    async def run():
        await gate.acquire("hog", 10)  # everything in use

        async def ask(owner, n):
            async with gate.hold(owner, 4):
                order.append(f"{owner}{n}")
                await asyncio.sleep(0.01)

        tasks = [asyncio.create_task(ask("hog", n)) for n in range(3)]
        await asyncio.sleep(0)
        tasks.append(asyncio.create_task(ask("bob", 0)))
        await asyncio.sleep(0.01)
        gate.release("hog", 10)
        await asyncio.gather(*tasks)

    asyncio.run(run())
    assert order.index("bob0") < order.index("hog1")  # bob does not wait behind all of hog's
    assert gate.in_use() == 0


def test_the_gate_limits_one_owner_and_its_queue():
    from services.fair_gate import GateFull, GateTimeout

    gate = FairGate(2, per_owner=1, queue_per_owner=1)

    async def run():
        await gate.acquire("alice")
        waiting = asyncio.create_task(gate.acquire("alice"))
        await asyncio.sleep(0)
        with pytest.raises(GateFull):
            await gate.acquire("alice")
        assert await gate.acquire("bob") == 1  # alice holds one slot only
        assert not waiting.done()
        with pytest.raises(GateTimeout):
            await gate.acquire("carol", timeout=0.05)
        gate.release("alice", 1)
        await waiting
        waiting_cancelled = asyncio.create_task(gate.acquire("dave"))
        await asyncio.sleep(0)
        waiting_cancelled.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting_cancelled
        gate.release("alice", 1)
        gate.release("bob", 1)

    asyncio.run(run())
    assert gate.in_use() == 0


# ── peaks of the worst bodies the caps accept ────────────────────────────
async def _call(asgi, method: str, path: str, body: bytes, headers: list[tuple[bytes, bytes]]) -> int:
    """One request straight into the ASGI stack, the body in chunks like a server reads it."""
    step = 64 * 1024
    offsets = iter(range(0, len(body), step))
    status = {}

    async def receive():
        start = next(offsets, None)
        if start is None:
            await asyncio.sleep(3600)
        return {"type": "http.request", "body": body[start:start + step], "more_body": start + step < len(body)}

    async def send(message):
        if message["type"] == "http.response.start":
            status["code"] = message["status"]

    scope = {"type": "http", "method": method, "path": path, "raw_path": path.encode(), "query_string": b"",
             "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                         *headers],
             "client": ("127.0.0.1", 50000), "server": ("testserver", 80), "scheme": "http", "root_path": "",
             "http_version": "1.1"}
    await asgi(scope, receive, send)
    return status["code"]


def _peak(asgi, method, path, body, headers=()) -> tuple[int, int]:
    gc.collect()
    tracemalloc.start()
    try:
        status = asyncio.run(_call(asgi, method, path, body, list(headers)))
        return status, tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


def _items(n: int, unit: str) -> str:
    return "[" + ",".join([unit] * n) + "]"


def _scene(limit: int, cap: int) -> dict:
    """Bodies at the scene's caps: values that cost most per structure character, and text that costs most per byte."""
    def scene(fields: str) -> bytes:
        return ('{"soundscape_data":{"project_id":"x",' + fields + '},"base_revision":0}').encode()

    emoji = "\U0001F600"
    per_string = max(1, limit // cap - 8)
    return {
        "unique keys": scene('"analysis_state":{' + ",".join(f'"k{i}":0' for i in range(cap - 20)) + "}"),
        "small lists": scene('"analysis_state":{"a":' + _items(cap // 2 - 20, "[]") + "}"),
        "grid points": scene('"grid_listeners":[{"id":"","name":"","xSpacing":1,"ySpacing":1,"zOffset":1,'
                             '"selectedObjectIds":[],"points":' + _items(cap // 2 - 20, "[0]") + "}]"),
        "empty items": scene('"sound_configs":' + _items(cap // 2 - 20, '{"index":0}')),
        "invalid values": scene('"muted_sounds":' + _items(cap - 20, "0")),
        "one long text": scene('"analysis_state":{"s":"' + emoji + "a" * (limit - 200) + '"}'),
        "many texts": scene('"analysis_state":{"a":' + _items(min(cap - 20, limit // (per_string + 8)),
                                                               '"' + emoji + "a" * per_string + '"') + "}"),
    }


@pytest.fixture
def scene_env(tmp_path, monkeypatch):
    env = Env(tmp_path, monkeypatch)
    cap_validation_errors()
    env.app.middleware_stack = None  # built by the first request already
    env.app.add_exception_handler(RequestValidationError, validation_error_handler)
    env.app.add_middleware(JsonBodyGuard)
    env.app.user_middleware.reverse()  # JsonBodyGuard inside the identity, as in main.py
    env.app.add_middleware(BodyLimitMiddleware)
    env.app.middleware_stack = None
    return env


def test_the_worst_scene_bodies_stay_under_300_mb(scene_env):
    user = scene_env.client
    cookie = [(b"cookie", f"{constants.SESSION_COOKIE}={user.http.cookies.get(constants.SESSION_COOKIE)}".encode())]
    limit = body_limit("PUT", "/api/projects/0123456789abcdef/scene")
    assert limit <= 16 * MB
    asgi = scene_env.app.build_middleware_stack()
    peaks = {}
    for name, body in _scene(limit, constants.JSON_STRUCTURE_MAX_SCENE).items():
        assert len(body) <= limit and structure_count(body) <= constants.JSON_STRUCTURE_MAX_SCENE, name
        project_id = user.project()  # base_revision 0
        status, peak = _peak(asgi, "PUT", f"/api/projects/{project_id}/scene", body, cookie)
        assert status in (200, 422), (name, status)
        peaks[name] = (status, round(peak / MB))
    print("scene peaks (status, MB):", peaks)
    assert all(mb * MB < SCENE_PEAK_MAX for _, mb in peaks.values()), peaks


def test_the_worst_bodies_of_other_routes_stay_under_150_mb(monkeypatch):
    cap_validation_errors()
    app = FastAPI()
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_middleware(JsonBodyGuard)
    app.add_middleware(BodyLimitMiddleware)

    class Typed(BaseModel):
        ids: list[str] = []
        points: list[list[float]] = []

    @app.post("/api/typed")
    async def typed(body: Typed) -> dict:
        return {}

    @app.post("/api/free")
    async def free(body: dict) -> dict:
        return {}

    limit, cap = body_limit("POST", "/api/typed"), constants.JSON_STRUCTURE_MAX_DEFAULT
    emoji = "\U0001F600"
    bodies = {
        ("/api/free", "unique keys"): "{" + ",".join(f'"k{i}":0' for i in range(cap - 20)) + "}",
        ("/api/free", "small lists"): '{"a":' + _items(cap // 2 - 20, "{}") + "}",
        ("/api/typed", "points"): '{"points":' + _items(cap // 2 - 20, "[0]") + "}",
        ("/api/typed", "invalid values"): '{"ids":' + _items(cap - 20, "0") + "}",
        ("/api/free", "one long text"): '{"s":"' + emoji + "a" * (limit - 100) + '"}',
    }
    asgi = app.build_middleware_stack()
    peaks = {}
    for (path, name), text in bodies.items():
        body = text.encode()
        assert len(body) <= limit and structure_count(body) <= cap, name
        status, peak = _peak(asgi, "POST", path, body)
        assert status in (200, 422), (name, status)
        peaks[name] = (status, round(peak / MB))
    print("default-route peaks (status, MB):", peaks)
    assert all(mb * MB < OTHER_PEAK_MAX for _, mb in peaks.values()), peaks


def test_every_listed_json_route_is_measured_by_its_kind():
    """Routes listed with a larger limit than the default (the agents' reference images) are the exception the peak
    test does not cover: their images are data URIs of up to REFERENCE_IMAGE_MAX_BYTES each."""
    larger = sorted(e.path for e in BODY_LIMITS if not e.upload and e.max_bytes > constants.BODY_LIMIT_DEFAULT_BYTES
                    and "/scene" not in e.path)
    assert larger == ["/api/analyze-3dmodel", "/api/scenarist"]
