"""The live plugin session of a project: one device at a time, kept alive by its heartbeat
(docs/reference/plugin-protocol.md § Live session).

Redis key ``plugin-session:<project_id>`` holds the session as JSON and expires PLUGIN_SESSION_TTL_S after the last
renewal. Starts and explicit ends are announced on the project's event channel at once. An expiry has no event of its
own in Redis, so every renewal also puts the expiry time in a sorted set, and ``sweep_expired`` (a loop of the API)
announces the sessions whose key is gone. The entry leaves the set only after its announcement was published, so a
failed one is tried again; with several API processes an end may be announced twice, which changes nothing.
"""

import asyncio
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any, Optional

import redis

from config.constants import (
    PLUGIN_SESSION_DEADLINES_KEY,
    PLUGIN_SESSION_HEARTBEAT_S,
    PLUGIN_SESSION_KEY_PREFIX,
    PLUGIN_SESSION_SWEEP_S,
    PLUGIN_SESSION_TTL_S,
    PLUGIN_SESSION_WATCH_ATTEMPTS,
    PROJECT_EVENT_PLUGIN_SESSION,
    REDIS_URL,
)
from models.schemas import LiveSessionInfo, PluginSessionResponse
from services.plugin_errors import PluginError
from services.project_events import ProjectEvents

logger = logging.getLogger(__name__)

def _key(project_id: str) -> str:
    return PLUGIN_SESSION_KEY_PREFIX + project_id


def session_active(current: dict) -> PluginError:
    return PluginError(
        409, "session_active", f"Another Rhino is live on this project: {current['device_name']}.",
        device_name=current["device_name"], doc_name=current["doc_name"])


class PluginSessions:
    """Every method but ``run_sweeps`` blocks (Redis): call it from a thread."""

    def __init__(self, events: ProjectEvents, url: str = REDIS_URL, client: Any = None):
        self._events = events
        self._redis = client or redis.from_url(url, decode_responses=True)

    def live(self, project_id: str) -> LiveSessionInfo:
        current = self._read(project_id)
        if current is None:
            return LiveSessionInfo(active=False)
        return LiveSessionInfo(
            active=True, device_name=current["device_name"], doc_name=current["doc_name"],
            started_at=current["started_at"])

    def open(
        self, project_id: str, session_id: str, device_id: str, device_name: str, doc_name: Optional[str]
    ) -> PluginSessionResponse:
        """Start the session, or renew it (``doc_name`` None keeps the name). The same device may replace its own
        older session; another device's live one refuses (409 session_active)."""
        def change(current: Optional[dict]) -> dict:
            if current and current["device_id"] != device_id:
                raise session_active(current)
            if current and current["session_id"] == session_id:
                return current if doc_name is None else {**current, "doc_name": doc_name}
            return {"session_id": session_id, "device_id": device_id, "device_name": device_name,
                    "doc_name": doc_name or "", "started_at": datetime.now(timezone.utc).isoformat()}

        before, after = self._update(project_id, change)
        if before is None or before["session_id"] != session_id or before["doc_name"] != after["doc_name"]:
            self._announce(project_id, after)
        return PluginSessionResponse(
            session_id=session_id, device_name=after["device_name"], doc_name=after["doc_name"],
            started_at=after["started_at"], expires_in_s=PLUGIN_SESSION_TTL_S, heartbeat_s=PLUGIN_SESSION_HEARTBEAT_S)

    def renew_for_push(self, project_id: str, session_id: str, device_id: str) -> dict:
        """The live session a push names, renewed; 409 no_session or session_active when it is not live."""
        def change(current: Optional[dict]) -> dict:
            if current and current["device_id"] != device_id:
                raise session_active(current)
            if current is None or current["session_id"] != session_id:
                raise PluginError(409, "no_session", "The live session ended. Start it again.")
            return current

        return self._update(project_id, change)[1]

    def end(self, project_id: str, session_id: str) -> None:
        """End the session if it is this one; announced at once."""
        with self._redis.pipeline() as pipe:
            for _ in range(PLUGIN_SESSION_WATCH_ATTEMPTS):
                try:
                    pipe.watch(_key(project_id))
                    current = self._parse(pipe.get(_key(project_id)))
                    if current is None or current["session_id"] != session_id:
                        return
                    pipe.multi()
                    pipe.delete(_key(project_id)).zrem(PLUGIN_SESSION_DEADLINES_KEY, project_id)
                    pipe.execute()
                    break
                except redis.WatchError:
                    continue
            else:
                raise redis.WatchError("the live session kept changing")
        self._announce(project_id, None)

    def sweep_expired(self, now: Optional[float] = None) -> int:
        """Announce the sessions that expired without an end; returns how many. A failed publish raises and leaves
        the entry for the next sweep."""
        now = time.time() if now is None else now
        ended = 0
        for project_id in self._redis.zrangebyscore(PLUGIN_SESSION_DEADLINES_KEY, 0, now):
            if self._redis.exists(_key(project_id)):
                continue  # renewed meanwhile: its score moved on
            self._events.publish(project_id, PROJECT_EVENT_PLUGIN_SESSION, _event(None))
            if self._redis.zrem(PLUGIN_SESSION_DEADLINES_KEY, project_id):
                ended += 1
        return ended

    async def run_sweeps(self) -> None:
        """The API's loop around ``sweep_expired``; a Redis that is down is only logged."""
        while True:
            await asyncio.sleep(PLUGIN_SESSION_SWEEP_S)
            try:
                await asyncio.to_thread(self.sweep_expired)
            except (redis.RedisError, OSError) as exc:
                logger.debug("plugin session sweep skipped: %s", exc)

    # ── helpers ──────────────────────────────────────────────────────────
    @staticmethod
    def _parse(raw: Optional[str]) -> Optional[dict]:
        return json.loads(raw) if raw else None

    def _read(self, project_id: str) -> Optional[dict]:
        return self._parse(self._redis.get(_key(project_id)))

    def _update(self, project_id: str, change) -> tuple[Optional[dict], dict]:
        """Apply ``change(current) -> new`` atomically and renew the expiry; returns (before, after)."""
        with self._redis.pipeline() as pipe:
            for _ in range(PLUGIN_SESSION_WATCH_ATTEMPTS):
                try:
                    pipe.watch(_key(project_id))
                    current = self._parse(pipe.get(_key(project_id)))
                    new = change(current)
                    pipe.multi()
                    pipe.set(_key(project_id), json.dumps(new), ex=PLUGIN_SESSION_TTL_S)
                    pipe.zadd(PLUGIN_SESSION_DEADLINES_KEY, {project_id: time.time() + PLUGIN_SESSION_TTL_S})
                    pipe.execute()
                    return current, new
                except redis.WatchError:
                    continue
        raise redis.WatchError("the live session kept changing")

    def _announce(self, project_id: str, current: Optional[dict]) -> None:
        try:
            self._events.publish(project_id, PROJECT_EVENT_PLUGIN_SESSION, _event(current))
        except (redis.RedisError, OSError) as exc:
            logger.warning("plugin.session of project %s not published: %s", project_id, exc)


def _event(current: Optional[dict]) -> dict:
    """Data of a ``plugin.session`` event: the session that started, or None for an end."""
    info = LiveSessionInfo(active=current is not None, device_name=current and current["device_name"],
                           doc_name=current and current["doc_name"])
    return info.model_dump(exclude={"started_at"})
