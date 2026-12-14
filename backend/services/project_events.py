"""Push channel of a project: Redis pub/sub, relayed to browsers as server-sent events.

Whoever moves a project's head publishes ``model.revision`` right after its commit: the import job in the worker
process, the API for a restore. Deleting a version publishes nothing, because the latest one cannot be deleted and the
head therefore never moves. Pub/sub keeps no history, and needs none: every stream starts with the current head, so a
client that missed an event converges when it reconnects.
"""

import asyncio
import json
import logging
import time
from typing import Any, AsyncIterator, Callable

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


class ProjectEvents:
    """One per process. Publishing blocks (worker, or a thread of the API); ``stream`` runs on the event loop."""

    def __init__(self, url: str = REDIS_URL, publisher: Any = None, subscriber: Any = None):
        self._publisher = publisher or redis.from_url(
            url, decode_responses=True, socket_connect_timeout=PROJECT_EVENTS_CONNECT_TIMEOUT_S)
        self._subscriber = subscriber or redis_async.from_url(url, decode_responses=True)
        self._closing = False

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

    async def stream(self, project_id: str, read_head: Callable[[], ModelHeadEvent]) -> AsyncIterator[str]:
        """Frames of the event stream: the head, then every published event, with a comment as heartbeat.

        The head is read when Redis confirms the subscription, so no commit falls between the two. One that falls on
        both sides is sent once: a revision that is not newer than the last one sent is dropped. A lost connection to
        Redis ends the stream, and the client's next one starts with the head again.
        """
        pubsub = self._subscriber.pubsub()
        newest = 0
        last_sent = time.monotonic()
        try:
            await pubsub.subscribe(_channel(project_id))
            while not self._closing:
                message = await pubsub.get_message(timeout=min(PROJECT_EVENTS_POLL_S, PROJECT_EVENTS_HEARTBEAT_S))
                if message is None:
                    if time.monotonic() - last_sent < PROJECT_EVENTS_HEARTBEAT_S:
                        continue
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
