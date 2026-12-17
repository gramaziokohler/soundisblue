# backend/tests/test_projects_api.py
"""Routes over the model store: projects, chunked uploads, geometry, versions, storage and the event stream.

Everything runs on a temporary data root and database, with fakeredis as the queue and the event channel. ``Env.work``
plays the CPU worker: it leases the queued job and runs the real import function in this process.
"""

import asyncio
import hashlib
import json
import struct
import threading
import time
from contextlib import contextmanager
from functools import partial
from types import SimpleNamespace

import fakeredis
import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError

import middleware.session as session
from config import constants
from config.constants import (
    MODEL_MAX_FILE_BYTES,
    MODEL_SIMULATION_VARIANT,
    MODEL_STORAGE_LIMIT_BYTES,
    MODEL_UPLOAD_PART_BYTES,
    QUEUE_CPU_LIGHT,
    SOUNDSCAPE_JSON_FILENAME,
)
from routers import projects, storage
from services import finished_simulations, model_import_worker, paths, project_events, project_service, upload_sessions
from services.api_errors import ApiError, api_error_handler
from services.job_store import AsyncJobStore, WorkerJobStore
from services.metadata_store import MetadataStore
from services.model_use import open_model_store
from services.model_version_impact_service import ModelVersionImpactService
from services.project_events import ProjectEvents
from services.project_service import ProjectService
from services.upload_sessions import UploadSessions
from tests.fixtures.models.builders import obj_text

PART = 20  # bytes per part, so that a tiny .obj needs several
GB = 1024**3


class Env:
    """The API on temporary storage, and the stand-in for the CPU worker."""

    def __init__(self, root, monkeypatch):
        self.root, self.monkeypatch = root, monkeypatch
        self.metadata = MetadataStore(str(root / "app.db"))
        self.metadata.init_db()
        self.server = fakeredis.FakeServer()
        self.queue = WorkerJobStore(client=self.redis())
        self.store = open_model_store(self.metadata, self.queue)
        self.limit(MODEL_STORAGE_LIMIT_BYTES)
        self.events = self.new_events()
        self.app = self.build_app()

    def redis(self):
        return fakeredis.FakeRedis(server=self.server, decode_responses=True)

    def async_redis(self):
        return fakeredis.aioredis.FakeRedis(server=self.server, decode_responses=True)

    def new_events(self) -> ProjectEvents:
        return ProjectEvents(publisher=self.redis(), subscriber=self.async_redis())

    def build_app(self) -> FastAPI:
        self.jobs = AsyncJobStore(client=self.async_redis())
        uploads = UploadSessions(self.metadata, self.store, self.jobs)
        service = ProjectService(self.metadata, self.store, self.events)
        impact = ModelVersionImpactService(model_store=self.store)
        projects.init_projects_router(service, self.store, uploads, self.events, impact)
        storage.init_storage_router(self.store)
        app = FastAPI()
        app.add_middleware(session.SessionMiddleware)
        app.add_exception_handler(ApiError, api_error_handler)  # as main.py
        app.include_router(projects.router)
        app.include_router(storage.router)
        return app

    def limit(self, limit_bytes: int) -> None:
        """Another storage limit, in the API and in the worker."""
        self.store._limit_bytes = limit_bytes
        self.monkeypatch.setattr(
            model_import_worker, "open_model_store", partial(open_model_store, jobs=self.queue, limit_bytes=limit_bytes))

    def work(self) -> dict:
        """Run the one queued import job as the CPU worker does; returns its result file."""
        job = self.queue.lease([QUEUE_CPU_LIGHT], timeout=1)
        assert job is not None and job.payload["variant"] == "model_import"
        files = {name: str(self.root / f"{name}.json") for name in ("progress_file", "result_file")}
        model_import_worker.run_model_import(**job.payload["kwargs"], **files)
        outcome = json.loads((self.root / "result_file.json").read_text(encoding="utf-8"))
        if outcome["type"] == "done":
            self.queue.complete(job.job_id, outcome["result"])
        else:
            self.queue.fail(job.job_id, outcome["message"])
        return outcome

    def queued(self) -> int:
        return self.redis().llen(QUEUE_CPU_LIGHT)

    def simulated_on(self, revision: int, project_id: str) -> None:
        """Alice's saved scene holds a run on this revision: deleting the version then keeps its manifest."""
        scene = paths.project_dir(self.space("alice"), project_id) / SOUNDSCAPE_JSON_FILENAME
        scene.write_text(json.dumps({"simulation_configs": [{"simulated_revision": revision}]}), encoding="utf-8")

    def files(self) -> set[str]:
        return {p.relative_to(self.root).as_posix() for p in self.root.rglob("*") if p.is_file()}

    def space(self, cookie: str) -> str:
        user = self.metadata.get_or_create_user(f"anon+{cookie}@local")
        return self.metadata.ensure_space_id(user["user_hash"])


class User:
    """One identity's calls, each asserted to answer with the expected status."""

    def __init__(self, env: Env, client: TestClient):
        self.env, self.client = env, client

    def call(self, method: str, path: str, status: int = 200, **kwargs):
        response = self.client.request(method, path, **kwargs)
        assert response.status_code == status, response.text
        return response

    def json(self, method: str, path: str, status: int = 200, **kwargs):
        return self.call(method, path, status, **kwargs).json()

    def project(self, name="Hall") -> str:
        return self.json("POST", "/api/projects", 201, json={"name": name})["project_id"]

    def start(self, content: bytes, file_name="hall.obj", project_id=None, status=201) -> dict:
        body = {"kind": "model", "file_name": file_name, "size": len(content), "project_id": project_id}
        return self.json("POST", "/api/uploads", status, json=body)

    def put(self, upload_id: str, n: int, body: bytes, status=200) -> dict:
        return self.json("PUT", f"/api/uploads/{upload_id}/parts/{n}", status, content=body)

    def send_parts(self, content: bytes, file_name="hall.obj", project_id=None) -> str:
        upload = self.start(content, file_name, project_id)
        for n in range(upload["n_parts"]):
            self.put(upload["upload_id"], n, part(content, n))
        return upload["upload_id"]

    def complete(self, upload_id: str, status=200) -> dict:
        return self.json("POST", f"/api/uploads/{upload_id}/complete", status)

    def upload(self, content: bytes, project_id=None) -> dict:
        """A whole upload including the job; returns the job's result."""
        self.complete(self.send_parts(content, project_id=project_id))
        outcome = self.env.work()
        assert outcome["type"] == "done", outcome
        return outcome["result"]


def part(content: bytes, n: int) -> bytes:
    return content[n * PART:(n + 1) * PART]


def obj(*objects) -> bytes:
    return obj_text(*objects).encode()


ONE = obj(("Walls", "north", 0))
TWO = obj(("Walls", "north", 0), ("Walls", "south", 5))
EDITED = obj(("Walls", "north", 1), ("Walls", "south", 5), ("Seats", "chair", 9))


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(paths, "TEMP_UPLOADS_DIR", str(tmp_path / "uploads"))
    monkeypatch.setattr(upload_sessions, "MODEL_UPLOAD_PART_BYTES", PART)
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", lambda: 100 * GB)
    monkeypatch.setattr(MetadataStore.__init__, "__defaults__", (str(tmp_path / "app.db"),))
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    env = Env(tmp_path, monkeypatch)
    monkeypatch.setattr(session, "metadata_store", env.metadata)
    monkeypatch.setattr(model_import_worker, "ProjectEvents", env.new_events)
    yield env
    env.metadata.close()


@pytest.fixture
def alice(env):
    with TestClient(env.app, cookies={session.SESSION_COOKIE: "alice"}) as client:
        yield User(env, client)


@pytest.fixture
def bob(env, alice):
    # Not entered: the app's Redis client belongs to alice's event loop, and bob never gets as far as Redis.
    return User(env, TestClient(env.app, cookies={session.SESSION_COOKIE: "bob"}))


@pytest.fixture
def published(env):
    """Call it for the events published on any project channel since the last call: (project_id, event, data)."""
    pubsub = env.redis().pubsub()
    pubsub.psubscribe("project-events:*")

    def read() -> list[tuple[str, str, dict]]:
        found = []
        while message := pubsub.get_message():
            if message["type"] == "pmessage":
                payload = json.loads(message["data"])
                found.append((message["channel"].split(":")[1], payload["event"], payload["data"]))
        return found

    return read


# ── uploads: parts ───────────────────────────────────────────────────────
def test_parts_out_of_order_and_resumed(env, alice):
    upload = alice.start(TWO)
    upload_id, n_parts = upload["upload_id"], upload["n_parts"]
    assert upload["chunk_bytes"] == PART and n_parts == -(-len(TWO) // PART) >= 3

    last = n_parts - 1
    alice.put(upload_id, last, part(TWO, last))
    assert alice.put(upload_id, 0, b"x" * PART)["received"] == [0, last]
    alice.put(upload_id, 0, part(TWO, 0))  # sent again: replaces the first try

    refusal = alice.complete(upload_id, 409)
    assert "parts" in refusal["detail"] and env.queued() == 0 and alice.json("GET", "/api/projects") == []

    status = alice.json("GET", f"/api/uploads/{upload_id}")  # what a reloaded client asks
    assert status["received"] == [0, last] and status["job_id"] is None
    for n in reversed(range(1, last)):
        alice.put(upload_id, n, part(TWO, n))

    done = alice.complete(upload_id)
    assert (done["position"], done["total"]) == (1, 1) and done["job_id"]
    result = env.work()["result"]
    assert result["status"] == "committed" and result["project_id"] == done["project_id"]
    (project,) = alice.json("GET", "/api/projects")
    assert (project["name"], project["model_revision"]) == ("hall", 1)
    assert env.store.source_file(env.space("alice"), project["project_id"]).read_bytes() == TWO


@pytest.mark.parametrize("name", [
    "../../../evil.obj", "..\\..\\evil.obj", "C:\\Windows\\evil.obj", "/etc/evil.obj", "\\\\host\\share\\evil.obj",
    "evil:b\u0000\u202e.OBJ", "evil" * 40 + ".obj",
])
def test_the_file_name_is_never_a_path(env, alice, name):
    before = env.files()
    upload_id = alice.send_parts(ONE, name)
    folder = f"uploads/{env.space('alice')}/{upload_id}/"
    new = {f for f in env.files() - before if not f.startswith("app.db")}
    assert new and all(f.startswith(folder) for f in new)
    project_id = alice.complete(upload_id)["project_id"]
    assert env.work()["type"] == "done"
    assert not [f for f in env.files() if "evil" in f]
    stored = alice.json("GET", f"/api/projects/{project_id}/model")["source"]["file_name"]
    assert "evil" in stored and not set(stored) & set("/\\\u0000\u202e")


@pytest.mark.parametrize("name", ["hall.exe", "hall", ".3dm", "hall.3dm/", "hall.3dm.zip", "..", "hall.3dm:evil"])
def test_other_extensions_are_refused(env, alice, name):
    detail = alice.start(ONE, name, status=415)["detail"]
    assert ".3dm" in detail and not (env.root / "uploads").exists()


def test_sizes_are_enforced(alice, monkeypatch):
    def start(size, status):
        return alice.json("POST", "/api/uploads", status, json={"kind": "model", "file_name": "a.obj", "size": size})

    start(MODEL_MAX_FILE_BYTES + 1, 413)
    start(0, 422)
    with monkeypatch.context() as real:
        real.setattr(upload_sessions, "MODEL_UPLOAD_PART_BYTES", MODEL_UPLOAD_PART_BYTES)
        assert start(MODEL_MAX_FILE_BYTES, 201)["n_parts"] == 32

    upload_id = alice.start(b"x" * (PART + 10))["upload_id"]
    alice.put(upload_id, 0, b"x" * (PART + 1), 413)
    alice.put(upload_id, 1, b"x" * 11, 413)  # more than was declared in total
    alice.put(upload_id, 1, b"x" * 9, 400)  # cut off
    alice.put(upload_id, 2, b"x", 400)  # there are only two parts
    alice.put(upload_id, -1, b"x", 400)
    assert alice.json("GET", f"/api/uploads/{upload_id}")["received"] == []


def test_a_part_without_a_declared_length_is_cut_off(alice):
    upload_id = alice.start(ONE)["upload_id"]
    chunks = (b"x" * 10 for _ in range(100))
    alice.call("PUT", f"/api/uploads/{upload_id}/parts/0", 413, content=chunks)
    assert alice.json("GET", f"/api/uploads/{upload_id}")["received"] == []


def test_uploads_are_private(alice, bob):
    upload_id = alice.start(ONE)["upload_id"]
    bob.call("GET", f"/api/uploads/{upload_id}", 404)
    bob.put(upload_id, 0, part(ONE, 0), 404)
    bob.complete(upload_id, 404)
    for bad in ("0" * 32, "A" * 32, "x", "..%5c..%5cx"):
        alice.call("GET", f"/api/uploads/{bad}", 404)
        alice.call("PUT", f"/api/uploads/{bad}/parts/0", 404, content=b"x")
        alice.complete(bad, 404)


def test_discard_removes_the_upload_only(env, alice, bob):
    kept, upload_id = alice.send_parts(ONE), alice.send_parts(TWO)
    folder = env.root / "uploads" / env.space("alice")
    bob.call("DELETE", f"/api/uploads/{upload_id}", 404)
    assert (folder / upload_id).is_dir()
    assert alice.call("DELETE", f"/api/uploads/{upload_id}", 204).content == b""
    assert [p.name for p in folder.iterdir()] == [kept]
    for gone in (upload_id, "0" * 32, "x", "..%5c..%5cx"):
        alice.call("DELETE", f"/api/uploads/{gone}", 404)
    alice.put(upload_id, 0, part(TWO, 0), 404)
    alice.complete(kept)
    assert env.work()["type"] == "done"


def test_discard_waits_for_the_job(env, alice):
    upload_id = alice.send_parts(ONE)
    alice.complete(upload_id)
    assert "import" in alice.json("DELETE", f"/api/uploads/{upload_id}", 409)["detail"]  # queued
    job = env.queue.lease([QUEUE_CPU_LIGHT], timeout=1)
    alice.call("DELETE", f"/api/uploads/{upload_id}", 409)  # running
    env.queue.fail(job.job_id, "boom")
    alice.call("DELETE", f"/api/uploads/{upload_id}", 204)
    assert not (env.root / "uploads" / env.space("alice") / upload_id).exists()


def test_discard_after_needs_space(env, alice):
    env.limit(10)
    upload_id = alice.send_parts(ONE)
    alice.complete(upload_id)
    assert env.work()["result"]["status"] == "needs_space"
    alice.call("DELETE", f"/api/uploads/{upload_id}", 204)
    assert not [f for f in env.files() if f.startswith("uploads/")]
    alice.complete(upload_id, 404)


def test_a_full_space_or_disk_refuses_the_upload(env, alice, monkeypatch):
    project_id = alice.upload(ONE)["project_id"]
    env.limit(alice.json("GET", "/api/storage")["used_bytes"])
    assert "storage" in alice.start(ONE, project_id=project_id, status=507)["detail"].lower()
    env.limit(GB)
    upload_id = alice.start(ONE)["upload_id"]
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", lambda: 19 * GB)
    assert "disk" in alice.start(ONE, status=503)["detail"].lower()
    alice.put(upload_id, 0, part(ONE, 0), 503)


def test_a_space_has_a_limited_number_of_open_uploads(env, alice, bob, monkeypatch):
    monkeypatch.setattr(upload_sessions, "UPLOADS_OPEN_PER_SPACE_MAX", 2)
    first = alice.start(ONE)["upload_id"]
    alice.start(TWO)
    detail = alice.start(ONE, status=503)["detail"]
    assert "cancel" in detail.lower() and "24 h" in detail
    assert len(list((env.root / "uploads" / env.space("alice")).iterdir())) == 2
    bob.start(ONE)  # another space is not concerned
    alice.call("DELETE", f"/api/uploads/{first}", 204)
    alice.start(ONE)  # a cancelled upload gives its place back


def test_the_open_uploads_of_a_space_have_a_limited_total_size(env, alice, monkeypatch):
    monkeypatch.setattr(upload_sessions, "UPLOADS_OPEN_PER_SPACE_MAX_BYTES", len(TWO) + len(ONE))
    first = alice.start(TWO)["upload_id"]
    alice.start(ONE)
    detail = alice.start(ONE, status=503)["detail"]
    assert "cancel" in detail.lower() and "24 h" in detail
    alice.call("DELETE", f"/api/uploads/{first}", 204)
    alice.start(TWO)


# ── uploads: complete ────────────────────────────────────────────────────
def test_complete_twice_enqueues_one_job(env, alice):
    upload_id = alice.send_parts(ONE)
    first = alice.complete(upload_id)
    alice.complete(upload_id, 409)
    assert env.queued() == 1
    status = alice.json("GET", f"/api/uploads/{upload_id}")  # how a client that lost the answer finds the job
    assert (status["job_id"], status["project_id"]) == (first["job_id"], first["project_id"])
    alice.put(upload_id, 0, part(ONE, 0), 409)  # the file the job reads does not change any more

    job = env.queue.lease([QUEUE_CPU_LIGHT], timeout=1)
    alice.complete(upload_id, 409)  # running
    env.queue.fail(job.job_id, "boom")
    again = alice.complete(upload_id)
    assert again["job_id"] != first["job_id"] and again["project_id"] == first["project_id"]
    assert env.work()["result"]["revision"] == 1
    alice.complete(upload_id, 404)  # committed: the upload is over
    assert len(alice.json("GET", "/api/projects")) == 1


def test_simultaneous_completes_enqueue_one_job(env, alice):
    upload_id = alice.send_parts(ONE)
    statuses = []

    def complete():
        statuses.append(alice.client.post(f"/api/uploads/{upload_id}/complete").status_code)

    threads = [threading.Thread(target=complete) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(statuses) == [200] + [409] * 5
    assert env.queued() == 1 and len(alice.json("GET", "/api/projects")) == 1


def test_the_queue_being_down_loses_nothing(env, alice, monkeypatch):
    upload_id = alice.send_parts(ONE)

    async def down(*args, **kwargs):
        raise RedisConnectionError("refused")

    with monkeypatch.context() as broken:
        broken.setattr(env.jobs, "enqueue", down)
        alice.complete(upload_id, 503)
    alice.complete(upload_id)
    assert env.work()["type"] == "done" and len(alice.json("GET", "/api/projects")) == 1


def test_a_project_deleted_meanwhile_stops_the_upload(env, alice):
    project_id = alice.project()
    upload_id = alice.send_parts(ONE, project_id=project_id)
    alice.call("DELETE", f"/api/projects/{project_id}")
    alice.complete(upload_id, 404)
    assert env.queued() == 0


def test_needs_space_then_free_then_complete(env, alice, published):
    old = alice.upload(obj(*[("Walls", f"o{i}", i * 5) for i in range(20)]))["project_id"]
    used = alice.json("GET", "/api/storage")["used_bytes"]
    env.limit(used + 10)
    published()

    upload_id = alice.send_parts(TWO)
    target = alice.complete(upload_id)["project_id"]
    result = env.work()["result"]
    assert result["status"] == "needs_space" and result["project_id"] == target and published() == []
    assert result["needed_bytes"] + result["used_bytes"] > result["limit_bytes"] == used + 10

    freed = alice.json("POST", "/api/storage/free", json={"project_ids": [old]})["freed_bytes"]
    assert freed == used
    assert alice.complete(upload_id)["project_id"] == target  # no part was sent again
    assert env.work()["result"]["status"] == "committed"
    assert [p["project_id"] for p in alice.json("GET", "/api/projects")] == [target]


# ── projects ─────────────────────────────────────────────────────────────
def test_project_life(env, alice):
    project = alice.json("POST", "/api/projects", 201, json={"name": "  Hall  "})
    assert project["name"] == "Hall" and project["model_revision"] is None
    path = f"/api/projects/{project['project_id']}"
    alice.call("GET", f"{path}/model", 404)  # no model yet

    changed = alice.json("PATCH", path, json={"import_units": "cm", "import_up_axis": "y"})
    assert (changed["name"], changed["import_units"], changed["import_up_axis"]) == ("Hall", "cm", "y")
    changed = alice.json("PATCH", path, json={"name": "Foyer", "import_units": None})
    assert (changed["name"], changed["import_units"], changed["import_up_axis"]) == ("Foyer", None, "y")
    for bad in ({"import_units": "parsec"}, {"import_up_axis": "x"}, {"name": " "}, {"name": None},
                {"name": "x" * 1000}, {"space_id": "a" * 32}):
        alice.call("PATCH", path, 422, json=bad)

    alice.upload(ONE, project["project_id"])
    folder = env.root / "projects" / env.space("alice") / project["project_id"]
    assert folder.is_dir()
    assert alice.json("DELETE", path)["freed_bytes"] > 0
    assert not folder.exists() and alice.json("GET", "/api/projects") == []
    alice.call("DELETE", path, 404)


def test_import_options_reach_the_job(alice):
    project_id = alice.project()
    alice.json("PATCH", f"/api/projects/{project_id}", json={"import_units": "cm"})
    alice.upload(ONE, project_id)
    assert alice.json("GET", f"/api/projects/{project_id}/model")["source"]["units"] == "cm"


def test_another_space_gets_404_everywhere(env, alice, bob):
    project_id = alice.upload(ONE)["project_id"]
    alice.upload(TWO, project_id)
    mesh = alice.json("GET", f"/api/projects/{project_id}/model")["objects"][0]["mesh"]
    before = {f for f in env.files() if f.startswith("projects")}
    calls = [
        ("PATCH", "", {"json": {"name": "Mine"}}), ("DELETE", "", {}), ("GET", "/model", {}),
        ("GET", "/model?revision=1", {}), ("POST", "/model/meshes", {"json": {"hashes": [mesh]}}),
        ("GET", "/model/versions", {}), ("POST", "/model/versions/1/restore", {}),
        ("DELETE", "/model/versions/1", {}), ("GET", "/events", {}),
        ("POST", "/model/impact", {"json": impact_request(1, 2)}), ("POST", "/model/reimport", {"json": {}}),
    ]
    prefix = "/api/projects/{project_id}"
    covered = {(method, route.path.removeprefix(prefix).replace("{version}", "1"))
               for route in projects.router.routes if route.path.startswith(prefix) for method in route.methods}
    assert covered == {(method, path.split("?")[0]) for method, path, _ in calls}  # a new route belongs in the list
    for target, user in ((project_id, bob), ("0" * 16, alice), ("A" * 16, alice), ("..%5c..", alice)):
        for method, path, kwargs in calls:
            user.call(method, f"/api/projects/{target}{path}", 404, **kwargs)
    bob.start(ONE, project_id=project_id, status=404)
    for body in ({"project_ids": [project_id]}, {"versions": [{"project_id": project_id, "version": 1}]}):
        for dry_run in (True, False):
            bob.call("POST", "/api/storage/free", 404, json={**body, "dry_run": dry_run})
    assert bob.json("GET", "/api/projects") == [] and bob.json("GET", "/api/storage")["projects"] == []
    assert before == {f for f in env.files() if f.startswith("projects")}


def test_no_response_names_the_space(env, alice):
    upload_id = alice.send_parts(ONE)
    texts = [alice.call("GET", f"/api/uploads/{upload_id}").text, json.dumps(alice.complete(upload_id))]
    project_id = env.work()["result"]["project_id"]
    alice.upload(TWO, project_id)
    for path in ("/api/projects", f"/api/projects/{project_id}/model", f"/api/projects/{project_id}/model/versions",
                 "/api/storage"):
        texts.append(alice.call("GET", path).text)
    assert not [t for t in texts if env.space("alice") in t or "space_id" in t]


def test_without_an_identity_there_is_no_space(env, alice, monkeypatch):
    def broken(*args):
        raise RuntimeError("no database")

    monkeypatch.setattr(env.metadata, "get_or_create_user", broken)
    alice.call("GET", "/api/projects", 503)


# ── geometry ─────────────────────────────────────────────────────────────
def frames(body: bytes) -> dict[str, bytes]:
    found, offset = {}, 0
    while offset < len(body):
        (length,) = struct.unpack_from("<I", body, offset + 16)
        found[body[offset:offset + 16].hex()] = body[offset + 20:offset + 20 + length]
        offset += 20 + length
    assert offset == len(body)
    return found


def test_manifest_and_meshes(alice):
    project_id = alice.upload(TWO)["project_id"]
    alice.upload(EDITED, project_id)
    path = f"/api/projects/{project_id}/model"
    head, first = alice.json("GET", path), alice.json("GET", f"{path}?revision=1")
    assert (head["revision"], first["revision"], len(head["objects"]), len(first["objects"])) == (2, 1, 3, 2)
    for revision, status in ((3, 404), (0, 422), (10**30, 422)):
        alice.call("GET", f"{path}?revision={revision}", status)

    hashes = list(dict.fromkeys(o["mesh"] for m in (head, first) for o in m["objects"]))  # both can be opened
    response = alice.call("POST", f"{path}/meshes", json={"hashes": hashes + hashes[:1]})
    blobs = frames(response.content)
    assert list(blobs) == hashes
    assert all(hashlib.sha256(blob).hexdigest()[:32] == h for h, blob in blobs.items())


def test_meshes_of_another_project_are_refused(env, alice):
    mine = alice.upload(ONE)["project_id"]
    other = alice.upload(EDITED)["project_id"]
    own = alice.json("GET", f"/api/projects/{mine}/model")["objects"][0]["mesh"]
    foreign = next(o["mesh"] for o in alice.json("GET", f"/api/projects/{other}/model")["objects"] if o["mesh"] != own)
    # Even a blob that lies in the project's folder: only a manifest makes it readable.
    blob = env.store.read_blobs(env.space("alice"), other, [foreign])
    env.store.write_blobs(env.space("alice"), mine, blob)
    path = f"/api/projects/{mine}/model/meshes"
    alice.call("POST", path, 404, json={"hashes": [own, foreign]})
    for bad in ([], ["../x"], [own + "0"], ["G" * 32]):
        alice.call("POST", path, 422, json={"hashes": bad})


def test_mesh_responses_are_capped(alice, monkeypatch):
    project_id = alice.upload(EDITED)["project_id"]
    path = f"/api/projects/{project_id}/model"
    hashes = list(dict.fromkeys(o["mesh"] for o in alice.json("GET", path)["objects"]))

    def ask(wanted) -> dict[str, bytes]:
        return frames(alice.call("POST", f"{path}/meshes", json={"hashes": wanted}).content)

    sizes = {h: len(blob) + 20 for h, blob in ask(hashes).items()}
    assert len(hashes) >= 2
    both = sizes[hashes[0]] + sizes[hashes[1]]
    for cap, expected in ((both, 2), (both - 1, 1), (1, 1)):  # a mesh above the cap still arrives, alone
        monkeypatch.setattr(project_service, "MODEL_MESH_BATCH_BYTES", cap)
        assert list(ask(hashes)) == hashes[:expected]


# ── versions and storage ─────────────────────────────────────────────────
def test_versions_restore_and_delete(env, alice, published, monkeypatch):
    monkeypatch.setattr(finished_simulations, "TEMP_FINISHED_SIMULATIONS_DIR", str(env.root / "finished"))
    project_id = alice.upload(ONE)["project_id"]
    alice.upload(EDITED, project_id)
    path = f"/api/projects/{project_id}/model/versions"
    assert [(v["version"], v["source_kind"]) for v in alice.json("GET", path)] == [(2, "upload"), (1, "upload")]
    alice.call("POST", f"{path}/2/restore", 409)
    alice.call("POST", f"{path}/7/restore", 404)
    published()

    restored = alice.json("POST", f"{path}/1/restore")
    assert (restored["version"], restored["revision"], restored["source_kind"]) == (3, 3, "restore")
    assert published() == [(project_id, "model.revision", {
        "revision": 3, "source_kind": "restore", "n_added": 0, "n_changed": 1, "n_removed": 2})]

    alice.call("DELETE", f"{path}/3", 409)  # the latest
    assert alice.json("DELETE", f"{path}/2")["freed_bytes"] > 0
    alice.call("POST", f"{path}/2/restore", 404)  # no simulation ran on it: nothing of it is left
    run = {"variant": MODEL_SIMULATION_VARIANT, "kwargs": {
        "space_id": env.space("alice"), "project_id": project_id, "model_revision": 1}}
    finished_simulations.write_record("job", "pyroomacoustics", "ws", run, None, {})
    alice.json("DELETE", f"{path}/1")
    alice.call("POST", f"{path}/1/restore", 410)
    alice.call("DELETE", f"{path}/1", 410)
    assert published() == []  # the head did not move
    assert [(v["version"], v["geometry_deleted"]) for v in alice.json("GET", path)] == [(3, False), (1, True)]


def impact_request(a: int, b: int, **changes) -> dict:
    return {"from_revision": a, "to_revision": b, "tolerance": {"distance_m": 0.05, "angle_deg": 1, "area_ratio": 0.02},
            **changes}


def test_impact_between_two_revisions(env, alice):
    project_id = alice.upload(TWO)["project_id"]
    alice.upload(EDITED, project_id)  # north moved by 1 m, a chair added
    path = f"/api/projects/{project_id}/model"
    point = {"id": "receiver:r1", "position": [500, 500, 1]}

    report = alice.json("POST", f"{path}/impact", json=impact_request(1, 2, points=[point]))
    assert (report["from_revision"], report["to_revision"], report["measured"]) == (1, 2, True)
    assert {o["name"]: o["status"] for o in report["objects"]} == {"north": "changed", "chair": "added"}
    assert report["counts"] == report["region_counts"]  # no region: the whole model
    assert report["placements"] == [
        {"id": "receiver:r1", "status": "outside", "object_name": None, "object_key": None}]

    seats = {"whole_model": False, "ids": [], "layers": ["Seats"]}
    scoped = alice.json("POST", f"{path}/impact", json=impact_request(1, 2, region=seats))
    assert scoped["region_counts"] == {"changed": 0, "added": 1, "removed": 0, "below_tolerance": 0}

    env.simulated_on(1, project_id)
    alice.call("DELETE", f"{path}/versions/1")  # only the manifest is left
    degraded = alice.json("POST", f"{path}/impact", json=impact_request(1, 2))
    assert degraded["counts"] == report["counts"]
    backwards = alice.json("POST", f"{path}/impact", json=impact_request(2, 1, points=[point]))
    assert backwards["counts"]["removed"] == 1

    alice.call("POST", f"{path}/impact", 404, json=impact_request(1, 9))
    for bad in (impact_request(-1, 2), {**impact_request(1, 2), "tolerance": {"distance_m": 99}}):
        alice.call("POST", f"{path}/impact", 422, json=bad)


def test_impact_without_the_older_geometry_is_not_measured(env, alice):
    project_id = alice.upload(TWO)["project_id"]
    alice.upload(EDITED, project_id)
    env.simulated_on(1, project_id)
    alice.call("DELETE", f"/api/projects/{project_id}/model/versions/1")  # before anything was measured
    report = alice.json("POST", f"/api/projects/{project_id}/model/impact", json=impact_request(1, 2))
    assert report["measured"] is False and report["region"]["before"]["area_m2"] is None
    assert {o["name"]: (o["status"], o["change"]) for o in report["objects"]} == {
        "north": ("changed", None), "chair": ("added", None)}


def test_reimport_makes_a_version_with_the_new_options(env, alice, published):
    project_id = alice.upload(ONE)["project_id"]
    path = f"/api/projects/{project_id}"

    def extent(revision):
        box = alice.json("GET", f"{path}/model?revision={revision}")["objects"][0]["bbox"]
        return [high - low for low, high in zip(box[:3], box[3:])]

    published()
    queued = alice.json("POST", f"{path}/model/reimport", json={"import_units": "cm"})
    assert queued["project_id"] == project_id and queued["job_id"]
    result = env.work()["result"]
    assert (result["status"], result["version"], result["revision"]) == ("committed", 2, 2)
    assert [event for _, event, _ in published()] == ["model.revision"]
    assert extent(2) == pytest.approx([side / 100 for side in extent(1)])
    source = alice.json("GET", f"{path}/model")["source"]
    assert (source["units"], source["file_name"]) == ("cm", "hall.obj")
    alice.call("GET", f"/api/uploads/{queued['upload_id']}", 404)  # committed: gone like any upload

    alice.json("POST", f"{path}/model/reimport", json={"import_up_axis": "y"})  # the units stay
    env.work()
    (project,) = alice.json("GET", "/api/projects")
    assert (project["import_units"], project["import_up_axis"]) == ("cm", "y")
    alice.json("POST", f"{path}/model/reimport", json={"import_units": None, "import_up_axis": None})
    env.work()
    assert extent(4) == pytest.approx(extent(1))
    assert env.store.source_file(env.space("alice"), project_id).read_bytes() == ONE


def test_reimport_reads_the_file_uploaded_last(env, alice):
    project_id = alice.upload(ONE)["project_id"]
    upload_id = alice.send_parts(TWO, "new hall.obj", project_id)
    alice.complete(upload_id)
    env.work()
    path = f"/api/projects/{project_id}/model"
    alice.json("POST", f"{path}/versions/1/restore")  # its own file was replaced by the second upload
    alice.json("POST", f"{path}/reimport", json={"import_units": "cm"})
    result = env.work()["result"]
    assert result["n_objects"] == 2
    assert alice.json("GET", path)["source"]["file_name"] == "new hall.obj"


def test_reimport_without_a_kept_file(alice):
    project_id = alice.project()
    refusal = alice.json("POST", f"/api/projects/{project_id}/model/reimport", 404, json={"import_units": "cm"})
    assert "Upload" in refusal["detail"]
    (project,) = alice.json("GET", "/api/projects")
    assert project["import_units"] is None  # a refused call changes nothing
    alice.call("POST", f"/api/projects/{project_id}/model/reimport", 422, json={"import_units": "parsec"})


def test_reimport_into_a_full_storage_can_be_completed(env, alice):
    project_id = alice.upload(ONE)["project_id"]
    env.limit(alice.json("GET", "/api/storage")["used_bytes"])
    upload_id = alice.json(
        "POST", f"/api/projects/{project_id}/model/reimport", json={"import_units": "cm"})["upload_id"]
    assert env.work()["result"]["status"] == "needs_space"
    env.limit(GB)
    alice.complete(upload_id)
    assert env.work()["result"]["version"] == 2


def test_each_import_publishes_once(alice, published):
    project_id = alice.upload(TWO)["project_id"]
    alice.upload(EDITED, project_id)
    assert published() == [
        (project_id, "model.revision", {
            "revision": 1, "source_kind": "upload", "n_added": 2, "n_changed": 0, "n_removed": 0}),
        (project_id, "model.revision", {
            "revision": 2, "source_kind": "upload", "n_added": 1, "n_changed": 1, "n_removed": 0}),
    ]


def test_an_import_survives_a_dead_event_channel(alice, monkeypatch):
    monkeypatch.setattr(model_import_worker, "ProjectEvents", lambda: ProjectEvents(url="redis://127.0.0.1:1/0"))
    assert alice.upload(ONE)["revision"] == 1


def test_dry_run_equals_what_is_freed(env, alice):
    first = alice.upload(ONE)["project_id"]
    for content in (TWO, EDITED, obj(("Walls", "x", 40))):
        alice.upload(content, first)
    second = alice.upload(EDITED)["project_id"]
    usage = alice.json("GET", "/api/storage")
    assert usage["used_bytes"] == sum(p["model_bytes"] for p in usage["projects"]) < usage["limit_bytes"]
    assert [len(p["versions"]) for p in usage["projects"] if p["project_id"] == first] == [4]

    def on_disk() -> int:
        files = (p for p in (env.root / "projects").rglob("*") if p.is_file() and p.parent.name != "revisions")
        return sum(p.stat().st_size for p in files)

    assert on_disk() == usage["used_bytes"]
    body = {"versions": [{"project_id": first, "version": v} for v in (2, 3)], "project_ids": [second]}
    preview = alice.json("POST", "/api/storage/free", json={**body, "dry_run": True})["freed_bytes"]
    assert alice.json("GET", "/api/storage") == usage and preview > 0
    assert alice.json("POST", "/api/storage/free", json=body)["freed_bytes"] == preview
    assert usage["used_bytes"] - on_disk() == preview
    assert alice.json("GET", "/api/storage")["used_bytes"] == on_disk()
    alice.call("POST", "/api/storage/free", 422, json={})


def test_storage_counts_the_saved_simulations_of_each_version(env, alice):
    project_id = alice.upload(ONE)["project_id"]
    alice.upload(TWO, project_id)
    empty = alice.upload(ONE)["project_id"]
    scene = paths.project_dir(env.space("alice"), project_id) / SOUNDSCAPE_JSON_FILENAME

    def counts(project: str) -> dict:
        usage = {p["project_id"]: p for p in alice.json("GET", "/api/storage")["projects"]}
        return {v["version"]: v["n_simulations"] for v in usage[project]["versions"]}

    assert counts(project_id) == {1: 0, 2: 0}
    revisions = (1, 1, 2, None, -1)  # -1: an imported run whose version is not in the project
    configs = [{"id": f"s{i}", "display_name": "Run", "type": "pyroomacoustics", "simulated_revision": r}
               for i, r in enumerate(revisions)]
    scene.write_text(json.dumps({"project_id": project_id, "simulation_configs": configs}), encoding="utf-8")
    assert counts(project_id) == {1: 2, 2: 1}
    scene.write_text("{", encoding="utf-8")
    assert counts(project_id) == {1: None, 2: None} and counts(empty) == {1: 0}


# ── events ───────────────────────────────────────────────────────────────
def wait_until(condition) -> None:
    deadline = time.monotonic() + 10
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.02)


@contextmanager
def serve(env):
    """A real server: TestClient waits for the end of a response, and the event stream has none."""
    env.events = env.new_events()  # its subscriber belongs to the server's event loop
    server = uvicorn.Server(uvicorn.Config(env.build_app(), port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        wait_until(lambda: server.started)
        yield f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"
    finally:
        server.should_exit = True
        thread.join(10)


def next_event(lines) -> tuple[str, dict]:
    event = next(line for line in lines if line.startswith("event: "))
    return event.removeprefix("event: "), json.loads(next(lines).removeprefix("data: "))


def test_the_stream_starts_with_the_head_and_relays(env, alice, monkeypatch):
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_HEARTBEAT_S", 0.1)
    project_id = alice.upload(TWO)["project_id"]
    alice.upload(ONE, project_id)
    subscriptions = []
    open_pubsub = fakeredis.aioredis.FakeRedis.pubsub

    def recorded(*args, **kwargs):
        subscriptions.append(open_pubsub(*args, **kwargs))
        return subscriptions[-1]

    monkeypatch.setattr(fakeredis.aioredis.FakeRedis, "pubsub", recorded)
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        with client.stream("GET", f"/api/projects/{project_id}/events") as response:
            assert response.headers["content-type"].startswith("text/event-stream")
            assert response.headers["x-accel-buffering"] == "no"
            lines = response.iter_lines()
            assert next_event(lines) == ("model.head", {"revision": 2, "source_kind": "upload"})
            assert next(line for line in lines if line.startswith(":"))  # the heartbeat
            env.events.publish(project_id, "model.revision", {"revision": 2})  # the head above: not repeated
            client.post(f"/api/projects/{project_id}/model/versions/1/restore").raise_for_status()
            assert next_event(lines) == ("model.revision", {
                "revision": 3, "source_kind": "restore", "n_added": 1, "n_changed": 0, "n_removed": 0})
            (subscription,) = subscriptions
            assert subscription.subscribed
        wait_until(lambda: subscription.connection is None)  # given back when the browser tab closes


def test_a_stopping_server_ends_the_streams(env, alice):
    project_id = alice.project()
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        with client.stream("GET", f"/api/projects/{project_id}/events") as response:
            lines = response.iter_lines()
            assert next_event(lines)[0] == "model.head"
            env.events.close()
            assert [line for line in lines if line] == []  # the response is complete


def test_the_stream_of_a_project_without_a_model(env, alice):
    project_id = alice.project()
    events = env.new_events()

    async def first_frame() -> str:
        stream = events.stream(project_id, partial(projects._service.head, env.space("alice"), project_id))
        frame = await anext(stream)
        await stream.aclose()
        return frame

    assert asyncio.run(first_frame()) == 'event: model.head\ndata: {"revision":null,"source_kind":null}\n\n'


# ── limits of the event streams ──────────────────────────────────────────
def test_streams_are_limited_per_user_and_overall(env):
    events = env.new_events()
    leases = [events.lease("alice") for _ in range(constants.PROJECT_EVENTS_STREAMS_PER_USER)]
    with pytest.raises(project_events.StreamLimitError) as refused:
        events.lease("alice")
    assert refused.value.reason == constants.PROJECT_EVENTS_BUSY_TABS
    bob = events.lease("bob")  # someone else still gets one
    leases[0].release()
    leases[0].release()  # twice: still one
    leases.append(events.lease("alice"))
    with pytest.raises(project_events.StreamLimitError):
        events.lease("alice")
    for lease in [*leases, bob]:
        lease.release()
    # nginx on Windows serves 1024 connections, two per stream (browser side and upstream), ~200 for other requests
    assert constants.PROJECT_EVENTS_STREAMS_TOTAL == 400
    assert constants.PROJECT_EVENTS_STREAMS_FREE_TOTAL == 200


def test_free_accounts_together_hold_at_most_their_share(env, monkeypatch):
    """Free accounts cost nothing to make: together they may not take the streams members need."""
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_STREAMS_TOTAL", 4)
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_STREAMS_FREE_TOTAL", 2)
    events = env.new_events()
    free = [events.lease(f"free{n}", free=True) for n in range(2)]
    with pytest.raises(project_events.StreamLimitError) as refused:
        events.lease("free9", free=True)
    assert refused.value.reason == constants.PROJECT_EVENTS_BUSY_SERVER
    members = [events.lease(f"member{n}") for n in range(2)]
    with pytest.raises(project_events.StreamLimitError) as refused:
        events.lease("member9")
    assert refused.value.reason == constants.PROJECT_EVENTS_BUSY_SERVER
    free[0].release()
    members.append(events.lease("member9"))  # a member may use a place free accounts left
    with pytest.raises(project_events.StreamLimitError):
        events.lease("free9", free=True)
    for lease in [*free, *members]:
        lease.release()
    assert events.lease("free9", free=True)


def test_every_stream_of_the_process_shares_one_redis_connection(env, alice, monkeypatch):
    first, second = alice.project(), alice.project()
    subscriptions = []
    open_pubsub = fakeredis.aioredis.FakeRedis.pubsub

    def recorded(*args, **kwargs):
        subscriptions.append(open_pubsub(*args, **kwargs))
        return subscriptions[-1]

    monkeypatch.setattr(fakeredis.aioredis.FakeRedis, "pubsub", recorded)
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        with client.stream("GET", f"/api/projects/{first}/events") as one, \
                client.stream("GET", f"/api/projects/{second}/events") as two, \
                client.stream("GET", f"/api/projects/{first}/events") as three:
            lines = [stream.iter_lines() for stream in (one, two, three)]
            assert [next_event(stream)[0] for stream in lines] == ["model.head"] * 3
            (subscription,) = subscriptions
            assert set(subscription.channels) == {f"project-events:{first}", f"project-events:{second}"}
            env.events.publish(second, "model.revision", {"revision": 7, "source_kind": "upload"})
            assert next_event(lines[1]) == ("model.revision", {"revision": 7, "source_kind": "upload"})
    wait_until(lambda: subscription.connection is None)  # the last stream gave it back


def _refused_stream(client, project_id):
    """The refusal of a stream: a complete 200 event stream with one ``busy`` event."""
    with client.stream("GET", f"/api/projects/{project_id}/events") as refused:
        assert refused.status_code == 200
        assert refused.headers["content-type"].startswith("text/event-stream")
        assert refused.headers["x-accel-buffering"] == "no"
        assert refused.headers["cache-control"] == "no-cache"
        body = "".join(refused.iter_text())
    assert body.count("event: ") == 1
    return next_event(iter(body.splitlines()))


def test_a_stream_too_many_is_refused_with_a_busy_event(env, alice, monkeypatch):
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_STREAMS_PER_USER", 1)
    project_id = alice.project()
    user_hash = env.metadata.get_user_by_email("anon+alice@local")["user_hash"]
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        with client.stream("GET", f"/api/projects/{project_id}/events") as first:
            lines = first.iter_lines()  # kept: dropping it would close the connection
            assert next_event(lines)[0] == "model.head"
            assert _refused_stream(client, project_id) == (
                "busy", {"reason": "too_many_tabs", "retry_ms": constants.PROJECT_EVENTS_RETRY_MS["too_many_tabs"]})
            assert env.events._open[user_hash] == 1  # the refused request holds no place
        # The first one closed: its place is free again
        wait_until(lambda: env.events._open.get(user_hash, 0) == 0)


def test_a_full_server_refuses_a_stream_with_a_busy_event(env, alice, monkeypatch):
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_STREAMS_TOTAL", 1)
    project_id = alice.project()
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        with client.stream("GET", f"/api/projects/{project_id}/events") as first:
            lines = first.iter_lines()
            assert next_event(lines)[0] == "model.head"
            assert _refused_stream(client, project_id) == (
                "busy", {"reason": "server_busy", "retry_ms": constants.PROJECT_EVENTS_RETRY_MS["server_busy"]})
            assert env.events._total == 1
        wait_until(lambda: env.events._total == 0)
        assert env.events._open == {}


def test_a_full_free_share_refuses_a_free_account_with_a_busy_event(env, alice, monkeypatch):
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_STREAMS_FREE_TOTAL", 0)
    project_id = alice.project()
    free_account = SimpleNamespace(free=True)
    monkeypatch.setattr(projects, "account_of", lambda request: free_account)
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        assert _refused_stream(client, project_id)[1]["reason"] == "server_busy"
        assert env.events._total == 0 and env.events._free_total == 0 and env.events._open == {}


def test_a_blocked_account_loses_its_stream_at_once(env, alice):
    from services.auth_session_service import forget_cached_sessions

    project_id = alice.project()
    with serve(env) as url, httpx.Client(
            base_url=url, cookies={session.SESSION_COOKIE: "alice"}, timeout=10) as client:
        with client.stream("GET", f"/api/projects/{project_id}/events") as response:
            lines = response.iter_lines()
            assert next_event(lines)[0] == "model.head"
            user_hash = env.metadata.get_user_by_email("anon+alice@local")["user_hash"]
            started = time.monotonic()
            env.metadata.set_user_status(user_hash, "blocked")
            forget_cached_sessions()  # what blocking does (services/admin_service.py)
            assert [line for line in lines if line] == []  # the stream ended
            assert time.monotonic() - started < constants.PROJECT_EVENTS_HEARTBEAT_S


def test_every_heartbeat_checks_the_session_without_a_change_too(env, alice, monkeypatch):
    monkeypatch.setattr(project_events, "PROJECT_EVENTS_HEARTBEAT_S", 0.2)
    project_id = alice.project()
    events = env.new_events()
    allowed = [True]
    checks = []

    async def still_allowed() -> bool:
        checks.append(1)
        return allowed[0]

    async def frames() -> list[str]:
        read_head = partial(projects._service.head, env.space("alice"), project_id)
        out = []
        async for frame in events.stream(project_id, read_head, still_allowed, lambda: 0):
            out.append(frame)
            if len(out) == 2:
                allowed[0] = False  # the session ended elsewhere (a script, the expiry)
        return out

    got = asyncio.run(asyncio.wait_for(frames(), 10))
    assert got[0].startswith("event: model.head") and got[1] == ": ping\n\n" and len(got) == 2
    assert len(checks) >= 2
