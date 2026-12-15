"""The unified job routes answer only the job's own space: another space's job is a 404, like an unknown id."""

import asyncio

import fakeredis
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from config.constants import JOB_STATUS_CANCELLED, JOB_STATUS_QUEUED, JOB_TYPE_PYROOMACOUSTICS
from routers import jobs
from services.job_store import AsyncJobStore

OWNER = "space-owner-0123456789"
OTHER = "space-other-9876543210"
SECRET_PROMPT = "a secret prompt"


@pytest.fixture
def env(monkeypatch):
    store = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(decode_responses=True))
    monkeypatch.setattr(jobs, "job_store", store)
    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):  # stands in for SessionMiddleware
        request.state.session_id = request.headers.get("x-space", "")
        return await call_next(request)

    app.include_router(jobs.router)
    client = TestClient(app)
    job_id = asyncio.run(store.enqueue(JOB_TYPE_PYROOMACOUSTICS, OWNER, {"prompt": SECRET_PROMPT}))
    return client, store, job_id


def test_owner_reads_and_lists_the_job(env):
    client, _, job_id = env
    response = client.get(f"/api/jobs/{job_id}", headers={"x-space": OWNER})
    assert response.status_code == 200
    assert response.json()["status"] == JOB_STATUS_QUEUED
    listed = client.get("/api/jobs", headers={"x-space": OWNER}).json()
    assert [j["job_id"] for j in listed] == [job_id]


@pytest.mark.parametrize("space", [OTHER, ""])
def test_job_of_another_space_answers_like_an_unknown_id(env, space):
    client, _, job_id = env
    foreign = client.get(f"/api/jobs/{job_id}", headers={"x-space": space})
    unknown = client.get("/api/jobs/no-such-job", headers={"x-space": space})
    assert foreign.status_code == unknown.status_code == 404
    assert foreign.json() == unknown.json()
    assert OWNER not in foreign.text and SECRET_PROMPT not in foreign.text
    assert client.get("/api/jobs", headers={"x-space": space}).json() == []


@pytest.mark.parametrize("space", [OTHER, ""])
def test_another_space_cannot_cancel_the_job(env, space):
    client, store, job_id = env
    response = client.post(f"/api/jobs/{job_id}/cancel", headers={"x-space": space})
    assert response.status_code == 404
    assert response.json() == client.post("/api/jobs/no-such-job/cancel", headers={"x-space": space}).json()
    assert asyncio.run(store.get(job_id)).status == JOB_STATUS_QUEUED


def test_owner_cancels_the_job(env):
    client, store, job_id = env
    response = client.post(f"/api/jobs/{job_id}/cancel", headers={"x-space": OWNER})
    assert response.status_code == 200 and response.json()["cancelled"] is True
    assert asyncio.run(store.get(job_id)).status == JOB_STATUS_CANCELLED


def test_job_without_owner_is_nobody_s(env):
    """A job hash with no space (never expected) is not readable, cancellable or writable by a caller without one."""
    client, store, _ = env
    job_id = asyncio.run(store.enqueue(JOB_TYPE_PYROOMACOUSTICS, "", {}))
    assert client.get(f"/api/jobs/{job_id}").status_code == 404
    assert client.post(f"/api/jobs/{job_id}/cancel").status_code == 404
    assert client.post(f"/api/jobs/{job_id}/meta", json={"meta": {"a": 1}}).status_code == 404
