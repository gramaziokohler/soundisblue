"""Audio work of the API process, a few at a time: decoding an upload holds a lot of memory for a while.

``run_decode`` runs a blocking call that decodes user audio (through ``utils/audio_guard.py``) on a pool of
AUDIO_DECODE_MAX_PARALLEL threads, so a burst of uploads waits its turn instead of decoding all at once, and turns
``AudioTooLargeError`` into 413 "too_large" with its text. A pool and not a semaphore: it holds no event loop, so it
serves every loop of the process alike.
"""

from __future__ import annotations

import asyncio
import functools
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, TypeVar

from config.constants import API_ERROR_TOO_LARGE, AUDIO_DECODE_MAX_PARALLEL
from services.api_errors import ApiError
from utils.audio_guard import AudioTooLargeError

T = TypeVar("T")

_pool = ThreadPoolExecutor(max_workers=max(1, AUDIO_DECODE_MAX_PARALLEL), thread_name_prefix="audio-decode")


async def run_decode(work: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """``work(*args, **kwargs)`` on the decode pool; 413 "too_large" when the audio is above the decode limits."""
    loop = asyncio.get_running_loop()
    try:
        return await loop.run_in_executor(_pool, functools.partial(work, *args, **kwargs))
    except AudioTooLargeError as exc:
        raise ApiError(413, str(exc), API_ERROR_TOO_LARGE) from None
