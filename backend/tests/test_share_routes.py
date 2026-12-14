# backend/tests/test_share_routes.py
"""Share links of projects: the owner's routes, and what an anonymous visitor gets and does not get."""

import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from config.constants import MODEL_MAX_OBJECTS, SHARE_ID_BYTES
from routers import model_deps, share
from services import paths, share_service as share_module
from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from services.project_service import ProjectService
from services.share_service import ShareService
from tests.test_model_store import content, make_blob
from tests.test_projects_api import frames
from tests.test_share_filter import source_data
from utils.model_mesh import mesh_hash

PUBLIC = "/api/public/share"


class Owner:
    """One identity with its private space and projects."""

    def __init__(self, env: "Env", name: str):
        self.env = env
        self.http = TestClient(env.app, cookies={session.SESSION_COOKIE: name})
        user = env.metadata.get_or_create_user(f"anon+{name}@local")
        self.space = env.metadata.ensure_space_id(user["user_hash"])

    def project(self, *xs: float) -> str:
        project_id = self.env.metadata.create_project(self.space, "Hall")["project_id"]
        if xs:
            self.commit(project_id, *xs)
        return project_id

    def commit(self, project_id: str, *xs: float) -> None:
        self.env.store.commit(self.space, project_id, **content(*xs))

    def call(self, method: str, project_id: str, action: str = "", status: int = 200) -> dict:
        response = self.http.request(method, f"/api/projects/{project_id}/share{action}")
        assert response.status_code == status, response.text
        return response.json()

    def share(self, project_id: str) -> str:
        return self.call("POST", project_id)["share_id"]

    def save(self, project_id: str, scene: dict) -> None:
        folder = paths.project_dir(self.space, project_id)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "soundscape.json").write_text(json.dumps(scene), encoding="utf-8")


class Env:
    def __init__(self, root):
        self.metadata = MetadataStore(str(root / "app.db"))
        self.metadata.init_db()
        self.store = ModelStore(self.metadata)
        share.init_share_router(ShareService(self.metadata, ProjectService(self.metadata, self.store, SimpleNamespace())))
        self.app = FastAPI()
        self.app.add_middleware(session.SessionMiddleware)
        self.app.include_router(share.router)
        self.app.include_router(share.owner_router)
        self.visitor = TestClient(self.app)  # no cookie, no identity

    def get(self, share_id: str, path: str = "", status: int = 200):
        response = self.visitor.get(f"{PUBLIC}/{share_id}{path}")
        assert response.status_code == status, response.text
        return response

    def meshes(self, share_id: str, hashes: list, status: int = 200):
        response = self.visitor.post(f"{PUBLIC}/{share_id}/model/meshes", json={"hashes": hashes})
        assert response.status_code == status, response.text
        return response


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(share_module, "TEMP_SIMULATIONS_DIR", str(tmp_path / "simulations"))
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    env = Env(tmp_path)
    for module in (session, model_deps):
        monkeypatch.setattr(module, "metadata_store", env.metadata)
    yield env
    env.metadata.close()


@pytest.fixture
def alice(env):
    return Owner(env, "alice")


@pytest.fixture
def bob(env):
    return Owner(env, "bob")


def hash_of(x: float) -> str:
    return mesh_hash(make_blob(x))


# ── owner ────────────────────────────────────────────────────────────────
def test_one_active_link_per_project(alice):
    project_id, other = alice.project(), alice.project()
    assert alice.call("GET", project_id) == {"share_id": None, "created_at": None}
    link = alice.call("POST", project_id)
    assert len(link["share_id"]) >= SHARE_ID_BYTES and link["created_at"]
    assert alice.call("POST", project_id) == link == alice.call("GET", project_id)
    assert alice.share(other) != link["share_id"]


def test_regenerate_replaces_the_link_and_revoke_ends_it(env, alice):
    project_id, other = alice.project(1), alice.project(2)
    first, untouched = alice.share(project_id), alice.share(other)
    second = alice.call("POST", project_id, "/regenerate")["share_id"]
    assert second != first and alice.call("GET", project_id)["share_id"] == second
    env.get(first, "/model", 404)
    env.get(second, "/model")

    assert alice.call("DELETE", project_id) == {"share_id": None, "created_at": None}
    assert alice.call("GET", project_id)["share_id"] is None
    env.get(second, "/model", 404)
    env.get(untouched, "/model")
    assert alice.share(project_id) not in (first, second)  # a revoked id never comes back


def test_a_foreign_or_unknown_project_is_404(env, alice, bob):
    project_id = alice.project(1)
    share_id = alice.share(project_id)
    for target in (project_id, "0" * 16, "nonsense"):
        for method, action in (("GET", ""), ("POST", ""), ("DELETE", ""), ("POST", "/regenerate")):
            bob.call(method, target, action, 404)
    assert alice.call("GET", project_id)["share_id"] == share_id
    env.get(share_id)


# ── visitor ──────────────────────────────────────────────────────────────
def test_unknown_revoked_and_deleted_links_answer_alike(env, alice):
    revoked_project, deleted_project = alice.project(1), alice.project(1)
    revoked, deleted = alice.share(revoked_project), alice.share(deleted_project)
    env.get(revoked)  # also when the payload is cached
    env.get(deleted)
    alice.call("DELETE", revoked_project)
    env.metadata.delete_project(alice.space, deleted_project)
    for path in ("", "/model", "/materials", "/audio/a0.wav", "/ir/ir-pub.wav", "/results/run-pub"):
        answers = {env.get(i, path, 404).text for i in (revoked, deleted, "unknown", revoked_project)}
        assert len(answers) == 1, path
    assert len({env.meshes(i, [hash_of(1)], 404).text for i in (revoked, deleted, "unknown")}) == 1


def test_the_manifest_is_always_the_head(env, alice):
    project_id = alice.project(1)
    share_id = alice.share(project_id)
    alice.commit(project_id, 1, 2)
    manifest = env.get(share_id, "/model?revision=1").json()
    assert manifest["revision"] == 2 and [o["mesh"] for o in manifest["objects"]] == [hash_of(1), hash_of(2)]
    assert env.get(share_id).json()["project"] == {"project_id": project_id, "name": "Hall", "model_revision": 2}


def test_a_project_without_model_or_saved_scene_opens_empty(env, alice):
    project_id = alice.project()
    share_id = alice.share(project_id)
    answer = env.get(share_id).json()
    assert answer["project"]["model_revision"] is None
    assert answer["soundscape_data"]["sound_events"] == []
    env.get(share_id, "/model", 404)
    env.meshes(share_id, [hash_of(1)], 404)


def test_only_meshes_of_the_head_are_served(env, alice, bob):
    project_id = alice.project(1, 2)
    alice.project(3)  # same space
    bob.project(4)
    share_id = alice.share(project_id)
    assert frames(env.meshes(share_id, [hash_of(2), hash_of(1)]).content) == {
        hash_of(2): make_blob(2), hash_of(1): make_blob(1)}
    alice.commit(project_id, 1)  # 2 is now only in the older version, which its owner can still open
    env.meshes(share_id, [hash_of(1)])
    # 5 lies in the project's folder without a manifest naming it
    env.store.write_blobs(alice.space, project_id, {hash_of(5): make_blob(5)})
    for refused in (2, 3, 4, 5, 6):
        env.meshes(share_id, [hash_of(refused)], 404)
        env.meshes(share_id, [hash_of(1), hash_of(refused)], 404)


def test_mesh_requests_are_checked(env, alice):
    share_id = alice.share(alice.project(1))
    for bad in ([], ["../x"], [hash_of(1).upper()], [hash_of(1)] * (MODEL_MAX_OBJECTS + 1)):
        env.meshes(share_id, bad, 422)


def test_no_public_answer_names_the_space_or_a_private_path(env, alice):
    project_id = alice.project(1)
    share_id = alice.share(project_id)
    private = f"/project-files/{alice.space}/{project_id}/ir_files"
    scene = {**source_data(), "model_id": project_id}
    mapping = scene["simulation_configs"][0]["source_receiver_ir_mapping"]["p0"]
    mapping["r-pub"]["url"] = f"http://localhost:8000{private}/ir-pub.wav"  # what a save after a reload holds
    scene["analysis_state"]["configs"][1]["image"] = "/static/sounds/generated/session-secret/i.png"
    scene["resonance_audio_config"] = {"nested": [f"{alice.space}"], "file": "C:\\Users\\owner\\x.wav"}
    alice.save(project_id, scene)
    folder = paths.project_dir(alice.space, project_id)
    for sub, name in (("audio", "a0.wav"), ("ir_files", "ir-pub.wav"), ("audio", "a1.wav")):
        (folder / sub).mkdir(exist_ok=True)
        (folder / sub / name).write_bytes(b"RIFF")
    (folder / "simulation_run-pub_results.json").write_text(json.dumps(
        {"results": [], "source": f"{folder}", "url": f"{private}/x"}), encoding="utf-8")

    answers = [env.get(share_id, p) for p in ("", "/model", "/audio/a0.wav", "/ir/ir-pub.wav", "/results/run-pub")]
    answers += [env.meshes(share_id, [hash_of(1)]), env.meshes(share_id, [hash_of(2)], 404), env.get("unknown", "", 404)]
    for answer in answers:
        text = answer.text + repr(answer.headers)
        for secret in (alice.space, "space_id", "project-files", "session-secret", "owner", "auth_token", str(folder)):
            assert secret not in text, (answer.request.url, secret)
        assert "set-cookie" not in answer.headers
        # A copy kept on the way would outlive a revoked link.
        assert answer.status_code != 200 or answer.headers["cache-control"] == "no-store"

    body = answers[0].json()
    assert body["audio_base_url"] == f"{PUBLIC}/{share_id}/audio" and body["ir_base_url"] == f"{PUBLIC}/{share_id}/ir"
    assert [e["audio_filename"] for e in body["soundscape_data"]["sound_events"]] == ["a0.wav"]
    for private_file in ("a1.wav", "..%2Fsoundscape.json", "soundscape.json"):
        env.get(share_id, f"/audio/{private_file}", 404)


def test_a_share_is_live(env, alice):
    project_id = alice.project(1)
    share_id = alice.share(project_id)
    assert env.get(share_id).json()["share_config"]["sceneIds"] == []
    alice.save(project_id, source_data())
    assert env.get(share_id).json()["share_config"]["sceneIds"] == ["s-pub"]
