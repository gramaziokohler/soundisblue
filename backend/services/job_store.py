"""
Redis-backed unified job store.

Replaces the former in-memory `services/task_queue.py` (removed once every
router/worker had been switched over to this Redis-backed store).

Design (see .cursor/plans/multi-user_distributed_backend_a4752c5d.plan.md §4.1):

- Keys: `job:{id}` hash (type, session_id, status, progress, status_text,
  partial, result, error, worker_id, heartbeat, attempts, created, payload,
  cancel_requested, queue, queued_at); lists `queue:gpu` / `queue:cpu`;
  set `session:{sid}:pending_gpu` (GPU fairness cap); pub/sub channel
  `job:cancel`.
- Free accounts' GPU jobs (sound, sa3) wait in `<queue>:free`, which a worker
  leases after the members' queue (`lease_queue_keys`): a free job's position
  counts every members' job before it. A free job that has waited longer than
  FREE_QUEUE_MAX_WAIT_S since it was first queued (`first_queued_at`, kept
  across clip yields and requeues) is taken before the members' queue, at most
  one such job between two members' jobs (a turn key per members' queue), so
  members never starve it; it then runs up to FREE_STARVED_CLIPS clips before
  it yields again (`starved_clips`); its wait is logged when it starts.
- A cancelled job stays cancelled: cancelling a queued job (IO jobs too) sets
  `cancel_requested` as well, and set_progress, complete, fail, the start of a
  leased job and requeue_tail change the hash only while it is not cancelled,
  each one atomic conditional write (WATCH/MULTI). A hash that is gone (a
  forgotten space) is never re-created by a late write.
- `AsyncJobStore` (redis.asyncio) is used by the API process: enqueue, get,
  cancel, pool_depths, and the reaper.
- `WorkerJobStore` (sync redis) is used by worker processes: lease,
  heartbeat, set_progress, complete, fail, requeue_tail, cancel polling.
"""
from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass
from typing import Any, Callable, Optional

import redis as redis_sync
import redis.asyncio as redis_async
from redis.exceptions import WatchError

from config.constants import (
    REDIS_URL,
    JOB_TYPE_QUEUE,
    JOB_TYPE_PFFDTD,
    JOB_TYPE_SA3,
    JOB_TYPE_SOUND,
    GPU_LIKE_JOB_TYPES,
    JOB_STATUS_QUEUED,
    JOB_STATUS_RUNNING,
    JOB_STATUS_COMPLETED,
    JOB_STATUS_CANCELLED,
    JOB_STATUS_ERROR,
    JOB_CANCEL_CHANNEL,
    JOB_HEARTBEAT_TIMEOUT_S,
    JOB_RESULT_TTL_S,
    JOB_SCAN_COUNT,
    JOB_MAX_ATTEMPTS,
    JOB_QUEUED_MAX_AGE_S,
    JOB_QUEUED_EXPIRED_MESSAGE,
    GPU_QUEUE_PER_SESSION_MAX,
    FREE_QUEUE_MAX_WAIT_S,
    FREE_QUEUE_SUFFIX,
    FREE_QUEUE_TURN_SUFFIX,
    FREE_STARVED_CLIPS,
    QUEUE_CPU,
    QUEUE_CPU_LIGHT,
    SIM_ACTIVE_KEY,
    SIM_LEASE_LOCK_KEY,
    SIM_LEASE_LOCK_MS,
    SIM_QUEUE_PREFIX,
    SIM_SPACES_KEY,
)
from services.sim_scheduler import is_sim_queue, pick_space, queue_for, queue_position


class JobNotFoundError(Exception):
    """Raised when a job_id has no corresponding Redis hash."""


class GpuQueueFullError(Exception):
    """Raised when a session already has GPU_QUEUE_PER_SESSION_MAX jobs pending."""


def job_key(job_id: str) -> str:
    return f"job:{job_id}"


def pending_gpu_key(session_id: str) -> str:
    return f"session:{session_id}:pending_gpu"


@dataclass
class Job:
    """View returned by WorkerJobStore.lease() — a job ready to run."""
    job_id: str
    type: str
    session_id: str
    payload: dict
    attempts: int
    queue: str = ""  # the list it was leased from


@dataclass
class JobView:
    """View returned by AsyncJobStore.get() — full job state for polling."""
    job_id: str
    type: str
    session_id: str
    status: str
    progress: int
    status_text: str
    partial: Optional[Any]
    result: Optional[Any]
    error: Optional[str]
    worker_id: Optional[str]
    created: float
    position: Optional[int]   # 1-based queue position, None if not queued
    total: Optional[int]      # queue depth for this job's queue
    # Client-published card mapping (model id, config ids, …) so another
    # member's browser can reattach the job to the right cards.
    client_meta: Optional[Any] = None


def _parse_json_field(raw: str) -> Optional[Any]:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None


def _owned_by(data: dict, owner: Optional[str]) -> bool:
    """True when no owner is asked for, or the job hash belongs to this (non-empty) space."""
    return owner is None or (bool(owner) and data.get("session_id") == owner)


def lease_queue_keys(job_type: str) -> list[str]:
    """The queues a worker of ``job_type`` leases, in priority order: the members' one, then, for GPU jobs, the free
    one."""
    queue_key = JOB_TYPE_QUEUE[job_type]
    return [queue_key, queue_key + FREE_QUEUE_SUFFIX] if job_type in GPU_LIKE_JOB_TYPES else [queue_key]


def is_free_queue(queue_key: Optional[str]) -> bool:
    return bool(queue_key) and queue_key.endswith(FREE_QUEUE_SUFFIX)


def _members_queue(free_queue_key: str) -> str:
    return free_queue_key[: -len(FREE_QUEUE_SUFFIX)]


def _queue_key_for_type(job_type: str) -> Optional[str]:
    """Return the Redis list key for a queued (GPU/CPU) job type, or
    None for IO job types (llm/model_analysis/tts) which run immediately as
    asyncio tasks in the API process and never sit in a BLPOP list."""
    return JOB_TYPE_QUEUE.get(job_type)


def _open(data: dict) -> bool:
    """A job hash a late write may still change: it exists and is not cancelled."""
    return bool(data) and data.get("status") != JOB_STATUS_CANCELLED


def _first_queued(data: dict, now: float) -> float:
    """When the job was first queued (older hashes: when it was last queued, else created)."""
    return float(data.get("first_queued_at") or data.get("queued_at") or data.get("created") or now)


def _queue_of(data: dict) -> Optional[str]:
    """The list a job waits in: the one stored at enqueue (simulations: their space's list),
    else its type's queue (jobs enqueued before the field existed)."""
    return data.get("queue") or _queue_key_for_type(data.get("type", ""))


# ─── API-side store (async) ────────────────────────────────────────────────────

class AsyncJobStore:
    """Used by the FastAPI process — enqueue/poll/cancel jobs."""

    def __init__(self, url: str = REDIS_URL, client: Any = None):
        self.redis = client if client is not None else redis_async.from_url(url, decode_responses=True)

    async def enqueue(
        self, job_type: str, session_id: Optional[str], payload: dict, job_id: Optional[str] = None,
        free: bool = False,
    ) -> str:
        """Create a job hash, push it onto its queue, return the job_id.

        ``job_id``: a uuid4 hex the caller chose, to record it before the job can start.
        ``free``: a free account's job; a GPU job then waits in the free queue, behind every members' job.

        Card simulations go to their space's list of the simulation scheduler
        (services/sim_scheduler.py); everything else to its type's queue.
        """
        queue_key = queue_for(job_type, payload, session_id)
        if queue_key is None:
            raise ValueError(f"Job type {job_type!r} has no queue — use enqueue_io() instead")
        if free and job_type in GPU_LIKE_JOB_TYPES:
            queue_key += FREE_QUEUE_SUFFIX

        if job_type in GPU_LIKE_JOB_TYPES and session_id:
            pending_count = await self.redis.scard(pending_gpu_key(session_id))
            if pending_count >= GPU_QUEUE_PER_SESSION_MAX:
                raise GpuQueueFullError(
                    f"Session already has {pending_count} pending GPU jobs "
                    f"(max {GPU_QUEUE_PER_SESSION_MAX})"
                )

        job_id = job_id or uuid.uuid4().hex
        now = time.time()
        mapping = {
            "type": job_type,
            "session_id": session_id or "",
            "status": JOB_STATUS_QUEUED,
            "progress": "0",
            "status_text": "Queued",
            "partial": "",
            "result": "",
            "error": "",
            "worker_id": "",
            "heartbeat": str(now),
            "attempts": "0",
            "created": str(now),
            "payload": json.dumps(payload),
            "cancel_requested": "0",
            "queue": queue_key,
            "queued_at": str(now),
            "first_queued_at": str(now),
        }

        pipe = self.redis.pipeline()
        pipe.hset(job_key(job_id), mapping=mapping)
        pipe.rpush(queue_key, job_id)
        if is_sim_queue(queue_key):
            pipe.sadd(SIM_SPACES_KEY, queue_key[len(SIM_QUEUE_PREFIX):])
        if job_type in GPU_LIKE_JOB_TYPES and session_id:
            pipe.sadd(pending_gpu_key(session_id), job_id)
        await pipe.execute()
        return job_id

    async def get(self, job_id: str, owner: Optional[str] = None) -> JobView:
        """Full state of one job. With ``owner`` (a caller's space id), a job of another space, or any job when
        the caller has no space, raises ``JobNotFoundError`` like an unknown id."""
        data = await self.redis.hgetall(job_key(job_id))
        if not data or not _owned_by(data, owner):
            raise JobNotFoundError(job_id)

        status = data.get("status", JOB_STATUS_QUEUED)
        job_type = data.get("type", "")

        position: Optional[int] = None
        total: Optional[int] = None
        if status == JOB_STATUS_QUEUED:
            queue_key = _queue_of(data)
            if is_sim_queue(queue_key):
                position, total = await self._sim_position(queue_key, job_id)
            elif queue_key is not None:
                pos = await self.redis.lpos(queue_key, job_id)
                total = await self.redis.llen(queue_key)
                position = (pos + 1) if pos is not None else None
                if is_free_queue(queue_key):  # every members' job is leased first
                    ahead = await self.redis.llen(_members_queue(queue_key))
                    total += ahead
                    position = position + ahead if position is not None else None

        return JobView(
            job_id=job_id,
            type=job_type,
            session_id=data.get("session_id", ""),
            status=status,
            progress=int(data.get("progress") or 0),
            status_text=data.get("status_text", ""),
            partial=_parse_json_field(data.get("partial", "")),
            result=_parse_json_field(data.get("result", "")),
            error=data.get("error") or None,
            worker_id=data.get("worker_id") or None,
            created=float(data.get("created") or 0.0),
            position=position,
            total=total,
            client_meta=_parse_json_field(data.get("client_meta", "")),
        )

    async def _sim_position(self, queue_key: str, job_id: str) -> tuple[Optional[int], Optional[int]]:
        """Position of a queued simulation in the scheduler's fair order (sim_scheduler.queue_position)."""
        index = await self.redis.lpos(queue_key, job_id)
        if index is None:
            return None, None
        lengths = {}
        for space in await self.redis.smembers(SIM_SPACES_KEY):
            lengths[space] = await self.redis.llen(SIM_QUEUE_PREFIX + space)
        space = queue_key[len(SIM_QUEUE_PREFIX):]
        lengths[space] = max(lengths.get(space, 0), index + 1)
        return queue_position(index, space, lengths)

    async def cancel(self, job_id: str, owner: Optional[str] = None) -> bool:
        """Cancel a queued job immediately, or signal a running job to stop.

        Returns False if the job is already finished. Raises ``JobNotFoundError`` if it does not exist or, with
        ``owner``, belongs to another space.
        """
        key = job_key(job_id)
        data = await self.redis.hgetall(key)
        if not data or not _owned_by(data, owner):
            raise JobNotFoundError(job_id)

        status = data.get("status", JOB_STATUS_QUEUED)
        job_type = data.get("type", "")
        session_id = data.get("session_id", "")

        if status == JOB_STATUS_QUEUED:
            queue_key = _queue_of(data)
            pipe = self.redis.pipeline()
            if queue_key is not None:
                pipe.lrem(queue_key, 1, job_id)
            # The flag too: an IO job waiting for its pool's slot, or a job a worker popped meanwhile, checks it.
            pipe.hset(key, mapping={"status": JOB_STATUS_CANCELLED, "status_text": "Cancelled",
                                    "cancel_requested": "1"})
            pipe.expire(key, JOB_RESULT_TTL_S)
            if job_type in GPU_LIKE_JOB_TYPES and session_id:
                pipe.srem(pending_gpu_key(session_id), job_id)
            await pipe.execute()
            return True

        if status == JOB_STATUS_RUNNING:
            await self.redis.hset(key, "cancel_requested", "1")
            await self.redis.publish(JOB_CANCEL_CHANNEL, job_id)
            return True

        return False

    async def set_client_meta(self, job_id: str, session_id: str, meta: dict) -> bool:
        """Attach the submitting client's card mapping to a job.

        Only the job's own space may write it. Returns False when the job
        does not exist or belongs to another space.
        """
        key = job_key(job_id)
        owner = await self.redis.hget(key, "session_id")
        if owner is None or not _owned_by({"session_id": owner}, session_id or ""):
            return False
        await self.redis.hset(key, "client_meta", json.dumps(meta))
        return True

    async def pool_depths(self) -> dict:
        depths = {}
        for role, queue_keys in {
            "gpu": lease_queue_keys(JOB_TYPE_SOUND),  # members' and free accounts' jobs
            "sa3": lease_queue_keys(JOB_TYPE_SA3),
            "cpu": [QUEUE_CPU],  # jobs queued before the light lane and the simulation scheduler
            "cpu_light": [QUEUE_CPU_LIGHT],
            "pffdtd": [JOB_TYPE_QUEUE[JOB_TYPE_PFFDTD]],
        }.items():
            depths[role] = sum([await self.redis.llen(queue_key) for queue_key in queue_keys])
        depths["sim"] = 0
        for space in await self.redis.smembers(SIM_SPACES_KEY):
            depths["sim"] += await self.redis.llen(SIM_QUEUE_PREFIX + space)
        depths["sim_running"] = await self.redis.hlen(SIM_ACTIVE_KEY)
        return depths

    async def list_session_jobs(self, session_id: str) -> list[JobView]:
        """Return every job hash belonging to a space.

        Used by the client to reattach to work that started before the window
        was closed (see ``GET /api/jobs``). This scans ``job:*`` rather than
        maintaining a secondary index — the job space is small and terminal
        jobs expire via ``JOB_RESULT_TTL_S``. Newest first.
        """
        if not session_id:
            return []
        views: list[JobView] = []
        async for key in self.redis.scan_iter(match="job:*"):
            data = await self.redis.hgetall(key)
            if not data or data.get("session_id") != session_id:
                continue
            views.append(
                JobView(
                    job_id=key.split(":", 1)[1],
                    type=data.get("type", ""),
                    session_id=session_id,
                    status=data.get("status", JOB_STATUS_QUEUED),
                    progress=int(data.get("progress") or 0),
                    status_text=data.get("status_text", ""),
                    partial=_parse_json_field(data.get("partial", "")),
                    result=_parse_json_field(data.get("result", "")),
                    error=data.get("error") or None,
                    worker_id=data.get("worker_id") or None,
                    created=float(data.get("created") or 0.0),
                    position=None,
                    total=None,
                    client_meta=_parse_json_field(data.get("client_meta", "")),
                )
            )
        views.sort(key=lambda v: v.created, reverse=True)
        return views

    # ── the jobs of one space (blocking an account, deleting it) ─────────
    async def _space_jobs(self, space_id: str) -> list[tuple[str, str]]:
        """``(job_id, status)`` of every job hash of the space."""
        found = []
        if not space_id:
            return found
        async for key in self.redis.scan_iter(match="job:*", count=JOB_SCAN_COUNT):
            owner, status = await self.redis.hmget(key, "session_id", "status")
            if owner == space_id:
                found.append((key.split(":", 1)[1], status or ""))
        return found

    async def cancel_space_jobs(self, space_id: str, *, running: bool) -> list[str]:
        """Cancel the space's queued jobs and, with ``running``, signal its running ones to stop (as
        ``cancel`` does); returns the ids of the jobs that are still running."""
        still_running = []
        for job_id, status in await self._space_jobs(space_id):
            if status == JOB_STATUS_QUEUED or (status == JOB_STATUS_RUNNING and running):
                try:
                    await self.cancel(job_id)
                except JobNotFoundError:  # expired meanwhile
                    continue
            if status == JOB_STATUS_RUNNING:
                still_running.append(job_id)
        return still_running

    async def unfinished(self, job_ids: list[str]) -> list[str]:
        """The ones of ``job_ids`` that are still queued or running."""
        left = []
        for job_id in job_ids:
            if await self.redis.hget(job_key(job_id), "status") in (JOB_STATUS_QUEUED, JOB_STATUS_RUNNING):
                left.append(job_id)
        return left

    async def forget_space(self, space_id: str) -> int:
        """Remove what Redis holds of a space: its job hashes, its GPU fairness set, its simulation queue and its
        entries in the scheduler's sets. A job still running keeps a hash emptied of its owner, payload and results
        that expires after JOB_RESULT_TTL_S (its worker writes to it until it stops), and its simulation slot without
        the space. Returns the keys removed."""
        if not space_id:
            raise ValueError("a space id is needed")
        removed = 0
        for job_id, status in await self._space_jobs(space_id):
            key = job_key(job_id)
            if status == JOB_STATUS_RUNNING:
                await self.redis.hdel(key, "session_id", "payload", "result", "partial", "client_meta")
                await self.redis.expire(key, JOB_RESULT_TTL_S)
                if await self.redis.hexists(SIM_ACTIVE_KEY, job_id):
                    await self.redis.hset(SIM_ACTIVE_KEY, job_id, "")
                continue
            removed += await self.redis.delete(key)
            await self.redis.hdel(SIM_ACTIVE_KEY, job_id)
        removed += await self.redis.delete(pending_gpu_key(space_id), SIM_QUEUE_PREFIX + space_id)
        await self.redis.srem(SIM_SPACES_KEY, space_id)
        return removed

    async def _expire_queued(self, key: str, data: dict) -> None:
        """Fail a job that has waited in the queue longer than JOB_QUEUED_MAX_AGE_S."""
        job_id = key.split(":", 1)[1]
        job_type = data.get("type", "")
        session_id = data.get("session_id", "")
        queue_key = _queue_of(data)
        pipe = self.redis.pipeline()
        if queue_key is not None:
            pipe.lrem(queue_key, 0, job_id)
        pipe.hset(key, mapping={
            "status": JOB_STATUS_ERROR,
            "status_text": "Error",
            "error": JOB_QUEUED_EXPIRED_MESSAGE,
        })
        pipe.expire(key, JOB_RESULT_TTL_S)
        if job_type in GPU_LIKE_JOB_TYPES and session_id:
            pipe.srem(pending_gpu_key(session_id), job_id)
        await pipe.execute()

    async def reap_once(self) -> int:
        """Re-queue or fail running jobs whose worker heartbeat went stale, and
        fail jobs still queued after JOB_QUEUED_MAX_AGE_S.

        Returns the number of jobs acted on. Intended to be called on a
        periodic asyncio task from the API lifespan.
        """
        acted = 0
        now = time.time()
        async for key in self.redis.scan_iter(match="job:*"):
            data = await self.redis.hgetall(key)
            if not data:
                continue
            if data.get("status") == JOB_STATUS_QUEUED:
                # Age from the last sign of life: a job the reaper re-queued
                # after a long run is not stale because it was created long ago.
                last_seen = max(float(data.get("created") or now), float(data.get("heartbeat") or 0.0))
                if now - last_seen > JOB_QUEUED_MAX_AGE_S:
                    await self._expire_queued(key, data)
                    acted += 1
                continue
            if data.get("status") != JOB_STATUS_RUNNING:
                continue
            heartbeat = float(data.get("heartbeat") or 0.0)
            if now - heartbeat < JOB_HEARTBEAT_TIMEOUT_S:
                continue

            job_id = key.split(":", 1)[1]
            job_type = data.get("type", "")
            session_id = data.get("session_id", "")
            attempts = int(data.get("attempts") or 0)

            queue_key = _queue_of(data)
            if queue_key is None:
                # IO job types (llm/model_analysis/tts) run in-process with no
                # queue to requeue onto — a dead API process is handled by
                # sweep_orphaned_io_jobs() at the next startup instead.
                continue

            if attempts < JOB_MAX_ATTEMPTS:
                pipe = self.redis.pipeline()
                pipe.hset(key, mapping={
                    "status": JOB_STATUS_QUEUED,
                    "status_text": "Requeued after worker timeout",
                    "worker_id": "",
                    "queued_at": str(now),
                })
                pipe.hdel(key, "starved_clips")  # first_queued_at stays: the wait counts from the first queueing
                pipe.rpush(queue_key, job_id)
                pipe.hdel(SIM_ACTIVE_KEY, job_id)
                if is_sim_queue(queue_key):
                    pipe.sadd(SIM_SPACES_KEY, queue_key[len(SIM_QUEUE_PREFIX):])
                await pipe.execute()
            else:
                pipe = self.redis.pipeline()
                pipe.hset(key, mapping={
                    "status": JOB_STATUS_ERROR,
                    "status_text": "Worker timeout",
                    "error": "Worker heartbeat timed out after max attempts",
                })
                pipe.expire(key, JOB_RESULT_TTL_S)
                pipe.hdel(SIM_ACTIVE_KEY, job_id)
                if job_type in GPU_LIKE_JOB_TYPES and session_id:
                    pipe.srem(pending_gpu_key(session_id), job_id)
                await pipe.execute()
            acted += 1
        return acted

    async def enqueue_io(self, job_type: str, session_id: Optional[str]) -> str:
        """Create a job hash for an IO job type (llm/model_analysis/tts) with
        no queue push — the caller runs it immediately as an asyncio task
        (see services/io_jobs.py) and reports progress via set_progress().
        """
        job_id = uuid.uuid4().hex
        now = time.time()
        mapping = {
            "type": job_type,
            "session_id": session_id or "",
            "status": JOB_STATUS_QUEUED,
            "progress": "0",
            "status_text": "Queued",
            "partial": "",
            "result": "",
            "error": "",
            "worker_id": "",
            "heartbeat": str(now),
            "attempts": "0",
            "created": str(now),
            "payload": "",
            "cancel_requested": "0",
        }
        await self.redis.hset(job_key(job_id), mapping=mapping)
        return job_id

    async def _write_unless_cancelled(self, job_id: str, mapping: dict, expire: Optional[int] = None) -> bool:
        """Write ``mapping`` into the job hash only while it exists and is not cancelled, in one atomic conditional
        write (WATCH/MULTI: a cancel in between makes it read again). False when nothing was written."""
        key = job_key(job_id)
        async with self.redis.pipeline(transaction=True) as pipe:
            while True:
                try:
                    await pipe.watch(key)
                    status = await pipe.hget(key, "status")  # None: the hash is gone
                    if status is None or status == JOB_STATUS_CANCELLED:
                        await pipe.unwatch()
                        return False
                    pipe.multi()
                    pipe.hset(key, mapping=mapping)
                    if expire is not None:
                        pipe.expire(key, expire)
                    await pipe.execute()
                    return True
                except WatchError:
                    continue

    async def set_progress(self, job_id: str, value: int, text: str, partial: Optional[Any] = None) -> None:
        """Update progress/status_text for an IO job and mark it running
        (IO jobs never go through lease(), so nothing else sets status). Never reopens a cancelled job."""
        mapping = {"status": JOB_STATUS_RUNNING, "progress": str(value), "status_text": text, "heartbeat": str(time.time())}
        if partial is not None:
            mapping["partial"] = json.dumps(partial)
        await self._write_unless_cancelled(job_id, mapping)

    async def heartbeat(self, job_id: str) -> None:
        await self.redis.hset(job_key(job_id), "heartbeat", str(time.time()))

    async def complete(self, job_id: str, result: Any) -> bool:
        """Store the result; False (nothing stored) when the job was cancelled meanwhile."""
        return await self._write_unless_cancelled(job_id, {
            "status": JOB_STATUS_COMPLETED,
            "progress": "100",
            "status_text": "Completed",
            "result": json.dumps(result),
        }, JOB_RESULT_TTL_S)

    async def fail(self, job_id: str, err: str) -> None:
        await self._write_unless_cancelled(job_id, {
            "status": JOB_STATUS_ERROR,
            "status_text": "Error",
            "error": err,
        }, JOB_RESULT_TTL_S)

    async def mark_cancelled(self, job_id: str) -> None:
        """Mark an IO job cancelled after the in-process task actually stopped."""
        key = job_key(job_id)
        await self.redis.hset(key, mapping={"status": JOB_STATUS_CANCELLED, "status_text": "Cancelled"})
        await self.redis.expire(key, JOB_RESULT_TTL_S)

    async def is_cancel_requested(self, job_id: str) -> bool:
        return await self.redis.hget(job_key(job_id), "cancel_requested") == "1"

    async def is_cancelled(self, job_id: str) -> bool:
        """The job may not start: cancelled, asked to stop, or its hash is gone."""
        status, flag = await self.redis.hmget(job_key(job_id), "status", "cancel_requested")
        return status is None or status == JOB_STATUS_CANCELLED or flag == "1"

    async def clear_partial(self, job_id: str) -> None:
        """Forget what a job wrote so far (a cancelled free scenarist's text)."""
        await self.redis.hset(job_key(job_id), "partial", "")

    async def sweep_orphaned_io_jobs(self, job_types: tuple, message: str) -> int:
        """Called once at API startup: any IO job left status=running belonged
        to the previous process and died with it (in-process asyncio tasks
        don't survive a restart, unlike queued jobs leased by workers)."""
        acted = 0
        async for key in self.redis.scan_iter(match="job:*"):
            data = await self.redis.hgetall(key)
            if not data or data.get("type") not in job_types:
                continue
            if data.get("status") != JOB_STATUS_RUNNING:
                continue
            await self.redis.hset(key, mapping={
                "status": JOB_STATUS_ERROR,
                "status_text": "Error",
                "error": message,
            })
            await self.redis.expire(key, JOB_RESULT_TTL_S)
            acted += 1
        return acted

    async def close(self) -> None:
        await self.redis.aclose()


# ─── Worker-side store (sync) ──────────────────────────────────────────────────

class WorkerJobStore:
    """Used by worker processes — lease/heartbeat/progress/complete/fail."""

    def __init__(self, url: str = REDIS_URL, client: Any = None):
        self.redis = client if client is not None else redis_sync.from_url(url, decode_responses=True)

    def _unless_cancelled(self, job_id: str, build: Callable[[Any, dict], None]) -> Optional[list]:
        """Run the commands ``build(pipe, data)`` queues for the job hash (``data``: the hash as read) only while it
        exists and is not cancelled, as one atomic conditional write (WATCH/MULTI); their results, or None when
        nothing was written."""
        key = job_key(job_id)
        with self.redis.pipeline(transaction=True) as pipe:
            while True:
                try:
                    pipe.watch(key)
                    data = pipe.hgetall(key)
                    if not _open(data):
                        pipe.unwatch()
                        return None
                    pipe.multi()
                    build(pipe, data)
                    return pipe.execute()
                except WatchError:
                    continue

    def _end(self, job_id: str, mapping: dict) -> bool:
        """Complete or fail a job unless it was cancelled meanwhile; releases its simulation slot and GPU fairness
        entry."""
        key = job_key(job_id)

        def build(pipe: Any, data: dict) -> None:
            pipe.hset(key, mapping=mapping)
            pipe.expire(key, JOB_RESULT_TTL_S)
            pipe.hdel(SIM_ACTIVE_KEY, job_id)
            if data.get("type", "") in GPU_LIKE_JOB_TYPES and data.get("session_id"):
                pipe.srem(pending_gpu_key(data["session_id"]), job_id)

        return self._unless_cancelled(job_id, build) is not None

    def lease(self, queue_keys: list[str], timeout: int = 5) -> Optional[Job]:
        """Block on the given queues (in priority order) for up to `timeout`s.

        Returns None when nothing was leased. On Windows + some Redis builds,
        redis-py raises ``TimeoutError`` from a timed-out ``BLPOP`` instead of
        returning ``None`` — treat that (and transient connection errors) as an
        empty poll so the worker loop keeps going instead of dying.
        """
        try:
            starved = self._lease_starved_free(queue_keys)
            if starved is not None:
                return starved
            popped = self.redis.blpop(queue_keys, timeout=timeout)
        except redis_sync.exceptions.TimeoutError:
            return None
        except (redis_sync.exceptions.ConnectionError, OSError):
            # Redis down or the pooled socket died mid-read — drop every pooled
            # connection so the next lease starts clean, then back off briefly.
            try:
                self.redis.connection_pool.disconnect()
            except Exception:
                pass
            time.sleep(2)
            return None
        if popped is None:
            return None
        queue_key, job_id = popped
        if queue_key + FREE_QUEUE_SUFFIX in queue_keys:  # a members' job: the next starved free job may go first
            self.redis.delete(queue_key + FREE_QUEUE_TURN_SUFFIX)
        return self._start(job_id, queue_key)

    def _lease_starved_free(self, queue_keys: list[str]) -> Optional[Job]:
        """The head of a free queue that has waited longer than FREE_QUEUE_MAX_WAIT_S, taken before its members'
        queue, unless the last job leased from that pair was such a free one already (the turn key, set atomically,
        so two workers cannot both take one). None: lease as usual."""
        now = time.time()
        for free_key in queue_keys:
            if not is_free_queue(free_key) or _members_queue(free_key) not in queue_keys:
                continue
            head = self.redis.lindex(free_key, 0)
            if head is None:
                continue
            first, queued_at, created = self.redis.hmget(job_key(head), "first_queued_at", "queued_at", "created")
            if now - _first_queued({"first_queued_at": first, "queued_at": queued_at, "created": created}, now) \
                    <= FREE_QUEUE_MAX_WAIT_S:
                continue
            turn_key = _members_queue(free_key) + FREE_QUEUE_TURN_SUFFIX
            if not self.redis.set(turn_key, "1", nx=True):
                continue
            job_id = self.redis.lpop(free_key)
            job = self._start(job_id, free_key) if job_id is not None else None
            if job is None:  # another worker emptied it meanwhile, or it was cancelled
                self.redis.delete(turn_key)
                continue
            self.redis.hset(job_key(job_id), "starved_clips", str(FREE_STARVED_CLIPS))
            return job
        return None

    def _start(self, job_id: str, queue_key: str = "") -> Optional[Job]:
        """Mark a job taken off its queue as running and return it; None (nothing started) when it was cancelled
        between the pop and now."""
        key = job_key(job_id)
        now = time.time()

        def build(pipe: Any, _data: dict) -> None:
            pipe.hincrby(key, "attempts", 1)
            pipe.hset(key, mapping={
                "status": JOB_STATUS_RUNNING,
                "status_text": "Starting...",
                "heartbeat": str(now),
            })
            pipe.hgetall(key)

        results = self._unless_cancelled(job_id, build)
        if results is None:
            print(f"[queue] job {job_id} was cancelled before it started")
            return None
        attempts, data = int(results[0]), results[2]
        payload = _parse_json_field(data.get("payload", "")) or {}
        if is_free_queue(queue_key):
            queued_at = float(data.get("queued_at") or data.get("created") or now)
            print(f"[queue] free job {job_id} waited {now - queued_at:.1f}s in {queue_key} "
                  f"({now - _first_queued(data, now):.1f}s since first queued)")
        return Job(
            job_id=job_id,
            type=data.get("type", ""),
            session_id=data.get("session_id", ""),
            payload=payload,
            attempts=attempts,
            queue=queue_key or _queue_of(data) or "",
        )

    def heartbeat(self, job_id: str, worker_id: Optional[str] = None) -> None:
        mapping = {"heartbeat": str(time.time())}
        if worker_id is not None:
            mapping["worker_id"] = worker_id
        self.redis.hset(job_key(job_id), mapping=mapping)

    def set_progress(
        self,
        job_id: str,
        value: int,
        text: str,
        partial: Optional[Any] = None,
    ) -> None:
        mapping = {"progress": str(value), "status_text": text}
        if partial is not None:
            mapping["partial"] = json.dumps(partial)
        self._unless_cancelled(job_id, lambda pipe, _data: pipe.hset(job_key(job_id), mapping=mapping))

    def complete(self, job_id: str, result: Any) -> None:
        self._end(job_id, {
            "status": JOB_STATUS_COMPLETED,
            "progress": "100",
            "status_text": "Completed",
            "result": json.dumps(result),
        })

    def fail(self, job_id: str, err: str) -> None:
        self._end(job_id, {
            "status": JOB_STATUS_ERROR,
            "status_text": "Error",
            "error": err,
        })

    def mark_cancelled(self, job_id: str) -> None:
        """Called by a worker once it has actually stopped a running job."""
        key = job_key(job_id)
        data = self.redis.hgetall(key)
        job_type = data.get("type", "")
        session_id = data.get("session_id", "")

        pipe = self.redis.pipeline()
        pipe.hset(key, mapping={"status": JOB_STATUS_CANCELLED, "status_text": "Cancelled"})
        pipe.expire(key, JOB_RESULT_TTL_S)
        pipe.hdel(SIM_ACTIVE_KEY, job_id)
        if job_type in GPU_LIKE_JOB_TYPES and session_id:
            pipe.srem(pending_gpu_key(session_id), job_id)
        pipe.execute()

    def is_cancel_requested(self, job_id: str) -> bool:
        return self.redis.hget(job_key(job_id), "cancel_requested") == "1"

    def unfinished_payloads(self) -> list[dict]:
        """Payloads of all queued and running jobs, of every space."""
        keys = list(self.redis.scan_iter(match="job:*", count=JOB_SCAN_COUNT))
        pipe = self.redis.pipeline(transaction=False)
        for key in keys:
            pipe.hmget(key, "status", "payload")  # not the whole hash: results can be megabytes
        return [
            _parse_json_field(payload or "") or {}
            for status, payload in pipe.execute()
            if status in (JOB_STATUS_QUEUED, JOB_STATUS_RUNNING)
        ]

    def get_client_meta(self, job_id: str) -> Optional[dict]:
        """The card mapping the submitting client attached (POST /api/jobs/{id}/meta)."""
        meta = _parse_json_field(self.redis.hget(job_key(job_id), "client_meta") or "")
        return meta if isinstance(meta, dict) else None

    def requeue_tail(self, job_id: str, payload: dict) -> None:
        """Push the (updated) job back onto the tail of its queue.

        Used for clip-level yielding (a multi-clip GPU job re-queues its
        remainder under the same job_id) and by the reaper. ``first_queued_at``
        stays. A job cancelled meanwhile is not requeued; one asked to stop
        is marked cancelled instead.
        """
        key = job_key(job_id)

        def build(pipe: Any, data: dict) -> None:
            if data.get("cancel_requested") == "1":
                pipe.hset(key, mapping={"status": JOB_STATUS_CANCELLED, "status_text": "Cancelled"})
                pipe.expire(key, JOB_RESULT_TTL_S)
                pipe.hdel(SIM_ACTIVE_KEY, job_id)
                if data.get("type", "") in GPU_LIKE_JOB_TYPES and data.get("session_id"):
                    pipe.srem(pending_gpu_key(data["session_id"]), job_id)
                return
            queue_key = _queue_of(data)
            pipe.hset(key, mapping={
                "status": JOB_STATUS_QUEUED,
                "status_text": "Queued",
                "payload": json.dumps(payload),
                "worker_id": "",
                "cancel_requested": "0",
                "queued_at": str(time.time()),
            })
            pipe.hdel(key, "starved_clips")
            pipe.rpush(queue_key, job_id)
            pipe.hdel(SIM_ACTIVE_KEY, job_id)
            if is_sim_queue(queue_key):
                pipe.sadd(SIM_SPACES_KEY, queue_key[len(SIM_QUEUE_PREFIX):])

        self._unless_cancelled(job_id, build)

    def others_waiting(self, queue_key: str, job_id: Optional[str] = None) -> bool:
        """Whether a job waits that a running job of ``queue_key`` should yield its slot to (clip-level yielding),
        asked after each clip: one of the same queue, and for a free job also one of the members' queue. A members'
        job never yields to a free one: the lease would hand it straight back. A free job taken because it waited
        too long (``job_id``'s ``starved_clips``) yields only after FREE_STARVED_CLIPS clips."""
        if job_id is not None and is_free_queue(queue_key):
            key = job_key(job_id)
            left = self.redis.hget(key, "starved_clips")
            if left is not None:
                if int(left) > 1:
                    self.redis.hincrby(key, "starved_clips", -1)
                    return False
                self.redis.hdel(key, "starved_clips")
        queue_keys = [_members_queue(queue_key), queue_key] if is_free_queue(queue_key) else [queue_key]
        return any(self.redis.llen(key) > 0 for key in queue_keys)

    def lease_simulation(self, max_concurrent: int, min_free_gb: float, available_gb=None) -> Optional[Job]:
        """Take the next card simulation in the scheduler's fair order, or None.

        None while ``max_concurrent`` simulations run, or while one runs and the host has less than
        ``min_free_gb`` free (``available_gb()``: free RAM in GB, None = unknown). Otherwise the head
        job of the space with the fewest simulations running (sim_scheduler.pick_space).
        Non-blocking; a short Redis lock keeps two slots from taking a place at once.
        """
        token = uuid.uuid4().hex
        if not self.redis.set(SIM_LEASE_LOCK_KEY, token, nx=True, px=SIM_LEASE_LOCK_MS):
            return None
        try:
            active = self.redis.hgetall(SIM_ACTIVE_KEY)
            for job_id in list(active):  # a slot not released by a crash: the hash says it is over
                if self.redis.hget(job_key(job_id), "status") != JOB_STATUS_RUNNING:
                    self.redis.hdel(SIM_ACTIVE_KEY, job_id)
                    active.pop(job_id)
            if len(active) >= max_concurrent:
                return None
            if active and available_gb is not None:
                free = available_gb()
                if free is not None and free < min_free_gb:
                    return None
            waiting: dict[str, float] = {}
            for space in self.redis.smembers(SIM_SPACES_KEY):
                head = self.redis.lindex(SIM_QUEUE_PREFIX + space, 0)
                if head is None:
                    self.redis.srem(SIM_SPACES_KEY, space)
                    if self.redis.llen(SIM_QUEUE_PREFIX + space):  # pushed meanwhile
                        self.redis.sadd(SIM_SPACES_KEY, space)
                    continue
                waiting[space] = float(self.redis.hget(job_key(head), "created") or 0.0)
            running: dict[str, int] = {}
            for space in active.values():
                running[space] = running.get(space, 0) + 1
            space = pick_space(waiting, running)
            if space is None:
                return None
            job_id = self.redis.lpop(SIM_QUEUE_PREFIX + space)
            if job_id is None:
                return None
            self.redis.hset(SIM_ACTIVE_KEY, job_id, space)
            job = self._start(job_id)
            if job is None:  # cancelled between the pop and the start
                self.redis.hdel(SIM_ACTIVE_KEY, job_id)
            return job
        finally:
            if self.redis.get(SIM_LEASE_LOCK_KEY) == token:
                self.redis.delete(SIM_LEASE_LOCK_KEY)

    def close(self) -> None:
        self.redis.close()


# ─── Module-level singleton (API process) ──────────────────────────────────────

job_store = AsyncJobStore()
