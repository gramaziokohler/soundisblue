# backend/tests/test_model_import_worker.py
"""The model_import job: from an uploaded file to a committed revision, on a temporary data root and database."""

import json
import shutil
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest

from config.constants import JOB_TYPE_MODEL_IMPORT, JOB_TYPE_QUEUE, MODEL_IMPORT_REMEDIES, QUEUE_CPU_LIGHT
from services import model_import_worker as worker
from services import paths
from services.metadata_store import MetadataStore
from services.model_import import ImportOptions, ModelImportError, converted
from services.model_store import ModelStore
from tests.fixtures.models.builders import (
    MATERIAL_SCENE_EXPECTED,
    RhinoFile,
    box_brep,
    material_scene,
    obj_text,
    quad_mesh,
    shift,
)
from workers._subprocess_common import run_subprocess_job

SPACE = "a" * 32


def use_root(root: Path) -> None:
    """Point this process at a temporary data root and database."""
    paths.PROJECTS_DATA_DIR = str(root / "projects")
    paths.TEMP_UPLOADS_DIR = str(root / "uploads")
    MetadataStore.__init__.__defaults__ = (str(root / "app.db"),)


class Env:
    def __init__(self, root: Path):
        self.root = root
        self.metadata = MetadataStore()
        self.metadata.init_db()
        self.store = ModelStore(self.metadata)
        self.project = self.metadata.create_project(SPACE, "Hall")["project_id"]
        self.progress: list[int] = []

    def upload(self, content, file_name="hall.obj") -> str:
        upload_id = uuid.uuid4().hex
        path = paths.upload_model_path(SPACE, upload_id, file_name)
        path.parent.mkdir(parents=True)
        if isinstance(content, RhinoFile):
            content.write(path)
        else:
            path.write_text(content, encoding="utf-8")
        return upload_id

    def run(self, upload_id: str, file_name="hall.obj", store=None) -> dict:
        return worker.import_upload(self.metadata, store or self.store, SPACE, self.project, upload_id, file_name,
                                    lambda value, status: self.progress.append(value))

    def send(self, content, file_name="hall.obj") -> dict:
        return self.run(self.upload(content, file_name), file_name)

    def manifest(self, revision=None):
        return self.store.read_manifest(SPACE, self.project, revision)

    def set_options(self, units=None, up_axis=None) -> None:
        self.metadata._execute("UPDATE projects SET import_units = ?, import_up_axis = ? WHERE project_id = ?",
                               (units, up_axis, self.project))

    def small_store(self, limit_bytes: int) -> ModelStore:
        return ModelStore(self.metadata, limit_bytes=limit_bytes)


@pytest.fixture
def env(tmp_path, monkeypatch):
    # Registered for restoring only: use_root sets the same three values in this process and in a spawned one.
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", "")
    monkeypatch.setattr(paths, "TEMP_UPLOADS_DIR", "")
    monkeypatch.setattr(MetadataStore.__init__, "__defaults__", ("",))
    use_root(tmp_path)
    e = Env(tmp_path)
    yield e
    e.metadata.close()


def ids_by_name(manifest) -> dict[str, str]:
    return {o.name: o.id for o in manifest.objects}


# ── commit ───────────────────────────────────────────────────────────────
def test_an_upload_becomes_a_revision(env):
    file = RhinoFile("Millimeters")
    layer = file.layer("Walls", visible=False)
    wall = file.add(quad_mesh(1000.0), name="wall", layer="Walls")
    file.add(box_brep(0), name="slab", layer="Walls")
    upload_id = env.upload(file, "Große Halle.3DM")
    source = paths.upload_model_path(SPACE, upload_id, "Große Halle.3DM").read_bytes()

    result = env.run(upload_id, "Große Halle.3DM")

    assert result == {
        "status": "committed", "project_id": env.project, "revision": 1, "version": 1, "n_objects": 1,
        "n_triangles": 2, "n_skipped": 1, "warnings": [{
            "code": "no_render_mesh", "source_type": "Brep", "count": 1,
            "remedy": MODEL_IMPORT_REMEDIES["no_render_mesh"]}]}
    manifest = env.manifest()
    assert manifest.source.model_dump() == {
        "kind": "upload", "file_name": "Große Halle.3DM", "format": "3dm", "units": "mm", "scale_to_m": 0.001,
        "up_axis": "z"}
    assert [(x.id, x.visible) for x in manifest.layers] == [(layer, False)]
    (obj,) = manifest.objects
    assert (obj.id, obj.name, obj.layer, obj.source_type, obj.visible) == (wall, "wall", layer, "Mesh", True)
    assert obj.bbox == [0, 0, 0, 1, 1, 0] and (obj.n_vertices, obj.n_triangles) == (4, 2)
    assert manifest.warnings[0].layer == layer and manifest.stats.n_skipped == 1
    assert env.store.source_file(SPACE, env.project).name == "latest.3dm"
    assert env.store.source_file(SPACE, env.project).read_bytes() == source
    assert not paths.upload_dir(SPACE, upload_id).exists()  # nothing left to retry
    assert env.progress == sorted(env.progress) and len(env.progress) == 3


def test_the_same_rhino_file_again_changes_nothing(env):
    file = RhinoFile()
    block = file.block("b", (quad_mesh(), {}))
    file.add(quad_mesh())
    file.add(file.instance(block, shift(5.0)))
    env.send(file, "a.3dm")
    env.send(file, "a.3dm")
    diff = env.store.diff(SPACE, env.project, 1, 2)
    assert (diff.added, diff.removed, diff.changed) == ([], [], [])


def materials_of(manifest) -> list[tuple]:
    names = {m.id: m.name for m in manifest.materials}
    return [(o.name, names.get(o.material)) for o in manifest.objects]


def test_the_revision_carries_the_render_materials(env):
    file, indices = material_scene()
    env.send(file, "a.3dm")
    manifest = env.manifest()
    assert materials_of(manifest) == MATERIAL_SCENE_EXPECTED
    assert [(m.id, m.name) for m in manifest.materials] == [
        (file.material_id(indices[name]), name) for name in ("Plaster", "Oak", "Glass", "Void", "Steel", "Red", "Blue")]


def test_render_materials_survive_a_wait_for_space(env):
    file, _ = material_scene()
    upload_id = env.upload(file, "a.3dm")
    assert env.run(upload_id, "a.3dm", store=env.small_store(10))["status"] == "needs_space"
    assert worker.commit_converted_upload(env.metadata, env.store, SPACE, env.project, upload_id)["status"] == (
        "committed")
    assert materials_of(env.manifest()) == MATERIAL_SCENE_EXPECTED


def test_derived_ids_survive_a_new_export(env):
    env.send(obj_text(("Walls", "north", 0), ("Walls", "south", 5), ("Seats", "chair", 10), ("Seats", "chair2", 20)))
    first = ids_by_name(env.manifest())
    # north edited, south renamed, chair moved to another layer, chair2 unchanged, one object added
    env.send(obj_text(("Walls", "north", 1), ("Walls", "rear", 5), ("Stage", "chair", 10), ("Seats", "chair2", 20),
                      ("Seats", "new", 30)))
    second = ids_by_name(env.manifest())
    diff = env.store.diff(SPACE, env.project, 1, 2)
    assert second["rear"] == first["south"] and diff.added == [second["new"]] and diff.removed == []
    assert (diff.changed, diff.renamed, diff.relayered) == ([first["north"]], [first["south"]], [first["chair"]])


def test_ids_follow_a_head_that_moved_during_the_import(env, monkeypatch):
    env.send(obj_text(("g", "a", 0)))
    first = env.manifest().objects[0]
    original, calls = env.store.commit, []

    def commit(*args, **kwargs):
        calls.append(kwargs["base_revision"])
        if len(calls) == 1:  # another upload replaces object "a" by one that has another id
            other = first.model_copy(update={"id": "other"})
            original(*args, **{**kwargs, "objects": [other], "blobs": {}, "source_file": None})
        return original(*args, **kwargs)

    monkeypatch.setattr(env.store, "commit", commit)
    assert env.send(obj_text(("g", "b", 0)))["revision"] == 3
    assert calls == [1, 2]
    assert env.manifest().objects[0].id == "other"  # the id of revision 2, not of the one it started from


def test_project_options_are_used(env):
    env.set_options("cm", "y")
    env.send(obj_text(("g", "a", 99)))
    source = env.manifest().source
    assert (source.units, source.scale_to_m, source.up_axis) == ("cm", 0.01, "y")
    assert env.manifest().objects[0].bbox == pytest.approx([0.99, 0, 0, 1, 0, 0.01])


def test_invalid_options_are_refused(env):
    env.set_options("parsec")
    with pytest.raises(ModelImportError, match="parsec"):
        env.send(obj_text(("g", "a", 0)))


def test_file_size_limit_and_missing_upload(env, monkeypatch):
    with pytest.raises(ModelImportError, match="no longer"):
        env.run(uuid.uuid4().hex)
    monkeypatch.setattr(worker, "MODEL_MAX_FILE_BYTES", 2 * 1024**2)
    with pytest.raises(ModelImportError, match="3 MB; the limit is 2 MB"):
        env.send("#" * 3 * 1024**2)


def test_client_names_and_ids_stay_out_of_paths(env):
    assert paths.upload_model_path(SPACE, "b" * 32, "../../evil.OBJ") == (
        env.root / "uploads" / SPACE / ("b" * 32) / "model.obj")
    for upload_id, file_name in (("..", "a.obj"), ("b" * 32, "a.exe"), ("b" * 32, "obj")):
        with pytest.raises(ValueError):
            paths.upload_model_path(SPACE, upload_id, file_name)


# ── needs_space ──────────────────────────────────────────────────────────
@pytest.fixture
def full(env, monkeypatch):
    """A refused second import, after which reading any model file fails the test."""
    env.send(obj_text(("g", "a", 0)))
    used = env.metadata.space_model_bytes(SPACE)
    upload_id = env.upload(obj_text(("g", "b", 0), ("g", "c", 5)))
    result = env.run(upload_id, store=env.small_store(used + 10))
    assert (result["status"], result["upload_id"], result["used_bytes"], result["limit_bytes"]) == (
        "needs_space", upload_id, used, used + 10)
    assert result["needed_bytes"] > 10 and len(env.store.list_versions(SPACE, env.project)) == 1

    def fail(*_):
        raise AssertionError("parsed again")

    monkeypatch.setattr(worker, "read_model", fail)
    return upload_id


def test_needs_space_then_the_same_job_commits_without_parsing(env, full):
    result = env.run(full)
    assert (result["status"], result["revision"], result["n_objects"]) == ("committed", 2, 2)
    assert ids_by_name(env.manifest())["b"] == ids_by_name(env.manifest(1))["a"]  # renamed
    assert not paths.upload_dir(SPACE, full).exists()


def test_needs_space_then_the_retry_function(env, full):
    small = env.small_store(100)
    assert worker.commit_converted_upload(env.metadata, small, SPACE, env.project, full)["status"] == "needs_space"
    result = worker.commit_converted_upload(env.metadata, env.store, SPACE, env.project, full)
    assert (result["status"], result["revision"]) == ("committed", 2)
    assert env.store.source_file(SPACE, env.project).is_file()
    with pytest.raises(ModelImportError, match="no longer"):
        worker.commit_converted_upload(env.metadata, env.store, SPACE, env.project, full)


def test_changed_options_make_the_saved_conversion_useless(env, full):
    env.set_options("mm")
    with pytest.raises(ModelImportError):
        worker.commit_converted_upload(env.metadata, env.store, SPACE, env.project, full)
    with pytest.raises(AssertionError, match="parsed again"):
        env.run(full)


def test_a_conversion_saved_before_materials_still_loads(env, full):
    folder = paths.upload_dir(SPACE, full)
    saved = json.loads((folder / "converted.json").read_text(encoding="utf-8"))
    del saved["materials"]
    for obj in saved["objects"]:
        del obj["material"]
    (folder / "converted.json").write_text(json.dumps(saved), encoding="utf-8")
    model, _ = converted.load_converted(folder, ImportOptions())
    assert model.materials == [] and all(o.material is None for o in model.objects)
    assert worker.commit_converted_upload(env.metadata, env.store, SPACE, env.project, full)["status"] == "committed"


def test_a_retry_after_the_upload_expired(env, full):
    paths.upload_model_path(SPACE, full, "hall.obj").unlink()
    with pytest.raises(ModelImportError, match="no longer"):
        worker.commit_converted_upload(env.metadata, env.store, SPACE, env.project, full)


def test_a_kill_while_saving_never_leaves_a_mixed_conversion(env, full, monkeypatch):
    folder = paths.upload_dir(SPACE, full)
    options = ImportOptions()
    model, blobs = converted.load_converted(folder, options)

    def killed(*_):
        raise KeyboardInterrupt

    monkeypatch.setattr(converted, "write_json", killed)
    with pytest.raises(KeyboardInterrupt):
        converted.save_converted(folder, model, dict(list(blobs.items())[:1]))
    assert converted.load_converted(folder, options) is None


# ── the job, in a spawned process ────────────────────────────────────────
class FakeJobStore:
    """What run_subprocess_job calls on the Redis store."""

    def __init__(self):
        self.progress, self.result, self.error = [], None, None

    def is_cancel_requested(self, job_id):
        return False

    def set_progress(self, job_id, value, text, partial=None):
        self.progress.append(value)

    def heartbeat(self, job_id, worker_id=None):
        pass

    def complete(self, job_id, result):
        self.result = result

    def fail(self, job_id, err):
        self.error = err


def _child(root: str, variant: str, kwargs: dict, progress_file: str, result_file: str) -> None:
    # Not at the top of the file: it loads TensorFlow, and pytest then aborts on Linux when a later test file loads
    # torch's compiler (CI run 49312027977).
    from workers.cpu_runner import CpuRunner

    use_root(Path(root))
    target, resolved = CpuRunner._resolve(None, SimpleNamespace(payload={"variant": variant, "kwargs": kwargs}))
    target(**resolved, progress_file=progress_file, result_file=result_file)


def _run_job(env, upload_id: str, file_name: str) -> FakeJobStore:
    jobs = FakeJobStore()
    files = {k: str(env.root / "job" / f"{k}.json") for k in ("progress_file", "result_file")}
    kwargs = {"space_id": SPACE, "project_id": env.project, "upload_id": upload_id, "file_name": file_name}
    run_subprocess_job(
        jobs, SimpleNamespace(should_stop=lambda job_id: False), "test", SimpleNamespace(
            job_id="j", type=JOB_TYPE_MODEL_IMPORT, payload={}, session_id=SPACE), _child,
        {"root": str(env.root), "variant": "model_import", "kwargs": kwargs, **files}, *files.values())
    return jobs


@pytest.mark.usefixtures("redis_for_child_processes")
def test_the_worker_variant_imports_in_a_spawned_process(env):
    assert JOB_TYPE_QUEUE[JOB_TYPE_MODEL_IMPORT] == QUEUE_CPU_LIGHT
    file = RhinoFile()
    file.add(quad_mesh(), name="Wände → Süd")
    jobs = _run_job(env, env.upload(file, "Süd.3dm"), "Süd.3dm")
    assert jobs.error is None and jobs.result["status"] == "committed"
    assert env.manifest().objects[0].name == "Wände → Süd" and env.manifest().source.file_name == "Süd.3dm"
    json.dumps(jobs.result)  # goes to Redis as it is


def test_a_failed_job_tells_the_user_why_and_can_be_run_again(env):
    upload_id = env.upload("garbage")
    jobs = _run_job(env, upload_id, "hall.obj")
    assert jobs.result is None and "No usable meshes" in jobs.error
    assert paths.upload_dir(SPACE, upload_id).exists()
    shutil.rmtree(paths.upload_dir(SPACE, upload_id))
    assert "no longer" in _run_job(env, upload_id, "hall.obj").error


def test_messages_of_internal_errors_are_written_for_the_user(env):
    files = {k: str(env.root / f"{k}.json") for k in ("progress_file", "result_file")}
    worker.run_model_import(SPACE, "0" * 16, "b" * 32, "a.obj", **files)
    assert json.loads(Path(files["result_file"]).read_text(encoding="utf-8"))["message"] == (
        "The project no longer exists.")
