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
from services import job_store as job_store_module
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


# ── a free job that waited too long ──────────────────────────────────────
def _age(api, job_id, seconds):
    """The job was first queued ``seconds`` ago (and last queued then too)."""
    then = str(time.time() - seconds)
    return api.redis.hset(job_key(job_id), mapping={"queued_at": then, "first_queued_at": then})


def test_a_free_job_that_waited_too_long_is_taken_before_the_members_queue(stores, monkeypatch):
    monkeypatch.setattr(job_store_module, "FREE_QUEUE_MAX_WAIT_S", 900)
    api, worker = stores

    async def body():
        old_free = await api.enqueue(JOB_TYPE_SOUND, "space-free", {}, free=True)
        await _age(api, old_free, 1000)
        members = [await api.enqueue(JOB_TYPE_SOUND, "space-member", {}) for _ in range(2)]
        first = worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        assert (first.job_id, first.queue) == (old_free, GPU_FREE)
        assert [worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id for _ in range(2)] == members

    run(body())


def test_at_most_one_starved_free_job_between_two_members_jobs(stores, monkeypatch):
    monkeypatch.setattr(job_store_module, "FREE_QUEUE_MAX_WAIT_S", 900)
    api, worker = stores

    async def body():
        free = [await api.enqueue(JOB_TYPE_SOUND, "space-free", {"n": n}, free=True) for n in range(3)]
        for job_id in free:
            await _age(api, job_id, 1000)
        members = [await api.enqueue(JOB_TYPE_SOUND, "space-member", {"n": n}) for n in range(2)]
        order = [worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id for _ in range(5)]
        assert order == [free[0], members[0], free[1], members[1], free[2]]

    run(body())


def test_a_free_job_that_waited_less_stays_behind_the_members(stores, monkeypatch):
    monkeypatch.setattr(job_store_module, "FREE_QUEUE_MAX_WAIT_S", 900)
    api, worker = stores

    async def body():
        free = await api.enqueue(JOB_TYPE_SOUND, "space-free", {}, free=True)
        await _age(api, free, 100)
        member = await api.enqueue(JOB_TYPE_SOUND, "space-member", {})
        order = [worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id for _ in range(2)]
        assert order == [member, free]

    run(body())


def test_only_the_gpu_pairs_know_starved_free_jobs(stores):
    _, worker = stores
    assert worker.lease(["queue:cpu-light"], timeout=1) is None  # no free queue: a plain lease


def test_the_wait_counts_from_the_first_queueing_across_yields_and_requeues(stores, monkeypatch):
    monkeypatch.setattr(job_store_module, "FREE_QUEUE_MAX_WAIT_S", 900)
    monkeypatch.setattr(job_store_module, "JOB_MAX_ATTEMPTS", 10)  # every lease after a yield counts as an attempt
    api, worker = stores

    async def body():
        free = await api.enqueue(JOB_TYPE_SOUND, "space-free", {"clips": [1, 2, 3]}, free=True)
        await _age(api, free, 1000)
        members = [await api.enqueue(JOB_TYPE_SOUND, "space-member", {"n": n}) for n in range(3)]
        assert worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id == free
        worker.requeue_tail(free, {"clips": [2, 3]})  # it yielded: queued again just now
        assert worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id == members[0]
        assert worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id == free  # still starved
        await api.redis.hset(job_key(free), "heartbeat", str(time.time() - 10_000))
        assert await api.reap_once() == 1  # the reaper requeues it: the first wait still counts
        assert worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id == members[1]
        assert worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1).job_id == free

    run(body())


def test_a_starved_free_job_runs_up_to_the_starved_clips_before_it_yields(stores, monkeypatch):
    monkeypatch.setattr(job_store_module, "FREE_QUEUE_MAX_WAIT_S", 900)
    from config.constants import FREE_STARVED_CLIPS
    assert FREE_STARVED_CLIPS == 5
    api, worker = stores

    async def body():
        free = await api.enqueue(JOB_TYPE_SOUND, "space-free", {}, free=True)
        await _age(api, free, 1000)
        await api.enqueue(JOB_TYPE_SOUND, "space-member", {})
        job = worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        assert job.job_id == free
        after_each_clip = [worker.others_waiting(job.queue, job.job_id) for _ in range(FREE_STARVED_CLIPS)]
        assert after_each_clip == [False] * (FREE_STARVED_CLIPS - 1) + [True]

    run(body())


def test_a_free_job_leased_in_turn_yields_after_its_first_clip(stores):
    api, worker = stores

    async def body():
        free = await api.enqueue(JOB_TYPE_SOUND, "space-free", {}, free=True)
        job = worker.lease(lease_queue_keys(JOB_TYPE_SOUND), timeout=1)
        await api.enqueue(JOB_TYPE_SOUND, "space-member", {})
        assert job.job_id == free and worker.others_waiting(job.queue, job.job_id)

    run(body())
