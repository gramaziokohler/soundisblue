"""Scene generations of the free plan: credits, the caps of one generation, and the daily caps.

A free account has FREE_GENERATIONS generations, plus ``users.extra_generations`` (read from the database, never
from a cached session); ``users.prior_generations`` (what an earlier, deleted account of the same email used) counts as
used. One generation is one POST /api/scenarist and what follows from its scenario:

* ``reserve`` (one BEGIN IMMEDIATE transaction, so parallel requests and processes cannot overspend): refused when the
  user has a generation running (409 "generation_running"), when reserved + spent reach the limit (403
  "no_credits"), or past the day's starts, refunded ones included so that a cancel loop ends: FREE_STARTS_PER_DAY for
  the user, FREE_GENERATIONS_PER_DAY_ALL for all free users together (429 "daily_limit"), or past the free accounts of
  one network: FREE_GENERATIONS_PER_NETWORK_PER_DAY (429 "network_limit"; ``network`` is the client address, see
  services/network_limits.py; exempt networks and a call without an address are not counted). Days are UTC days.
* ``spend`` binds the scenario and marks the generation spent, before the job reports its result; ``refund`` gives
  it back when the server failed (an error event, an exception, no result, the overall timeout of a free agent job,
  a restart), when the job was cancelled before its model call started, and, for the scenarist only, when it was
  cancelled later without having produced a scenario (whose partial text is then cleared). Both change only a
  'reserved' row, so of the two exactly one wins. A refund gives back the day's start of all free users together
  (USAGE_FREE_GENERATION_STARTS) and the network's place (the network is kept on the generation until its day ends),
  never the user's own start. ``refund_leftovers`` at API start: the in-process jobs
  died with the previous process; ``settle_stale_reservations`` (with the reaper) refunds a reservation older than
  GENERATION_RESERVATION_STALE_S whose job has ended or no longer exists. ``unspend``: the scenario was spent but
  its result could not be stored, the only way back from 'spent'.
* Foley, speech and orchestrate need a scenario of a *spent* generation of the same user (404 like an unknown id) and
  run at most FREE_STEP_RUNS times each; the count is taken in the same conditional UPDATE that checks the cap, and is
  given back once when the server failed or the run was cancelled before its model call started; a run cancelled
  after that keeps its count (its tokens were spent). Every start also counts toward FREE_STEP_STARTS_PER_DAY of the
  user (429 "daily_limit"), which is never given back, so a cancel loop ends. Sounds and speech lines are counted the
  same way per generation (FREE_CLIPS_PER_GENERATION, FREE_SPEECH_LINES_PER_GENERATION; 403 "generation_limit"); a
  job that could not be queued gives its count back. Clips of a queued job that later fails are not given back.
* ``use_tool``: FREE_AUDIO_TOOLS_PER_DAY uses of the audio tools a day (config/access_policy.py ``metered``).

Members are never counted nor refused; their daily totals are recorded in ``daily_usage``. Every method blocks
(SQLite): call it in a thread.
"""

import asyncio
import logging
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Callable, Optional, Protocol

from config.constants import (
    API_ERROR_DAILY_LIMIT,
    API_ERROR_GENERATION_LIMIT,
    API_ERROR_GENERATION_RUNNING,
    API_ERROR_NO_CREDITS,
    API_ERROR_NOT_FOUND,
    FREE_AUDIO_TOOLS_PER_DAY,
    FREE_CLIPS_PER_GENERATION,
    FREE_GENERATIONS,
    FREE_GENERATIONS_PER_DAY_ALL,
    FREE_SPEECH_LINES_PER_GENERATION,
    FREE_STARTS_PER_DAY,
    FREE_STEP_RUNS,
    FREE_STEP_STARTS_PER_DAY,
    GENERATION_RESERVATION_STALE_S,
    GENERATION_COUNTER_CLIPS,
    GENERATION_COUNTER_FOLEY,
    GENERATION_COUNTER_ORCHESTRATE,
    GENERATION_COUNTER_SPEECH,
    GENERATION_COUNTER_SPEECH_LINES,
    GENERATION_STATUS_REFUNDED,
    GENERATION_STATUS_RESERVED,
    GENERATION_STATUS_SPENT,
    JOB_STATUS_QUEUED,
    JOB_STATUS_RUNNING,
    USAGE_AUDIO_TOOLS,
    USAGE_FREE_GENERATION_STARTS,
    USAGE_GENERATION_STARTS,
    USAGE_SCOPE_ALL,
    USAGE_STEP_STARTS,
)
from services.api_errors import ApiError
from services.job_store import JobNotFoundError
from services.metadata_store import MetadataStore
from services.network_limits import NetworkLimits
from services.plan_service import Account

logger = logging.getLogger(__name__)

_UNKNOWN_SCENARIO = "scenario_id not found"  # the text of an unknown scenario id (routers/generation.py)


def _cap(counter: str) -> int:
    """Read at call time, so an override in a test or the environment applies. ValueError for another column."""
    caps = {
        GENERATION_COUNTER_FOLEY: FREE_STEP_RUNS,
        GENERATION_COUNTER_SPEECH: FREE_STEP_RUNS,
        GENERATION_COUNTER_ORCHESTRATE: FREE_STEP_RUNS,
        GENERATION_COUNTER_CLIPS: FREE_CLIPS_PER_GENERATION,
        GENERATION_COUNTER_SPEECH_LINES: FREE_SPEECH_LINES_PER_GENERATION,
    }
    if counter not in caps:
        raise ValueError(f"not a counted column of a generation: {counter}")
    return caps[counter]


def _daily_limit(text: str) -> ApiError:
    return ApiError(429, text, API_ERROR_DAILY_LIMIT)


def _generation_limit() -> ApiError:
    return ApiError(403, "This scene generation has used everything a free account may use for one scene.",
                    API_ERROR_GENERATION_LIMIT)


def _day_of(iso_time: str) -> str:
    return datetime.fromisoformat(iso_time).astimezone(timezone.utc).strftime("%Y-%m-%d")


class GenerationCredits:
    def __init__(self, store: MetadataStore, clock: Callable[[], float] = time.time,
                 network: Optional[NetworkLimits] = None) -> None:
        self._store = store
        self._clock = clock
        self._network = network or NetworkLimits(store, clock)

    def _now(self) -> datetime:
        return datetime.fromtimestamp(self._clock(), timezone.utc)

    def _day(self) -> str:
        return self._now().strftime("%Y-%m-%d")

    # ── a generation ─────────────────────────────────────────────────────
    def reserve(self, account: Account, network: Optional[str] = None) -> Optional[str]:
        """Reserve a free account's generation and return its id; None for a member (whose start is recorded).
        ``network``: the client address (``client_ip``), for the per-network cap of free accounts."""
        day = self._day()
        if not account.free:
            self._record(day, account.user_hash, USAGE_GENERATION_STARTS, 1)
            return None
        store = self._store
        with store.transaction():
            counts = store.count_generations(account.user_hash)
            if counts.get(GENERATION_STATUS_RESERVED):
                raise ApiError(409, "A scene is being generated already. Wait until it is done.",
                               API_ERROR_GENERATION_RUNNING)
            user = store.get_user(account.user_hash) or {}
            limit = FREE_GENERATIONS + int(user.get("extra_generations") or 0)
            if store.count_used_generations(account.user_hash) >= limit:
                raise ApiError(403, "You have used all the scene generations of your free account.",
                               API_ERROR_NO_CREDITS)
            scope = self._network.scope_of(network)
            self._network.check_generation(scope)
            if store.get_daily_usage(day, USAGE_SCOPE_ALL, USAGE_FREE_GENERATION_STARTS) >= \
                    FREE_GENERATIONS_PER_DAY_ALL:
                raise _daily_limit("Free accounts have made all the scenes they may make today. Try again tomorrow.")
            if store.get_daily_usage(day, account.user_hash, USAGE_GENERATION_STARTS) >= FREE_STARTS_PER_DAY:
                raise _daily_limit("You have started all the scenes you may start today. Try again tomorrow.")
            generation_id = uuid.uuid4().hex
            store.create_generation(generation_id, account.user_hash, GENERATION_STATUS_RESERVED,
                                    self._now().isoformat(), scope)
            self._network.count_generation(scope)
            store.add_daily_usage(day, USAGE_SCOPE_ALL, USAGE_FREE_GENERATION_STARTS, 1)
            store.add_daily_usage(day, account.user_hash, USAGE_GENERATION_STARTS, 1)
        return generation_id

    def spend(self, generation_id: str, scenario_id: str) -> bool:
        """The scenario exists: bind it and spend the credit, atomically. False when the generation was refunded
        meanwhile (then nothing is bound)."""
        store = self._store
        with store.transaction():
            if not store.settle_generation(generation_id, GENERATION_STATUS_RESERVED, GENERATION_STATUS_SPENT):
                return False
            store.add_generation_scenario(scenario_id, generation_id)
        return True

    def refund(self, generation_id: str) -> bool:
        """Give the credit back, and the day's start of all free users together (not the user's own); False when it
        was spent or refunded already."""
        return self._give_back_credit(generation_id, GENERATION_STATUS_RESERVED)

    def unspend(self, generation_id: str, scenario_id: str) -> bool:
        """The scenario was spent but the job's result could not be stored: refund it after all and unlink the
        scenario. The only transition out of 'spent'; False when the generation is not spent."""
        with self._store.transaction():
            if not self._give_back_credit(generation_id, GENERATION_STATUS_SPENT):
                return False
            self._store.remove_generation_scenario(scenario_id, generation_id)
        return True

    def _give_back_credit(self, generation_id: str, from_status: str) -> bool:
        store = self._store
        with store.transaction():
            row = store.get_generation(generation_id)
            if row is None or not store.settle_generation(generation_id, from_status, GENERATION_STATUS_REFUNDED):
                return False
            day = _day_of(row["created_at"])
            store.take_daily_usage(day, USAGE_SCOPE_ALL, USAGE_FREE_GENERATION_STARTS, 1)
            self._network.give_back_generation(row.get("network"), day)
        logger.info("Generation %s refunded", generation_id)
        return True

    def refund_leftovers(self) -> int:
        """At API start: every generation still reserved belonged to a job of the previous process."""
        return sum(self.refund(row["id"])
                   for row in self._store.generations_with_status(GENERATION_STATUS_RESERVED))

    def attach_job(self, generation_id: str, job_id: str) -> None:
        """Record the scenarist job of a reserved generation (``settle_stale_reservations`` reads it)."""
        self._store.set_generation_job(generation_id, job_id)

    def stale_reservations(self) -> list[dict]:
        """Reserved generations older than GENERATION_RESERVATION_STALE_S: ``{id, job_id}``."""
        cutoff = self._clock() - GENERATION_RESERVATION_STALE_S
        return [{"id": row["id"], "job_id": row["job_id"]}
                for row in self._store.generations_with_status(GENERATION_STATUS_RESERVED)
                if datetime.fromisoformat(row["created_at"]).timestamp() < cutoff]

    def generation_of(self, account: Account, scenario_id: str) -> Optional[str]:
        """The spent generation of a free account that ``scenario_id`` belongs to (404 when it is not theirs);
        None for a member."""
        if not account.free:
            return None
        row = self._store.find_scenario_generation(account.user_hash or "", scenario_id, GENERATION_STATUS_SPENT)
        if row is None:
            raise ApiError(404, _UNKNOWN_SCENARIO, API_ERROR_NOT_FOUND)
        return row["id"]

    def link_scenario(self, generation_id: str, scenario_id: str) -> None:
        """A duplicated scenario joins the generation of the one it copies."""
        self._store.add_generation_scenario(scenario_id, generation_id)

    # ── what one generation uses ─────────────────────────────────────────
    def start_step(self, account: Account, scenario_id: str, counter: str) -> Optional[str]:
        """Count one run of a step (foley, speech, orchestrate) of the scenario's generation; returns its id, None for
        a member."""
        if not account.free:
            return None
        day = self._day()
        store = self._store
        with store.transaction():
            generation_id = self.generation_of(account, scenario_id)
            if store.get_daily_usage(day, account.user_hash, USAGE_STEP_STARTS) >= FREE_STEP_STARTS_PER_DAY:
                raise _daily_limit("You have started the steps of a scene as often as a free account may today. "
                                   "Try again tomorrow.")
            self.charge(generation_id, counter, 1)
            store.add_daily_usage(day, account.user_hash, USAGE_STEP_STARTS, 1)  # never given back
        return generation_id

    def charge(self, generation_id: str, counter: str, amount: int) -> None:
        """Count ``amount`` more; 403 "generation_limit" (and nothing counted) past the cap."""
        if not self._store.add_to_generation(generation_id, counter, amount, _cap(counter)):
            raise _generation_limit()

    def give_back(self, generation_id: str, counter: str, amount: int) -> None:
        self._store.add_to_generation(generation_id, counter, -amount)

    # ── daily totals ─────────────────────────────────────────────────────
    def record(self, account: Account, key: str, amount: int) -> None:
        """Add to the user's daily total of ``key`` (sounds, speech lines)."""
        self._record(self._day(), account.user_hash, key, amount)

    def use_tool(self, account: Account, uses: int = 1) -> None:
        """Count ``uses`` uses of the audio tools; a free account past its daily allowance gets 429 "daily_limit" and
        nothing is counted."""
        day = self._day()
        if not account.free:
            self._record(day, account.user_hash, USAGE_AUDIO_TOOLS, uses)
            return
        store = self._store
        with store.transaction():
            if store.get_daily_usage(day, account.user_hash, USAGE_AUDIO_TOOLS) + uses > FREE_AUDIO_TOOLS_PER_DAY:
                raise _daily_limit("You have used the audio tools and imported impulse responses as often as "
                                   "a free account may today. "
                                   "Try again tomorrow.")
            store.add_daily_usage(day, account.user_hash, USAGE_AUDIO_TOOLS, uses)

    def _record(self, day: str, user_hash: Optional[str], key: str, amount: int) -> None:
        if not user_hash or not amount:
            return
        try:
            self._store.add_daily_usage(day, user_hash, key, amount)
        except sqlite3.Error as exc:  # a total is not worth refusing a request over
            logger.warning("Could not record the daily %s of %s: %s", key, user_hash, exc)

    # ── what the account page shows ──────────────────────────────────────
    def allowance(self, account: Account) -> Optional[dict]:
        """``{used, limit, running}`` of a free account; None for a member."""
        if not account.free or not account.user_hash:
            return None
        counts = self._store.count_generations(account.user_hash)
        user = self._store.get_user(account.user_hash) or {}
        reserved = counts.get(GENERATION_STATUS_RESERVED, 0)
        return {
            "used": self._store.count_used_generations(account.user_hash),
            "limit": FREE_GENERATIONS + int(user.get("extra_generations") or 0),
            "running": reserved > 0,
        }


class _JobReader(Protocol):
    async def get(self, job_id: str) -> Any: ...


async def settle_stale_reservations(credits: GenerationCredits, jobs: _JobReader) -> int:
    """Refund the reservations older than GENERATION_RESERVATION_STALE_S whose job has ended or no longer exists (or
    was never recorded); a job still queued or running keeps its reservation. Returns how many were refunded. Run
    with the reaper (main.py)."""
    refunded = 0
    for row in await asyncio.to_thread(credits.stale_reservations):
        if row["job_id"]:
            try:
                view = await jobs.get(row["job_id"])
            except JobNotFoundError:
                view = None
            if view is not None and view.status in (JOB_STATUS_QUEUED, JOB_STATUS_RUNNING):
                continue
        if await asyncio.to_thread(credits.refund, row["id"]):
            logger.warning("Generation %s was still reserved after its job %s ended: refunded", row["id"],
                           row["job_id"] or "(none)")
            refunded += 1
    return refunded
