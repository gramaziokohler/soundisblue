"""The free plan's scene generations (services/generation_credits.py): reserving a credit, spending or refunding it
exactly once, who may use a scenario, the caps of one generation and the daily caps. Members are never counted, but
their daily totals are recorded."""

import sqlite3
import threading
from datetime import datetime, timezone

import pytest

from config.constants import (
    FREE_CLIPS_PER_GENERATION,
    FREE_GENERATIONS,
    FREE_STEP_RUNS,
    GENERATION_COUNTER_CLIPS,
    GENERATION_COUNTER_FOLEY,
    GENERATION_COUNTER_SPEECH_LINES,
    PLAN_FREE,
    PLAN_MEMBER,
)
from services import generation_credits as credits_module
from services.api_errors import ApiError
from services.generation_credits import GenerationCredits
from services.metadata_store import MetadataStore
from services.network_limits import NetworkLimits, parse_networks
from services.plan_service import Account

DAY = datetime(2026, 12, 16, 12, tzinfo=timezone.utc).timestamp()
SECONDS_PER_DAY = 24 * 3600


class Env:
    def __init__(self, path):
        self.path = str(path)
        self.store = MetadataStore(self.path)
        self.store.init_db()
        self.clock = [DAY]
        self.credits = GenerationCredits(self.store, clock=lambda: self.clock[0])

    def user(self, email: str, plan: str = PLAN_FREE) -> Account:
        row = self.store.create_user(email, None, plan=plan)
        return Account(user_hash=row["user_hash"], plan=plan)

    def rows(self, sql, params=()):
        with sqlite3.connect(self.path) as con:
            rows = con.execute(sql, params).fetchall()
        con.close()
        return rows

    def generation(self, account: Account, scenario_id: str) -> str:
        """A spent generation of ``account`` that made ``scenario_id``."""
        generation_id = self.credits.reserve(account)
        assert self.credits.spend(generation_id, scenario_id)
        return generation_id


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path / "app.db")


def refusal(call) -> ApiError:
    with pytest.raises(ApiError) as info:
        call()
    return info.value


# ── reserving ────────────────────────────────────────────────────────────
def test_a_free_user_has_three_generations_then_none(env):
    alice = env.user("alice@example.com")
    for n in range(FREE_GENERATIONS):
        env.generation(alice, f"scenario-{n}")
    error = refusal(lambda: env.credits.reserve(alice))
    assert error.status_code == 403 and error.code == "no_credits"
    assert env.credits.allowance(alice) == {"used": FREE_GENERATIONS, "limit": FREE_GENERATIONS, "running": False}


def test_granted_generations_are_read_from_the_database(env):
    alice = env.user("alice@example.com")
    for n in range(FREE_GENERATIONS):
        env.generation(alice, f"scenario-{n}")
    env.store._execute("UPDATE users SET extra_generations = 2 WHERE user_hash = ?", (alice.user_hash,))
    assert env.credits.reserve(alice)
    assert env.credits.allowance(alice) == {"used": FREE_GENERATIONS + 1, "limit": FREE_GENERATIONS + 2,
                                            "running": True}


def test_only_one_generation_runs_at_a_time(env):
    alice = env.user("alice@example.com")
    env.credits.reserve(alice)
    error = refusal(lambda: env.credits.reserve(alice))
    assert error.status_code == 409 and error.code == "generation_running"


def test_a_refunded_generation_gives_its_credit_back(env):
    alice = env.user("alice@example.com")
    generation_id = env.credits.reserve(alice)
    assert env.credits.refund(generation_id)
    assert env.credits.allowance(alice)["used"] == 0
    assert env.credits.reserve(alice)


def test_starts_per_day_count_refunded_ones_so_cancel_loops_end(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_STARTS_PER_DAY", 2)
    alice = env.user("alice@example.com")
    for _ in range(2):
        env.credits.refund(env.credits.reserve(alice))
    error = refusal(lambda: env.credits.reserve(alice))
    assert error.status_code == 429 and error.code == "daily_limit"
    env.clock[0] += SECONDS_PER_DAY  # a new UTC day
    assert env.credits.reserve(alice)


def test_all_free_users_together_have_a_daily_cap(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS_PER_DAY_ALL", 2)
    users = [env.user(f"user{n}@example.com") for n in range(3)]
    env.credits.reserve(users[0])
    env.credits.reserve(users[1])
    error = refusal(lambda: env.credits.reserve(users[2]))
    assert error.status_code == 429 and error.code == "daily_limit"
    member = env.user("member@example.com", PLAN_MEMBER)
    assert env.credits.reserve(member) is None  # members are never counted, nor refused


def _race(stores, account, attempts):
    results, errors = [], []
    barrier = threading.Barrier(attempts)

    def one(store):
        credits = GenerationCredits(store, clock=lambda: DAY)
        barrier.wait()
        try:
            results.append(credits.reserve(account))
        except ApiError as exc:
            errors.append(exc.code)

    threads = [threading.Thread(target=one, args=(stores[n % len(stores)],)) for n in range(attempts)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results, errors


@pytest.mark.parametrize("processes", [1, 2])
def test_parallel_requests_for_the_last_credit_get_it_once(env, processes):
    """Threads of one process (one store), and two processes (two stores on one file)."""
    alice = env.user("alice@example.com")
    for n in range(FREE_GENERATIONS - 1):
        env.generation(alice, f"scenario-{n}")
    stores = [env.store] + [MetadataStore(env.path) for _ in range(processes - 1)]
    results, errors = _race(stores, alice, 8)
    assert len(results) == 1 and results[0]
    assert set(errors) <= {"generation_running", "no_credits"} and len(errors) == 7
    assert env.rows("SELECT COUNT(*) FROM generations WHERE status != 'refunded'") == [(FREE_GENERATIONS,)]


# ── spending and refunding exactly once ─────────────────────────────────
def test_spending_binds_the_scenario_and_a_late_refund_changes_nothing(env):
    alice = env.user("alice@example.com")
    generation_id = env.credits.reserve(alice)
    assert env.credits.spend(generation_id, "scenario-1")
    assert not env.credits.refund(generation_id)
    assert not env.credits.spend(generation_id, "scenario-2")
    assert env.rows("SELECT status FROM generations") == [("spent",)]
    assert env.rows("SELECT scenario_id, generation_id FROM generation_scenarios") == [("scenario-1", generation_id)]


def test_a_refunded_generation_cannot_be_spent_afterwards(env):
    alice = env.user("alice@example.com")
    generation_id = env.credits.reserve(alice)
    assert env.credits.refund(generation_id)
    assert not env.credits.refund(generation_id)
    assert not env.credits.spend(generation_id, "scenario-1")
    assert env.rows("SELECT * FROM generation_scenarios") == []


def test_a_cancel_racing_the_success_settles_once(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_STARTS_PER_DAY", 100)
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS_PER_DAY_ALL", 100)
    alice = env.user("alice@example.com")
    for _ in range(20):
        generation_id = env.credits.reserve(alice)
        barrier = threading.Barrier(2)
        outcome = {}

        def spend():
            barrier.wait()
            outcome["spent"] = env.credits.spend(generation_id, f"scenario-{generation_id}")

        def refund():
            barrier.wait()
            outcome["refunded"] = GenerationCredits(MetadataStore(env.path)).refund(generation_id)

        threads = [threading.Thread(target=spend), threading.Thread(target=refund)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert outcome["spent"] != outcome["refunded"]
        bound = env.rows("SELECT COUNT(*) FROM generation_scenarios WHERE generation_id = ?", (generation_id,))
        assert bound == [(1 if outcome["spent"] else 0,)]
        if outcome["spent"]:
            env.store._execute("UPDATE generations SET status = 'refunded' WHERE id = ?", (generation_id,))


def test_a_restart_refunds_every_generation_still_reserved(env):
    alice, bob = env.user("alice@example.com"), env.user("bob@example.com")
    spent = env.generation(alice, "scenario-1")
    running = env.credits.reserve(alice)
    other = env.credits.reserve(bob)
    assert env.credits.refund_leftovers() == 2
    statuses = dict(env.rows("SELECT id, status FROM generations"))
    assert statuses == {spent: "spent", running: "refunded", other: "refunded"}
    assert env.rows("SELECT COUNT(*) FROM generations WHERE settled_at IS NULL") == [(0,)]


# ── whose scenario ───────────────────────────────────────────────────────
def test_a_scenario_belongs_to_the_spent_generation_of_its_user(env):
    alice, bob = env.user("alice@example.com"), env.user("bob@example.com")
    generation_id = env.generation(alice, "scenario-a")
    assert env.credits.generation_of(alice, "scenario-a") == generation_id
    for account, scenario in ((bob, "scenario-a"), (alice, "scenario-unknown")):
        error = refusal(lambda: env.credits.generation_of(account, scenario))
        assert error.status_code == 404 and error.detail == "scenario_id not found"


def test_a_duplicated_scenario_joins_the_same_generation(env):
    alice = env.user("alice@example.com")
    generation_id = env.generation(alice, "scenario-a")
    env.credits.link_scenario(generation_id, "scenario-copy")
    assert env.credits.generation_of(alice, "scenario-copy") == generation_id
    env.credits.start_step(alice, "scenario-copy", GENERATION_COUNTER_FOLEY)
    assert env.rows("SELECT foley_runs FROM generations") == [(1,)]


def test_members_have_no_generation_to_check(env):
    member = env.user("member@example.com", PLAN_MEMBER)
    assert env.credits.generation_of(member, "anything") is None
    assert env.credits.start_step(member, "anything", GENERATION_COUNTER_FOLEY) is None
    assert env.credits.allowance(member) is None


# ── caps of one generation ───────────────────────────────────────────────
def test_each_step_runs_at_most_three_times_and_a_failed_run_gives_its_count_back(env):
    alice = env.user("alice@example.com")
    generation_id = env.generation(alice, "scenario-a")
    for _ in range(FREE_STEP_RUNS):
        assert env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY) == generation_id
    error = refusal(lambda: env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY))
    assert error.status_code == 403 and error.code == "generation_limit"
    env.credits.give_back(generation_id, GENERATION_COUNTER_FOLEY, 1)
    assert env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY) == generation_id
    assert env.rows("SELECT foley_runs FROM generations") == [(FREE_STEP_RUNS,)]


def test_clips_and_speech_lines_are_capped_per_generation(env):
    alice = env.user("alice@example.com")
    generation_id = env.generation(alice, "scenario-a")
    env.credits.charge(generation_id, GENERATION_COUNTER_CLIPS, FREE_CLIPS_PER_GENERATION - 1)
    error = refusal(lambda: env.credits.charge(generation_id, GENERATION_COUNTER_CLIPS, 2))
    assert error.status_code == 403 and error.code == "generation_limit"
    env.credits.charge(generation_id, GENERATION_COUNTER_CLIPS, 1)
    env.credits.give_back(generation_id, GENERATION_COUNTER_CLIPS, 10)
    env.credits.charge(generation_id, GENERATION_COUNTER_SPEECH_LINES, 3)
    assert env.rows("SELECT clips, speech_lines FROM generations") == [(FREE_CLIPS_PER_GENERATION - 10, 3)]


def test_an_unknown_counter_is_refused(env):
    alice = env.user("alice@example.com")
    generation_id = env.generation(alice, "scenario-a")
    with pytest.raises(ValueError):
        env.credits.charge(generation_id, "status", 1)


# ── daily totals ─────────────────────────────────────────────────────────
def test_audio_tools_are_capped_per_day_for_free_users_and_recorded_for_members(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_AUDIO_TOOLS_PER_DAY", 2)
    alice = env.user("alice@example.com")
    member = env.user("member@example.com", PLAN_MEMBER)
    env.credits.use_tool(alice)
    env.credits.use_tool(alice)
    error = refusal(lambda: env.credits.use_tool(alice))
    assert error.status_code == 429 and error.code == "daily_limit"
    for _ in range(5):
        env.credits.use_tool(member)
    usage = dict(((scope, key), count) for scope, key, count in env.rows(
        "SELECT scope, key, count FROM daily_usage WHERE day = '2026-12-16'"))
    assert usage[(alice.user_hash, "audio_tools")] == 2
    assert usage[(member.user_hash, "audio_tools")] == 5
    env.clock[0] += SECONDS_PER_DAY
    env.credits.use_tool(alice)


def test_a_members_generation_is_recorded_not_counted(env):
    member = env.user("member@example.com", PLAN_MEMBER)
    for _ in range(FREE_GENERATIONS + 2):
        assert env.credits.reserve(member) is None
    assert env.rows("SELECT * FROM generations") == []
    assert env.rows("SELECT scope, key, count FROM daily_usage") == [(member.user_hash, "generation_starts",
                                                                       FREE_GENERATIONS + 2)]


def test_step_starts_are_capped_per_day_and_never_given_back(env, monkeypatch):
    """A cancelled step gives its generation's run back, so the daily count of starts is what ends a cancel loop."""
    monkeypatch.setattr(credits_module, "FREE_STEP_STARTS_PER_DAY", 4)
    alice = env.user("alice@example.com")
    generation_id = env.generation(alice, "scenario-a")
    for _ in range(4):  # start and cancel: the run is given back, the start is not
        env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY)
        env.credits.give_back(generation_id, GENERATION_COUNTER_FOLEY, 1)
    error = refusal(lambda: env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY))
    assert error.status_code == 429 and error.code == "daily_limit"
    assert env.rows("SELECT count FROM daily_usage WHERE scope = ? AND key = 'step_starts'",
                    (alice.user_hash,)) == [(4,)]
    env.clock[0] += SECONDS_PER_DAY
    assert env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY) == generation_id


def test_a_step_refused_by_its_generation_cap_counts_no_start(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_STEP_STARTS_PER_DAY", FREE_STEP_RUNS + 1)
    alice = env.user("alice@example.com")
    env.generation(alice, "scenario-a")
    for _ in range(FREE_STEP_RUNS):
        env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY)
    assert refusal(lambda: env.credits.start_step(alice, "scenario-a", GENERATION_COUNTER_FOLEY)).code == \
        "generation_limit"
    assert env.rows("SELECT count FROM daily_usage WHERE key = 'step_starts'") == [(FREE_STEP_RUNS,)]


def test_members_steps_are_never_counted(env):
    member = env.user("member@example.com", PLAN_MEMBER)
    assert env.credits.start_step(member, "any", GENERATION_COUNTER_FOLEY) is None
    assert env.rows("SELECT * FROM daily_usage WHERE key = 'step_starts'") == []


# ── what a refund gives back ─────────────────────────────────────────────
def test_a_refund_gives_back_the_start_of_all_free_users_but_not_the_users_own(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS_PER_DAY_ALL", 1)
    monkeypatch.setattr(credits_module, "FREE_STARTS_PER_DAY", 1)
    alice, bob = env.user("alice@example.com"), env.user("bob@example.com")
    assert env.credits.refund(env.credits.reserve(alice))
    assert env.rows("SELECT count FROM daily_usage WHERE scope = 'all' AND key = 'free_generation_starts'") == [(0,)]
    assert env.rows("SELECT count FROM daily_usage WHERE scope = ? AND key = 'generation_starts'",
                    (alice.user_hash,)) == [(1,)]
    assert env.credits.reserve(bob)  # the day's shared start came back
    error = refusal(lambda: env.credits.reserve(alice))  # her own did not
    assert error.status_code == 429 and error.code == "daily_limit"


def test_a_restart_refund_gives_back_the_shared_starts_of_the_day_they_were_made(env):
    alice, bob = env.user("alice@example.com"), env.user("bob@example.com")
    env.credits.reserve(alice)
    env.clock[0] += SECONDS_PER_DAY  # the restart is the next day
    env.credits.reserve(bob)
    assert env.credits.refund_leftovers() == 2
    assert env.rows("SELECT day, count FROM daily_usage WHERE scope = 'all' ORDER BY day") == [
        ("2026-12-16", 0), ("2026-12-17", 0)]


# ── a result that could not be stored ────────────────────────────────────
def test_a_spent_generation_whose_result_was_not_stored_is_refunded_and_unlinked(env):
    alice = env.user("alice@example.com")
    generation_id = env.credits.reserve(alice)
    assert not env.credits.unspend(generation_id, "scenario-1")  # only a spent one
    assert env.credits.spend(generation_id, "scenario-1")
    assert env.credits.unspend(generation_id, "scenario-1")
    assert not env.credits.unspend(generation_id, "scenario-1")
    assert env.rows("SELECT status FROM generations") == [("refunded",)]
    assert env.rows("SELECT * FROM generation_scenarios") == []
    assert env.credits.allowance(alice)["used"] == 0
    assert env.rows("SELECT count FROM daily_usage WHERE scope = 'all'") == [(0,)]


# ── reservations do not stay for ever ────────────────────────────────────
class FakeJobs:
    def __init__(self, states: dict):
        self.states = states  # job id -> status; missing: the job no longer exists

    async def get(self, job_id):
        from services.job_store import JobNotFoundError
        if job_id not in self.states:
            raise JobNotFoundError(job_id)
        return type("View", (), {"status": self.states[job_id]})()


def test_stale_reservations_of_ended_or_vanished_jobs_are_refunded(env):
    import asyncio
    from services.generation_credits import settle_stale_reservations

    users = [env.user(f"user{n}@example.com") for n in range(6)]
    ended, vanished, running, young, unlinked, queued = (env.credits.reserve(u) for u in users)
    for generation_id, job_id in ((ended, "j-ended"), (vanished, "j-gone"), (running, "j-running"),
                                  (young, "j-young"), (queued, "j-queued")):
        env.credits.attach_job(generation_id, job_id)
    old = datetime.fromtimestamp(DAY - 600, timezone.utc).isoformat()
    env.store._execute("UPDATE generations SET created_at = ? WHERE id != ?", (old, young))
    env.store._execute("UPDATE generations SET created_at = ? WHERE id = ?",
                       (datetime.fromtimestamp(DAY - 30, timezone.utc).isoformat(), young))
    jobs = FakeJobs({"j-ended": "error", "j-running": "running", "j-young": "cancelled", "j-queued": "queued"})
    assert asyncio.run(settle_stale_reservations(env.credits, jobs)) == 3
    statuses = dict(env.rows("SELECT id, status FROM generations"))
    assert statuses == {ended: "refunded", vanished: "refunded", unlinked: "refunded", running: "reserved",
                        young: "reserved", queued: "reserved"}


# ── generations of an earlier account of the same person ────────────────
def test_generations_of_an_earlier_account_count_toward_the_limit(env):
    alice = env.user("alice@example.com")
    env.store._execute("UPDATE users SET prior_generations = ? WHERE user_hash = ?",
                       (FREE_GENERATIONS - 1, alice.user_hash))
    assert env.credits.allowance(alice) == {"used": FREE_GENERATIONS - 1, "limit": FREE_GENERATIONS,
                                            "running": False}
    env.generation(alice, "scenario-1")
    assert refusal(lambda: env.credits.reserve(alice)).code == "no_credits"
    env.store._execute("UPDATE users SET extra_generations = 1 WHERE user_hash = ?", (alice.user_hash,))
    assert env.credits.reserve(alice)  # an administrator's grant still works


# ── per-network daily cap ────────────────────────────────────────────────
HOME = "203.0.113.7"
OTHER_HOME = "203.0.113.8"
ETH = "129.132.10.20"


def network_credits(env, cap=6):
    """Credits whose network cap is ``cap`` and whose ETH network is exempt; each account may use many generations."""
    env.credits = GenerationCredits(env.store, clock=lambda: env.clock[0], network=NetworkLimits(
        env.store, clock=lambda: env.clock[0], secret="s", exempt=parse_networks("129.132.0.0/16"),
        generations_per_day=cap))
    return env.credits


def test_free_accounts_of_one_network_share_a_daily_generation_cap(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS", 10)
    credits = network_credits(env)
    alice, bob = env.user("alice@example.com"), env.user("bob@example.com")
    for n in range(3):
        assert credits.spend(credits.reserve(alice, HOME), f"a{n}")
        assert credits.spend(credits.reserve(bob, HOME), f"b{n}")
    error = refusal(lambda: credits.reserve(alice, HOME))
    assert (error.status_code, error.code) == (429, "network_limit")
    assert "Too many free generations from this connection today" in str(error.detail)
    assert "request a full account" in str(error.detail)
    assert credits.allowance(alice)["used"] == 3  # the refused one reserved nothing
    assert credits.reserve(alice, OTHER_HOME)  # another network has its own count


def test_the_network_cap_starts_again_on_the_next_utc_day(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS", 10)
    credits = network_credits(env, cap=1)
    alice = env.user("alice@example.com")
    assert credits.spend(credits.reserve(alice, HOME), "s1")
    assert refusal(lambda: credits.reserve(alice, HOME)).code == "network_limit"
    env.clock[0] += SECONDS_PER_DAY
    assert credits.reserve(alice, HOME)


def test_a_refunded_generation_gives_the_network_its_place_back(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS", 10)
    credits = network_credits(env, cap=1)
    alice = env.user("alice@example.com")
    assert credits.refund(credits.reserve(alice, HOME))
    generation_id = credits.reserve(alice, HOME)
    assert generation_id
    assert credits.spend(generation_id, "s1")
    assert credits.unspend(generation_id, "s1")  # a spent one given back, too
    assert credits.reserve(alice, HOME)


def test_exempt_networks_and_members_are_not_capped(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS", 10)
    credits = network_credits(env, cap=1)
    alice = env.user("alice@example.com")
    for n in range(3):
        assert credits.spend(credits.reserve(alice, ETH), f"e{n}")
    member = env.user("member@example.com", PLAN_MEMBER)
    for _ in range(3):
        assert credits.reserve(member, HOME) is None
    assert credits.reserve(env.user("bob@example.com"), HOME)  # members used none of the network's places


def test_without_an_address_there_is_no_network_cap(env):
    assert env.credits.reserve(env.user("alice@example.com"))


def test_no_raw_address_is_stored_with_generations_or_counters(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS", 10)
    credits = network_credits(env)
    alice = env.user("alice@example.com")
    credits.reserve(alice, HOME)
    credits.reserve(env.user("bob@example.com"), "2001:db8:1:2::/64")
    dump = "\n".join(sqlite3.connect(env.path).iterdump())
    assert "203.0.113" not in dump and "2001:db8" not in dump
    scopes = [row[0] for row in env.rows("SELECT scope FROM daily_usage WHERE scope LIKE 'net:%'")]
    networks = [row[0] for row in env.rows("SELECT network FROM generations")]
    assert len(scopes) == 2 and sorted(scopes) == sorted(networks)


def test_old_generations_forget_their_network(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_GENERATIONS", 10)
    credits = network_credits(env)
    alice = env.user("alice@example.com")
    first = credits.reserve(alice, HOME)
    credits.refund(first)
    env.clock[0] += 2 * SECONDS_PER_DAY
    credits.reserve(alice, HOME)
    assert env.rows("SELECT id FROM generations WHERE network IS NULL") == [(first,)]
