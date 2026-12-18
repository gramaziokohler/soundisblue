"""Push channel of a project: Redis pub/sub, relayed to browsers as server-sent events.

Whoever moves a project's head publishes ``model.revision`` right after its commit: the import job in the worker
process, the API for a restore. Deleting a version publishes nothing, because the latest one cannot be deleted and the
head therefore never moves. Pub/sub keeps no history, and needs none: every stream starts with the current head, so a
client that missed an event converges when it reconnects.

Streams are counted (``lease``): PROJECT_EVENTS_STREAMS_PER_USER per user, PROJECT_EVENTS_STREAMS_TOTAL for the
process, of which free accounts together hold at most PROJECT_EVENTS_STREAMS_FREE_TOTAL (they cost nothing to make, so
members keep the rest); StreamLimitError beyond, which the route answers with one ``busy`` event (``busy_frame``). Every stream of an event loop shares one Redis pub/sub connection
(``_Subscriber``): thousands of streams cost one Redis client and one socket each, not two. A stream checks that its caller may still be served (``still_allowed``) at every
heartbeat, and at once when ``changes()`` moves (logout, blocking, deletion: services/auth_session_service.py clears its
caches), so such a change ends it within PROJECT_EVENTS_POLL_S; between changes the check reads the caches only.
"""

import asyncio
import json
import logging
import threading
import time
from typing import Any, AsyncIterator, Awaitable, Callable, Optional

import anyio
import redis
import redis.asyncio as redis_async

from config.constants import (
    PROJECT_EVENT_BUSY,
    PROJECT_EVENT_HEAD,
    PROJECT_EVENT_REVISION,
    PROJECT_EVENTS_BUSY_SERVER,
    PROJECT_EVENTS_BUSY_TABS,
    PROJECT_EVENTS_CHANNEL_PREFIX,
    PROJECT_EVENTS_CONNECT_TIMEOUT_S,
    PROJECT_EVENTS_HEARTBEAT_S,
    PROJECT_EVENTS_POLL_S,
    PROJECT_EVENTS_QUEUE_MAX,
    PROJECT_EVENTS_RETRY_MS,
    PROJECT_EVENTS_STREAMS_FREE_TOTAL,
    PROJECT_EVENTS_STREAMS_PER_USER,
    PROJECT_EVENTS_STREAMS_TOTAL,
    REDIS_URL,
)
from models.schemas import ModelHeadEvent, ModelRevisionEvent, ProjectBusyEvent
from services.model_store import ModelStore
from services.model_versions import ModelStoreError, RevisionNotFoundError, diff_manifests

logger = logging.getLogger(__name__)

_HEARTBEAT = ": ping\n\n"


def _channel(project_id: str) -> str:
    return PROJECT_EVENTS_CHANNEL_PREFIX + project_id


def _frame(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


class StreamLimitError(Exception):
    """Too many open streams, of this user or of everyone; ``reason`` is PROJECT_EVENTS_BUSY_SERVER or _TABS."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def busy_frame(reason: str) -> str:
    """The one event of a refused stream: why, and when the browser may ask again (it adds its own jitter)."""
    event = ProjectBusyEvent(reason=reason, retry_ms=PROJECT_EVENTS_RETRY_MS[reason])
    return _frame(PROJECT_EVENT_BUSY, event.model_dump())


class StreamLease:
    """One counted stream; ``release`` gives its place back (once, however often it is called)."""

    def __init__(self, events: "ProjectEvents", owner: str, free: bool) -> None:
        self._events, self._owner, self._free, self._released = events, owner, free, False

    def release(self) -> None:
        if not self._released:
            self._released = True
            self._events._give_back(self._owner, self._free)


_LOST = {"type": "lost"}  # the shared connection to Redis failed: every stream ends, and its browser connects again


def _offer(queue: asyncio.Queue, message: dict) -> None:
    """A stream that does not read (a stuck client) ends rather than holding messages without end."""
    try:
        queue.put_nowait(message)
    except asyncio.QueueFull:
        while not queue.empty():
            queue.get_nowait()
        queue.put_nowait(_LOST)


class _Subscriber:
    """The one pub/sub connection of an event loop: subscribes a channel while a stream of it is open, and hands each
    message to that channel's streams. A subscription is confirmed to the streams that asked for it (each SUBSCRIBE is
    confirmed by Redis, also of a channel subscribed already). Closed when its last stream leaves."""

    def __init__(self, client: Any) -> None:
        self._client = client
        self._pubsub: Any = None
        self._reader: Optional[asyncio.Task] = None
        self._streams: dict[str, set[asyncio.Queue]] = {}
        self._unconfirmed: dict[str, set[asyncio.Queue]] = {}
        self._lock = asyncio.Lock()  # commands go out one at a time

    async def join(self, channel: str) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=PROJECT_EVENTS_QUEUE_MAX)
        async with self._lock:
            if self._pubsub is None:
                self._pubsub = self._client.pubsub()
            self._streams.setdefault(channel, set()).add(queue)
            self._unconfirmed.setdefault(channel, set()).add(queue)
            try:
                await self._pubsub.subscribe(channel)
            except BaseException:
                await self._drop(channel, queue)
                raise
            if self._reader is None or self._reader.done():
                self._reader = asyncio.create_task(self._read(self._pubsub))
        return queue

    async def leave(self, channel: str, queue: asyncio.Queue) -> None:
        async with self._lock:
            await self._drop(channel, queue)

    async def _drop(self, channel: str, queue: asyncio.Queue) -> None:
        """Under the lock."""
        self._unconfirmed.get(channel, set()).discard(queue)
        streams = self._streams.get(channel)
        if streams is None:
            return
        streams.discard(queue)
        if streams:
            return
        del self._streams[channel]
        self._unconfirmed.pop(channel, None)
        if self._streams:
            try:
                await self._pubsub.unsubscribe(channel)
            except redis.RedisError as exc:
                logger.warning("unsubscribe of %s failed: %s", channel, exc)
            return
        await self._close()

    async def _close(self) -> None:
        """Under the lock: no stream is left."""
        pubsub, reader = self._pubsub, self._reader
        self._pubsub, self._reader = None, None
        if reader is not None and reader is not asyncio.current_task():
            reader.cancel()
        if pubsub is not None:
            await pubsub.aclose()

    async def _read(self, pubsub: Any) -> None:
        try:
            while True:
                message = await pubsub.get_message(timeout=PROJECT_EVENTS_POLL_S)
                if message is None:
                    continue
                channel = message.get("channel")
                if message["type"] == "subscribe":
                    targets = self._unconfirmed.pop(channel, set())
                elif message["type"] == "message":
                    targets = self._streams.get(channel, set())
                else:
                    continue
                for queue in list(targets):
                    _offer(queue, message)
        except (redis.RedisError, OSError, RuntimeError) as exc:
            logger.warning("the shared event subscription ended: %s", exc)
            for streams in self._streams.values():
                for queue in streams:
                    _offer(queue, _LOST)


class ProjectEvents:
    """One per process. Publishing blocks (worker, or a thread of the API); ``stream`` runs on the event loop."""

    def __init__(self, url: str = REDIS_URL, publisher: Any = None, subscriber: Any = None):
        self._publisher = publisher or redis.from_url(
            url, decode_responses=True, socket_connect_timeout=PROJECT_EVENTS_CONNECT_TIMEOUT_S)
        self._client = subscriber or redis_async.from_url(url, decode_responses=True)
        self._subscribers: dict[asyncio.AbstractEventLoop, _Subscriber] = {}
        self._closing = False
        self._open: dict[str, int] = {}  # owner -> open streams
        self._total = 0
        self._free_total = 0
        self._lock = threading.Lock()

    def _subscriber(self) -> _Subscriber:
        loop = asyncio.get_running_loop()
        with self._lock:
            for other in [known for known in self._subscribers if known.is_closed()]:
                del self._subscribers[other]
            if loop not in self._subscribers:
                self._subscribers[loop] = _Subscriber(self._client)
            return self._subscribers[loop]

    def lease(self, owner: str, free: bool = False) -> StreamLease:
        """Count one more open stream of ``owner`` (a user; ``free``: a free account); StreamLimitError when it would
        pass a limit."""
        busy = StreamLimitError(PROJECT_EVENTS_BUSY_SERVER)
        with self._lock:
            if self._total >= PROJECT_EVENTS_STREAMS_TOTAL:
                raise busy
            if free and self._free_total >= PROJECT_EVENTS_STREAMS_FREE_TOTAL:
                raise busy
            if self._open.get(owner, 0) >= PROJECT_EVENTS_STREAMS_PER_USER:
                raise StreamLimitError(PROJECT_EVENTS_BUSY_TABS)
            self._open[owner] = self._open.get(owner, 0) + 1
            self._total += 1
            self._free_total += int(free)
        return StreamLease(self, owner, free)

    def _give_back(self, owner: str, free: bool) -> None:
        with self._lock:
            left = self._open.get(owner, 0) - 1
            if left > 0:
                self._open[owner] = left
            else:
                self._open.pop(owner, None)
            self._total = max(0, self._total - 1)
            self._free_total = max(0, self._free_total - int(free))

    def close(self) -> None:
        """End every open stream within PROJECT_EVENTS_POLL_S. A stopping server waits for its open responses, and
        these never end by themselves. Only sets a flag, so a signal handler may call it."""
        self._closing = True

    def publish(self, project_id: str, event: str, data: dict) -> None:
        self._publisher.publish(_channel(project_id), json.dumps({"event": event, "data": data}))

    def publish_revision(self, store: ModelStore, space_id: str, project_id: str, revision: int) -> None:
        """Announce a commit. The commit stands whatever happens here, so a failure is only logged."""
        try:
            self.publish(project_id, PROJECT_EVENT_REVISION, _revision_data(store, space_id, project_id, revision))
        except (redis.RedisError, ModelStoreError, OSError) as exc:
            logger.warning("model.revision %s of project %s not published: %s", revision, project_id, exc)

    async def stream(self, project_id: str, read_head: Callable[[], ModelHeadEvent],
                     still_allowed: Optional[Callable[[], Awaitable[bool]]] = None,
                     changes: Optional[Callable[[], int]] = None,
                     lease: Optional[StreamLease] = None) -> AsyncIterator[str]:
        """Frames of the event stream: the head, then every published event, with a comment as heartbeat.

        The head is read when Redis confirms the subscription, so no commit falls between the two. One that falls on
        both sides is sent once: a revision that is not newer than the last one sent is dropped. A lost connection to
        Redis ends the stream, and the client's next one starts with the head again. ``still_allowed`` False ends it
        (asked at every heartbeat, and as soon as ``changes()`` moved); ``lease`` is released when it ends.
        """
        channel = _channel(project_id)
        subscriber = self._subscriber()
        queue: Optional[asyncio.Queue] = None
        newest = 0
        last_sent = time.monotonic()
        seen = changes() if changes is not None else 0
        try:
            queue = await subscriber.join(channel)
            while not self._closing:
                try:
                    message = await asyncio.wait_for(
                        queue.get(), timeout=min(PROJECT_EVENTS_POLL_S, PROJECT_EVENTS_HEARTBEAT_S))
                except asyncio.TimeoutError:
                    message = None
                if message is _LOST:
                    raise redis.ConnectionError("the connection to Redis was lost")
                if changes is not None and changes() != seen:
                    seen = changes()
                    if still_allowed is not None and not await still_allowed():
                        break
                if message is None:
                    if time.monotonic() - last_sent < PROJECT_EVENTS_HEARTBEAT_S:
                        continue
                    if still_allowed is not None and not await still_allowed():
                        break
                    yield _HEARTBEAT
                elif message["type"] == "subscribe":
                    head = await asyncio.to_thread(read_head)
                    newest = head.revision or 0
                    yield _frame(PROJECT_EVENT_HEAD, head.model_dump())
                elif message["type"] == "message":
                    payload = json.loads(message["data"])
                    if payload["event"] == PROJECT_EVENT_REVISION:
                        if payload["data"]["revision"] <= newest:
                            continue
                        newest = payload["data"]["revision"]
                    yield _frame(payload["event"], payload["data"])
                last_sent = time.monotonic()
        except (redis.RedisError, ModelStoreError) as exc:
            # The response has started: end it, and the browser's EventSource connects again by itself.
            logger.warning("event stream of project %s ended: %s", project_id, exc)
        finally:
            if lease is not None:
                lease.release()
            if queue is not None:
                # A disconnect cancels this task, and a cancelled scope would cancel the clean-up as well.
                with anyio.CancelScope(shield=True):
                    await subscriber.leave(channel, queue)


def _revision_data(store: ModelStore, space_id: str, project_id: str, revision: int) -> dict:
    manifest = store.read_manifest(space_id, project_id, revision)
    added = changed = removed = None
    if manifest.parent_revision is None:
        added, changed, removed = len(manifest.objects), 0, 0
    else:
        try:
            diff = diff_manifests(store.read_manifest(space_id, project_id, manifest.parent_revision), manifest)
            added, changed, removed = len(diff.added), len(diff.changed), len(diff.removed)
        except RevisionNotFoundError:
            pass  # the replaced revision was retired at once
    return ModelRevisionEvent(
        revision=revision, source_kind=manifest.source.kind, n_added=added, n_changed=changed, n_removed=removed,
    ).model_dump()
