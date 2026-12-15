# backend/tests/test_plugin_api.py
"""The Rhino plugin API (docs/reference/plugin-protocol.md): pairing, device tokens, the live session and the revision
push, on the temporary storage and fakeredis of ``test_projects_api``."""

import struct
import uuid

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from config.constants import (
    MODEL_STORAGE_LIMIT_BYTES,
    PLUGIN_PAIRING_KEY_PREFIX,
    PLUGIN_SESSION_KEY_PREFIX,
)
from routers import plugin
from services import model_import_worker, paths, plugin_sync, upload_sessions
from services.metadata_store import MetadataStore
from services.plugin_errors import PluginError
from services.plugin_pairing import PluginPairing
from services.plugin_sessions import PluginSessions
from services.plugin_sync import PluginSync
from services.project_service import ProjectService
from tests.test_projects_api import GB, ONE, PART, Env, User
from utils.model_mesh import encode, mesh_hash


class PluginEnv(Env):
    def build_app(self) -> FastAPI:
        app = super().build_app()
        self.sessions = PluginSessions(self.events, client=self.redis())
        projects_service = ProjectService(self.metadata, self.store, self.events)
        plugin.init_plugin_router(
            PluginPairing(self.metadata, client=self.redis()), self.sessions,
            PluginSync(self.metadata, self.store, self.events, self.sessions), projects_service)
        app.include_router(plugin.router)
        app.add_exception_handler(PluginError, plugin.plugin_error_response)
        return app


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(paths, "TEMP_UPLOADS_DIR", str(tmp_path / "uploads"))
    monkeypatch.setattr(upload_sessions, "MODEL_UPLOAD_PART_BYTES", PART)
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", lambda: 100 * GB)
    monkeypatch.setattr(MetadataStore.__init__, "__defaults__", (str(tmp_path / "app.db"),))
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    env = PluginEnv(tmp_path, monkeypatch)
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
    return User(env, TestClient(env.app, cookies={session.SESSION_COOKIE: "bob"}))


@pytest.fixture
def published(env):
    pubsub = env.redis().pubsub()
    pubsub.psubscribe("project-events:*")

    def read() -> list[tuple[str, dict]]:
        import json
        found = []
        while message := pubsub.get_message():
            if message["type"] == "pmessage":
                payload = json.loads(message["data"])
                found.append((payload["event"], payload["data"]))
        return found

    read()
    return read


class Rhino(User):
    """A paired device: no cookie, its bearer token on every call."""

    def __init__(self, env, owner: User, name="Workstation"):
        code = owner.json("POST", "/api/plugin/pairing-codes", 201)["code"]
        client = TestClient(env.app)
        paired = client.post("/api/plugin/pair", json={"code": code, "device_name": name})
        assert paired.status_code == 201, paired.text
        self.token, self.device_id = paired.json()["token"], paired.json()["device_id"]
        client.headers["Authorization"] = f"Bearer {self.token}"
        super().__init__(env, client)
        self.session_id = uuid.uuid4().hex

    def error(self, method: str, path: str, status: int, **kwargs) -> dict:
        body = self.json(method, path, status, **kwargs)
        assert "code" in body and "detail" in body, body
        return body

    def project(self, name="Hall") -> str:
        return self.json("POST", "/api/plugin/projects", 201, json={"name": name})["project_id"]

    def start(self, project_id: str, doc_name="hall.3dm", status=200) -> dict:
        return self.json(
            "POST", f"/api/plugin/projects/{project_id}/session", status,
            json={"session_id": self.session_id, "doc_name": doc_name})

    def missing(self, project_id: str, hashes: list[str]) -> list[str]:
        return self.json(
            "POST", f"/api/plugin/projects/{project_id}/model/blobs/missing", json={"hashes": hashes})["missing"]

    def send_blobs(self, project_id: str, blobs: list[bytes], status=200, names=None) -> dict:
        names = names or [mesh_hash(b) for b in blobs]
        return self.json(
            "PUT", f"/api/plugin/projects/{project_id}/model/blobs", status, content=frames(blobs, names),
            headers={"Content-Type": "application/octet-stream"})

    def push(self, project_id: str, status=201, **body) -> dict:
        body.setdefault("session_id", self.session_id)
        return self.json("POST", f"/api/plugin/projects/{project_id}/model/revisions", status, json=body)

    def head(self, project_id: str) -> dict:
        return self.json("GET", f"/api/plugin/projects/{project_id}/model/head")


def frames(blobs: list[bytes], names: list[str]) -> bytes:
    return b"".join(bytes.fromhex(name) + struct.pack("<I", len(blob)) + blob for blob, name in zip(blobs, names))


def triangle(x: float, size: float = 1.0) -> bytes:
    """The triangle of ``obj_text`` at ``x``: the same mesh the .obj import makes."""
    return encode(np.array([[x, 0, 0], [x + size, 0, 0], [x, size, 0]], dtype=float), np.array([[0, 1, 2]]))


WALLS, SEATS = str(uuid.UUID(int=1)), str(uuid.UUID(int=2))
NORTH, SOUTH = str(uuid.UUID(int=11)), str(uuid.UUID(int=12))
LAYERS = [{"id": WALLS, "name": "Walls", "path": "Walls"}, {"id": SEATS, "name": "Seats", "path": "Seats"}]


def entry(object_id: str, blob: bytes, layer=WALLS, name="") -> dict:
    return {"id": object_id, "name": name, "layer": layer, "mesh": mesh_hash(blob), "source_type": "Brep"}


@pytest.fixture
def rhino(env, alice):
    return Rhino(env, alice)


@pytest.fixture
def synced(rhino):
    """A project with two objects pushed in full by ``rhino``: (project_id, north blob, south blob)."""
    project_id = rhino.project()
    rhino.start(project_id)
    north, south = triangle(0), triangle(5)
    rhino.send_blobs(project_id, [north, south])
    assert rhino.push(project_id, base_revision=0, full=True, units="mm", layers=LAYERS,
                      upserts=[entry(NORTH, north, name="north"), entry(SOUTH, south)]) == {"revision": 1, "version": 1}
    return project_id, north, south


def manifest(user: User, project_id: str) -> dict:
    return user.json("GET", f"/api/projects/{project_id}/model")


# ── pairing and tokens ───────────────────────────────────────────────────
def test_a_code_pairs_once_and_bad_codes_share_one_text(env, alice):
    code = alice.json("POST", "/api/plugin/pairing-codes", 201)
    assert len(code["code"]) == 8 and code["expires_in_s"] == 600
    device = TestClient(env.app)
    sloppy = code["code"].lower()[:4] + "-" + code["code"].lower()[4:]
    first = device.post("/api/plugin/pair", json={"code": sloppy, "device_name": " Rhino "})
    assert first.status_code == 201 and first.json()["token"].startswith("sib_")
    assert first.json()["device_name"] == "Rhino"

    used = device.post("/api/plugin/pair", json={"code": code["code"], "device_name": "Rhino"})
    unknown = device.post("/api/plugin/pair", json={"code": "ZZZZZZZZ", "device_name": "Rhino"})
    expired_code = alice.json("POST", "/api/plugin/pairing-codes", 201)["code"]
    env.redis().delete(PLUGIN_PAIRING_KEY_PREFIX + expired_code)  # what Redis does after 10 minutes
    expired = device.post("/api/plugin/pair", json={"code": expired_code, "device_name": "Rhino"})
    assert used.status_code == unknown.status_code == expired.status_code == 400
    assert used.json() == unknown.json() == expired.json() == {
        "code": "invalid_code", "detail": "This code is not valid. Create a new one in the app."}


def test_only_the_token_hash_is_stored(env, rhino):
    rows = env.metadata._query("SELECT * FROM plugin_tokens")
    assert len(rows) == 1 and rhino.token not in str(dict(rows[0]))
    assert rows[0]["token_hash"].startswith(rhino.device_id)


def test_a_token_of_alice_never_reaches_bob(env, alice, bob, rhino):
    bobs = bob.project("Bob's")
    own = rhino.project()
    assert [p["project_id"] for p in rhino.json("GET", "/api/plugin/projects")] == [own]
    for method, path, kwargs in (
        ("GET", f"/api/plugin/projects/{bobs}/model/head", {}),
        ("POST", f"/api/plugin/projects/{bobs}/model/blobs/missing", {"json": {"hashes": [mesh_hash(triangle(0))]}}),
        ("PUT", f"/api/plugin/projects/{bobs}/model/blobs", {"content": frames([triangle(0)], [mesh_hash(triangle(0))])}),
        ("POST", f"/api/plugin/projects/{bobs}/session", {"json": {"session_id": rhino.session_id}}),
        ("POST", f"/api/plugin/projects/{bobs}/model/revisions",
         {"json": {"session_id": rhino.session_id, "base_revision": 0, "full": True, "layers": LAYERS}}),
    ):
        assert rhino.error(method, path, 404, **kwargs)["code"] == "not_found"
    assert bob.json("GET", f"/api/projects/{bobs}/model/versions") == []


def test_a_revoked_token_is_refused(env, alice, rhino):
    devices = alice.json("GET", "/api/plugin/devices")
    assert [(d["device_id"], d["device_name"]) for d in devices] == [(rhino.device_id, "Workstation")]
    rhino.json("GET", "/api/plugin/projects")
    assert alice.json("GET", "/api/plugin/devices")[0]["last_used_at"]
    alice.call("DELETE", f"/api/plugin/devices/{rhino.device_id}", 204)
    assert rhino.error("GET", "/api/plugin/projects", 401) == {
        "code": "unauthorized", "detail": "This device is not connected. Connect it again from the app."}
    assert alice.json("GET", "/api/plugin/devices") == []
    alice.error = Rhino.error.__get__(alice)
    assert alice.error("DELETE", f"/api/plugin/devices/{rhino.device_id}", 404)["code"] == "not_found"


def test_another_user_cannot_revoke_a_device(env, alice, bob, rhino):
    bob.call("DELETE", f"/api/plugin/devices/{rhino.device_id}", 404)
    rhino.json("GET", "/api/plugin/projects")


def test_a_bearer_token_counts_on_plugin_routes_only(env, alice, rhino):
    project_id = rhino.project()
    assert alice.json("GET", f"/api/projects/{project_id}/model/versions") == []
    # The token is ignored here: the device is an anonymous visitor with an empty space of its own.
    assert rhino.json("GET", "/api/projects") == []
    rhino.call("GET", f"/api/projects/{project_id}/model/versions", 404)


def test_a_device_cannot_manage_pairing(rhino):
    assert rhino.error("POST", "/api/plugin/pairing-codes", 403)["code"] == "owner_only"
    assert rhino.error("GET", "/api/plugin/devices", 403)["code"] == "owner_only"
    assert rhino.error("DELETE", f"/api/plugin/devices/{rhino.device_id}", 403)["code"] == "owner_only"


def test_model_routes_need_a_device_token(alice):
    alice.error = Rhino.error.__get__(alice)
    assert alice.error("GET", "/api/plugin/projects", 401)["code"] == "unauthorized"
    unknown = TestClient(alice.client.app, headers={"Authorization": "Bearer sib_nothing"})
    assert unknown.get("/api/plugin/projects").status_code == 401


# ── push ─────────────────────────────────────────────────────────────────
def test_a_full_push_then_a_delta(env, alice, rhino, synced, published):
    project_id, north, south = synced
    first = manifest(alice, project_id)
    assert first["source"] == {
        "kind": "plugin", "file_name": "hall.3dm", "format": None, "units": "mm", "scale_to_m": 0.001, "up_axis": "z"}
    assert [(o["id"], o["name"], o["mesh"], o["n_vertices"], o["n_triangles"]) for o in first["objects"]] == [
        (NORTH, "north", mesh_hash(north), 3, 1), (SOUTH, "", mesh_hash(south), 3, 1)]
    assert first["objects"][1]["bbox"] == [5, 0, 0, 6, 1, 0]
    assert rhino.head(project_id) == {"revision": 1, "objects": {NORTH: mesh_hash(north), SOUTH: mesh_hash(south)}}

    moved = triangle(20)
    assert rhino.missing(project_id, [mesh_hash(moved), mesh_hash(north)]) == [mesh_hash(moved)]
    rhino.send_blobs(project_id, [moved])
    assert rhino.push(project_id, base_revision=1, upserts=[entry(NORTH, moved, name="north")]) == {
        "revision": 2, "version": 1}
    second = manifest(alice, project_id)
    assert second["parent_revision"] == 1 and second["layers"] == first["layers"]
    assert second["source"]["units"] == "mm"
    assert [(o["id"], o["mesh"]) for o in second["objects"]] == [(NORTH, mesh_hash(moved)), (SOUTH, mesh_hash(south))]
    assert second["objects"][0]["bbox"] == [20, 0, 0, 21, 1, 0]
    # The push stayed in the session's version, whose previous revision is gone: the browser updates silently.
    assert ("model.revision", {"revision": 2, "source_kind": "plugin", "n_added": 0, "n_changed": 1, "n_removed": 0,
                               "in_place": True}) in published()

    # A delete and a new object on a new layer table.
    chair = triangle(40)
    rhino.send_blobs(project_id, [chair])
    rhino.push(project_id, base_revision=2, layers=LAYERS[1:] + LAYERS[:1], upserts=[entry(str(uuid.UUID(int=13)), chair, SEATS)],
               deletes=[SOUTH, str(uuid.UUID(int=99))])
    third = manifest(alice, project_id)
    assert [o["id"] for o in third["objects"]] == [NORTH, str(uuid.UUID(int=13))]
    assert [layer["id"] for layer in third["layers"]] == [SEATS, WALLS]


def test_unchanged_blobs_are_not_requested_again(rhino, synced):
    project_id, north, south = synced
    assert rhino.missing(project_id, [mesh_hash(north), mesh_hash(south), mesh_hash(north)]) == []


def test_a_tampered_blob_refuses_the_batch(env, rhino):
    project_id = rhino.project()
    good, bad = triangle(0), bytearray(triangle(5))
    bad[-1] ^= 1
    body = rhino.error("PUT", f"/api/plugin/projects/{project_id}/model/blobs", 400,
                       content=frames([good, bytes(bad)], [mesh_hash(good), mesh_hash(triangle(5))]))
    assert body["code"] == "invalid_blob" and body["hash"] == mesh_hash(triangle(5))
    not_sbm1 = b"NOPE" + bytes(8)
    assert rhino.error("PUT", f"/api/plugin/projects/{project_id}/model/blobs", 400,
                       content=frames([not_sbm1], [mesh_hash(not_sbm1)]))["code"] == "invalid_blob"
    assert rhino.error("PUT", f"/api/plugin/projects/{project_id}/model/blobs", 400,
                       content=frames([good], [mesh_hash(good)])[:-3])["code"] == "invalid_batch"
    assert rhino.missing(project_id, [mesh_hash(good)]) == [mesh_hash(good)]


def test_a_batch_above_the_limit_is_refused(rhino, monkeypatch):
    monkeypatch.setattr(plugin, "PLUGIN_BLOB_BATCH_BYTES", 100)
    project_id = rhino.project()
    body = rhino.error("PUT", f"/api/plugin/projects/{project_id}/model/blobs", 413,
                       content=frames([triangle(0), triangle(1)], [mesh_hash(triangle(0)), mesh_hash(triangle(1))]))
    assert body["code"] == "batch_too_large" and body["limit_bytes"] == 100


def test_a_stale_base_is_refused_with_the_head(alice, rhino, synced):
    project_id, north, _ = synced
    body = rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 409, json={
        "session_id": rhino.session_id, "base_revision": 0, "full": True, "layers": LAYERS,
        "upserts": [entry(NORTH, north)]})
    assert body["code"] == "stale_base" and body["revision"] == 1
    # The reconcile: a full push on the head.
    assert rhino.push(project_id, base_revision=1, full=True, layers=LAYERS, upserts=[entry(NORTH, north)])["revision"] == 2
    assert [o["id"] for o in manifest(alice, project_id)["objects"]] == [NORTH]


def test_missing_blobs_are_named(rhino):
    project_id = rhino.project()
    rhino.start(project_id)
    body = rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 409, json={
        "session_id": rhino.session_id, "base_revision": 0, "full": True, "layers": LAYERS,
        "upserts": [entry(NORTH, triangle(0))]})
    assert body["code"] == "missing_blobs" and body["hashes"] == [mesh_hash(triangle(0))]


def test_invalid_deltas_are_refused(rhino, synced):
    project_id, north, _ = synced
    for body in (
        {"base_revision": 1, "upserts": [entry(NORTH, north)], "deletes": [NORTH]},
        {"base_revision": 1, "full": True, "layers": LAYERS, "deletes": [NORTH]},
        {"base_revision": 1, "upserts": [entry(NORTH, north, layer=str(uuid.UUID(int=77)))]},
        {"base_revision": 1, "upserts": [entry(NORTH, north), entry(NORTH, north)]},
        {"base_revision": 1, "full": True},
    ):
        assert rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 422,
                           json={"session_id": rhino.session_id, **body})["code"] == "invalid_model", body


def test_a_model_above_the_limits_is_refused(rhino, synced, monkeypatch):
    project_id, north, _ = synced
    monkeypatch.setattr(plugin_sync, "MODEL_MAX_OBJECTS", 2)
    body = rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 413, json={
        "session_id": rhino.session_id, "base_revision": 1, "upserts": [entry(str(uuid.UUID(int=50)), north)]})
    assert body["code"] == "model_too_large" and body["n_objects"] == 3 and body["max_objects"] == 2


def test_a_full_storage_answers_needs_space(env, rhino, synced):
    project_id, *_ = synced
    env.limit(env.metadata.space_model_bytes(env.space("alice")) + 10)
    big = triangle(0, size=3)
    body = rhino.error("PUT", f"/api/plugin/projects/{project_id}/model/blobs", 507, content=frames([big], [mesh_hash(big)]))
    assert body["code"] == "needs_space"
    assert {"needed_bytes", "used_bytes", "limit_bytes"} <= body.keys()
    env.limit(MODEL_STORAGE_LIMIT_BYTES)
    rhino.send_blobs(project_id, [big])
    env.limit(env.metadata.space_model_bytes(env.space("alice")) + 10)
    body = rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 507, json={
        "session_id": rhino.session_id, "base_revision": 1, "upserts": [entry(str(uuid.UUID(int=60)), big)]})
    assert body["code"] == "needs_space" and body["limit_bytes"] == env.store._limit_bytes
    assert rhino.head(project_id)["revision"] == 1


def test_the_blob_of_a_push_has_the_hash_of_the_import(env, alice, rhino):
    """The .obj import and the SBM1 writer make byte-identical blobs: the plugin never sends an unchanged mesh."""
    project_id = alice.upload(ONE)["project_id"]
    (imported,) = manifest(alice, project_id)["objects"]
    assert imported["mesh"] == mesh_hash(triangle(0))
    assert rhino.missing(project_id, [mesh_hash(triangle(0))]) == []


# ── live session and versions ────────────────────────────────────────────
def test_one_version_per_session(env, alice, rhino, synced):
    project_id, north, south = synced
    rhino.push(project_id, base_revision=1, upserts=[entry(NORTH, south)])
    assert rhino.push(project_id, base_revision=2, deletes=[SOUTH]) == {"revision": 3, "version": 1}
    versions = alice.json("GET", f"/api/projects/{project_id}/model/versions")
    assert [(v["version"], v["revision"], v["source_kind"]) for v in versions] == [(1, 3, "plugin")]

    rhino.session_id = uuid.uuid4().hex  # the user starts syncing again
    rhino.start(project_id)
    assert rhino.push(project_id, base_revision=3, deletes=[NORTH]) == {"revision": 4, "version": 2}
    alice.upload(ONE, project_id)  # a browser upload in between closes the session's version
    assert rhino.push(project_id, base_revision=5, full=True, layers=LAYERS, upserts=[entry(NORTH, north)]) == {
        "revision": 6, "version": 4}


def test_one_live_session_per_project(env, alice, rhino, synced, published):
    project_id, *_ = synced
    other = Rhino(env, alice, name="Laptop")
    body = other.error("POST", f"/api/plugin/projects/{project_id}/session", 409,
                       json={"session_id": other.session_id, "doc_name": "copy.3dm"})
    assert body["code"] == "session_active" and body["device_name"] == "Workstation" and body["doc_name"] == "hall.3dm"
    body = other.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 409, json={
        "session_id": other.session_id, "base_revision": 1, "deletes": [NORTH]})
    assert body["code"] == "session_active"
    assert alice.json("GET", f"/api/projects/{project_id}/live-session") == {
        "active": True, "device_name": "Workstation", "doc_name": "hall.3dm",
        "started_at": alice.json("GET", f"/api/projects/{project_id}/live-session")["started_at"]}

    # The same device restarted: its new session replaces its own.
    rhino.session_id = uuid.uuid4().hex
    assert rhino.start(project_id, doc_name="hall2.3dm")["doc_name"] == "hall2.3dm"
    rhino.call("DELETE", f"/api/plugin/projects/{project_id}/session/{rhino.session_id}", 204)
    assert alice.json("GET", f"/api/projects/{project_id}/live-session")["active"] is False
    events = [data for event, data in published() if event == "plugin.session"]
    assert events[-2:] == [
        {"active": True, "device_name": "Workstation", "doc_name": "hall2.3dm"},
        {"active": False, "device_name": None, "doc_name": None}]
    assert other.start(project_id, doc_name="copy.3dm")["device_name"] == "Laptop"


def test_a_push_needs_the_live_session(rhino, synced):
    project_id, *_ = synced
    body = rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 409, json={
        "session_id": uuid.uuid4().hex, "base_revision": 1, "deletes": [NORTH]})
    assert body["code"] == "no_session"
    rhino.call("DELETE", f"/api/plugin/projects/{project_id}/session/{rhino.session_id}", 204)
    body = rhino.error("POST", f"/api/plugin/projects/{project_id}/model/revisions", 409, json={
        "session_id": rhino.session_id, "base_revision": 1, "deletes": [NORTH]})
    assert body["code"] == "no_session"
    rhino.start(project_id)  # the same session again: the version continues
    assert rhino.push(project_id, base_revision=1, deletes=[NORTH]) == {"revision": 2, "version": 1}


def test_an_expired_session_is_announced_once(env, alice, rhino, synced, published):
    project_id, *_ = synced
    published()
    env.redis().delete(PLUGIN_SESSION_KEY_PREFIX + project_id)  # what Redis does 30 s after the last renewal
    env.sessions.sweep_expired(now=10**12)
    env.sessions.sweep_expired(now=10**12)
    assert published() == [("plugin.session", {"active": False, "device_name": None, "doc_name": None})]
    assert alice.json("GET", f"/api/projects/{project_id}/live-session") == {
        "active": False, "device_name": None, "doc_name": None, "started_at": None}


def test_the_live_session_of_another_users_project_is_hidden(bob, rhino, synced):
    project_id, *_ = synced
    bob.call("GET", f"/api/projects/{project_id}/live-session", 404)


def test_a_heartbeat_without_a_document_name_keeps_it(alice, rhino, synced, published):
    project_id, *_ = synced
    published()
    assert rhino.json("POST", f"/api/plugin/projects/{project_id}/session",
                      json={"session_id": rhino.session_id})["doc_name"] == "hall.3dm"
    assert published() == []
    assert alice.json("GET", f"/api/projects/{project_id}/live-session")["doc_name"] == "hall.3dm"


def test_a_failed_expiry_announcement_is_tried_again(env, rhino, synced, published, monkeypatch):
    project_id, *_ = synced
    published()
    env.redis().delete(PLUGIN_SESSION_KEY_PREFIX + project_id)
    real_publish = env.sessions._events.publish

    def down(*args):
        raise ConnectionError("pub/sub down")

    monkeypatch.setattr(env.sessions._events, "publish", down)
    with pytest.raises(ConnectionError):
        env.sessions.sweep_expired(now=10**12)
    monkeypatch.setattr(env.sessions._events, "publish", real_publish)
    assert env.sessions.sweep_expired(now=10**12) == 1
    assert published() == [("plugin.session", {"active": False, "device_name": None, "doc_name": None})]


def test_a_locked_database_does_not_refuse_a_device(env, rhino, monkeypatch):
    import sqlite3

    def locked(*args):
        raise sqlite3.OperationalError("database is locked")

    env.metadata._execute("UPDATE plugin_tokens SET last_used_at = NULL")
    monkeypatch.setattr(env.metadata, "touch_plugin_token", locked)
    rhino.json("GET", "/api/plugin/projects")
