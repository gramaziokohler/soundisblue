"""Push channel of a project: Redis pub/sub, relayed to browsers as server-sent events.

Whoever moves a project's head publishes ``model.revision`` right after its commit: the import job in the worker
process, the API for a restore. Deleting a version publishes nothing, because the latest one cannot be deleted and the
head therefore never moves. Pub/sub keeps no history, and needs none: every stream starts with the current head, so a
client that missed an event converges when it reconnects.

Streams are counted (``lease``): PROJECT_EVENTS_STREAMS_PER_USER per user and PROJECT_EVENTS_STREAMS_TOTAL for the
process, StreamLimitError beyond. A stream checks that its caller may still be served (``still_allowed``) at every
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
    PROJECT_EVENT_HEAD,
    PROJECT_EVENT_REVISION,
    PROJECT_EVENTS_CHANNEL_PREFIX,
    PROJECT_EVENTS_CONNECT_TIMEOUT_S,
    PROJECT_EVENTS_HEARTBEAT_S,
    PROJECT_EVENTS_POLL_S,
    PROJECT_EVENTS_STREAMS_PER_USER,
    PROJECT_EVENTS_STREAMS_TOTAL,
    REDIS_URL,
)
from models.schemas import ModelHeadEvent, ModelRevisionEvent
from services.model_store import ModelStore
from services.model_versions import ModelStoreError, RevisionNotFoundError, diff_manifests

logger = logging.getLogger(__name__)

_HEARTBEAT = ": ping\n\n"


def _channel(project_id: str) -> str:
    return PROJECT_EVENTS_CHANNEL_PREFIX + project_id


def _frame(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


class StreamLimitError(Exception):
    """Too many open streams, of this user or of everyone; the message is for the user."""


class StreamLease:
    """One counted stream; ``release`` gives its place back (once, however often it is called)."""

    def __init__(self, events: "ProjectEvents", owner: str) -> None:
        self._events, self._owner, self._released = events, owner, False

    def release(self) -> None:
        if not self._released:
            self._released = True
            self._events._give_back(self._owner)


class ProjectEvents:
    """One per process. Publishing blocks (worker, or a thread of the API); ``stream`` runs on the event loop."""

    def __init__(self, url: str = REDIS_URL, publisher: Any = None, subscriber: Any = None):
        self._publisher = publisher or redis.from_url(
            url, decode_responses=True, socket_connect_timeout=PROJECT_EVENTS_CONNECT_TIMEOUT_S)
        self._subscriber = subscriber or redis_async.from_url(url, decode_responses=True)
        self._closing = False
        self._open: dict[str, int] = {}  # owner -> open streams
        self._total = 0
        self._lock = threading.Lock()

    def lease(self, owner: str) -> StreamLease:
        """Count one more open stream of ``owner`` (a user); StreamLimitError when it would pass a limit."""
        with self._lock:
            if self._total >= PROJECT_EVENTS_STREAMS_TOTAL:
                raise StreamLimitError("The server has too many open connections. Try again in a moment.")
            if self._open.get(owner, 0) >= PROJECT_EVENTS_STREAMS_PER_USER:
                raise StreamLimitError("Too many tabs follow projects at once. Close some, then try again.")
            self._open[owner] = self._open.get(owner, 0) + 1
            self._total += 1
        return StreamLease(self, owner)

    def _give_back(self, owner: str) -> None:
        with self._lock:
            left = self._open.get(owner, 0) - 1
            if left > 0:
                self._open[owner] = left
            else:
                self._open.pop(owner, None)
            self._total = max(0, self._total - 1)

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
        pubsub = self._subscriber.pubsub()
        newest = 0
        last_sent = time.monotonic()
        seen = changes() if changes is not None else 0
        try:
            await pubsub.subscribe(_channel(project_id))
            while not self._closing:
                message = await pubsub.get_message(timeout=min(PROJECT_EVENTS_POLL_S, PROJECT_EVENTS_HEARTBEAT_S))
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
            # A disconnect cancels this task, and a cancelled scope would cancel the clean-up as well.
            with anyio.CancelScope(shield=True):
                await pubsub.aclose()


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
