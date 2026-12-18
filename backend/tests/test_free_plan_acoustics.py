"""What a free account may do in the Acoustics part (config/access_policy.py): import, list, play and delete its own
impulse responses, and nothing of the simulation engines. Resonance runs in the browser and calls no route.

The import keeps every limit a free account has: the storage limit of its space (403 "storage_limit"), the audio
decode limits, and the daily allowance of the audio tools, which it counts as one use.
"""

import numpy as np
import pytest
import soundfile as sf
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from config.access_policy import ROUTE_ACCESS, Feature, Level
from config.constants import PLAN_FREE, PLAN_MEMBER
from routers import impulse_responses
from services import generation_credits as credits_module
from services import impulse_response_service, paths, plan_service
from services import media_quota as quota_module
from services.api_errors import ApiError, api_error_handler
from services.generation_credits import GenerationCredits
from services.impulse_response_service import ImpulseResponseService
from services.metadata_store import MetadataStore, new_space_id
from services.plan_service import enforce_access, rule_for

IR_ROUTES = (
    ("POST", "/api/impulse-responses/upload"),
    ("GET", "/api/impulse-responses"),
    ("DELETE", "/api/impulse-responses/{ir_id}"),
)
# Every engine and tool that stays with full accounts, next to the impulse responses
SIMULATION_ROUTES = (
    ("POST", "/api/simulation/preflight"),
    ("POST", "/api/pyroomacoustics/run-simulation"),
    ("POST", "/api/pyroomacoustics/run-simulation-geometry"),
    ("POST", "/api/pyroomacoustics/grid-point-ir"),
    ("POST", "/api/pffdtd/run-simulation"),
    ("POST", "/api/pffdtd/animation"),
    ("POST", "/api/pffdtd/voxel-preview"),
    ("POST", "/api/pffdtd/free-ir"),
    ("GET", "/api/pffdtd/gpu-memory"),
    ("POST", "/api/hybrid/run-simulation"),
    ("POST", "/api/me/directivities/inspect"),
    ("POST", "/api/me/directivities/import"),
)


# ── the table ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("method,path", IR_ROUTES)
def test_the_impulse_response_routes_are_open_to_every_account(method, path):
    assert rule_for(method, path).level in (Level.SIGNED_IN, Level.PUBLIC)


def test_the_upload_counts_as_one_use_of_the_audio_tools():
    assert rule_for("POST", "/api/impulse-responses/upload").metered is True


@pytest.mark.parametrize("method,path", SIMULATION_ROUTES)
def test_every_simulation_route_stays_with_members(method, path):
    rule = ROUTE_ACCESS[(method, path)]
    assert rule.level is Level.MEMBER and rule.feature is Feature.SIMULATION


def test_the_refusal_text_no_longer_names_impulse_responses():
    from config.access_policy import MEMBERS_ONLY_TEXT

    assert "impulse" not in MEMBERS_ONLY_TEXT[Feature.SIMULATION].lower()


# ── the real router, as a free account and as a member ───────────────────
@pytest.fixture
def env(tmp_path, monkeypatch):
    library = str(tmp_path / "library")
    for module in (impulse_response_service, paths):
        monkeypatch.setattr(module, "IMPULSE_RESPONSE_DIR", library)
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(paths, "GENERATED_SOUNDS_PARENT", str(tmp_path / "sounds"))
    quota_module.media_quota._used.clear()

    store = MetadataStore(str(tmp_path / "app.db"))
    store.init_db()
    credits = GenerationCredits(store)
    monkeypatch.setattr(plan_service, "_credits", credits)

    impulse_responses.init_impulse_response_router(ImpulseResponseService())
    app = FastAPI(dependencies=[Depends(enforce_access)])
    app.add_exception_handler(ApiError, api_error_handler)
    app.include_router(impulse_responses.router)

    users = {
        name: store.create_user(f"{name}@example.com", name, plan=plan, space_id=new_space_id())
        for name, plan in (("alice", PLAN_FREE), ("mia", PLAN_MEMBER))
    }

    @app.middleware("http")
    async def identity(request: Request, call_next):
        user = users.get(request.headers.get("x-user", ""))
        state = request.state
        state.session_id = user["space_id"] if user else ""
        state.user_hash = user["user_hash"] if user else None
        state.plan = user["plan"] if user else None
        return await call_next(request)

    wav = tmp_path / "ir.wav"
    t = np.arange(4800) / 48000
    sf.write(str(wav), (0.1 * np.exp(-t / 0.05)).astype(np.float32), 48000, subtype="FLOAT")

    class Env:
        client = TestClient(app)
        file = wav

        def upload(self, name: str, filename: str = "room.wav"):
            with open(wav, "rb") as handle:
                return self.client.post("/api/impulse-responses/upload", headers={"x-user": name},
                                        data={"name": "room", "measure": "false"},
                                        files={"file": (filename, handle, "audio/wav")})

        def get(self, name: str, path: str):
            return self.client.get(path, headers={"x-user": name})

    return Env()


@pytest.mark.parametrize("name", ["alice", "mia"])
def test_an_account_imports_lists_and_deletes_its_own_impulse_response(env, name):
    uploaded = env.upload(name)
    assert uploaded.status_code == 200, uploaded.text
    ir_id = uploaded.json()["id"]
    listed = env.get(name, "/api/impulse-responses").json()["impulse_responses"]
    assert [ir["id"] for ir in listed] == [ir_id]
    deleted = env.client.delete(f"/api/impulse-responses/{ir_id}", headers={"x-user": name})
    assert deleted.status_code == 200
    assert env.get(name, "/api/impulse-responses").json()["impulse_responses"] == []


def test_a_free_account_does_not_see_the_impulse_responses_of_another(env):
    env.upload("mia")
    assert env.get("alice", "/api/impulse-responses").json()["impulse_responses"] == []


def test_a_free_import_still_stops_at_the_storage_limit(env, monkeypatch):
    monkeypatch.setattr(quota_module, "FREE_MEDIA_MAX_BYTES", 1)
    assert env.upload("alice").status_code == 200  # the first one fits: the check is made before the write
    refused = env.upload("alice")
    assert refused.status_code == 403 and refused.json()["code"] == "storage_limit"
    quota_module.media_quota._used.clear()
    monkeypatch.setattr(quota_module, "MEDIA_STORAGE_LIMIT_BYTES", 10 ** 9)
    assert env.upload("mia").status_code == 200  # a member has its own, larger limit


def test_a_free_import_is_counted_against_the_daily_allowance_a_members_is_not_refused(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_AUDIO_TOOLS_PER_DAY", 2)
    assert [env.upload("alice").status_code for _ in range(2)] == [200, 200]
    refused = env.upload("alice")
    assert refused.status_code == 429 and refused.json()["code"] == "daily_limit"
    assert all(env.upload("mia").status_code == 200 for _ in range(4))


def test_the_import_still_accepts_wav_files_only(env):
    assert env.upload("alice", filename="room.mp3").status_code == 400
