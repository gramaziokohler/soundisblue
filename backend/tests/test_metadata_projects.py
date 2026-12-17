# backend/tests/test_metadata_projects.py
"""Local models, database side: the additive migration, space ids, project rows and the write transaction.

``fixtures/metadata_store_pre_local_models.py`` is the store exactly as it was before the migration (the code a
production rollback would run). It builds the old-shape database here, and reads the migrated one back.
"""

import importlib.util
import re
import sqlite3
import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from config.constants import PROJECT_ID_PATTERN, SPACE_ID_PATTERN  # noqa: E402
from services.metadata_store import MetadataStore  # noqa: E402

OLD_STORE_FILE = Path(__file__).parent / "fixtures" / "metadata_store_pre_local_models.py"
EMAILS = ("alice@example.com", "bob@example.com")
SPACE_A = "a" * 32
SPACE_B = "b" * 32
CREATED_AT = "2026-12-14T10:00:00+00:00"
WAIT_S = 5


def _load_old_module():
    spec = importlib.util.spec_from_file_location("metadata_store_pre_local_models", OLD_STORE_FILE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


old_module = _load_old_module()


def _dump(db_path: Path) -> dict:
    """{table: (column names, rows as {column: value})} of a database file."""
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        )]
        return {
            t: (
                [r["name"] for r in conn.execute(f"PRAGMA table_info({t})")],
                [dict(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY rowid")],
            )
            for t in tables
        }
    finally:
        conn.close()


@pytest.fixture
def old_db(tmp_path):
    """An old-shape database with rows in the tables a real one fills. Returns (path, share id, invite token)."""
    path = tmp_path / "old.db"
    old = old_module.MetadataStore(db_path=str(path))
    old.init_db()
    alice, bob = (old.get_or_create_user(e) for e in EMAILS)
    ws = old.create_workspace(alice["user_hash"], "Alice's workspace")
    old.create_workspace(bob["user_hash"], "Bob's workspace")
    old.ensure_member(ws["id"], bob["user_hash"], old_module.ROLE_VIEWER)
    old.create_session("token-a", alice["user_hash"], ws["id"])
    old.link_model("model1", ws["id"])
    token = old.create_invite(ws["id"], old_module.ROLE_VIEWER, alice["user_hash"], model_id="model1")
    share = old.get_or_create_share(ws["id"], "model1", alice["user_hash"])
    old.set_preferences(alice["user_hash"], {"theme": "dark"})
    old.create_user_material(alice["user_hash"], "user_m", "Foam", "", "[0.1]", "[125]")
    old.register_blob("h1", ".wav")
    old.add_blob_ref("h1", ws["id"], "model1", "audio", "k")
    old.close()
    return path, share["share_id"], token


@pytest.fixture
def store(tmp_path):
    s = MetadataStore(db_path=str(tmp_path / "app.db"))
    s.init_db()
    yield s
    s.close()


@pytest.fixture
def second_store(store, tmp_path):
    """A second connection to the same file, as a worker process has."""
    s = MetadataStore(db_path=str(tmp_path / "app.db"))
    yield s
    s.close()


# ── migration ────────────────────────────────────────────────────────────


def test_migration_is_additive_only(old_db):
    path, _, _ = old_db
    before = _dump(path)
    new = MetadataStore(db_path=str(path))
    new.init_db()
    new.close()
    after = _dump(path)

    for table, (columns, rows) in before.items():
        assert table in after
        new_columns, new_rows = after[table]
        assert new_columns[: len(columns)] == columns, table
        assert [{c: r[c] for c in columns} for r in new_rows] == rows, table
    assert set(after) - set(before) == {
        "projects", "project_revisions", "project_shares", "user_identities", "auth_sessions", "generations",
        "generation_scenarios", "daily_usage", "share_reports", "access_requests", "admin_log", "account_tombstones",
        "app_settings"}
    assert set(after["users"][0]) - set(before["users"][0]) == {
        "space_id", "plan", "status", "extra_generations", "terms_accepted_at", "prior_generations"}
    assert {row["plan"] for row in after["users"][1]} == {"member"}  # everyone from before plans keeps everything
    changed = [t for t in before if after[t][0] != before[t][0]]
    assert changed == ["users"]


def test_new_tables_have_the_planned_columns(store, tmp_path):
    tables = _dump(tmp_path / "app.db")
    assert tables["projects"][0] == [
        "project_id", "space_id", "name", "save_revision", "model_revision", "import_units", "import_up_axis",
        "model_bytes", "created_at", "updated_at",
    ]
    assert tables["project_revisions"][0] == [
        "project_id", "revision", "parent_revision", "version", "session_id", "geometry_deleted", "source_kind",
        "file_name", "n_objects", "n_triangles", "created_at",
    ]
    assert tables["project_shares"][0] == ["share_id", "project_id", "created_at", "revoked_at", "blocked_at"]
    assert "space_id" in tables["users"][0]
    assert tables["generations"][0] == [
        "id", "user_hash", "status", "created_at", "settled_at", "foley_runs", "speech_runs", "orchestrate_runs",
        "clips", "speech_lines", "job_id", "network",
    ]
    assert tables["account_tombstones"][0] == [
        "email_hash", "blocked", "generations_used", "extra_generations", "deleted_at"]
    assert tables["generation_scenarios"][0] == ["scenario_id", "generation_id"]
    assert tables["daily_usage"][0] == ["day", "scope", "key", "count"]
    assert tables["share_reports"][0] == [
        "id", "share_id", "project_id", "reason", "details", "created_at", "status", "closed_at"]
    assert tables["access_requests"][0] == ["user_hash", "message", "created_at", "notified_at"]
    assert tables["admin_log"][0] == ["id", "created_at", "admin_hash", "action", "target", "old_value", "new_value"]


def test_migration_is_idempotent(old_db):
    path, _, _ = old_db
    new = MetadataStore(db_path=str(path))
    new.init_db()
    user_hash = old_module.user_hash_for_email(EMAILS[0])
    space = new.ensure_space_id(user_hash)
    new.create_project(space, "Hall")
    once = _dump(path)
    new.init_db()
    new.close()
    again = MetadataStore(db_path=str(path))
    again.init_db()
    again.close()
    assert _dump(path) == once


def test_migration_survives_processes_starting_together(old_db):
    """API and workers start at the same time: none may fail on the column another one just added."""
    path, _, _ = old_db
    stores = [MetadataStore(db_path=str(path)) for _ in range(6)]
    barrier = threading.Barrier(len(stores))
    errors = []

    def boot(s):
        s._connect()
        barrier.wait(WAIT_S)
        try:
            s.init_db()
        except Exception as exc:  # collected for the assert in the main thread
            errors.append(exc)

    threads = [threading.Thread(target=boot, args=(s,)) for s in stores]
    for t in threads:
        t.start()
    for t in threads:
        t.join(WAIT_S * 4)
    for s in stores:
        s.close()
    assert errors == []


def test_old_code_still_runs_on_the_migrated_file(old_db):
    """Rollback: the previous build boots on, reads and writes a database the new build has used."""
    path, share_id, invite_token = old_db
    alice_hash, bob_hash = (old_module.user_hash_for_email(e) for e in EMAILS)
    new = MetadataStore(db_path=str(path))
    new.init_db()
    space = new.ensure_space_id(alice_hash)
    project = new.create_project(space, "Hall")
    new.close()

    old = old_module.MetadataStore(db_path=str(path))
    old.init_db()
    ws = old.get_owned_workspace(alice_hash)
    assert ws["name"] == "Alice's workspace"
    assert old.get_session("token-a")["workspace_id"] == ws["id"]
    assert old.get_member_role(ws["id"], bob_hash) == old_module.ROLE_VIEWER
    assert {m["email"] for m in old.list_members(ws["id"])} == set(EMAILS)
    assert old.resolve_model_workspace("model1") == ws["id"]
    assert old.resolve_share(share_id)["model_id"] == "model1"
    assert old.resolve_invite(invite_token)["workspace_id"] == ws["id"]
    assert old.get_preferences(alice_hash) == {"theme": "dark"}
    assert [m["name"] for m in old.list_user_materials(alice_hash)] == ["Foam"]
    assert old.is_blob_referenced("h1")
    # Users created by the old code have no space yet; several of them must not collide.
    carol, dave = (old.get_or_create_user(f"{n}@example.com") for n in ("carol", "dave"))
    old.create_session("token-c", carol["user_hash"], old.create_workspace(carol["user_hash"], "C")["id"])
    old.close()

    # Rolling forward again finds the projects and gives those users a space.
    new = MetadataStore(db_path=str(path))
    new.init_db()
    assert new.get_project(space, project["project_id"])["name"] == "Hall"
    assert new.ensure_space_id(carol["user_hash"]) != new.ensure_space_id(dave["user_hash"])
    new.close()


# ── space ids ────────────────────────────────────────────────────────────


def test_space_id_is_created_once_and_unique_per_user(store, second_store):
    alice, bob = (store.get_or_create_user(e) for e in EMAILS)
    assert alice["space_id"] is None
    space = store.ensure_space_id(alice["user_hash"])
    assert re.fullmatch(SPACE_ID_PATTERN, space)
    assert store.ensure_space_id(alice["user_hash"]) == space
    assert second_store.ensure_space_id(alice["user_hash"]) == space
    assert store.get_or_create_user(EMAILS[0])["space_id"] == space
    assert store.ensure_space_id(bob["user_hash"]) != space
    with pytest.raises(sqlite3.IntegrityError):
        store._execute("UPDATE users SET space_id = ? WHERE user_hash = ?", (space, bob["user_hash"]))


def test_space_id_backfill_race_keeps_one_value(store, second_store):
    """Two first requests at once: both callers must get the id that was stored."""
    user_hash = store.get_or_create_user(EMAILS[0])["user_hash"]
    barrier = threading.Barrier(2)
    got = []

    def first_request(s):
        s._connect()
        barrier.wait(WAIT_S)
        got.append(s.ensure_space_id(user_hash))

    threads = [threading.Thread(target=first_request, args=(s,)) for s in (store, second_store)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(WAIT_S * 2)
    assert got == [store.get_user(user_hash)["space_id"]] * 2


def test_space_id_of_unknown_user_is_an_error(store):
    with pytest.raises(ValueError):
        store.ensure_space_id("nobody")


# ── projects ─────────────────────────────────────────────────────────────


def test_project_crud_is_scoped_to_the_space(store):
    row = store.create_project(SPACE_A, "Hall")
    pid = row["project_id"]
    assert re.fullmatch(PROJECT_ID_PATTERN, pid)
    assert row["space_id"] == SPACE_A
    assert (row["save_revision"], row["model_revision"], row["model_bytes"]) == (0, None, 0)
    assert store.get_project(SPACE_A, pid) == row
    assert store.list_projects(SPACE_A) == [row]

    # Another space can neither see, rename nor delete it.
    assert store.get_project(SPACE_B, pid) is None
    assert store.list_projects(SPACE_B) == []
    assert store.rename_project(SPACE_B, pid, "Mine") is None
    assert store.delete_project(SPACE_B, pid) is None
    assert store.get_project(SPACE_A, pid) == row

    renamed = store.rename_project(SPACE_A, pid, "Concert hall")
    assert renamed["name"] == "Concert hall"
    assert renamed["updated_at"] >= row["updated_at"]
    assert store.delete_project(SPACE_A, pid)["project_id"] == pid
    assert store.list_projects(SPACE_A) == []


def test_list_projects_newest_change_first(store):
    first = store.create_project(SPACE_A, "One")["project_id"]
    second = store.create_project(SPACE_A, "Two")["project_id"]
    stamp = "UPDATE projects SET updated_at = ? WHERE project_id = ?"
    store._execute(stamp, ("2026-01-01", first))
    store._execute(stamp, ("2026-01-02", second))
    assert [p["project_id"] for p in store.list_projects(SPACE_A)] == [second, first]
    store.rename_project(SPACE_A, first, "One again")
    assert [p["project_id"] for p in store.list_projects(SPACE_A)] == [first, second]


def _commit_revision(store, pid, *, space=SPACE_A, model_bytes=0):
    """The shape of S1.2's commit: head check, revision row and project head in one transaction."""
    with store.transaction():
        head = store.get_project(space, pid)["model_revision"]
        revision = (head or 0) + 1
        store.insert_project_revision(
            pid, revision, parent_revision=head, version=revision, source_kind="upload",
            file_name="hall.3dm", n_objects=3, n_triangles=36, created_at=CREATED_AT,
        )
        assert store.set_project_model(space, pid, revision, model_bytes)
    return revision


def test_delete_project_removes_its_revisions_and_shares_only(store):
    gone = store.create_project(SPACE_A, "Gone")["project_id"]
    kept = store.create_project(SPACE_A, "Kept")["project_id"]
    for n, pid in enumerate((gone, kept)):
        _commit_revision(store, pid)
        store._execute(
            "INSERT INTO project_shares (share_id, project_id, created_at) VALUES (?, ?, ?)", (f"s{n}", pid, "now")
        )
    store.delete_project(SPACE_A, gone)
    assert store.list_project_revisions(gone) == []
    assert len(store.list_project_revisions(kept)) == 1
    assert [r["project_id"] for r in store._query("SELECT * FROM project_shares")] == [kept]


# ── revisions inside the write transaction ───────────────────────────────


def test_revision_rows(store):
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    other = store.create_project(SPACE_A, "Room")["project_id"]
    _commit_revision(store, pid, model_bytes=100)
    _commit_revision(store, pid, model_bytes=150)
    _commit_revision(store, other, model_bytes=7)

    project = store.get_project(SPACE_A, pid)
    assert (project["model_revision"], project["model_bytes"]) == (2, 150)
    assert store.space_model_bytes(SPACE_A) == 157
    assert store.space_model_bytes(SPACE_B) == 0

    newest, oldest = store.list_project_revisions(pid)
    assert (newest["revision"], newest["parent_revision"], newest["version"]) == (2, 1, 2)
    assert (newest["source_kind"], newest["file_name"]) == ("upload", "hall.3dm")
    assert (newest["n_objects"], newest["n_triangles"]) == (3, 36)
    assert newest["session_id"] is None
    assert newest["created_at"] == CREATED_AT
    assert oldest == store.get_project_revision(pid, 1)
    assert store.get_project_revision(pid, 99) is None

    with store.transaction():
        store.mark_revision_geometry_deleted(pid, 1)
    assert store.get_project_revision(pid, 1)["geometry_deleted"] == 1
    assert store.get_project_revision(pid, 2)["geometry_deleted"] == 0
    with store.transaction():
        store.delete_project_revision(pid, 1)
    assert [r["revision"] for r in store.list_project_revisions(pid)] == [2]


def test_set_project_model_of_another_space_changes_nothing(store):
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    with store.transaction():
        assert store.set_project_model(SPACE_B, pid, 5, 5) is False
    assert store.get_project(SPACE_A, pid)["model_revision"] is None


def test_revision_writes_need_the_transaction(store):
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    with pytest.raises(RuntimeError):
        store.set_project_model(SPACE_A, pid, 1, 0)
    with pytest.raises(RuntimeError):
        store.delete_project_revision(pid, 1)
    assert store.get_project(SPACE_A, pid)["model_revision"] is None


def test_failed_transaction_changes_nothing(store, second_store):
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    with pytest.raises(KeyError):
        with store.transaction():
            store.insert_project_revision(
                pid, 1, parent_revision=None, version=1, source_kind="upload", file_name=None,
                n_objects=0, n_triangles=0,
            )
            store.rename_project(SPACE_A, pid, "Renamed")
            store.delete_project(SPACE_A, pid)  # a nested atomic method joins, it does not commit
            raise KeyError("refused")
    assert store.get_project(SPACE_A, pid)["name"] == "Hall"
    assert store.list_project_revisions(pid) == []
    second_store.create_project(SPACE_A, "Lock released")


def test_commit_hidden_in_a_transaction_is_reported(store):
    """A method that commits by itself would silently split the transaction."""
    with pytest.raises(RuntimeError):
        with store.transaction():
            store.create_project(SPACE_A, "Hall")
            store._connect().commit()
    with pytest.raises(RuntimeError):
        with store.transaction():
            store._connect().commit()
            store.create_project(SPACE_B, "After the hidden commit")  # must not open a new transaction unnoticed
    assert store.list_projects(SPACE_B) == []


def test_failed_statement_releases_the_write_lock(store, second_store):
    """A constraint error outside a transaction must not leave one open."""
    store.get_or_create_user(EMAILS[0])
    insert = "INSERT INTO users (user_hash, email, created_at) VALUES ('x', ?, 'now')"
    with pytest.raises(sqlite3.IntegrityError):
        store._execute(insert, (EMAILS[0],))
    with pytest.raises(OverflowError):  # raised by Python while binding, not by sqlite3
        store._execute("UPDATE projects SET model_bytes = ?", (2**70,))
    second_store._connect().execute("PRAGMA busy_timeout=50")
    second_store.create_project(SPACE_A, "Other process")
    with store.transaction():
        pass


def test_second_writer_waits_and_sees_the_new_head(store, second_store):
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    entered, committed = threading.Event(), []
    worker = threading.Thread(
        target=lambda: (entered.set(), committed.append(_commit_revision(second_store, pid)))
    )
    with store.transaction():
        assert store.get_project(SPACE_A, pid)["model_revision"] is None
        worker.start()
        assert entered.wait(WAIT_S)
        worker.join(0.3)
        assert worker.is_alive() and committed == []  # blocked before its own head check
        store.insert_project_revision(
            pid, 1, parent_revision=None, version=1, source_kind="upload", file_name="a.obj",
            n_objects=1, n_triangles=1,
        )
        store.set_project_model(SPACE_A, pid, 1, 10)
    worker.join(WAIT_S)
    assert committed == [2]
    assert [r["parent_revision"] for r in store.list_project_revisions(pid)] == [1, None]


def test_second_writer_times_out_cleanly(store, second_store):
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    second_store._connect().execute("PRAGMA busy_timeout=50")
    with store.transaction():
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            _commit_revision(second_store, pid)
    assert store.list_project_revisions(pid) == []
    assert _commit_revision(second_store, pid) == 1


def test_other_threads_of_the_process_wait_for_the_transaction(store):
    """One connection per process: a request thread must not join (or commit) another thread's transaction."""
    pid = store.create_project(SPACE_A, "Hall")["project_id"]
    other = threading.Thread(target=lambda: store.rename_project(SPACE_A, pid, "From the other thread"))
    with pytest.raises(KeyError):
        with store.transaction():
            store.set_project_model(SPACE_A, pid, 1, 10)
            other.start()
            other.join(0.2)
            assert other.is_alive()
            raise KeyError("refused")
    other.join(WAIT_S)
    project = store.get_project(SPACE_A, pid)
    assert (project["name"], project["model_revision"]) == ("From the other thread", None)


# ── the plan column's default (a rollback runs code that inserts users without a plan) ──
def test_a_user_inserted_without_a_plan_is_a_member(tmp_path):
    import sqlite3
    from services.metadata_store import MetadataStore
    fresh = tmp_path / "fresh.db"
    MetadataStore(str(fresh)).init_db()
    old = tmp_path / "old.db"
    with sqlite3.connect(old) as con:
        con.execute("CREATE TABLE users (user_hash TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT, "
                    "created_at TEXT NOT NULL)")
        con.execute("INSERT INTO users VALUES ('h1', 'old@example.com', 'Old', 'then')")
    con.close()
    MetadataStore(str(old)).init_db()
    for path in (fresh, old):
        with sqlite3.connect(path) as con:
            con.execute("INSERT INTO users (user_hash, email, display_name, created_at) "
                        "VALUES ('h2', 'new@example.com', 'New', 'now')")
            plans = dict(con.execute("SELECT email, plan FROM users").fetchall())
        con.close()
        assert set(plans.values()) == {"member"}, (path, plans)


def test_an_account_has_an_access_request_until_it_is_deleted(store):
    assert store.has_access_request("h1") is False
    store.upsert_access_request("h1", "please")
    assert store.has_access_request("h1") is True
    assert store.has_access_request("h2") is False  # another account's request is not this one's
    store.delete_access_request("h1")
    assert store.has_access_request("h1") is False
