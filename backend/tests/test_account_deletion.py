"""Account deletion (services/account_deletion_service.py): DELETE /api/me with a fresh login, the Clerk webhook, and
the work itself. A complete deletion leaves no row, file or Redis key of the user and touches nothing of anyone else
(a simulation another space also owns included); an interruption at any stage is resumed; a malformed space id, a link
or a junction never takes the deletion outside the account's folders."""

import asyncio
import inspect
import json
import os
import shutil
import uuid
from pathlib import Path

import pytest

from config.constants import PLAN_FREE, JOB_STATUS_COMPLETED, JOB_STATUS_RUNNING, JOB_TYPE_PYROOMACOUSTICS, JOB_TYPE_SOUND
from routers import auth
from services import account_deletion_service as deletion_module
from services import paths
from services.account_deletion_service import (
    FINAL_ROW_RULES,
    FOLDER_REGISTRY,
    KEPT_AFTER_DELETION_TABLES,
    NO_USER_DATA_TABLES,
    ROW_RULES,
    AccountDeletionService,
)
from services.clerk_service import ClerkUnavailable
from services.job_store import job_key
from services.plan_service import Account
from tests.fixtures.accounts_app import AccountsApp
from tests.fixtures.clerk import webhook

ROOT_SETTINGS = (
    "PROJECTS_DATA_DIR", "GENERATED_SOUNDS_PARENT", "TEMP_ANALYSIS_DIR", "TEMP_UPLOADS_DIR", "IMPULSE_RESPONSE_DIR",
    "TEMP_EXPORTS_DIR", "TEMP_FINISHED_SIMULATIONS_DIR", "PREFLIGHT_PAYLOAD_DIR", "STABLE_AUDIO_SOURCE_DIR",
    "DIRECTIVITY_DATA_DIR", "SIMULATION_OWNERS_DIR", "TEMP_SIMULATIONS_DIR", "GRID_HEATMAP_DIR", "PFFDTD_FREE_DIR",
    "PYROOMACOUSTICS_RIR_DIR", "PFFDTD_RIR_DIR", "PFFDTD_FIELD_DIR", "BUG_REPORTS_DIR",
)
STAGES = ("_stop_jobs", "_revoke_shares", "_remove_files", "_scrub_bug_reports", "_delete_voices", "_forget_redis",
          "_delete_rows", "_sweep")


class Env(AccountsApp):
    def __init__(self, tmp_path, monkeypatch):
        super().__init__(tmp_path, monkeypatch)
        self.files = tmp_path / "files"
        for name in ROOT_SETTINGS:
            monkeypatch.setattr(paths, name, str(self.files / name.lower()))
        monkeypatch.setattr(deletion_module, "ACCOUNT_DELETION_JOB_WAIT_S", 0.3)
        monkeypatch.setattr(deletion_module, "ACCOUNT_DELETION_JOB_POLL_S", 0.05)
        self.clerk_deleted: list[str] = []
        self.voices_deleted: list[str] = []
        self.started: list[str] = []

        async def delete_clerk_user(subject):
            self.clerk_deleted.append(subject)

        self.deletion = AccountDeletionService(self.metadata, self.sessions, self.jobs,
                                               delete_clerk_user=delete_clerk_user,
                                               delete_voice=self.voices_deleted.append)
        self.deletion.start = self.started.append  # the tests run the work themselves
        monkeypatch.setattr(auth, "_deletion", self.deletion)

    def run(self, name_or_hash: str) -> bool:
        user_hash = self.user(name_or_hash).get("user_hash", name_or_hash)
        return asyncio.run(self.deletion.run(user_hash))

    def mark(self, name: str) -> str:
        user_hash = self.user(name)["user_hash"]
        self.sessions.mark_for_deletion(user_hash)
        return user_hash

    # ── a user with something everywhere ─────────────────────────────────
    def populate(self, name: str, shared_simulation: str = "sim-shared") -> dict:
        browser = self.browser(name)
        user = self.user(name)
        user_hash, space, email = user["user_hash"], user["space_id"], user["email"]
        project_id, share_id = self.shared(name)
        store = self.metadata
        with store.transaction():
            store.insert_project_revision(project_id, 1, parent_revision=None, version=1, source_kind="upload",
                                          file_name="m.3dm", n_objects=1, n_triangles=1)
        store.set_preferences(user_hash, {"theme": "dark"})
        store.add_custom_voice(user_hash, "Scots", "en-GB", "female", f"voice-{name}", "a voice")
        store.create_user_material(user_hash, f"mat-{name}", "Felt", "", "[]", "[]")
        store.create_user_directivity(user_hash, f"dir-{name}", "Spk", "sofa", "", 48000, 1, 1, "{}", "{}")
        store.upsert_access_request(user_hash, "please")
        store.add_daily_usage("2026-12-16", user_hash, "clips", 3)
        generation = self.credits.reserve(Account(user_hash=user_hash, plan=PLAN_FREE))
        self.credits.spend(generation, f"scenario-{name}")
        store.add_admin_log(user_hash, "plan", user_hash, "free", "member")
        report = store.add_bug_report(uuid.uuid4().hex, "bug", f"the {name} bug", {}, user_hash=user_hash, user_email=email,
                                      space_id=space, screenshot_path="x/screenshot.png")
        paths.bug_report_dir(report["id"]).mkdir(parents=True)
        (paths.bug_report_dir(report["id"]) / "screenshot.png").write_bytes(b"png")
        self.rows_write("INSERT INTO share_reports (id, share_id, project_id, reason, details, created_at, status) "
                        "VALUES (?, ?, ?, 'other', '', 'now', 'open')", (f"rep-{name}", share_id, project_id))
        for sql, values in (
            ("INSERT INTO sessions VALUES (?, ?, 'ws', 'now', 'now')", (f"tok-{name}", user_hash)),
            ("INSERT INTO workspaces (id, owner_hash, name, created_at, updated_at) VALUES (?, ?, 'W', 'n', 'n')",
             (f"ws-{name}", user_hash)),
            ("INSERT INTO workspace_members VALUES (?, ?, 'owner', 'now')", (f"ws-{name}", user_hash)),
            ("INSERT INTO invites (token_hash, workspace_id, role, created_by, created_at) VALUES (?, 'w', 'r', ?, 'n')",
             (f"inv-{name}", email)),
            ("INSERT INTO model_shares VALUES (?, 'w', 'm', ?, 'now', NULL)", (f"ms-{name}", user_hash)),
        ):
            self.rows_write(sql, values)
        # every folder of the registry, and the project's own
        for helper, kind in FOLDER_REGISTRY:
            folder = helper(space if kind == "space_id" else user_hash)
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "file.bin").write_bytes(b"x")
        (paths.project_dir(space, project_id) / "soundscape.json").parent.mkdir(parents=True, exist_ok=True)
        (paths.project_dir(space, project_id) / "soundscape.json").write_text(
            json.dumps({"project_id": project_id}), encoding="utf-8")
        # simulations: one of its own, one shared with another space
        for sim in (f"sim-{name}", shared_simulation):
            owners = paths.simulation_owners_dir(sim)
            owners.mkdir(parents=True, exist_ok=True)
            (owners / space).touch()
            for path in paths.simulation_temp_paths(sim)[:1]:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("{}", encoding="utf-8")
            heatmap = paths.simulation_temp_paths(sim)[-2]
            heatmap.mkdir(parents=True, exist_ok=True)
            (heatmap / "grid.npz").write_bytes(b"x")
            rir_dir, pattern = paths.simulation_temp_globs(sim)[0]
            rir_dir.mkdir(parents=True, exist_ok=True)
            (rir_dir / pattern.replace("*", "a_rcv_b.wav")).write_bytes(b"x")
        # Redis: a queued job, a finished one, a queued simulation
        queued = self.redis(self.jobs.enqueue(JOB_TYPE_SOUND, space, {"p": name}))
        finished = self.redis(self.jobs.enqueue(JOB_TYPE_SOUND, space, {"p": name}))
        self.redis(self.jobs.redis.hset(job_key(finished), "status", JOB_STATUS_COMPLETED))
        sim_job = self.redis(self.jobs.enqueue(JOB_TYPE_PYROOMACOUSTICS, space,
                                               {"variant": "model", "kwargs": {}}))
        return {"browser": browser, "user_hash": user_hash, "space": space, "email": email,
                "project_id": project_id, "share_id": share_id, "jobs": [queued, finished, sim_job]}

    # ── what is left ─────────────────────────────────────────────────────
    def cells_with(self, needles: set[str]) -> list[tuple[str, str]]:
        """(table, column) of every cell that holds one of ``needles``."""
        found = []
        for table, columns in self.metadata.table_columns().items():
            for row in self.rows(f"SELECT * FROM {table}"):
                found += [(table, columns[i]) for i, value in enumerate(row) if str(value) in needles]
        return found

    def files_named(self, needles: set[str]) -> list[str]:
        return [str(p) for p in self.files.rglob("*") if any(n in p.name for n in needles)]

    def redis_mentions(self, needles: set[str]) -> list[str]:
        async def scan():
            found = []
            async for key in self.jobs.redis.scan_iter("*"):
                if any(n in key for n in needles):
                    found.append(key)
                    continue
                kind = await self.jobs.redis.type(key)
                values = (await self.jobs.redis.hgetall(key)).values() if kind == "hash" else \
                    await self.jobs.redis.lrange(key, 0, -1) if kind == "list" else \
                    await self.jobs.redis.smembers(key) if kind == "set" else []
                if any(n in str(v) for v in values for n in needles):
                    found.append(key)
            return found

        return self.redis(scan())

    def snapshot(self, person: dict) -> dict:
        needles = {person["user_hash"], person["space"], person["email"]}
        return {"cells": sorted(self.cells_with(needles)), "files": sorted(self.files_named(needles)),
                "redis": sorted(self.redis_mentions(needles))}


@pytest.fixture
def env(tmp_path, monkeypatch):
    return Env(tmp_path, monkeypatch)


def gone(env: Env, person: dict) -> None:
    needles = {person["user_hash"], person["space"], person["email"], person["project_id"]}
    assert env.cells_with(needles) == []
    assert env.files_named(needles) == []
    assert env.redis_mentions(needles) == []


def code(response) -> str:
    return response.json().get("code")


# ── the registry is complete ─────────────────────────────────────────────
def test_every_table_is_either_cleared_by_the_deletion_or_holds_nothing_of_a_user(env):
    handled = {rule.table for rule in ROW_RULES + FINAL_ROW_RULES}
    tables = set(env.metadata.table_columns())
    assert tables - handled - NO_USER_DATA_TABLES - KEPT_AFTER_DELETION_TABLES == set(), \
        "add the new table to ROW_RULES (or NO_USER_DATA_TABLES)"
    # Kept on purpose: the email's hash only, so that deleting an account resets neither a block nor the credits.
    assert KEPT_AFTER_DELETION_TABLES == {"account_tombstones"}
    assert set(env.metadata.table_columns()["account_tombstones"]) == {
        "email_hash", "blocked", "generations_used", "extra_generations", "deleted_at"}
    assert handled <= tables
    keyed = {t for t, cols in env.metadata.table_columns().items()
             if {"user_hash", "space_id", "owner_hash", "admin_hash", "user_email", "created_by"} & set(cols)}
    assert keyed <= handled


def test_every_folder_helper_of_a_space_or_user_is_in_the_registry():
    registered = {helper for helper, _ in FOLDER_REGISTRY}
    helpers = [f for _, f in inspect.getmembers(paths, inspect.isfunction) if f.__module__ == paths.__name__
               and list(inspect.signature(f).parameters) in (["space_id"], ["session_id"], ["user_hash"])]
    assert len(helpers) >= 10
    assert [f.__name__ for f in helpers if f not in registered] == []


# ── a complete deletion ──────────────────────────────────────────────────
def test_a_complete_deletion_leaves_nothing_of_the_user_and_everything_of_another(env):
    alice = env.populate("alice")
    bob = env.populate("bob")
    bob_before = env.snapshot(bob)
    bob_rows_before = {t: env.rows(f"SELECT * FROM {t}") for t in ("projects", "user_preferences", "custom_voices")}

    env.mark("alice")
    assert env.run("alice") is True
    gone(env, alice)
    assert env.clerk_deleted == ["user_alice"] and env.voices_deleted == ["voice-alice"]

    assert env.snapshot(bob) == bob_before
    for table, rows in bob_rows_before.items():
        assert set(env.rows(f"SELECT * FROM {table}")) <= set(rows) and env.rows(f"SELECT * FROM {table}")
    shared = paths.simulation_owners_dir("sim-shared")
    assert [p.name for p in shared.iterdir()] == [bob["space"]]
    assert all(p.exists() for p in paths.simulation_temp_paths("sim-shared")[:1])
    assert not paths.simulation_owners_dir("sim-alice").exists()
    assert not paths.simulation_temp_paths("sim-alice")[0].exists()
    assert env.anonymous().get(f"/api/public/share/{bob['share_id']}").status_code == 200
    assert env.anonymous().get(f"/api/public/share/{alice['share_id']}").status_code == 404
    # the reports and bug reports stay, without the user
    assert env.rows("SELECT project_id FROM share_reports WHERE id = 'rep-alice'") == [(None,)]
    assert env.rows("SELECT description, user_hash, user_email, workspace_id, screenshot_path FROM bug_reports "
                    "WHERE description = 'the alice bug'") == [("the alice bug", None, None, None, None)]
    assert env.rows("SELECT admin_hash, target FROM admin_log WHERE admin_hash = 'deleted'") == [
        ("deleted", "deleted")]


def test_a_running_job_is_cancelled_and_waited_for(env):
    alice = env.populate("alice")
    running = alice["jobs"][0]
    env.redis(env.jobs.redis.hset(job_key(running), "status", JOB_STATUS_RUNNING))
    env.mark("alice")
    assert env.run("alice") is True
    gone(env, alice)


def test_a_late_write_of_a_cancelled_job_is_swept_at_the_end(env):
    alice = env.populate("alice")
    env.mark("alice")
    original = env.deletion._delete_rows

    async def worker_writes_meanwhile(account):
        folder = paths.user_sounds_dir(alice["space"])
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "late.wav").write_bytes(b"x")
        await original(account)

    env.deletion._delete_rows = worker_writes_meanwhile
    assert env.run("alice") is True
    gone(env, alice)


# ── interruptions ────────────────────────────────────────────────────────
@pytest.mark.parametrize("stage", STAGES)
def test_a_failure_at_any_stage_keeps_the_account_and_the_next_run_finishes(env, stage):
    alice = env.populate("alice")
    bob = env.populate("bob")
    bob_before = env.snapshot(bob)
    env.mark("alice")

    async def fail(account):
        raise RuntimeError("interrupted")

    original = getattr(env.deletion, stage)
    setattr(env.deletion, stage, fail)
    assert env.run("alice") is False
    assert env.user("alice")["status"] == "deleting" and env.clerk_deleted == []
    setattr(env.deletion, stage, original)
    assert asyncio.run(env.deletion.resume_all()) == 1
    gone(env, alice)
    assert env.snapshot(bob) == bob_before


def test_a_crash_between_two_stages_is_resumed(env):
    alice = env.populate("alice")
    env.mark("alice")
    original = env.deletion._delete_rows

    async def crash_after(account):
        await original(account)
        raise KeyboardInterrupt  # the process dies after the rows went

    env.deletion._delete_rows = crash_after
    with pytest.raises(KeyboardInterrupt):
        env.run("alice")
    env.deletion = AccountDeletionService(env.metadata, env.sessions, env.jobs,
                                          delete_clerk_user=env.deletion._delete_clerk_user,
                                          delete_voice=env.voices_deleted.append)  # a new process
    assert asyncio.run(env.deletion.resume_all()) == 1
    gone(env, alice)


def test_clerk_unreachable_keeps_the_account_until_a_later_run(env):
    alice = env.populate("alice")
    env.mark("alice")
    real = env.deletion._delete_clerk_user

    async def down(subject):
        raise ClerkUnavailable("down")

    env.deletion._delete_clerk_user = down
    assert env.run("alice") is False
    assert env.user("alice")["status"] == "deleting"
    assert env.rows("SELECT subject FROM user_identities WHERE user_hash = ?", (alice["user_hash"],)) == [
        ("user_alice",)]
    env.deletion._delete_clerk_user = real
    assert env.run("alice") is True
    gone(env, alice)


def test_an_account_not_marked_is_never_deleted(env):
    alice = env.populate("alice")
    assert env.run("alice") is False
    assert env.user("alice")["status"] == "active"
    assert paths.space_projects_dir(alice["space"]).exists()


# ── safety ───────────────────────────────────────────────────────────────
@pytest.mark.parametrize("space_id", ["", "..", "../projects", "A" * 32, "a" * 31])
def test_a_malformed_space_id_stops_the_file_stage_and_deletes_no_parent(env, space_id):
    env.populate("alice")
    bob = env.populate("bob")
    bob_before = env.snapshot(bob)
    user_hash = env.mark("alice")
    env.rows_write("UPDATE users SET space_id = ? WHERE user_hash = ?", (space_id, user_hash))
    assert env.run(user_hash) is False
    assert env.metadata.get_user(user_hash) is not None
    assert Path(paths.PROJECTS_DATA_DIR).is_dir() and Path(paths.GENERATED_SOUNDS_PARENT).is_dir()
    assert env.snapshot(bob) == bob_before


def _junction(target: Path, link: Path) -> None:
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        os.symlink(target, link, target_is_directory=True)


def test_a_junction_inside_the_space_is_removed_without_touching_its_target(env):
    alice = env.populate("alice")
    outside = env.tmp / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    _junction(outside, paths.space_projects_dir(alice["space"]) / "escape")
    env.mark("alice")
    assert env.run("alice") is True
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "keep"
    assert not paths.space_projects_dir(alice["space"]).exists()


def test_a_space_folder_that_is_itself_a_link_is_unlinked_only(env):
    alice = env.populate("alice")
    outside = env.tmp / "elsewhere"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    folder = paths.analysis_dir(alice["space"])
    shutil.rmtree(folder)
    _junction(outside, folder)
    env.mark("alice")
    assert env.run("alice") is True
    assert (outside / "keep.txt").exists() and not os.path.lexists(folder)


def test_a_file_symlink_is_removed_without_touching_its_target(env):
    alice = env.populate("alice")
    target = env.tmp / "target.txt"
    target.write_text("keep", encoding="utf-8")
    try:
        os.symlink(target, paths.user_sounds_dir(alice["space"]) / "link.wav")
    except OSError:
        pytest.skip("this account may not create symbolic links")
    env.mark("alice")
    assert env.run("alice") is True
    assert target.read_text(encoding="utf-8") == "keep"


# ── DELETE /api/me ───────────────────────────────────────────────────────
def test_deleting_ones_account_needs_a_fresh_login(env):
    stale = env.browser("alice", fva=[11, -1])
    response = stale.delete("/api/me")
    assert response.status_code == 403 and code(response) == "login_not_fresh"
    unknown = env.browser("alice", fva=[-1, -1])
    assert code(unknown.delete("/api/me")) == "login_not_fresh"
    assert env.user("alice")["status"] == "active" and env.started == []


def test_a_fresh_login_deletes_the_account_at_once_and_its_data_in_the_background(env):
    alice = env.populate("alice")
    browser = env.browser("alice", fva=[2, -1])
    other_device = env.browser("alice", fva=[0, -1])
    response = browser.delete("/api/me")
    assert response.status_code == 202
    assert "soundisblue_auth=" in response.headers.get("set-cookie", "")
    assert env.user("alice")["status"] == "deleting" and env.started == [alice["user_hash"]]
    assert env.rows("SELECT COUNT(*) FROM auth_sessions WHERE user_hash = ?", (alice["user_hash"],)) == [(0,)]
    assert other_device.get("/api/me").status_code == 401
    assert env.anonymous().get(f"/api/public/share/{alice['share_id']}").status_code == 404
    assert env.run("alice") is True
    gone(env, alice)


def test_an_administrator_may_delete_their_own_account(env):
    env.browser("root")
    assert env.browser("root", fva=[0, -1]).delete("/api/me").status_code == 202


def test_deleting_an_account_is_a_404_outside_clerk_mode(env, monkeypatch):
    browser = env.browser("alice")
    monkeypatch.setenv("AUTH_MODE", "dev")
    import middleware.session as session
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    assert browser.delete("/api/me").status_code == 404


def test_the_email_signs_up_again_only_once_the_deletion_is_complete(env):
    alice = env.populate("alice")
    env.mark("alice")
    env.clerk.add_user("user_alice2", "alice@example.com")
    again = env.anonymous()
    token = env.clerk.token("user_alice2", "sess_alice2")
    response = again.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 403 and code(response) == "deleting"
    assert env.run("alice") is True
    response = again.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json()["user_id"] != alice["user_hash"] and response.json()["plan"] == "free"


# ── the Clerk webhook ────────────────────────────────────────────────────
def test_the_user_deleted_webhook_starts_the_same_deletion(env):
    alice = env.populate("alice")
    env.sessions.on_account_deletion(env.started.append)
    body, headers = webhook("user.deleted", {"id": "user_alice", "deleted": True})
    assert env.anonymous().post("/api/webhooks/clerk", content=body, headers=headers).status_code == 204
    assert env.user("alice")["status"] == "deleting" and env.started == [alice["user_hash"]]
    assert env.run("alice") is True
    gone(env, alice)
    assert env.clerk_deleted == ["user_alice"]  # also when Clerk deleted it already: that answers 404, fine


def test_resume_all_takes_up_every_account_left_deleting(env):
    people = [env.populate(name) for name in ("alice", "bob")]
    for name in ("alice", "bob"):
        env.mark(name)
    assert asyncio.run(env.deletion.resume_all()) == 2
    for person in people:
        gone(env, person)
    assert json.dumps(env.rows("SELECT * FROM users")).count("@example.com") == 0


# ── what is kept of a deleted account ────────────────────────────────────
def _email_hash(name: str) -> str:
    import hashlib
    return hashlib.sha256(f"{name}@example.com".encode()).hexdigest()


def _sign_up_again(env, name: str):
    """The same email, a new Clerk user."""
    subject = f"user_{name}again"
    env.clerk.add_user(subject, f"{name.title()}@Example.com")
    token = env.clerk.token(subject, f"sess_{name}again")
    browser = env.anonymous()
    return browser, browser.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})


def _spend(env, name: str, n: int = 1) -> None:
    user_hash = env.user(name)["user_hash"]
    for i in range(n):
        generation = env.credits.reserve(Account(user_hash=user_hash, plan=PLAN_FREE))
        env.credits.spend(generation, f"scenario-{name}-{i}")


def test_an_account_that_used_nothing_and_was_not_blocked_leaves_nothing(env):
    env.browser("alice")
    env.mark("alice")
    assert env.run("alice") is True
    assert env.rows("SELECT * FROM account_tombstones") == []
    _, response = _sign_up_again(env, "alice")
    assert response.status_code == 200 and env.user("alice")["prior_generations"] == 0


def test_free_generations_used_count_for_the_next_account_of_the_email(env):
    env.browser("alice")
    _spend(env, "alice", 2)
    env.metadata.set_user_extra_generations(env.user("alice")["user_hash"], 1)
    env.mark("alice")
    assert env.run("alice") is True
    assert env.rows("SELECT email_hash, blocked, generations_used, extra_generations FROM account_tombstones") == [
        (_email_hash("alice"), 0, 2, 1)]
    browser, response = _sign_up_again(env, "alice")
    assert response.status_code == 200
    assert env.user("alice")["prior_generations"] == 1  # two used, one of them granted
    assert browser.get("/api/me").json()["generations"]["used"] == 1
    assert env.rows("SELECT * FROM account_tombstones") == []  # moved into the new account


def test_a_blocked_account_stays_blocked_after_its_deletion_until_an_administrator_unblocks_it(env):
    env.sessions.on_account_deletion(env.started.append)
    env.browser("alice")
    env.sessions.set_user_status(env.user("alice")["user_hash"], "blocked")
    body, headers = webhook("user.deleted", {"id": "user_alice", "deleted": True})  # Clerk deletes the user
    assert env.anonymous().post("/api/webhooks/clerk", content=body, headers=headers).status_code == 204
    assert env.run("alice") is True
    assert env.rows("SELECT blocked FROM account_tombstones WHERE email_hash = ?", (_email_hash("alice"),)) == [(1,)]
    _, response = _sign_up_again(env, "alice")
    assert response.status_code == 403 and code(response) == "blocked"
    user_id = env.user("alice")["user_hash"]
    root = env.browser("root")
    assert root.patch(f"/api/admin/users/{user_id}", json={"status": "active"}).status_code == 200
    _, response = _sign_up_again(env, "alice")
    assert response.status_code == 200


def test_tombstones_are_purged_after_a_year(env):
    from datetime import datetime, timedelta, timezone
    env.metadata.put_account_tombstone("a" * 64, True, 0, 0)
    env.metadata.put_account_tombstone("b" * 64, False, 2, 0)
    old = (datetime.now(timezone.utc) - timedelta(days=366)).isoformat()
    env.rows_write("UPDATE account_tombstones SET deleted_at = ? WHERE email_hash = ?", (old, "a" * 64))
    asyncio.run(env.deletion.resume_all())
    assert env.rows("SELECT email_hash FROM account_tombstones") == [("b" * 64,)]
