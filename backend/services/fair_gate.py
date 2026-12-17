"""Fair waiting for a capacity the whole process shares: bytes of request bodies being parsed, decode slots, one
scene save per user.

``FairGate`` hands out units of ``capacity`` (None: no overall limit), at most ``per_owner`` of them at once to one
owner (a user, or an address). Who cannot be served waits; waiting owners take turns (round robin, each owner's own
requests in order), so one owner with many requests does not hold up everyone else. Units are never refused for lack
of capacity, only waited for: ``queue_per_owner`` caps how many requests one owner may have waiting (GateFull beyond),
and ``timeout`` how long one waits (GateTimeout). A request larger than the capacity or the share of one owner is
served alone, when everything is free.

Thread-safe and free of any event loop: a waiter is woken on its own loop, so one gate serves every loop of the
process (the API's, and those of tests).
"""

from __future__ import annotations

import asyncio
import threading
from collections import OrderedDict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator, Optional


class GateFull(Exception):
    """The owner already has as many requests waiting as it may."""


class GateTimeout(Exception):
    """The request waited as long as it may."""


@dataclass(eq=False)
class _Waiter:
    owner: str
    cost: int
    loop: asyncio.AbstractEventLoop
    future: asyncio.Future
    granted: bool = False


def _resolve(future: asyncio.Future) -> None:
    if not future.done():
        future.set_result(None)


class FairGate:
    def __init__(self, capacity: Optional[int], per_owner: Optional[int] = None,
                 queue_per_owner: Optional[int] = None) -> None:
        self.capacity = None if capacity is None else max(1, capacity)
        self.per_owner = None if per_owner is None else max(1, per_owner)
        self.queue_per_owner = queue_per_owner
        self._lock = threading.Lock()
        self._used = 0
        self._held: dict[str, int] = {}
        self._waiting: OrderedDict[str, deque[_Waiter]] = OrderedDict()

    def _clamp(self, cost: int) -> int:
        cost = max(1, cost)
        for cap in (self.capacity, self.per_owner):
            if cap is not None:
                cost = min(cost, cap)
        return cost

    def _owner_fits(self, owner: str, cost: int) -> bool:
        return self.per_owner is None or self._held.get(owner, 0) + cost <= self.per_owner

    def _fits(self, cost: int) -> bool:
        return self.capacity is None or self._used + cost <= self.capacity

    def _take(self, owner: str, cost: int) -> None:
        self._used += cost
        self._held[owner] = self._held.get(owner, 0) + cost

    def _give(self, owner: str, cost: int) -> None:
        self._used = max(0, self._used - cost)
        left = self._held.get(owner, 0) - cost
        if left > 0:
            self._held[owner] = left
        else:
            self._held.pop(owner, None)

    def _dispatch(self) -> None:
        """Serve waiters in turn while they fit. Under the lock. An owner at its own share is passed over (its own
        release serves it); the first other one that does not fit the capacity stops the round, so a large request is
        not starved by small ones."""
        while True:
            for owner, queue in self._waiting.items():
                waiter = queue[0]
                if not self._owner_fits(owner, waiter.cost):
                    continue
                if not self._fits(waiter.cost):
                    return
                queue.popleft()
                if queue:
                    self._waiting.move_to_end(owner)  # its next request waits for the others' turn
                else:
                    del self._waiting[owner]
                self._take(owner, waiter.cost)
                waiter.granted = True
                try:
                    waiter.loop.call_soon_threadsafe(_resolve, waiter.future)
                except RuntimeError:  # its loop is closed: nobody will use the units
                    waiter.granted = False
                    self._give(owner, waiter.cost)
                break
            else:
                return

    def _forget(self, waiter: _Waiter) -> None:
        queue = self._waiting.get(waiter.owner)
        if queue is not None and waiter in queue:
            queue.remove(waiter)
            if not queue:
                del self._waiting[waiter.owner]

    async def acquire(self, owner: str, cost: int = 1, timeout: Optional[float] = None) -> int:
        """Wait for ``cost`` units (clamped to what one request can get); returns the units held. GateFull when the
        owner has ``queue_per_owner`` requests waiting already, GateTimeout after ``timeout`` seconds."""
        cost = self._clamp(cost)
        loop = asyncio.get_running_loop()
        waiter = _Waiter(owner, cost, loop, loop.create_future())
        with self._lock:
            queue = self._waiting.get(owner)
            if self.queue_per_owner is not None and queue is not None and len(queue) >= self.queue_per_owner:
                raise GateFull()
            self._waiting.setdefault(owner, deque()).append(waiter)
            self._dispatch()
            if waiter.granted:
                return cost
        try:
            if timeout is None:
                await waiter.future
            else:
                await asyncio.wait_for(asyncio.shield(waiter.future), timeout)
        except BaseException as exc:  # cancelled or timed out: give back what may have been granted meanwhile
            with self._lock:
                if waiter.granted:
                    self._give(owner, cost)
                else:
                    self._forget(waiter)
                self._dispatch()
            if isinstance(exc, asyncio.TimeoutError):
                raise GateTimeout() from None
            raise
        return cost

    def release(self, owner: str, cost: int) -> None:
        with self._lock:
            self._give(owner, cost)
            self._dispatch()

    @asynccontextmanager
    async def hold(self, owner: str, cost: int = 1, timeout: Optional[float] = None) -> AsyncIterator[None]:
        taken = await self.acquire(owner, cost, timeout)
        try:
            yield
        finally:
            self.release(owner, taken)

    def in_use(self) -> int:
        with self._lock:
            return self._used
