# backend/tests/test_model_store.py
"""ModelStore: commits, versions, the storage limit and geometry reads, on a temporary data root and database."""

import multiprocessing
import os
import sqlite3
import sys
import time
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from config.constants import MODEL_ORPHAN_MIN_AGE_S, MODEL_VERSIONS_KEEP  # noqa: E402
from models.schemas import (  # noqa: E402
    ModelLayer,
    ModelManifest,
    ModelMaterial,
    ModelObject,
    ModelSource,
    ModelWarning,
)
from pydantic import ValidationError  # noqa: E402
from services import model_content, model_store, paths  # noqa: E402
from services.metadata_store import MetadataStore  # noqa: E402
from services.model_files import ModelFiles  # noqa: E402
from services.model_store import ModelStore  # noqa: E402
from services.model_versions import (  # noqa: E402
    GeometryDeletedError,
    LatestVersionError,
    MissingBlobsError,
    ModelStoreBusyError,
    ProjectNotFoundError,
    RevisionNotFoundError,
    StaleRevisionError,
    StorageLimitError,
    VersionInUseError,
)
from utils.model_mesh import blob_size, encode, mesh_hash  # noqa: E402

SPACE = "a" * 32
OTHER_SPACE = "b" * 32
BLOB_BYTES = blob_size(3, 1)
LAYERS = [
    ModelLayer(id="l1", name="Acoustics", path="Acoustics"),
    ModelLayer(id="l2", name="Walls", path="Acoustics/Walls", parent="l1"),
]
PROCESS_TIMEOUT_S = 60


def make_blob(x: float) -> bytes:
    """One triangle placed at ``x``: different x, different blob, always BLOB_BYTES long."""
    return encode([[x, 0, 0], [x + 1, 0, 0], [x, 1, 0]], [[0, 1, 2]])


def make_object(object_id: str, blob: bytes, *, name=None, layer="l1", material=None) -> ModelObject:
    return ModelObject(id=object_id, name=name or object_id, layer=layer, mesh=mesh_hash(blob), n_vertices=3,
                       n_triangles=1, bbox=[0, 0, 0, 1, 1, 0], source_type="Mesh", material=material)


def content(*xs: float, **source) -> dict:
    """Commit arguments for a model with one object per x (ids o0, o1, …)."""
    blobs = [make_blob(x) for x in xs]
    return {
        "source": ModelSource(**{"kind": "upload", "file_name": "hall.3dm", "format": "3dm", "units": "m",
                                 "scale_to_m": 1.0, "up_axis": "z", **source}),
        "layers": LAYERS,
        "objects": [make_object(f"o{i}", b) for i, b in enumerate(blobs)],
        "blobs": {mesh_hash(b): b for b in blobs},
    }


class Env:
    """A store on a temporary root, with the job and simulation lookups as plain sets of revisions."""

    def __init__(self, root: Path):
        self.db_path = str(root / "app.db")
        self.metadata = MetadataStore(db_path=self.db_path)
        self.metadata.init_db()
        self.simulated: set[int] = set()
        self.in_use: set[int] = set()
        self.store = self.make_store()
        self.project = self.new_project()

    def make_store(self, **options) -> ModelStore:
        return ModelStore(self.metadata, **{
            "simulated_revisions": lambda *_: self.simulated,
            "revisions_in_use": lambda *_: self.in_use,
            **options,
        })

    def new_project(self) -> str:
        return self.metadata.create_project(SPACE, "Hall")["project_id"]

    def commit(self, *xs, project=None, store=None, source_file=None, session_id=None, base_revision=None, **source):
        return (store or self.store).commit(
            SPACE, project or self.project, source_file=source_file, session_id=session_id,
            base_revision=base_revision, **content(*xs, **source))

    def row(self) -> dict:
        return self.metadata.get_project(SPACE, self.project)

    def rows(self) -> dict[int, dict]:
        return {r["revision"]: r for r in self.metadata.list_project_revisions(self.project)}

    def has_blob(self, x: float) -> bool:
        return self.store.blob_exists(SPACE, self.project, mesh_hash(make_blob(x)))

    def disk(self, project=None) -> dict[str, bytes]:
        root = paths.project_dir(SPACE, project or self.project)
        return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}

    def model_bytes_on_disk(self) -> int:
        """Blobs and source files of every project of the space."""
        files = (Path(paths.PROJECTS_DATA_DIR) / SPACE).glob("*/model/*/**/*")
        return sum(p.stat().st_size for p in files if p.is_file() and p.parent.name != "revisions")

    def state(self) -> tuple:
        return self.row(), self.rows(), self.disk()


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    e = Env(tmp_path)
    yield e
    e.metadata.close()


# ── blobs and manifests ──────────────────────────────────────────────────


def test_blob_is_written_once_and_read_back(env):
    blob = make_blob(1)
    h = mesh_hash(blob)
    assert not env.store.blob_exists(SPACE, env.project, h)
    assert env.store.write_blobs(SPACE, env.project, {h: blob}) == {h}
    path = paths.model_mesh_path(SPACE, env.project, h)
    os.utime(path, (1, 1))
    assert env.store.write_blobs(SPACE, env.project, {h: blob}) == set()
    assert path.stat().st_mtime == 1  # not rewritten
    assert env.store.read_blobs(SPACE, env.project, [h, h]) == {h: blob}
    assert list(env.disk()) == [f"model/meshes/{h[:2]}/{h}.bin"]  # no temp file left


def test_truncated_blob_file_is_replaced(env):
    blob = make_blob(1)
    h = mesh_hash(blob)
    env.store.write_blobs(SPACE, env.project, {h: blob})
    paths.model_mesh_path(SPACE, env.project, h).write_bytes(blob[:10])
    assert env.store.write_blobs(SPACE, env.project, {h: blob}) == {h}
    assert env.store.read_blobs(SPACE, env.project, [h]) == {h: blob}


def test_blob_with_a_wrong_hash_or_content_is_refused(env):
    with pytest.raises(ValueError, match="hash"):
        env.store.write_blobs(SPACE, env.project, {"0" * 32: make_blob(1)})
    junk = b"not a mesh"
    with pytest.raises(ValueError, match="mesh"):
        env.store.write_blobs(SPACE, env.project, {mesh_hash(junk): junk})
    assert env.disk() == {}


def test_blob_stored_and_opened_by_another_process_meanwhile(env, monkeypatch):
    """Windows refuses to replace an open file; the same content is already there, so that is no error."""
    blob = make_blob(1)
    path = paths.model_mesh_path(SPACE, env.project, mesh_hash(blob))
    stored_by_other = [True]

    def locked(staged, target, *_):
        os.remove(staged)
        if stored_by_other[0]:
            Path(target).write_bytes(blob)
        return False

    monkeypatch.setattr("services.model_files.replace_file", locked)
    env.store.write_blobs(SPACE, env.project, {mesh_hash(blob): blob})
    assert path.read_bytes() == blob
    path.unlink()
    stored_by_other[0] = False
    with pytest.raises(PermissionError):
        env.store.write_blobs(SPACE, env.project, {mesh_hash(blob): blob})


def test_reading_an_absent_blob_names_it(env):
    with pytest.raises(MissingBlobsError) as e:
        env.store.read_blobs(SPACE, env.project, ["1" * 32])
    assert e.value.hashes == ["1" * 32]


def test_first_commit_manifest_row_and_head(env):
    info = env.store.commit(SPACE, env.project, warnings=[ModelWarning(code="no_render_mesh", name="b")], n_skipped=1,
                            **content(1, 2))
    manifest = env.store.read_manifest(SPACE, env.project)
    assert (info.revision, info.version, info.parent_revision, info.geometry_deleted) == (1, 1, None, False)
    assert (manifest.revision, manifest.parent_revision, manifest.project_id) == (1, None, env.project)
    assert manifest.objects == content(1, 2)["objects"] and manifest.layers == LAYERS
    assert manifest.warnings[0].code == "no_render_mesh"
    assert (manifest.stats.n_objects, manifest.stats.n_triangles, manifest.stats.n_skipped) == (2, 2, 1)
    row = env.rows()[1]
    assert (row["n_objects"], row["n_triangles"], row["file_name"], row["source_kind"]) == (2, 2, "hall.3dm", "upload")
    assert row["created_at"] == manifest.created_at == info.created_at
    assert env.row()["model_revision"] == 1


def test_read_manifest_of_unknown_revision_or_foreign_project(env):
    with pytest.raises(RevisionNotFoundError):
        env.store.read_manifest(SPACE, env.project)  # no model yet
    env.commit(1)
    with pytest.raises(RevisionNotFoundError):
        env.store.read_manifest(SPACE, env.project, 2)
    with pytest.raises(ProjectNotFoundError):
        env.store.read_manifest(OTHER_SPACE, env.project)
    with pytest.raises(ProjectNotFoundError):
        env.store.commit(OTHER_SPACE, env.project, **content(1))


def test_manifest_retired_while_it_is_read(env):
    env.commit(1)
    env.commit(2)
    paths.model_revision_path(SPACE, env.project, 1).unlink()
    with pytest.raises(RevisionNotFoundError):
        env.store.read_manifest(SPACE, env.project, 1)


@pytest.mark.parametrize("change, message", [
    (lambda c: c["objects"].append(c["objects"][0]), "object id"),
    (lambda c: c.update(layers=LAYERS[1:]), "layer"),
    (lambda c: c.update(layers=LAYERS + LAYERS[:1]), "layer id"),
    (lambda c: setattr(c["objects"][0], "n_triangles", 2), "counts"),
])
def test_inconsistent_content_is_refused_before_writing(env, change, message):
    args = content(1)
    change(args)
    with pytest.raises(ValueError, match=message):
        env.store.commit(SPACE, env.project, **args)
    assert env.disk() == {} and env.rows() == {}


def test_objects_may_name_stored_blobs_but_not_absent_ones(env):
    env.commit(1)
    before = env.state()
    args = content(1, 2)
    two = mesh_hash(make_blob(2))
    args["blobs"] = {}
    with pytest.raises(MissingBlobsError) as e:
        env.store.commit(SPACE, env.project, **args)
    assert e.value.hashes == [two]
    assert env.state() == before
    args["blobs"] = {two: make_blob(2)}
    assert env.store.commit(SPACE, env.project, **args).revision == 2


# ── head check, refusals, races ──────────────────────────────────────────


def test_stale_base_is_refused_and_changes_nothing(env):
    env.commit(1)
    env.commit(2, base_revision=1)
    before = env.state()
    with pytest.raises(StaleRevisionError) as e:
        env.commit(3, base_revision=1)
    assert e.value.head == 2
    with pytest.raises(StaleRevisionError):
        env.commit(3, base_revision=0)  # 0: the caller expects a project without a model
    assert env.state() == before
    assert env.commit(3).revision == 3  # no base: an upload always replaces the head


def _interleave(monkeypatch, action):
    """Run ``action`` once, after a commit wrote its blobs and before it reads the project and takes the lock."""
    original = ModelStore._commit_once
    pending = [action]

    def patched(self, *args, **kwargs):
        if pending:
            pending.pop()()
        return original(self, *args, **kwargs)

    monkeypatch.setattr(ModelStore, "_commit_once", patched)


def test_stale_base_found_after_writing_removes_the_new_blobs(env, monkeypatch):
    env.commit(1)
    _interleave(monkeypatch, lambda: env.commit(2))
    with pytest.raises(StaleRevisionError):
        env.commit(1, 3, base_revision=1)
    assert env.row()["model_revision"] == 2
    assert env.has_blob(1) and env.has_blob(2) and not env.has_blob(3)
    assert not [p for p in env.disk() if p.endswith(".tmp")]


def test_head_moved_without_a_base_takes_the_next_number(env, monkeypatch):
    """The other commit lands between our manifest (written as revision 2) and our lock."""
    env.commit(1)
    original = env.metadata.transaction
    pending = [lambda: env.commit(2)]

    def transaction():
        if pending:
            pending.pop()()
        return original()

    monkeypatch.setattr(env.metadata, "transaction", transaction)
    info = env.commit(3)
    assert (info.revision, info.parent_revision, info.version) == (3, 2, 3)
    assert env.store.read_manifest(SPACE, env.project, 2).objects[0].mesh == mesh_hash(make_blob(2))
    assert env.store.read_manifest(SPACE, env.project, 3).parent_revision == 2


def test_blob_swept_by_another_process_is_written_again(env, monkeypatch):
    """A blob found on disk can be removed before this commit takes the lock: the commit must notice."""
    env.commit(1)
    env.commit(2)
    _interleave(monkeypatch, lambda: env.store.delete_version(SPACE, env.project, 1))
    info = env.commit(1)
    assert info.revision == 3 and env.has_blob(1)


def test_project_deleted_during_a_commit_leaves_no_files(env, monkeypatch):
    env.commit(1)
    _interleave(monkeypatch, lambda: env.store.free(SPACE, project_ids=[env.project]))
    with pytest.raises(ProjectNotFoundError):
        env.commit(2)
    assert env.disk() == {}


def test_files_vanishing_with_their_project_are_reported_as_such(env, monkeypatch):
    """The folder is deleted while the blobs are being written into it."""
    def vanish(self, blobs):
        env.metadata.delete_project(SPACE, env.project)
        raise FileNotFoundError("no such folder")

    monkeypatch.setattr(ModelFiles, "write_blobs", vanish)
    with pytest.raises(ProjectNotFoundError):
        env.commit(1)


def test_blobs_written_before_a_disk_error_are_removed(env, monkeypatch):
    env.commit(1)
    original = ModelFiles.write_blobs

    def disk_full(self, blobs):
        original(self, dict(list(blobs.items())[:2]))
        raise OSError("no space left on device")

    monkeypatch.setattr(ModelFiles, "write_blobs", disk_full)
    with pytest.raises(OSError, match="no space"):
        env.commit(1, 2, 3)
    assert env.has_blob(1) and not env.has_blob(2)


def test_locked_database_is_retried_then_reported(env, monkeypatch):
    env.commit(1)
    env.commit(2)
    before = env.state()
    original = env.metadata.transaction
    failures = [sqlite3.OperationalError("database is locked")] * 100

    def transaction():
        if failures:
            raise failures.pop()
        return original()

    monkeypatch.setattr(env.metadata, "transaction", transaction)
    for refused in (lambda: env.commit(3), lambda: env.store.delete_version(SPACE, env.project, 1),
                    lambda: env.store.usage(SPACE)):
        with pytest.raises(ModelStoreBusyError):
            refused()
    assert env.state()[:2] == before[:2]
    del failures[1:]
    assert env.commit(3).revision == 3


def test_source_file_open_in_another_process(env, tmp_path, monkeypatch):
    upload = tmp_path / "hall.3dm"
    upload.write_bytes(b"x" * 10)
    env.commit(1, source_file=upload)
    before = env.state()
    attempts = []
    original = model_store.publish

    def publish(staged, path):
        if path.name == "latest.3dm" and len(attempts) < locked_attempts:
            attempts.append(path)
            raise PermissionError("in use")
        original(staged, path)

    monkeypatch.setattr(model_store, "publish", publish)
    locked_attempts = 100
    with pytest.raises(ModelStoreBusyError):
        env.commit(2, source_file=upload)
    assert env.state() == before
    locked_attempts = len(attempts) + 1
    assert env.commit(2, source_file=upload).revision == 2


def _commit_in_process(root, db_path, project, x, base_revision, limit, barrier, results):
    paths.PROJECTS_DATA_DIR = root
    metadata = MetadataStore(db_path=db_path)
    metadata.init_db()
    store = ModelStore(metadata, **({"limit_bytes": limit} if limit else {}))
    barrier.wait(PROCESS_TIMEOUT_S)
    try:
        results.put(("ok", store.commit(SPACE, project, base_revision=base_revision, **content(x)).revision))
    except (StaleRevisionError, StorageLimitError) as e:
        results.put((type(e).__name__, None))
    except BaseException as e:
        results.put((repr(e), None))
        raise
    finally:
        metadata.close()


def _race(env, jobs, limit=None) -> list:
    """Commit from one process per (project, x, base revision), all released together."""
    ctx = multiprocessing.get_context("spawn")
    barrier, results = ctx.Barrier(len(jobs)), ctx.Queue()
    processes = [ctx.Process(target=_commit_in_process, args=(
        paths.PROJECTS_DATA_DIR, env.db_path, project, x, base, limit, barrier, results)) for project, x, base in jobs]
    for p in processes:
        p.start()
    outcomes = [results.get(timeout=PROCESS_TIMEOUT_S) for _ in processes]
    for p in processes:
        p.join(PROCESS_TIMEOUT_S)
    return sorted(outcomes, key=str)


def test_concurrent_commits_from_two_processes_one_wins(env):
    env.commit(1)
    outcomes = _race(env, [(env.project, 2, 1), (env.project, 3, 1)])
    assert outcomes == [("StaleRevisionError", None), ("ok", 2)]
    assert sorted(env.rows()) == [1, 2]
    winner = env.store.read_manifest(SPACE, env.project).objects[0].mesh
    assert winner in {mesh_hash(make_blob(2)), mesh_hash(make_blob(3))}
    assert env.has_blob(2) != env.has_blob(3)
    assert env.store.blob_exists(SPACE, env.project, winner)


def test_concurrent_uploads_without_a_base_both_land(env):
    outcomes = _race(env, [(env.project, 2, None), (env.project, 3, None)])
    assert outcomes == [("ok", 1), ("ok", 2)]
    meshes = {env.store.read_manifest(SPACE, env.project, n).objects[0].mesh for n in (1, 2)}
    assert meshes == {mesh_hash(make_blob(2)), mesh_hash(make_blob(3))}
    assert env.row()["model_bytes"] == 2 * BLOB_BYTES


def test_two_commits_cannot_pass_the_storage_limit_together(env):
    other = env.new_project()
    outcomes = _race(env, [(env.project, 2, None), (other, 3, None)], limit=BLOB_BYTES)
    assert outcomes == [("StorageLimitError", None), ("ok", 1)]
    assert env.metadata.space_model_bytes(SPACE) == BLOB_BYTES == env.model_bytes_on_disk()


# ── versions ─────────────────────────────────────────────────────────────


def test_eleventh_version_removes_the_oldest_but_not_shared_blobs(env):
    for n in range(MODEL_VERSIONS_KEEP):
        env.commit(0, 100 + n)
    assert len(env.rows()) == MODEL_VERSIONS_KEEP and env.has_blob(100)
    env.commit(0, 999)
    assert sorted(env.rows()) == list(range(2, MODEL_VERSIONS_KEEP + 2))
    assert not env.has_blob(100) and env.has_blob(0) and env.has_blob(101)
    assert not paths.model_revision_path(SPACE, env.project, 1).exists()
    assert env.row()["model_bytes"] == (MODEL_VERSIONS_KEEP + 1) * BLOB_BYTES == env.model_bytes_on_disk()


def test_simulated_version_keeps_its_manifest(env):
    env.simulated = {1}
    for n in range(MODEL_VERSIONS_KEEP + 1):
        env.commit(n)
    assert env.rows()[1]["geometry_deleted"] == 1 and not env.has_blob(0)
    assert env.store.read_manifest(SPACE, env.project, 1).objects[0].id == "o0"
    assert env.store.diff(SPACE, env.project, 1, 2).changed == ["o0"]
    for refused in (env.store.read_geometry, env.store.restore, env.store.delete_version):
        with pytest.raises(GeometryDeletedError):
            refused(SPACE, env.project, 1)
    # A version without geometry is listed, but does not take one of the ten places.
    versions = env.store.list_versions(SPACE, env.project)
    assert [v.version for v in versions if v.geometry_deleted] == [1]
    assert [v.version for v in versions if not v.geometry_deleted] == list(range(MODEL_VERSIONS_KEEP + 1, 1, -1))
    env.simulated = set()  # the simulation was deleted: the next commit drops the manifest too
    env.commit(50)
    assert 1 not in env.rows() and not paths.model_revision_path(SPACE, env.project, 1).exists()


def test_without_a_simulation_lookup_manifests_are_kept(env):
    store = ModelStore(env.metadata)
    for n in range(MODEL_VERSIONS_KEEP + 1):
        env.commit(n, store=store)
    assert env.rows()[1]["geometry_deleted"] == 1 and not env.has_blob(0)


def test_version_used_by_a_running_job_survives_until_it_finished(env):
    env.in_use = {1}
    for n in range(MODEL_VERSIONS_KEEP + 1):
        env.commit(n)
    assert env.has_blob(0) and env.rows()[1]["geometry_deleted"] == 0
    assert env.row()["model_bytes"] == (MODEL_VERSIONS_KEEP + 1) * BLOB_BYTES
    with pytest.raises(VersionInUseError):
        env.store.delete_version(SPACE, env.project, 1)
    with pytest.raises(VersionInUseError):
        env.store.free(SPACE, project_ids=[env.project])
    env.in_use = set()
    env.commit(50)
    assert 1 not in env.rows() and 2 not in env.rows() and not env.has_blob(0)


def test_live_session_counts_as_one_version(env):
    env.commit(0)
    for n in range(1, 15):
        env.commit(n, session_id="rhino", kind="plugin")
    versions = env.store.list_versions(SPACE, env.project)
    assert [(v.version, v.revision) for v in versions] == [(2, 15), (1, 1)]
    assert sorted(env.rows()) == [1, 15]
    assert not env.has_blob(13) and env.has_blob(14) and env.has_blob(0)
    assert env.commit(20).version == 3  # an upload ends the session's version
    assert env.commit(21, session_id="rhino", kind="plugin").version == 4
    assert sorted(env.rows()) == [1, 15, 16, 17]


def test_session_revision_used_by_a_job_or_a_simulation(env):
    env.simulated, env.in_use = {1}, {2}
    for n in range(1, 4):
        env.commit(n, session_id="rhino", kind="plugin")
    assert {r: row["geometry_deleted"] for r, row in env.rows().items()} == {1: 1, 2: 0, 3: 0}
    assert [(v.version, v.revision) for v in env.store.list_versions(SPACE, env.project)] == [(1, 3)]


def test_restore_creates_a_version_with_the_same_blobs(env):
    env.commit(1, 2)
    env.commit(3)
    used = env.row()["model_bytes"]
    info = env.store.restore(SPACE, env.project, 1)
    assert (info.revision, info.version, info.parent_revision, info.source_kind) == (3, 3, 2, "restore")
    first, restored = (env.store.read_manifest(SPACE, env.project, n) for n in (1, 3))
    assert restored.objects == first.objects and restored.layers == first.layers
    assert (restored.source.kind, restored.source.file_name) == ("restore", "hall.3dm")
    assert env.row()["model_bytes"] == used
    with pytest.raises(LatestVersionError):
        env.store.restore(SPACE, env.project, 3)
    with pytest.raises(RevisionNotFoundError):
        env.store.restore(SPACE, env.project, 9)


def test_restoring_the_oldest_of_ten_keeps_its_blobs(env):
    for n in range(MODEL_VERSIONS_KEEP):
        env.commit(n)
    env.store.restore(SPACE, env.project, 1)
    assert 1 not in env.rows() and env.has_blob(0)


def test_restore_works_when_the_space_is_full(env):
    env.commit(1)
    env.commit(2)
    full = env.make_store(limit_bytes=1)  # the limit was lowered below what is used
    assert full.restore(SPACE, env.project, 1).version == 3
    with pytest.raises(StorageLimitError):
        env.commit(3, store=full)


def test_delete_version(env):
    env.commit(0, 1)
    env.commit(0, 2)
    with pytest.raises(LatestVersionError):
        env.store.delete_version(SPACE, env.project, 2)
    with pytest.raises(RevisionNotFoundError):
        env.store.delete_version(SPACE, env.project, 7)
    assert env.store.delete_version(SPACE, env.project, 1) == BLOB_BYTES
    assert sorted(env.rows()) == [2] and env.has_blob(0) and not env.has_blob(1)
    assert env.row()["model_revision"] == 2 and env.row()["model_bytes"] == 2 * BLOB_BYTES


def test_diff(env):
    a, b = make_blob(1), make_blob(2)
    blobs = {mesh_hash(a): a, mesh_hash(b): b}
    old = [make_object("same", a), make_object("gone", a), make_object("mesh", a), make_object("name", a),
           make_object("layer", a)]
    new = [make_object("same", a), make_object("mesh", b), make_object("name", a, name="New"),
           make_object("layer", b, layer="l2"), make_object("new", b)]
    for objects in (old, new):
        env.store.commit(SPACE, env.project, **{**content(), "objects": objects, "blobs": blobs})
    diff = env.store.diff(SPACE, env.project, 1, 2)
    assert (diff.added, diff.removed, diff.changed) == (["new"], ["gone"], ["mesh", "layer"])
    assert (diff.renamed, diff.relayered, diff.restyled) == (["name"], ["layer"], [])

# ── render materials ─────────────────────────────────────────────────────

GLASS = ModelMaterial(id="m-glass", name="Glass", color="#aaccdd", opacity=0.35, roughness=0.1, metalness=0.0,
                      emissive="#000000")


def material_content(materials, *objects: ModelObject) -> dict:
    blobs = [make_blob(1), make_blob(2)]
    objects = objects or (make_object("window", blobs[0], material="m-glass"), make_object("wall", blobs[1]))
    return {**content(), "objects": list(objects), "blobs": {mesh_hash(b): b for b in blobs},
            "materials": materials}


def test_materials_are_kept_by_the_manifest_and_a_restore(env):
    env.store.commit(SPACE, env.project, **material_content([GLASS]))
    env.commit(3)
    env.store.restore(SPACE, env.project, 1)
    for revision in (1, 3):
        manifest = env.store.read_manifest(SPACE, env.project, revision)
        assert manifest.materials == [GLASS]
        assert {o.id: o.material for o in manifest.objects} == {"window": "m-glass", "wall": None}


@pytest.mark.parametrize("materials, message", [
    ([], "unknown material"),
    ([GLASS, GLASS], "material id is used twice"),
])
def test_inconsistent_materials_are_refused(env, materials, message):
    with pytest.raises(ValueError, match=message):
        env.store.commit(SPACE, env.project, **material_content(materials))
    assert env.row()["model_revision"] is None


def test_too_many_materials_are_refused(env, monkeypatch):
    monkeypatch.setattr(model_content, "MODEL_MAX_MATERIALS", 1)
    other = GLASS.model_copy(update={"id": "m-other"})
    with pytest.raises(ValueError, match="materials"):
        env.store.commit(SPACE, env.project, **material_content([GLASS, other]))


@pytest.mark.parametrize("change", [{"color": "red"}, {"emissive": "#AACCDD"}, {"opacity": 1.5}, {"roughness": -0.1}])
def test_a_malformed_material_is_refused(change):
    with pytest.raises(ValidationError):
        ModelMaterial(**{**GLASS.model_dump(), **change})


def test_diff_reports_a_changed_look_as_restyled_only(env):
    """Same rule as `diffManifests` in frontend/src/lib/model/model-diff.ts: the values count, not ids or names."""
    blob = make_blob(1)
    tinted = GLASS.model_copy(update={"id": "m-tinted", "color": "#112233"})
    renamed = GLASS.model_copy(update={"id": "m-copy", "name": "Glass copy"})
    looks = {  # object id -> (material before, material after)
        "same": ("m-glass", "m-glass"), "new-id-same-values": ("m-glass", "m-copy"), "value": ("m-glass", "m-tinted"),
        "unset": ("m-glass", None), "set": (None, "m-glass"), "none": (None, None)}
    for side, materials in ((0, [GLASS]), (1, [GLASS, tinted, renamed])):
        objects = [make_object(o, blob, material=pair[side]) for o, pair in looks.items()]
        env.store.commit(SPACE, env.project, **{**content(), "objects": objects, "blobs": {mesh_hash(blob): blob},
                                                "materials": materials})
    diff = env.store.diff(SPACE, env.project, 1, 2)
    assert diff.restyled == ["value", "unset", "set"]
    assert diff.added == diff.removed == diff.changed == diff.renamed == diff.relayered == []


def test_manifests_with_and_without_materials_load_both_ways():
    """Optional fields keep format 1: a manifest written before materials loads, and the code before them loads a
    new manifest, because unknown fields are ignored (a rollback on production must read both)."""
    old = ModelManifest(project_id="0" * 16, revision=1, created_at="2026-12-16T00:00:00Z",
                        source=content()["source"], layers=LAYERS, objects=[make_object("o", make_blob(1))],
                        stats={"n_objects": 1, "n_triangles": 1, "n_skipped": 0}).model_dump()
    del old["materials"]
    for o in old["objects"]:
        del o["material"]
    loaded = ModelManifest.model_validate(old)
    assert loaded.format == 1 and loaded.materials == [] and loaded.objects[0].material is None
    for model in (ModelManifest, ModelObject, ModelMaterial):
        assert model.model_config.get("extra", "ignore") == "ignore"


# ── storage ──────────────────────────────────────────────────────────────


def test_source_file_is_kept_counted_and_replaced(env, tmp_path):
    upload = tmp_path / "Hall.3DM"
    upload.write_bytes(b"x" * 50)
    env.commit(1, source_file=upload)
    assert upload.exists()  # copied: a refused commit must be repeatable without a new upload
    kept = env.store.source_file(SPACE, env.project)
    assert kept.name == "latest.3dm" and kept.read_bytes() == b"x" * 50
    assert env.row()["model_bytes"] == BLOB_BYTES + 50
    env.commit(2, session_id="s", kind="plugin")
    assert env.row()["model_bytes"] == 2 * BLOB_BYTES + 50  # a commit without a file keeps the last one
    other = tmp_path / "hall.obj"
    other.write_bytes(b"y" * 20)
    env.commit(1, source_file=other)
    assert env.store.source_file(SPACE, env.project).name == "latest.obj"
    assert [p for p in env.disk() if "source" in p] == ["model/source/latest.obj"]
    assert env.row()["model_bytes"] == 2 * BLOB_BYTES + 20 == env.model_bytes_on_disk()


def test_refused_commit_changes_nothing(env, tmp_path):
    upload = tmp_path / "hall.3dm"
    upload.write_bytes(b"x" * 10)
    store = env.make_store(limit_bytes=2 * BLOB_BYTES + 10)
    env.commit(1, store=store, source_file=upload)
    before = env.state()
    upload.write_bytes(b"z" * 11)
    with pytest.raises(StorageLimitError) as e:
        env.commit(1, 2, store=store, source_file=upload)
    assert (e.value.needed_bytes, e.value.used_bytes, e.value.limit_bytes) == (
        BLOB_BYTES + 1, BLOB_BYTES + 10, 2 * BLOB_BYTES + 10)
    assert env.state() == before
    upload.write_bytes(b"z" * 10)
    assert env.commit(1, 2, store=store, source_file=upload).revision == 2


def test_limit_discounts_the_eleventh_version_and_counts_every_project(env):
    store = env.make_store(limit_bytes=(MODEL_VERSIONS_KEEP + 1) * BLOB_BYTES)
    env.commit(0, project=env.new_project(), store=store)
    for n in range(MODEL_VERSIONS_KEEP + 3):
        env.commit(n, store=store)
    with pytest.raises(StorageLimitError):
        env.commit(100, 101, store=store)
    assert env.metadata.space_model_bytes(SPACE) == (MODEL_VERSIONS_KEEP + 1) * BLOB_BYTES


def test_leftovers_are_swept_by_a_later_commit_and_never_counted(env):
    env.commit(1)
    old, fresh = make_blob(70), make_blob(71)
    env.store.write_blobs(SPACE, env.project, {mesh_hash(b): b for b in (old, fresh)})
    long_ago = time.time() - MODEL_ORPHAN_MIN_AGE_S - 60
    os.utime(paths.model_mesh_path(SPACE, env.project, mesh_hash(old)), (long_ago, long_ago))
    revisions = paths.model_dir(SPACE, env.project) / "revisions"
    (revisions / "9.json").write_text("{}", encoding="utf-8")  # its process died before the commit
    (revisions / "2.json.x.tmp").write_text("{}", encoding="utf-8")
    os.utime(revisions / "2.json.x.tmp", (long_ago, long_ago))
    env.commit(2)
    assert not env.has_blob(70)
    assert env.has_blob(71)  # may belong to a commit that is still writing
    assert sorted(p.name for p in revisions.iterdir()) == ["1.json", "2.json"]
    assert env.row()["model_bytes"] == 2 * BLOB_BYTES


def test_sweep_spares_a_blob_that_a_commit_takes_up_again_meanwhile(env, monkeypatch):
    env.commit(1)
    env.commit(2)
    original = ModelFiles.blobs
    pending = []

    def blobs(self):
        listed = original(self)
        if pending:
            pending.pop()()  # after the sweep chose what to delete, before it deletes
        return listed

    monkeypatch.setattr(ModelFiles, "blobs", blobs)
    pending.append(lambda: env.commit(1))
    env.store.delete_version(SPACE, env.project, 1)
    assert env.row()["model_revision"] == 3 and env.has_blob(1)


def test_failed_sweep_does_not_fail_the_commit(env, monkeypatch):
    env.commit(1)

    def fail(*_):
        raise OSError("disk gone")

    monkeypatch.setattr(ModelFiles, "stale_temp_files", fail)
    assert env.commit(2).revision == 2


def test_dry_run_equals_the_bytes_really_freed(env, tmp_path):
    upload = tmp_path / "hall.stl"
    upload.write_bytes(b"x" * 33)
    env.commit(0, 1, 2)
    env.commit(0, 1, 3)
    env.commit(0, 4)
    doomed = env.new_project()
    env.commit(0, 5, project=doomed, source_file=upload)
    (paths.project_dir(SPACE, doomed) / "soundscape.json").write_text("{}", encoding="utf-8")
    # v1 and v2 share blob 1: one alone frees a single blob, both together three.
    for version in (1, 2):
        assert env.store.free(SPACE, versions=[(env.project, version)], dry_run=True) == BLOB_BYTES
    selection = {"versions": [(env.project, 1), (env.project, 2), (env.project, 2)], "project_ids": [doomed]}
    state, doomed_files = env.state(), env.disk(doomed)
    preview = env.store.free(SPACE, dry_run=True, **selection)
    assert (env.state(), env.disk(doomed)) == (state, doomed_files)
    counted, on_disk = env.metadata.space_model_bytes(SPACE), env.model_bytes_on_disk()
    assert env.store.free(SPACE, **selection) == preview == 5 * BLOB_BYTES + 33
    assert on_disk - env.model_bytes_on_disk() == preview
    assert counted - env.metadata.space_model_bytes(SPACE) == preview
    assert env.metadata.get_project(SPACE, doomed) is None and not paths.project_dir(SPACE, doomed).exists()


def test_free_is_all_or_nothing(env):
    env.commit(1)
    env.commit(2)
    foreign = env.metadata.create_project(OTHER_SPACE, "Other")["project_id"]
    before = env.state()
    for bad, error in [({"project_ids": [env.project, foreign]}, ProjectNotFoundError),
                       ({"versions": [(env.project, 1), (env.project, 2)]}, LatestVersionError),
                       ({"versions": [(env.project, 1), (foreign, 1)]}, ProjectNotFoundError)]:
        with pytest.raises(error):
            env.store.free(SPACE, **bad)
    assert env.state() == before


def test_usage_per_project_and_version(env, tmp_path):
    upload = tmp_path / "hall.ply"
    upload.write_bytes(b"x" * 7)
    env.commit(0, 1)
    env.commit(0, 2, 3)
    small = env.new_project()
    env.commit(5, project=small, source_file=upload)
    empty = env.new_project()
    env.in_use = {1}
    usage = env.store.usage(SPACE)
    assert usage.used_bytes == 5 * BLOB_BYTES + 7 and usage.limit_bytes > 0
    assert [p.project_id for p in usage.projects] == [env.project, small, empty]  # largest first
    big = usage.projects[0]
    assert (big.name, big.model_bytes, big.source_bytes) == ("Hall", 4 * BLOB_BYTES, 0)
    assert [(v.version, v.bytes, v.freeable_bytes, v.in_use) for v in big.versions] == [
        (2, 3 * BLOB_BYTES, 2 * BLOB_BYTES, False), (1, 2 * BLOB_BYTES, BLOB_BYTES, True)]
    assert usage.projects[1].source_bytes == 7 and usage.projects[2].versions == []


# ── geometry for the simulations ─────────────────────────────────────────


@pytest.fixture
def geometry_project(env):
    quad = encode([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2], [0, 2, 3]])
    tri, empty = make_blob(5), encode(np.zeros((0, 3)), np.zeros((0, 3), dtype=int))
    floor = make_object("floor", quad, name="Floor").model_copy(update={"n_vertices": 4, "n_triangles": 2})
    nothing = make_object("nothing", empty).model_copy(update={"n_vertices": 0, "n_triangles": 0})
    objects = [floor, nothing, make_object("wall", tri, name="Wall", layer="l2"), make_object("twin", tri, name="Twin")]
    env.store.commit(SPACE, env.project, **{
        **content(), "objects": objects, "blobs": {mesh_hash(b): b for b in (quad, tri, empty)}})
    return env


def test_read_geometry_equals_a_hand_built_dict(geometry_project):
    env = geometry_project
    assert env.store.read_geometry(SPACE, env.project, 1) == {
        "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
                     [5.0, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0],
                     [5.0, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0]],
        "faces": [[0, 1, 2], [0, 2, 3], [4, 5, 6], [7, 8, 9]],
        "object_ids": ["floor", "wall", "twin"],
        "object_names": ["Floor", "Wall", "Twin"],
        "object_face_ranges": {"floor": [0, 1], "wall": [2, 2], "twin": [3, 3]},
        "object_layers": {"floor": "Acoustics", "wall": "Acoustics/Walls", "twin": "Acoustics"},
        "units": "m",
    }


@pytest.mark.parametrize("filters, expected", [
    ({"layer_name": "acoustics"}, ["floor", "twin"]),
    ({"layer_name": "Walls"}, []),
    ({"object_ids_filter": ["wall", "unknown"], "layer_name": "Acoustics"}, ["wall"]),
    ({"object_ids_filter": [], "layer_name": "Acoustics"}, ["floor", "wall", "twin"]),
])
def test_read_geometry_filters_like_the_speckle_path(geometry_project, filters, expected):
    env = geometry_project
    geometry = env.store.read_geometry(SPACE, env.project, 1, **filters)
    assert geometry["object_ids"] == expected
    assert len(geometry["faces"]) == sum(b - a + 1 for a, b in geometry["object_face_ranges"].values())
    assert all(type(i) is int for face in geometry["faces"] for i in face)


def test_read_geometry_refuses_a_damaged_blob(geometry_project):
    env = geometry_project
    paths.model_mesh_path(SPACE, env.project, mesh_hash(make_blob(5))).write_bytes(b"\x00" * BLOB_BYTES)
    with pytest.raises(ValueError, match="mesh"):
        env.store.read_geometry(SPACE, env.project, 1)
