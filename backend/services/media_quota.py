"""How much media one space may hold: FREE_MEDIA_MAX_BYTES for a free account, MEDIA_STORAGE_LIMIT_BYTES for a member.

What counts: every file under ``data/projects/<space>`` (projects, their saved media and models), the space's
generated sounds and its impulse responses (``services/paths.py``). Checked before anything is stored: scene uploads,
the media a save copies into a project, scenes sent to another project, and the routes that make sounds; refused with
403 "storage_limit". The scene JSON itself is still saved at the limit (its size has its own cap,
SCENE_JSON_MAX_BYTES).

The sum is measured from disk once per space and cached: our writes raise it (``added``), a delete drops it
(``forget``, measured again at the next check), and it is measured again after MEDIA_USAGE_CACHE_TTL_S because
workers and the temp janitor change the folders without telling. Every method blocks (a folder walk): call it in a
thread. One instance per process, ``media_quota``.
"""

from __future__ import annotations

import logging
import os
import stat
import threading
import time
from pathlib import Path
from typing import Callable, Optional

from config.constants import (
    API_ERROR_STORAGE_LIMIT,
    FREE_MEDIA_MAX_BYTES,
    MEDIA_STORAGE_LIMIT_BYTES,
    MEDIA_USAGE_CACHE_TTL_S,
)
from services import paths
from services.api_errors import ApiError
from services.plan_service import is_member

logger = logging.getLogger(__name__)

_GIB = 1024 ** 3


def _folders(space_id: str) -> list[Path]:
    return [paths.space_projects_dir(space_id), paths.user_sounds_dir(space_id),
            paths.space_impulse_responses_dir(space_id)]


def _size_of(folder: Path) -> int:
    """Bytes of the files below ``folder``; links are not followed."""
    total = 0
    for root, dirs, names in os.walk(folder):
        for name in names:
            try:
                st = os.lstat(os.path.join(root, name))
            except OSError:  # removed meanwhile
                continue
            if stat.S_ISREG(st.st_mode):
                total += st.st_size
    return total


def _measure(space_id: str) -> int:
    return sum(_size_of(folder) for folder in _folders(space_id))


class MediaQuota:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._used: dict[str, tuple[int, float]] = {}  # space id -> (bytes, when measured)

    @staticmethod
    def limit(plan: Optional[str]) -> int:
        """A member's limit, else (free or unknown plan) the free one."""
        return MEDIA_STORAGE_LIMIT_BYTES if is_member(plan) else FREE_MEDIA_MAX_BYTES

    def used(self, space_id: str) -> int:
        with self._lock:
            cached = self._used.get(space_id)
            if cached is not None and self._clock() - cached[1] < MEDIA_USAGE_CACHE_TTL_S:
                return cached[0]
        nbytes = _measure(space_id)  # outside the lock: a walk can take a while
        with self._lock:
            self._used[space_id] = (nbytes, self._clock())
        return nbytes

    def has_room(self, space_id: str, plan: Optional[str]) -> bool:
        return self.used(space_id) < self.limit(plan)

    def check(self, space_id: str, plan: Optional[str], incoming: int) -> None:
        """403 "storage_limit" when ``incoming`` more bytes would not fit."""
        limit = self.limit(plan)
        if self.used(space_id) + max(0, incoming) > limit:
            logger.info("Space %s is full (%d bytes allowed)", space_id, limit)
            raise ApiError(
                403,
                f"Your projects and sounds use all the space your account has ({limit / _GIB:.0f} GB). "
                "Delete projects you no longer need to make room.",
                API_ERROR_STORAGE_LIMIT,
            )

    def check_room(self, space_id: str, plan: Optional[str]) -> None:
        """403 "storage_limit" when the space is full already (before writing something of unknown size)."""
        self.check(space_id, plan, 1)

    def added(self, space_id: str, nbytes: int) -> None:
        """Our own write of ``nbytes``: the cached sum follows it (nothing to do when it is not cached)."""
        with self._lock:
            cached = self._used.get(space_id)
            if cached is not None:
                self._used[space_id] = (cached[0] + max(0, nbytes), cached[1])

    def forget(self, space_id: str) -> None:
        """Something of the space was deleted: measure again at the next check."""
        with self._lock:
            self._used.pop(space_id, None)


media_quota = MediaQuota()
