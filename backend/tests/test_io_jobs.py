"""
Behaviour of services/io_jobs.start_io_job (in-process LLM/TTS jobs), with fakeredis.

Pins what a caller sees: the job id comes back at once, the job record is created
queued, and the background task ends it completed (with the factory's result),
error (with the readable message) or cancelled (when cancel was requested first).

Run: pytest backend/tests/test_io_jobs.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import fakeredis
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from config.constants import (  # noqa: E402
    JOB_STATUS_CANCELLED,
    JOB_STATUS_COMPLETED,
    JOB_STATUS_ERROR,
    JOB_STATUS_QUEUED,
    JOB_TYPE_LLM,
    JOB_TYPE_TTS,
)
from services import io_jobs  # noqa: E402
from services.job_store import AsyncJobStore  # noqa: E402


@pytest.fixture
def store(monkeypatch):
    client = fakeredis.aioredis.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True)
    api = AsyncJobStore(client=client)
    monkeypatch.setattr(io_jobs, "job_store", api)
    return api


_TERMINAL = (JOB_STATUS_COMPLETED, JOB_STATUS_ERROR, JOB_STATUS_CANCELLED)


async def _settle(store: AsyncJobStore, job_id: str) -> None:
    """Wait (at most 2 s) for the task started by start_io_job to end the job."""
    async def ended() -> None:
        while (await store.get(job_id)).status not in _TERMINAL:
            await asyncio.sleep(0.01)
    await asyncio.wait_for(ended(), timeout=2)


def test_returns_at_once_with_a_queued_job(store):
    async def body():
        started = asyncio.Event()
        release = asyncio.Event()

        async def factory(job_id: str) -> None:
            started.set()
            await release.wait()
            await store.complete(job_id, {"ok": True})

        job_id = await io_jobs.start_io_job(JOB_TYPE_LLM, "space-a", factory)
        view = await store.get(job_id)
        assert view.status == JOB_STATUS_QUEUED
        assert view.session_id == "space-a"
        assert view.type == JOB_TYPE_LLM
        await started.wait()
        release.set()
        await _settle(store, job_id)
        assert (await store.get(job_id)).status == JOB_STATUS_COMPLETED

    asyncio.run(body())


def test_success_keeps_the_factory_result(store):
    async def body():
        async def factory(job_id: str) -> None:
            await store.set_progress(job_id, 50, "Half")
            await store.complete(job_id, {"text": "done", "n": 2})

        job_id = await io_jobs.start_io_job(JOB_TYPE_TTS, "space-a", factory)
        await _settle(store, job_id)
        view = await store.get(job_id)
        assert view.status == JOB_STATUS_COMPLETED
        assert view.result == {"text": "done", "n": 2}
        assert not view.error

    asyncio.run(body())


def test_exception_marks_the_job_error_with_the_message(store):
    async def body():
        async def factory(job_id: str) -> None:
            raise RuntimeError("model unavailable")

        job_id = await io_jobs.start_io_job(JOB_TYPE_LLM, "space-a", factory)
        await _settle(store, job_id)
        view = await store.get(job_id)
        assert view.status == JOB_STATUS_ERROR
        assert "model unavailable" in (view.error or "")
        assert view.result is None

    asyncio.run(body())


def test_exception_after_cancel_request_marks_the_job_cancelled(store):
    async def body():
        async def factory(job_id: str) -> None:
            await store.set_progress(job_id, 10, "Running")  # running: cancel only sets the flag
            assert await store.cancel(job_id)
            raise RuntimeError("stopped")

        job_id = await io_jobs.start_io_job(JOB_TYPE_LLM, "space-a", factory)
        await _settle(store, job_id)
        view = await store.get(job_id)
        assert view.status == JOB_STATUS_CANCELLED
        assert not view.error

    asyncio.run(body())
