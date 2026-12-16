"""Routes that take an uploaded file read it through ``routers.model_deps.capped_form``: the body is never held whole
when it is larger than the route's cap (413, nothing staged), and it is read only after the access check, so a free
account is refused before its upload is read. The fields and answers are those of the former ``File``/``Form``
parameters."""

import asyncio

import fakeredis
import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from config.constants import PLAN_FREE, PLAN_MEMBER
from routers import directivities, stable_audio
from services import plan_service
from services.api_errors import ApiError, api_error_handler
from services.job_store import AsyncJobStore
from services.metadata_store import MetadataStore

SPACE = "a" * 32
USER = "b" * 64
CAP = 4096


class Env:
    def __init__(self, tmp_path, monkeypatch):
        self.jobs = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(decode_responses=True))
        self.tmp = tmp_path
        for module in (stable_audio, directivities):
            monkeypatch.setattr(module, "job_store", self.jobs)
        monkeypatch.setattr(stable_audio, "AUDIO_UPLOAD_MAX_BYTES", CAP)
        monkeypatch.setattr(stable_audio, "STABLE_AUDIO_SOURCE_DIR", str(tmp_path / "sa3_sources"))
        monkeypatch.setattr(stable_audio, "user_sounds_dir", lambda space: tmp_path / "sounds" / space)
        monkeypatch.setattr(directivities, "DIRECTIVITY_MAX_UPLOAD_BYTES", CAP)
        monkeypatch.setattr(directivities, "DIRECTIVITY_UPLOAD_DIR", str(tmp_path / "staging"))
        monkeypatch.setattr(directivities, "library_dir", lambda user: tmp_path / "library" / user)
        metadata = MetadataStore(str(tmp_path / "app.db"))
        metadata.init_db()
        monkeypatch.setattr(directivities, "metadata_store", metadata)
        monkeypatch.setattr(plan_service, "_credits", None)

    def client(self, plan: str) -> TestClient:
        app = FastAPI(dependencies=[Depends(plan_service.enforce_access)])
        app.add_exception_handler(ApiError, api_error_handler)

        @app.middleware("http")
        async def identity(request: Request, call_next):
            request.state.session_id, request.state.user_hash, request.state.plan = SPACE, USER, plan
            return await call_next(request)

        app.include_router(stable_audio.router)
        app.include_router(directivities.router)
        return TestClient(app)

    def staged(self) -> list[str]:
        return sorted(p.name for p in self.tmp.rglob("*") if p.is_file() and p.name != "app.db"
                      and not p.name.startswith("app.db"))


@pytest.fixture
def env(tmp_path, monkeypatch):
    return Env(tmp_path, monkeypatch)


TRANSFORM = "/api/stable-audio/transform"
INSPECT = "/api/me/directivities/inspect"
IMPORT = "/api/me/directivities/import"


def test_a_transform_larger_than_the_cap_is_refused_and_nothing_is_staged(env):
    response = env.client(PLAN_MEMBER).post(TRANSFORM, files={"audio": ("a.wav", b"x" * (CAP + 1), "audio/wav")})
    assert response.status_code == 413
    assert env.staged() == []


def test_a_transform_within_the_cap_keeps_its_fields_and_answer(env):
    response = env.client(PLAN_MEMBER).post(
        TRANSFORM, files={"audio": ("a.wav", b"RIFF" + b"x" * 100, "audio/wav")},
        data={"mode": "restyle", "prompt": "rain", "steps": "12", "seed": "7"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"job_id", "position", "total"}
    job = asyncio.run(env.jobs.redis.hgetall(f"job:{body['job_id']}"))
    assert '"steps": 12' in job["payload"] and '"prompt": "rain"' in job["payload"]


def test_a_transform_field_of_the_wrong_kind_is_still_422(env):
    response = env.client(PLAN_MEMBER).post(
        TRANSFORM, files={"audio": ("a.wav", b"x", "audio/wav")}, data={"steps": "many"})
    assert response.status_code == 422


def test_a_transform_without_audio_is_still_422(env):
    assert env.client(PLAN_MEMBER).post(TRANSFORM, data={"mode": "restyle"}).status_code == 422


@pytest.mark.parametrize("path", [TRANSFORM, INSPECT, IMPORT])
def test_a_free_account_is_refused_before_its_upload_is_read(env, path):
    response = env.client(PLAN_FREE).post(path, files={"file": ("a.sofa", b"x" * (CAP + 1)),
                                                       "audio": ("a.wav", b"x" * (CAP + 1))})
    assert response.status_code == 403 and response.json()["code"] == "members_only"
    assert env.staged() == []


@pytest.mark.parametrize("path", [INSPECT, IMPORT])
def test_a_directivity_larger_than_the_cap_is_refused_and_nothing_is_staged(env, path):
    response = env.client(PLAN_MEMBER).post(path, files={"file": ("a.sofa", b"x" * (CAP + 1))}, data={"name": "Mine"})
    assert response.status_code == 413
    assert env.staged() == []


def test_a_directivity_import_within_the_cap_still_queues_the_job(env):
    response = env.client(PLAN_MEMBER).post(IMPORT, files={"file": ("a.sofa", b"x" * 100)}, data={"name": "Mine"})
    assert response.status_code == 200, response.text
    assert set(response.json()) == {"job_id", "position", "total"}


def test_a_directivity_import_without_a_name_is_still_422(env):
    response = env.client(PLAN_MEMBER).post(IMPORT, files={"file": ("a.sofa", b"x" * 100)})
    assert response.status_code == 422
