"""
Unit tests for services/job_store.py using fakeredis (no real Redis needed).

Run: pytest backend/tests/test_job_store.py
"""
from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

import fakeredis
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from services.job_store import (  # noqa: E402
    AsyncJobStore,
    WorkerJobStore,
    JobNotFoundError,
    GpuQueueFullError,
    job_key,
)
from config.constants import (  # noqa: E402
    JOB_TYPE_SOUND,
    JOB_TYPE_PYROOMACOUSTICS,
    JOB_STATUS_QUEUED,
    JOB_STATUS_RUNNING,
    JOB_STATUS_COMPLETED,
    JOB_STATUS_CANCELLED,
    GPU_QUEUE_PER_SESSION_MAX,
    JOB_MAX_ATTEMPTS,
    JOB_QUEUED_MAX_AGE_S,
    JOB_QUEUED_EXPIRED_MESSAGE,
    QUEUE_CPU_LIGHT,
)


def make_stores():
    """Return (AsyncJobStore, WorkerJobStore) sharing one in-memory fake server."""
    server = fakeredis.FakeServer()
    async_client = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
    sync_client = fakeredis.FakeRedis(server=server, decode_responses=True)
    api_store = AsyncJobStore(client=async_client)
    worker_store = WorkerJobStore(client=sync_client)
    return api_store, worker_store


def run(coro):
    return asyncio.run(coro)


def test_enqueue_and_get_queued_position():
    api, _ = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {"foo": "bar"})
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_QUEUED
        assert view.position == 1
        assert view.total == 1
        assert view.type == JOB_TYPE_PYROOMACOUSTICS

    run(body())


def test_list_session_jobs_scopes_and_orders():
    api, _ = make_stores()

    async def body():
        a1 = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        time.sleep(0.01)
        a2 = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        b1 = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-b", {})
        await api.complete(a2, {"ok": True})

        jobs_a = await api.list_session_jobs("session-a")
        assert [j.job_id for j in jobs_a] == [a2, a1]  # newest first
        assert jobs_a[0].status == JOB_STATUS_COMPLETED
        assert jobs_a[0].result == {"ok": True}

        jobs_b = await api.list_session_jobs("session-b")
        assert [j.job_id for j in jobs_b] == [b1]

        assert await api.list_session_jobs("session-c") == []
        assert await api.list_session_jobs("") == []

    run(body())


def test_get_unknown_job_raises():
    api, _ = make_stores()

    async def body():
        with pytest.raises(JobNotFoundError):
            await api.get("does-not-exist")

    run(body())


def test_lease_progress_complete_roundtrip():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {"x": 1})

        job = worker.lease([QUEUE_CPU_LIGHT], timeout=1)
        assert job is not None
        assert job.job_id == job_id
        assert job.payload == {"x": 1}
        assert job.attempts == 1

        running_view = await api.get(job_id)
        assert running_view.status == JOB_STATUS_RUNNING
        assert running_view.position is None

        worker.set_progress(job_id, 42, "Halfway there", partial={"clips": 1})
        mid_view = await api.get(job_id)
        assert mid_view.progress == 42
        assert mid_view.status_text == "Halfway there"
        assert mid_view.partial == {"clips": 1}

        worker.complete(job_id, {"rir": "ok"})
        done_view = await api.get(job_id)
        assert done_view.status == JOB_STATUS_COMPLETED
        assert done_view.progress == 100
        assert done_view.result == {"rir": "ok"}

    run(body())


def test_fail_sets_error_status():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        worker.lease([QUEUE_CPU_LIGHT], timeout=1)
        worker.fail(job_id, "boom")
        view = await api.get(job_id)
        assert view.status == "error"
        assert view.error == "boom"

    run(body())


def test_cancel_queued_job_removes_from_list():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        cancelled = await api.cancel(job_id)
        assert cancelled is True
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_CANCELLED

        # Queue must be empty — a lease should time out immediately.
        assert worker.lease([QUEUE_CPU_LIGHT], timeout=1) is None

    run(body())


def test_cancel_running_job_sets_flag_and_publishes():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        worker.lease([QUEUE_CPU_LIGHT], timeout=1)

        pubsub = worker.redis.pubsub()
        pubsub.subscribe("job:cancel")
        pubsub.get_message(timeout=1)  # consume the "subscribe" confirmation

        cancelled = await api.cancel(job_id)
        assert cancelled is True
        assert worker.is_cancel_requested(job_id) is True

        msg = pubsub.get_message(timeout=1)
        assert msg is not None
        assert msg["data"] == job_id

        worker.mark_cancelled(job_id)
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_CANCELLED

    run(body())


def test_requeue_tail_for_clip_level_yielding():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_SOUND, "session-a", {"clips": [1, 2, 3]})
        job = worker.lease(["queue:gpu"], timeout=1)
        assert job is not None

        worker.requeue_tail(job_id, {"clips": [2, 3]})
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_QUEUED
        assert view.position == 1

        job2 = worker.lease(["queue:gpu"], timeout=1)
        assert job2 is not None
        assert job2.job_id == job_id
        assert job2.payload == {"clips": [2, 3]}
        assert job2.attempts == 2

    run(body())


def test_per_session_gpu_cap_enforced():
    api, _ = make_stores()

    async def body():
        for _ in range(GPU_QUEUE_PER_SESSION_MAX):
            await api.enqueue(JOB_TYPE_SOUND, "session-cap", {})
        with pytest.raises(GpuQueueFullError):
            await api.enqueue(JOB_TYPE_SOUND, "session-cap", {})

        # A different session is unaffected.
        job_id = await api.enqueue(JOB_TYPE_SOUND, "session-other", {})
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_QUEUED

    run(body())


def test_pool_depths():
    api, _ = make_stores()

    async def body():
        await api.enqueue(JOB_TYPE_SOUND, "s1", {})
        await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "s1", {})
        await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "s1", {})
        depths = await api.pool_depths()
        assert depths == {"gpu": 1, "sa3": 0, "cpu": 0, "cpu_light": 2, "pffdtd": 0, "sim": 0, "sim_running": 0}

    run(body())


def test_reaper_requeues_stale_running_job_then_fails_after_max_attempts():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        worker.lease([QUEUE_CPU_LIGHT], timeout=1)

        # Simulate a dead worker: heartbeat far in the past.
        stale = time.time() - 10_000
        await api.redis.hset(job_key(job_id), "heartbeat", str(stale))

        acted = await api.reap_once()
        assert acted == 1
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_QUEUED

        # Lease again, bump attempts up to the max, then let it go stale again.
        worker.lease([QUEUE_CPU_LIGHT], timeout=1)
        await api.redis.hset(job_key(job_id), "attempts", str(JOB_MAX_ATTEMPTS))
        await api.redis.hset(job_key(job_id), "heartbeat", str(stale))

        acted2 = await api.reap_once()
        assert acted2 == 1
        final_view = await api.get(job_id)
        assert final_view.status == "error"

    run(body())


def test_io_job_lifecycle_no_queue():
    api, _ = make_stores()

    async def body():
        job_id = await api.enqueue_io("llm", "session-a")
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_QUEUED
        assert view.position is None
        assert view.total is None

        await api.set_progress(job_id, 40, "Generating...")
        mid_view = await api.get(job_id)
        assert mid_view.status == JOB_STATUS_RUNNING
        assert mid_view.progress == 40

        await api.complete(job_id, {"text": "done"})
        done_view = await api.get(job_id)
        assert done_view.status == JOB_STATUS_COMPLETED
        assert done_view.result == {"text": "done"}

    run(body())


def test_io_job_reap_once_never_touches_io_jobs():
    api, _ = make_stores()

    async def body():
        job_id = await api.enqueue_io("llm", "session-a")
        await api.set_progress(job_id, 10, "Working...")
        stale = time.time() - 10_000
        await api.redis.hset(job_key(job_id), "heartbeat", str(stale))

        acted = await api.reap_once()
        assert acted == 0  # IO jobs have no queue key — reaper must skip them
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_RUNNING

    run(body())


def test_sweep_orphaned_io_jobs_marks_running_as_error():
    api, _ = make_stores()

    async def body():
        job_id = await api.enqueue_io("llm", "session-a")
        await api.set_progress(job_id, 10, "Working...")

        acted = await api.sweep_orphaned_io_jobs(("llm", "model_analysis", "tts"), "Server restarted")
        assert acted == 1
        view = await api.get(job_id)
        assert view.status == "error"
        assert view.error == "Server restarted"

    run(body())


def test_reaper_expires_jobs_queued_over_the_max_age():
    api, _ = make_stores()

    async def body():
        old = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        fresh = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        io_old = await api.enqueue_io("tts", "session-a")
        long_ago = time.time() - JOB_QUEUED_MAX_AGE_S - 60
        for job_id in (old, io_old):
            await api.redis.hset(job_key(job_id), mapping={"created": str(long_ago), "heartbeat": str(long_ago)})

        acted = await api.reap_once()
        assert acted == 2
        for job_id in (old, io_old):
            view = await api.get(job_id)
            assert view.status == "error"
            assert view.error == JOB_QUEUED_EXPIRED_MESSAGE
            assert await api.redis.ttl(job_key(job_id)) > 0
        assert (await api.get(fresh)).status == JOB_STATUS_QUEUED
        # the expired job left the worker queue; the fresh one is still in it
        assert await api.redis.lrange(QUEUE_CPU_LIGHT, 0, -1) == [fresh]

    run(body())


def test_reaper_keeps_a_requeued_job_created_long_ago():
    api, _ = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "session-a", {})
        long_ago = time.time() - JOB_QUEUED_MAX_AGE_S - 60
        # created long ago, but a worker heartbeat shows it ran until recently
        await api.redis.hset(job_key(job_id), mapping={"created": str(long_ago), "heartbeat": str(time.time())})
        assert await api.reap_once() == 0
        assert (await api.get(job_id)).status == JOB_STATUS_QUEUED

    run(body())


# ── a cancelled job stays cancelled ───────────────────────────────────────
def test_a_queued_io_job_cancelled_is_flagged_and_no_late_write_reopens_it():
    api, _ = make_stores()

    async def body():
        job_id = await api.enqueue_io("llm", "session-a")
        assert await api.cancel(job_id)
        assert await api.is_cancel_requested(job_id)
        await api.set_progress(job_id, 40, "Generating...")
        await api.complete(job_id, {"text": "done"})
        await api.fail(job_id, "late")
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_CANCELLED
        assert view.result is None and view.error is None and view.progress == 0

    run(body())


def test_a_worker_never_writes_over_a_cancelled_job():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_SOUND, "session-a", {"clips": []})
        job = worker.lease(["queue:gpu"], timeout=1)
        worker.mark_cancelled(job.job_id)
        worker.set_progress(job_id, 50, "Generating sound 2/3")
        worker.complete(job_id, [{"url": "x"}])
        worker.fail(job_id, "late")
        view = await api.get(job_id)
        assert view.status == JOB_STATUS_CANCELLED
        assert view.result is None and view.error is None and view.status_text == "Cancelled"

    run(body())


def test_a_job_cancelled_between_its_pop_and_its_start_is_not_started():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue(JOB_TYPE_SOUND, "session-a", {})
        assert worker.redis.lpop("queue:gpu") == job_id  # the worker's BLPOP took it
        assert await api.cancel(job_id)  # still 'queued' in its hash
        assert worker._start(job_id, "queue:gpu") is None
        assert (await api.get(job_id)).status == JOB_STATUS_CANCELLED

    run(body())


def test_late_writes_to_a_forgotten_job_create_nothing():
    api, worker = make_stores()

    async def body():
        job_id = await api.enqueue_io("llm", "session-a")
        await api.redis.delete(job_key(job_id))
        await api.set_progress(job_id, 10, "x")
        worker.set_progress(job_id, 10, "x")
        assert not await api.redis.exists(job_key(job_id))

    run(body())
