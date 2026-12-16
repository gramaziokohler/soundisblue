"""Audio work of the API process, a few at a time: decoding an upload holds a lot of memory for a while.

``run_decode`` runs a blocking call that decodes user audio (through ``utils/audio_guard.py``) on a pool of
AUDIO_DECODE_MAX_PARALLEL threads, and turns ``AudioTooLargeError`` into 413 "too_large" with its text. Who may use the
pool is decided by a ``FairGate`` (services/fair_gate.py): one decode of a user at a time, so that one user cannot hold
every slot, waiting users served in turn, and at most AUDIO_DECODE_QUEUE_PER_USER decodes of a user waiting (429
"rate_limited" beyond). A pool and a gate that hold no event loop, so they serve every loop of the process alike.
"""

from __future__ import annotations

import asyncio
import functools
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, TypeVar

from config.constants import (
    API_ERROR_RATE_LIMITED,
    API_ERROR_TOO_LARGE,
    AUDIO_DECODE_MAX_PARALLEL,
    AUDIO_DECODE_QUEUE_PER_USER,
)
from services.api_errors import ApiError
from services.fair_gate import FairGate, GateFull
from utils.audio_guard import AudioTooLargeError

T = TypeVar("T")

_pool = ThreadPoolExecutor(max_workers=max(1, AUDIO_DECODE_MAX_PARALLEL), thread_name_prefix="audio-decode")
_gate = FairGate(AUDIO_DECODE_MAX_PARALLEL, per_owner=1, queue_per_owner=AUDIO_DECODE_QUEUE_PER_USER)


async def run_decode(owner: str, work: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """``work(*args, **kwargs)`` on the decode pool, in ``owner``'s turn (the caller's space id); 413 "too_large" when
    the audio is above the decode limits, 429 "rate_limited" when the owner has too many decodes waiting."""
    loop = asyncio.get_running_loop()
    try:
        async with _gate.hold(owner):
            return await loop.run_in_executor(_pool, functools.partial(work, *args, **kwargs))
    except GateFull:
        raise ApiError(429, "Your other sounds are still being processed. Try again in a moment.",
                       API_ERROR_RATE_LIMITED) from None
    except AudioTooLargeError as exc:
        raise ApiError(413, str(exc), API_ERROR_TOO_LARGE) from None
