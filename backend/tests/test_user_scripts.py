"""scripts/loadtest/cleanup_db.py and scripts/list_users.py on a database of the current schema."""

import importlib.util
import sys
from pathlib import Path

import pytest

from services.metadata_store import MetadataStore

REPO = Path(__file__).resolve().parents[2]


def _script(path: str):
    spec = importlib.util.spec_from_file_location(Path(path).stem, REPO / path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def db(tmp_path):
    """A real user and a load-test user, each with a shared project and a folder. Returns (store, {name: space id})."""
    store = MetadataStore(str(tmp_path / "app.db"))
    store.init_db()
    spaces = {}
    for name, email in (("real", "loadtester@example.com"), ("virtual", "loadtest-vu-01@loadtest.local")):
        user = store.get_or_create_user(email)
        spaces[name] = store.ensure_space_id(user["user_hash"])
        store.get_or_create_project_share(store.create_project(spaces[name], "Hall")["project_id"])
        (tmp_path / "projects" / spaces[name]).mkdir(parents=True)
    store.get_or_create_user("loadtest-vu-02@loadtest.local")  # never opened a project: no space
    yield store, spaces
    store.close()


def _cleanup(db_path, monkeypatch, *flags):
    script = _script("scripts/loadtest/cleanup_db.py")
    monkeypatch.setattr(script, "SPACE_DIRS", (db_path.parent / "projects",))
    monkeypatch.setattr(sys, "argv", ["cleanup_db.py", "--db", str(db_path), *flags])
    script.main()


def _state(store, tmp_path):
    emails = {r["email"] for r in store._query("SELECT email FROM users")}
    owners = {r["space_id"] for r in store._query(
        "SELECT p.space_id FROM projects p JOIN project_shares s ON s.project_id = p.project_id")}
    return emails, owners, {p.name for p in (tmp_path / "projects").iterdir()}


def test_cleanup_is_a_dry_run_by_default(db, tmp_path, monkeypatch):
    store, spaces = db
    before = _state(store, tmp_path)
    _cleanup(tmp_path / "app.db", monkeypatch, "--files")
    assert _state(store, tmp_path) == before


def test_cleanup_removes_only_the_load_test_users(db, tmp_path, monkeypatch):
    store, spaces = db
    _cleanup(tmp_path / "app.db", monkeypatch, "--apply", "--files")
    assert _state(store, tmp_path) == ({"loadtester@example.com"}, {spaces["real"]}, {spaces["real"]})


def test_list_users_shows_projects_and_space(db, tmp_path, monkeypatch, capsys):
    _, spaces = db
    script = _script("backend/scripts/list_users.py")
    monkeypatch.setattr(script, "APP_DB_PATH", str(tmp_path / "app.db"))
    monkeypatch.setattr(sys, "argv", ["list_users.py"])
    assert script.main() == 0
    out = capsys.readouterr().out
    assert "3 user(s)" in out and spaces["real"] in out
    monkeypatch.setattr(sys, "argv", ["list_users.py", "--active", "5"])
    script.main()
    assert "2 user(s)" in capsys.readouterr().out
