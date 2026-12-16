"""Free users' GPU jobs wait in a second queue ("<queue>:free") that workers lease after the members' one
(services/job_store.py): position, totals, cancel, the reaper, queue depths and clip-level yielding all know it."""

import asyncio
import time

import fakeredis
import pytest

from config.constants import (
    JOB_STATUS_CANCELLED,
    JOB_STATUS_QUEUED,
    JOB_TYPE_PYROOMACOUSTICS,
    JOB_TYPE_SA3,
    JOB_TYPE_SOUND,
)
from services.job_store import AsyncJobStore, WorkerJobStore, job_key, lease_queue_keys

GPU = "queue:gpu"
GPU_FREE = "queue:gpu:free"


@pytest.fixture
def stores():
    server = fakeredis.FakeServer()
    api = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=server, decode_responses=True))
    worker = WorkerJobStore(client=fakeredis.FakeRedis(server=server, decode_responses=True))
    return api, worker


def run(coro):
    return asyncio.run(coro)


def test_workers_lease_the_members_queue_first():
    assert lease_queue_keys(JOB_TYPE_SOUND) == [GPU, GPU_FREE]
    assert lease_queue_keys(JOB_TYPE_SA3) == ["queue:sa3", "queue:sa3:free"]
    assert lease_queue_keys(JOB_TYPE_PYROOMACOUSTICS) == ["queue:cpu-light"]


def test_a_free_job_waits_behind_every_members_job(stores):
    api, worker = stores

    async def body():
        free = await api.enqueue(JOB_TYPE_SOUND, "space-free", {"n": 1}, free=True)
        member = await api.enqueue(JOB_TYPE_SOUND, "space-member", {"n": 2})
        assert await api.redis.lrange(GPU_FREE, 0, -1) == [free]
        assert (await api.get(member)).position == 1
        view = await api.get(free)
        assert (view.position, view.total) == (2, 2)
        first = worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        second = worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        assert (first.job_id, second.job_id) == (member, free)
        assert (first.queue, second.queue) == (GPU, GPU_FREE)

    run(body())


def test_a_members_job_position_ignores_the_free_queue(stores):
    api, _ = stores

    async def body():
        await api.enqueue(JOB_TYPE_SOUND, "space-free", {}, free=True)
        member = await api.enqueue(JOB_TYPE_SOUND, "space-member", {})
        view = await api.get(member)
        assert (view.position, view.total) == (1, 1)

    run(body())


def test_only_gpu_like_jobs_go_to_a_free_queue(stores):
    api, _ = stores

    async def body():
        job_id = await api.enqueue(JOB_TYPE_PYROOMACOUSTICS, "space-free", {}, free=True)
        assert await api.redis.hget(job_key(job_id), "queue") == "queue:cpu-light"

    run(body())


def test_cancelling_a_queued_free_job_takes_it_out_of_the_free_queue(stores):
    api, worker = stores

    async def body():
        job_id = await api.enqueue(JOB_TYPE_SA3, "space-free", {}, free=True)
        assert await api.cancel(job_id, owner="space-free")
        assert (await api.get(job_id)).status == JOB_STATUS_CANCELLED
        assert await api.redis.llen("queue:sa3:free") == 0
        assert await api.redis.scard("session:space-free:pending_gpu") == 0
        assert worker.lease(lease_queue_keys(JOB_TYPE_SA3), timeout=1) is None

    run(body())


def test_the_reaper_puts_a_stale_free_job_back_into_the_free_queue(stores):
    api, worker = stores

    async def body():
        job_id = await api.enqueue(JOB_TYPE_SOUND, "space-free", {}, free=True)
        worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        await api.redis.hset(job_key(job_id), "heartbeat", str(time.time() - 10_000))
        assert await api.reap_once() == 1
        assert (await api.get(job_id)).status == JOB_STATUS_QUEUED
        assert await api.redis.lrange(GPU_FREE, 0, -1) == [job_id]
        assert await api.redis.llen(GPU) == 0

    run(body())


def test_requeue_tail_keeps_a_free_job_in_the_free_queue(stores):
    api, worker = stores

    async def body():
        job_id = await api.enqueue(JOB_TYPE_SOUND, "space-free", {"clips": [1, 2]}, free=True)
        job = worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        worker.requeue_tail(job.job_id, {"clips": [2]})
        assert await api.redis.lrange(GPU_FREE, 0, -1) == [job_id]

    run(body())


def test_queue_depths_count_both_queues(stores):
    api, _ = stores

    async def body():
        await api.enqueue(JOB_TYPE_SOUND, "a", {})
        await api.enqueue(JOB_TYPE_SOUND, "b", {}, free=True)
        await api.enqueue(JOB_TYPE_SA3, "c", {}, free=True)
        depths = await api.pool_depths()
        assert (depths["gpu"], depths["sa3"]) == (2, 1)

    run(body())


def test_a_running_job_yields_only_to_jobs_the_lease_would_take_first_or_alongside(stores):
    api, worker = stores

    async def body():
        assert not worker.others_waiting(GPU) and not worker.others_waiting(GPU_FREE)
        await api.enqueue(JOB_TYPE_SOUND, "b", {}, free=True)
        assert not worker.others_waiting(GPU)  # a member's job never yields to a free one
        assert worker.others_waiting(GPU_FREE)  # free jobs take turns
        await api.redis.delete(GPU_FREE)
        await api.enqueue(JOB_TYPE_SOUND, "a", {})
        assert worker.others_waiting(GPU) and worker.others_waiting(GPU_FREE)

    run(body())


def test_a_free_jobs_wait_is_logged(stores, capsys):
    api, worker = stores

    async def body():
        await api.enqueue(JOB_TYPE_SOUND, "b", {}, free=True)
        worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)

    run(body())
    assert "waited" in capsys.readouterr().out
