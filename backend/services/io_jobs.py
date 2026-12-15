"""
In-process (asyncio) job execution for TTS and LLM agents.

TTS and LLM jobs get a Redis-visible job_id (uniform polling via GET /api/jobs/{id}
— see routers/jobs.py) and run as asyncio.create_task() in the API process,
gated by TTS_SEMAPHORE / LLM_SEMAPHORE. generate-prompts-stream still uses SSE
and acquires LLM_SEMAPHORE directly.
"""
from __future__ import annotations

import asyncio
import traceback
from typing import Any, Awaitable, Callable, Optional

from starlette.concurrency import run_in_threadpool

from services.job_store import job_store
from config.constants import (
    LLM_MAX_CONCURRENT,
    TTS_MAX_CONCURRENT,
    JOB_TYPE_TTS,
    JOB_TYPE_LLM,
    IO_JOB_TYPES,
)
from utils.llm_errors import llm_error_message

# ── Concurrency pools ───────────────────────────────────────────────────────

LLM_SEMAPHORE = asyncio.Semaphore(LLM_MAX_CONCURRENT)
TTS_SEMAPHORE = asyncio.Semaphore(TTS_MAX_CONCURRENT)

_SEMAPHORES = {
    JOB_TYPE_TTS: TTS_SEMAPHORE,
    JOB_TYPE_LLM: LLM_SEMAPHORE,
}


async def start_io_job(
    job_type: str,
    session_id: Optional[str],
    coro_factory: Callable[[str], Awaitable[None]],
) -> str:
    """Create an IO job hash in Redis and immediately start it as a background
    asyncio task, gated by the pool's semaphore.

    `coro_factory(job_id)` owns the job end-to-end: it must call
    `job_store.complete(job_id, result)` on success. If it raises, this
    wrapper calls `job_store.fail(job_id, ...)` for it. Returns immediately —
    callers poll GET /api/jobs/{job_id} for progress/result.
    """
    job_id = await job_store.enqueue_io(job_type, session_id)
    sem = _SEMAPHORES.get(job_type, LLM_SEMAPHORE)

    async def _run() -> None:
        async with sem:
            try:
                await coro_factory(job_id)
            except Exception as exc:
                if await job_store.is_cancel_requested(job_id):
                    await job_store.mark_cancelled(job_id)
                else:
                    traceback.print_exc()
                    await job_store.fail(job_id, llm_error_message(exc))

    asyncio.create_task(_run())
    return job_id


async def run_blocking(fn: Callable, *args: Any, **kwargs: Any) -> Any:
    """Run a synchronous (blocking) call off the event loop thread.

    Use for synchronous service methods so a single slow call can't stall
    every other request the API is serving.
    """
    return await run_in_threadpool(fn, *args, **kwargs)


async def sweep_orphaned_io_jobs() -> int:
    """Called once at API startup (main.py lifespan): any IO job left
    status=running belonged to the previous process and died with it —
    in-process asyncio tasks don't survive a restart the way queued jobs
    (leased by a separate worker process) do."""
    return await job_store.sweep_orphaned_io_jobs(
        IO_JOB_TYPES, "Server restarted while this job was running"
    )
