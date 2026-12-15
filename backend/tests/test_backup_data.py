"""scripts/backup_data.py: when a snapshot is due, hardlinking, pruning, restore."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sqlite3
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))
_spec = importlib.util.spec_from_file_location("backup_data", BACKEND / "scripts" / "backup_data.py")
bd = importlib.util.module_from_spec(_spec)
sys.modules["backup_data"] = bd
_spec.loader.exec_module(bd)


C_TREES = bd.C.BACKUP_TREE_SOURCES
C_DBS = bd.C.BACKUP_SQLITE_SOURCES
SPACE = "a" * 32
PROJECT = "0123456789abcdef"


def _relocate(path, data: Path) -> Path:
    return data / Path(path).relative_to(Path(bd.C.BACKEND_DIR) / "data")


@pytest.fixture()
def env(tmp_path, monkeypatch):
    data = tmp_path / "data"
    model = data / "soundscapes" / "ws1" / "m1"
    (model / "audio").mkdir(parents=True)
    (model / "soundscape.json").write_text(json.dumps({"model_id": "m1", "version_id": "v1"}), encoding="utf-8")
    (model / "audio" / "a.wav").write_bytes(b"\0" * 1000)
    (data / "soundscapes" / "ws1" / "loadtest-vu-01").mkdir()
    (data / "soundscapes" / "ws1" / "loadtest-vu-01" / "soundscape.json").write_text("{}", encoding="utf-8")
    db = data / "app.db"
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE workspaces (id TEXT, name TEXT, owner_hash TEXT)")
    con.execute("CREATE TABLE users (user_hash TEXT, email TEXT)")
    con.execute("CREATE TABLE sessions (token_hash TEXT, last_seen TEXT)")
    con.execute("INSERT INTO workspaces VALUES ('ws1', 'Mine', 'u1')")
    con.execute("CREATE TABLE projects (project_id TEXT, space_id TEXT, name TEXT, model_revision INTEGER)")
    con.execute(f"INSERT INTO projects VALUES ('{PROJECT}', '{SPACE}', 'Hall', 2)")
    con.commit()
    con.close()
    # The real source lists, moved under tmp_path: a folder missing from them is missing from the test too.
    monkeypatch.setattr(bd.C, "BACKUP_TREE_SOURCES", tuple((n, _relocate(p, data)) for n, p in C_TREES))
    monkeypatch.setattr(bd.C, "BACKUP_SQLITE_SOURCES", tuple((n, _relocate(p, data)) for n, p in C_DBS))
    monkeypatch.setattr(bd.C, "SOUNDSCAPE_DATA_DIR", str(data / "soundscapes"))
    monkeypatch.setattr(bd.C, "PROJECTS_DATA_DIR", str(data / "projects"))
    monkeypatch.setattr(bd.C, "BACKUP_JSON_RETRY_DELAY_S", 0.0)
    bd.log.handlers.clear()
    return tmp_path / "backups", model, db


def _run(dest: Path, **kw) -> dict:
    args = argparse.Namespace(dest=dest, min_change_mb=kw.get("min_change_mb", 1), max_age_days=7,
                              keep_daily=14, keep_weekly=8, keep_monthly=12,
                              force=kw.get("force", False), dry_run=False)
    assert bd.cmd_run(args) == 0
    return json.loads((dest / bd.LAST_RUN).read_text(encoding="utf-8"))


def test_first_run_snapshots_everything_except_loadtests(env):
    dest, _, _ = env
    r = _run(dest)
    assert r["decision"] == "backup" and r["reason"] == "first snapshot"
    snap = bd._snapshot_dirs(dest)[-1]
    assert (snap / "soundscapes/ws1/m1/audio/a.wav").is_file()
    assert (snap / "app.db").is_file()
    assert not (snap / "soundscapes/ws1/loadtest-vu-01").exists()
    catalog = json.loads((snap / bd.CATALOG).read_text(encoding="utf-8"))["models"]
    assert catalog[0]["speckle_version_id"] == "v1" and catalog[0]["workspace_name"] == "Mine"


def test_unchanged_skips_and_session_rows_do_not_count(env):
    dest, _, db = env
    _run(dest)
    con = sqlite3.connect(db)
    con.execute("INSERT INTO sessions VALUES ('t', 'now')")
    con.commit()
    con.close()
    assert _run(dest)["reason"] == "no change"


def test_small_bulk_change_waits_but_soundscape_change_triggers(env):
    dest, model, _ = env
    _run(dest)
    (model / "audio" / "b.wav").write_bytes(b"\1" * 10)
    r = _run(dest)
    assert r["decision"] == "skip" and r["added"] == 1
    (model / "soundscape.json").write_text(json.dumps({"model_id": "m1", "version_id": "v2"}), encoding="utf-8")
    first = bd._snapshot_dirs(dest)[-1]
    first.rename(first.with_name("20200101-000000"))
    r = _run(dest)
    assert r["decision"] == "backup" and r["added"] == 1 and r["modified"] == 1
    old, new = bd._snapshot_dirs(dest)[0], bd._snapshot_dirs(dest)[-1]
    # Unchanged audio is a hardlink to the previous snapshot, not a copy.
    assert os.path.samefile(old / "soundscapes/ws1/m1/audio/a.wav", new / "soundscapes/ws1/m1/audio/a.wav")
    assert not os.path.samefile(old / "soundscapes/ws1/m1/soundscape.json",
                                new / "soundscapes/ws1/m1/soundscape.json")


def test_bulk_threshold_triggers(env):
    dest, model, _ = env
    _run(dest)
    (model / "audio" / "big.wav").write_bytes(b"\2" * (2 * bd.MB))
    assert _run(dest, min_change_mb=1)["decision"] == "backup"


def test_prune_keeps_newest_per_period(env, tmp_path):
    dest, _, _ = env
    root = dest / bd.SNAPSHOTS
    for name in ("20260101-020000", "20260101-030000", "20260102-020000", "20250601-020000"):
        (root / name).mkdir(parents=True)
        (root / name / bd.MANIFEST).write_text("{}", encoding="utf-8")
    removed = bd._prune(dest, keep_daily=1, keep_weekly=0, keep_monthly=0)
    assert removed == ["20250601-020000", "20260101-020000", "20260101-030000"]
    removed = bd._prune(dest, keep_daily=0, keep_weekly=0, keep_monthly=0)
    assert removed == []  # the newest snapshot is always kept


def test_restore_model_in_place_moves_live_copy_aside(env):
    dest, model, _ = env
    _run(dest)
    (model / "soundscape.json").write_text("{\"broken\": true}", encoding="utf-8")
    args = argparse.Namespace(dest=dest, snapshot="latest", model="m1", workspace=None, project=None,
                              space=None, to=None, in_place=True)
    assert bd.cmd_restore(args) == 0
    assert json.loads((model / "soundscape.json").read_text(encoding="utf-8"))["version_id"] == "v1"
    assert os.access(model / "soundscape.json", os.W_OK)  # the app rewrites it in place
    aside = [p for p in model.parent.iterdir() if p.name.startswith("m1.pre-restore-")]
    assert len(aside) == 1


# --------------------------------------------------------------------------- local-model projects (S5.4)

def _fake_project(data: Path, n_blobs: int = 3) -> Path:
    """data/projects/<space>/<project>/ as the app writes it: scene, media, blobs, manifests, source file."""
    proj = data / "projects" / SPACE / PROJECT
    for sub in ("audio", "ir_files", "model/revisions", "model/source"):
        (proj / sub).mkdir(parents=True, exist_ok=True)
    (proj / "soundscape.json").write_text(json.dumps({"project_id": PROJECT}), encoding="utf-8")
    (proj / "audio" / "rain.wav").write_bytes(bytes(range(256)) * 40)
    (proj / "ir_files" / "s1_r1.wav").write_bytes(b"\x07" * 300)
    (proj / "sim1_results.json").write_text("{}", encoding="utf-8")
    for i in range(n_blobs):
        h = f"{i:032x}"
        (proj / "model/meshes" / h[:2]).mkdir(parents=True, exist_ok=True)
        (proj / "model/meshes" / h[:2] / f"{h}.bin").write_bytes(i.to_bytes(4, "little") * 50)
    for rev in (1, 2):
        (proj / "model/revisions" / f"{rev}.json").write_text(json.dumps({"revision": rev}), encoding="utf-8")
    (proj / "model/source" / "latest.3dm").write_bytes(b"3dm" * 500)
    return proj


def _files(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def test_sources_cover_projects_archive_and_study():
    trees = dict(C_TREES)
    assert Path(trees["projects"]) == Path(bd.C.PROJECTS_DATA_DIR)
    assert Path(trees["soundscapes"]) == Path(bd.C.SOUNDSCAPE_DATA_DIR)  # the archive of the old scenes
    study = Path(bd.C.BACKEND_DIR) / "data" / "study"
    assert Path(trees["study/audio"]) == study / "audio"
    assert Path(trees["study/moments"]) == study / "moments"
    assert Path(dict(C_DBS)["study/study_log.db"]) == study / "study_log.db"
    assert Path(dict(C_DBS)["app.db"]) == Path(bd.C.APP_DB_PATH)


def test_full_restore_of_a_project_is_byte_identical(env, tmp_path):
    dest, _, _ = env
    proj = _fake_project(tmp_path / "data")
    _run(dest)
    snap = bd._snapshot_dirs(dest)[-1]
    rel = f"projects/{SPACE}/{PROJECT}"
    assert _files(snap / rel) == _files(proj)
    out = tmp_path / "restored"
    args = argparse.Namespace(dest=dest, snapshot="latest", model=None, workspace=None, project=None,
                              space=None, to=out, in_place=False)
    assert bd.cmd_restore(args) == 0
    assert _files(out / rel) == _files(proj)
    assert (out / "app.db").is_file() and (out / "soundscapes/ws1/m1/audio/a.wav").is_file()


def test_project_restore_to_folder_and_in_place_refused(env, tmp_path):
    dest, _, _ = env
    proj = _fake_project(tmp_path / "data")
    _run(dest)
    out = tmp_path / "one"
    args = argparse.Namespace(dest=dest, snapshot="latest", model=None, workspace=None, project=PROJECT,
                              space=None, to=out, in_place=False)
    assert bd.cmd_restore(args) == 0
    assert _files(out) == _files(proj)
    args.in_place = True
    with pytest.raises(SystemExit, match="app.db"):
        bd.cmd_restore(args)


def test_new_model_revision_triggers_backup(env, tmp_path):
    dest, _, _ = env
    proj = _fake_project(tmp_path / "data")
    _run(dest)
    (proj / "model/revisions/3.json").write_text("{}", encoding="utf-8")
    r = _run(dest)
    assert r["decision"] == "backup" and r["added"] == 1


def test_catalog_lists_projects(env, tmp_path):
    dest, _, _ = env
    _fake_project(tmp_path / "data")
    _run(dest)
    catalog = json.loads((bd._snapshot_dirs(dest)[-1] / bd.CATALOG).read_text(encoding="utf-8"))
    (p,) = catalog["projects"]
    assert (p["space_id"], p["project_id"], p["name"], p["model_revision"]) == (SPACE, PROJECT, "Hall", 2)
    assert p["mesh_blobs"] == 3 and p["bytes"] > 0


def test_manifest_hashes_match_snapshot_files(env, tmp_path):
    dest, _, _ = env
    _fake_project(tmp_path / "data")
    _run(dest)
    snap = bd._snapshot_dirs(dest)[-1]
    files = bd._load_manifest(snap)["files"]
    for rel, (size, _mtime, sha) in files.items():
        if rel != "app.db":  # databases carry a row fingerprint, not a file hash
            assert (snap / rel).stat().st_size == size and bd._sha256(snap / rel) == sha, rel
