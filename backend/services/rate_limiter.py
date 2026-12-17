"""
Request-rate limiting: for external APIs called from the API process (``RpmLimiter``), and for clients of a public
route (``ClientRateLimiter``).

Gemini TTS quotas count requests per minute (RPM) and per day (RPD) for each
project; there is no concurrency limit. So TTS calls are not capped by a
semaphore: every call waits only on ``TTS_LIMITER``, a sliding 60 s window
shared by all TTS jobs. A user alone gets the whole budget; several users
share it in arrival order.

The limiter lives in this process only. Production runs one uvicorn process
(``SoundIsBlueApi``), so the budget is shared by every TTS job. Move it to Redis
before running the API with ``--workers``.
"""
from __future__ import annotations

import asyncio
import threading
import time
from collections import OrderedDict, deque
from typing import Awaitable, Callable, Optional

from config.constants import (
    TTS_RATE_LIMIT_TICK_S,
    TTS_RPM_LIMIT,
    TTS_RPM_WINDOW_S,
)

OnWait = Callable[[float], Awaitable[None]]


class RpmLimiter:
    """Sliding-window limiter: at most ``rpm`` acquisitions per ``window_s``.

    ``acquire()`` sleeps in ticks of at most ``tick_s`` and calls ``on_wait``
    with the seconds left before each tick, so callers can show a countdown.
    ``back_off()`` pauses every caller after the API itself returned a
    per-minute 429 (our count and Google's can drift, e.g. after a restart).
    """

    def __init__(
        self,
        rpm: int,
        window_s: float = TTS_RPM_WINDOW_S,
        tick_s: float = TTS_RATE_LIMIT_TICK_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.rpm = max(1, rpm)
        self.window_s = window_s
        self.tick_s = tick_s
        self._clock = clock
        self._stamps: deque[float] = deque()
        self._blocked_until = 0.0
        self._lock = asyncio.Lock()

    def wait_seconds(self) -> float:
        """Seconds until the next acquisition would be allowed (0 = now)."""
        now = self._clock()
        while self._stamps and now - self._stamps[0] >= self.window_s:
            self._stamps.popleft()
        wait = max(0.0, self._blocked_until - now)
        if len(self._stamps) >= self.rpm:
            wait = max(wait, self.window_s - (now - self._stamps[0]))
        return wait

    async def acquire(self, on_wait: Optional[OnWait] = None) -> None:
        while True:
            async with self._lock:
                wait = self.wait_seconds()
                if wait <= 0:
                    self._stamps.append(self._clock())
                    return
            if on_wait is not None:
                await on_wait(wait)
            await asyncio.sleep(min(wait, self.tick_s))

    def back_off(self, seconds: float) -> None:
        """Hold every caller for ``seconds`` (from a 429's retryDelay)."""
        self._blocked_until = max(self._blocked_until, self._clock() + seconds)


TTS_LIMITER = RpmLimiter(TTS_RPM_LIMIT)


class ClientRateLimiter:
    """Sliding-window cap per client, plus one over all clients, for a route that answers 429 instead of waiting.

    ``allow(client)`` counts the request and returns True while the client is under ``per_client`` and everyone
    together under ``overall`` within ``window_s``; a refused request is not counted. ``overall=None``: no limit over
    all clients, for a route where an attacker could use one up for everybody (sign-in, before the token is verified).
    At most ``max_clients`` clients are remembered (the least recently seen are forgotten), so a flood of new addresses
    cannot grow memory. In this process only, like ``RpmLimiter``.
    """

    def __init__(
        self,
        per_client: int,
        overall: Optional[int],
        window_s: float,
        max_clients: int = 10_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.per_client = max(1, per_client)
        self.overall = None if overall is None else max(1, overall)
        self.window_s = window_s
        self.max_clients = max(1, max_clients)
        self._clock = clock
        self._clients: OrderedDict[str, deque[float]] = OrderedDict()
        self._all: deque[float] = deque()
        self._lock = threading.Lock()

    def _prune(self, stamps: deque[float], now: float) -> None:
        while stamps and now - stamps[0] >= self.window_s:
            stamps.popleft()

    def full(self, client: str) -> bool:
        """True when ``allow(client)`` would refuse now; counts nothing (a limit on failures checks it first and
        counts only the failures)."""
        with self._lock:
            now = self._clock()
            self._prune(self._all, now)
            stamps = self._clients.get(client)
            if stamps is not None:
                self._prune(stamps, now)
            return self._all_full() or (stamps is not None and len(stamps) >= self.per_client)

    def _all_full(self) -> bool:
        return self.overall is not None and len(self._all) >= self.overall

    def allow(self, client: str) -> bool:
        with self._lock:
            now = self._clock()
            self._prune(self._all, now)
            stamps = self._clients.get(client)
            if stamps is None:
                stamps = self._clients[client] = deque()
                while len(self._clients) > self.max_clients:
                    self._clients.popitem(last=False)
            else:
                self._clients.move_to_end(client)
            self._prune(stamps, now)
            if len(stamps) >= self.per_client or self._all_full():
                return False
            stamps.append(now)
            if self.overall is not None:
                self._all.append(now)
            return True
