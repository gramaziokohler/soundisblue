# backend/tests/test_project_archive.py
"""Project files (.sibproj): export, validated import, the two jobs and their routes, on temporary storage."""

import json
import os
import stat
import struct
import uuid
import zipfile
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import fakeredis
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from config.constants import (
    JOB_TYPE_PROJECT_EXPORT,
    JOB_TYPE_PROJECT_IMPORT,
    JOB_TYPE_QUEUE,
    MODEL_REVISION_NOT_IN_PROJECT,
    PROJECT_ARCHIVE_MAX_BYTES,
    QUEUE_CPU_LIGHT,
)
from models.schemas import ModelLayer, ModelMaterial, ModelObject, ModelSource
from routers import project_archive as archive_routes, projects
from services import paths, project_archive, project_archive_reader, upload_sessions
from services import project_archive_worker as worker
from services.job_store import AsyncJobStore, WorkerJobStore
from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from services.model_use import open_model_store
from services.model_versions import ProjectNotFoundError
from services.project_archive import ProjectArchiveError
from services.project_events import ProjectEvents
from services.project_exports import ProjectExports
from services.project_scene_service import ProjectSceneService
from services.project_service import ProjectService
from services.model_version_impact_service import ModelVersionImpactService
from services.upload_sessions import UploadSessions
from utils.model_mesh import encode, mesh_hash
from workers._subprocess_common import run_subprocess_job

SPACE, OTHER = "a" * 32, "b" * 32
GB = 1024**3
GLASS = ModelMaterial(id="m-glass", name="Glas", color="#aaccdd", opacity=0.35, roughness=0.1, metalness=0.0,
                      emissive="#000000")
SQUARE = np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], dtype=float)
TRIANGLES = np.array([[0, 1, 2], [0, 2, 3]])


def use_root(root: Path) -> None:
    """Point this process at a temporary data root, upload and export folders and database."""
    paths.PROJECTS_DATA_DIR = str(root / "projects")
    paths.TEMP_UPLOADS_DIR = str(root / "uploads")
    paths.TEMP_EXPORTS_DIR = str(root / "exports")
    MetadataStore.__init__.__defaults__ = (str(root / "app.db"),)
    upload_sessions.free_disk_bytes = lambda: 100 * GB


def quiet_events() -> ProjectEvents:
    return ProjectEvents(publisher=fakeredis.FakeRedis(), subscriber=object())


def scene(space_id: str, project_id: str) -> dict:
    """What a save leaves in soundscape.json, cut down to what the archive must treat."""
    files = f"/project-files/{space_id}/{project_id}"
    return {
        "version": "1.0", "project_id": project_id, "model_name": "Große Halle", "auth_token": "secret-token",
        "custom_materials": [], "unknown_future_field": {"kept": [1, 2.5, None]},
        "simulation_configs": [
            {"id": "s1", "display_name": "Current", "type": "pyroomacoustics", "simulated_revision": 2,
             "source_receiver_ir_mapping": {"a": {"b": {"url": f"{files}/ir_files/a_b.wav"}}}},
            {"id": "s2", "display_name": "Old", "type": "pffdtd", "simulated_revision": 1},
            {"id": "s3", "display_name": "Never ran", "type": "pffdtd", "simulated_revision": None},
            {"id": "s4", "display_name": "Current, today's field", "type": "hybrid", "simulated_version_id": "2"},
            {"id": "s5", "display_name": "Old, today's field", "type": "hybrid", "simulated_version_id": "1"},
        ],
    }


class Env:
    def __init__(self, root: Path):
        self.root = root
        self.metadata = MetadataStore()
        self.metadata.init_db()
        self.store = ModelStore(self.metadata)

    # ── a project as a save leaves it ────────────────────────────────────
    def commit(self, project_id: str, offset: float, space_id=SPACE) -> None:
        """Two objects of different meshes and a third that shares the first one's."""
        blobs = [encode(SQUARE + [offset, 0, i], TRIANGLES) for i in range(2)]
        objects = [
            ModelObject(id=f"o{i}", name=f"Wand {i}", layer="l", mesh=mesh_hash(blob), n_vertices=4, n_triangles=2,
                        bbox=[offset, 0, i % 2, offset + 1, 1, i % 2], source_type="Mesh", visible=i != 1)
            for i, blob in enumerate([*blobs, blobs[0]])]
        objects[0] = objects[0].model_copy(update={"material": "m-glass"})
        source_file = self.root / "hall.obj"
        source_file.write_text("# source", encoding="utf-8")
        self.store.commit(
            space_id, project_id, objects=objects, blobs={mesh_hash(b): b for b in blobs}, source_file=source_file,
            layers=[ModelLayer(id="l", name="Wände", path="Wände", visible=False)], n_skipped=3, materials=[GLASS],
            source=ModelSource(kind="upload", file_name="hall.obj", format="obj", units="cm", scale_to_m=0.01,
                               up_axis="y"))

    def project(self, space_id=SPACE, name="Große Halle", model=True) -> str:
        project_id = self.metadata.create_project(space_id, name)["project_id"]
        self.metadata.set_project_import_options(space_id, project_id, "cm", "y")
        if model:
            self.commit(project_id, 0.0, space_id)
            self.commit(project_id, 7.0, space_id)
        folder = paths.project_dir(space_id, project_id)
        url = f"/project-files/{space_id}/{project_id}/ir_files/a_b.wav"
        for file, content in {
            "soundscape.json": json.dumps(scene(space_id, project_id), indent=2, ensure_ascii=False).encode(),
            "audio/tts_好的_%E5%A5'x_1.wav": os.urandom(3000),
            "audio/silence.wav": b"RIFF" + bytes(3 * 1024**2),  # would look like a zip bomb when compressed
            "audio/scene-image_1.PNG": b"png",
            "ir_files/a_b.wav": os.urandom(500),
            "analysis/analysis_1.json": b'{"objects": ["W\xc3\xa4nde"]}',
            "directivities/dir_1.npz": os.urandom(50),
            "grid_heatmaps/sim-1/grid_g.npz": os.urandom(50),
            "grid_heatmaps/sim-1/grid_g_heatmap.json": b"[" + b"0," * 1024**2 + b"0]",  # as well, as JSON
            "simulation_sim-1_results.json": json.dumps({"irs": [{"url": url}]}, indent=2).encode(),
            "pffdtd_sim-2_results.json": b"{}",
        }.items():
            path = folder / file
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        return project_id

    # ── the two jobs ─────────────────────────────────────────────────────
    def export(self, project_id: str, space_id=SPACE) -> Path:
        export_id = uuid.uuid4().hex
        self.exported = project_archive.export_project(
            self.metadata, self.store, space_id, project_id, export_id, lambda *_: None)
        return paths.export_path(space_id, export_id)

    def upload(self, archive: Path, space_id=SPACE) -> dict:
        """The arguments of an import job for this file."""
        upload_id = uuid.uuid4().hex
        path = paths.upload_project_path(space_id, upload_id)
        path.parent.mkdir(parents=True)
        path.write_bytes(archive.read_bytes())
        return {"space_id": space_id, "project_id": uuid.uuid4().hex[:16], "upload_id": upload_id}

    def run(self, job: dict, limit_bytes=10 * GB) -> dict:
        return worker.import_project(
            self.metadata, ModelStore(self.metadata, limit_bytes=limit_bytes), **job, progress=lambda *_: None)

    # ── what is there ────────────────────────────────────────────────────
    def files(self, project_id: str, space_id=SPACE) -> dict[str, bytes]:
        folder = paths.project_dir(space_id, project_id)
        return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}

    def data_files(self) -> set[Path]:
        return {p for p in (self.root / "projects").rglob("*") if p.is_file()}


@pytest.fixture
def env(tmp_path, monkeypatch):
    # Registered for restoring only: use_root sets the same values in this process and in a spawned one.
    for name in ("PROJECTS_DATA_DIR", "TEMP_UPLOADS_DIR", "TEMP_EXPORTS_DIR"):
        monkeypatch.setattr(paths, name, "")
    monkeypatch.setattr(MetadataStore.__init__, "__defaults__", ("",))
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", None)
    use_root(tmp_path)
    e = Env(tmp_path)
    yield e
    e.metadata.close()


# ── round trip ───────────────────────────────────────────────────────────
def test_round_trip(env):
    source_id = env.project()
    job = env.upload(env.export(source_id), OTHER)
    result = env.run(job)
    new_id = job["project_id"]
    assert result == {"status": "committed", "project_id": new_id, "name": "Große Halle", "revision": 1, "version": 1,
                      "n_objects": 3, "n_triangles": 6}
    assert not paths.upload_dir(OTHER, job["upload_id"]).exists()

    before, after = env.files(source_id), env.files(new_id, OTHER)
    blobs = {o.mesh for o in env.store.read_manifest(SPACE, source_id).objects}
    expected = {f for f in before if not f.startswith("model/")}
    assert set(after) == expected | {"model/revisions/1.json"} | {f"model/meshes/{h[:2]}/{h}.bin" for h in blobs}
    for file in set(after) - {"soundscape.json", "model/revisions/1.json"}:
        assert after[file] == before[file].replace(SPACE.encode(), OTHER.encode()).replace(
            source_id.encode(), new_id.encode()), file

    old, new = env.store.read_manifest(SPACE, source_id), env.store.read_manifest(OTHER, new_id)
    assert (new.layers, new.objects, new.stats) == (old.layers, old.objects, old.stats)
    assert new.materials == old.materials == [GLASS] and new.objects[0].material == "m-glass"
    assert (new.revision, new.parent_revision, new.project_id) == (1, None, new_id)
    assert new.source == old.source.model_copy(update={"kind": "import"})
    project = env.metadata.get_project(OTHER, new_id)
    assert (project["name"], project["save_revision"], project["model_revision"]) == ("Große Halle", 1, 1)
    assert (project["import_units"], project["import_up_axis"]) == ("cm", "y")
    assert project["model_bytes"] == sum(len(after[f]) for f in after if f.startswith("model/meshes/"))
    (row,) = env.metadata.list_project_revisions(new_id)
    assert (row["source_kind"], row["file_name"]) == ("import", "hall.obj")


def test_the_scene_keeps_everything_but_ids_and_marks_older_runs(env):
    source_id = env.project()
    job = env.upload(env.export(source_id), OTHER)
    env.run(job)
    expected = scene(OTHER, job["project_id"])
    expected["auth_token"] = ""
    sims = expected["simulation_configs"]
    sims[0]["simulated_revision"], sims[1]["simulated_revision"] = 1, MODEL_REVISION_NOT_IN_PROJECT
    sims[3]["simulated_version_id"], sims[4]["simulated_version_id"] = "1", str(MODEL_REVISION_NOT_IN_PROJECT)
    assert json.loads(env.files(job["project_id"], OTHER)["soundscape.json"]) == expected


def test_the_archive_holds_the_head_only_and_no_secret(env):
    source_id = env.project()
    (paths.project_dir(SPACE, source_id) / "audio" / "page.html").write_text("<script>", encoding="utf-8")
    (paths.project_dir(SPACE, source_id) / "soundscape.json.1.2.tmp").write_text("{", encoding="utf-8")
    archive = env.export(source_id)
    head = env.store.read_manifest(SPACE, source_id)
    with zipfile.ZipFile(archive) as z:
        names = set(z.namelist())
        content = b"".join(z.read(n) for n in names)
        header = json.loads(z.read("project.json"))
    assert {n for n in names if n.startswith("model/")} == {"model/revisions/2.json"} | {
        f"model/meshes/{o.mesh[:2]}/{o.mesh}.bin" for o in head.objects}
    assert {k: header[k] for k in ("format", "name", "model_revision")} == {
        "format": 1, "name": "Große Halle", "model_revision": 2}
    assert header["app_version"] and header["exported_at"]
    assert SPACE.encode() not in content and b"secret-token" not in content
    assert env.exported["skipped"] == ["audio/page.html"] and env.exported["n_skipped"] == 1
    assert env.exported["size_bytes"] == archive.stat().st_size
    assert not [p for p in (env.root / "exports").rglob("*.tmp")]


def test_a_project_without_model_or_scene(env):
    empty = env.metadata.create_project(SPACE, "Empty")["project_id"]
    for project_id in (empty, env.project(model=False)):
        job = env.upload(env.export(project_id))
        result = env.run(job)
        assert (result["status"], result["revision"], result["n_objects"]) == ("committed", None, 0)
        project = env.metadata.get_project(SPACE, job["project_id"])
        assert (project["model_revision"], project["save_revision"]) == (None, 1)
        assert set(env.files(job["project_id"])) == set(env.files(project_id))


def test_an_import_can_be_exported_again(env):
    first = env.upload(env.export(env.project()))
    env.run(first)
    second = env.upload(env.export(first["project_id"]))
    assert env.run(second)["status"] == "committed"
    sims = json.loads(env.files(second["project_id"])["soundscape.json"])["simulation_configs"]
    assert [s.get("simulated_revision") for s in sims[:2]] == [1, MODEL_REVISION_NOT_IN_PROJECT]


def _with_run(env, project_id: str, run: str, space_id: str) -> None:
    """A finished pyroomacoustics run ``run`` in the saved project: results, an IR, a grid, the card naming them."""
    folder = paths.project_dir(space_id, project_id)
    ir = f"sim_{run}_src_a_rcv_b.wav"
    url = f"/project-files/{space_id}/{project_id}/ir_files/{ir}"
    saved = json.loads((folder / "soundscape.json").read_text(encoding="utf-8"))
    saved["simulation_configs"][0].update(current_simulation_id=run,
                                          source_receiver_ir_mapping={"a": {"b": {"url": url, "filename": ir}}})
    (folder / "soundscape.json").write_text(json.dumps(saved), encoding="utf-8")
    (folder / f"simulation_{run}_results.json").write_text(
        json.dumps({"simulation_id": run, "ir_files": [ir]}), encoding="utf-8")
    (folder / "ir_files" / ir).write_bytes(b"IR")
    (folder / "grid_heatmaps" / run).mkdir(parents=True)
    (folder / "grid_heatmaps" / run / "grid_g.npz").write_bytes(b"grid")


def test_an_import_gives_every_run_a_new_id(env, tmp_path, monkeypatch):
    """A project file may name anyone's run id. The import renames each run (files, scene, results) to a fresh id,
    so loading the project makes the importer owner of its own copy only, and nobody's run is claimed."""
    from models.schemas import SoundscapeData
    from services import project_scene_service, simulation_owners

    monkeypatch.setattr(simulation_owners, "SIMULATION_OWNERS_DIR", str(tmp_path / "owners"))
    monkeypatch.setattr(simulation_owners, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
    victims = str(uuid.uuid4())
    simulation_owners.claim(victims, SPACE)
    crafted = env.project(OTHER)
    _with_run(env, crafted, victims, OTHER)
    job = env.upload(env.export(crafted, OTHER), OTHER)
    assert env.run(job)["status"] == "committed"

    files = env.files(job["project_id"], OTHER)
    assert not any(victims in name or victims.encode() in content for name, content in files.items())
    saved = json.loads(files["soundscape.json"])
    run = saved["simulation_configs"][0]["current_simulation_id"]
    assert uuid.UUID(run) and run != victims
    ir = f"sim_{run}_src_a_rcv_b.wav"
    assert json.loads(files[f"simulation_{run}_results.json"]) == {"simulation_id": run, "ir_files": [ir]}
    assert files[f"ir_files/{ir}"] == b"IR" and files[f"grid_heatmaps/{run}/grid_g.npz"] == b"grid"
    assert saved["simulation_configs"][0]["source_receiver_ir_mapping"]["a"]["b"]["url"].endswith(f"/ir_files/{ir}")

    folder = paths.project_dir(OTHER, job["project_id"])
    loaded = SoundscapeData(project_id=job["project_id"], simulation_configs=[
        {"id": "s1", "display_name": "Run", "type": "pyroomacoustics", "current_simulation_id": run}])
    project_scene_service._claim_saved_runs(OTHER, folder, loaded)
    assert simulation_owners.owns(run, OTHER)
    assert not simulation_owners.owns(victims, OTHER)


def test_runs_without_a_server_id_keep_their_names(env):
    """Only ids the server gives runs (uuid4) are renamed: other text that looks like a run name stays."""
    job = env.upload(env.export(env.project()))
    env.run(job)
    assert {"simulation_sim-1_results.json", "pffdtd_sim-2_results.json", "grid_heatmaps/sim-1/grid_g.npz"} <= set(
        env.files(job["project_id"]))


# ── export ───────────────────────────────────────────────────────────────
def test_export_refuses_what_an_import_would_refuse(env, monkeypatch):
    project_id = env.project()
    for limit, value in (("PROJECT_ARCHIVE_MAX_ENTRIES", 5), ("PROJECT_ARCHIVE_MAX_UNPACKED_BYTES", 1000),
                         ("PROJECT_ARCHIVE_MAX_BYTES", 1000), ("PROJECT_ARCHIVE_MAX_JSON_BYTES", 100)):
        with monkeypatch.context() as m:
            m.setattr(project_archive, limit, value)
            with pytest.raises(ProjectArchiveError):
                env.export(project_id)
    assert not [p for p in (env.root / "exports").rglob("*") if p.is_file()]


def test_export_starts_over_when_a_file_vanishes(env, monkeypatch):
    project_id = env.project()
    read, calls = env.store.read_manifest, []

    def read_manifest(*args):
        calls.append(args)
        if len(calls) == 1:
            (paths.project_dir(SPACE, project_id) / "ir_files" / "a_b.wav").unlink()
        return read(*args)

    monkeypatch.setattr(env.store, "read_manifest", read_manifest)
    with zipfile.ZipFile(env.export(project_id)) as z:
        assert "ir_files/a_b.wav" not in z.namelist() and z.testzip() is None
    assert len(calls) == 2


def test_a_damaged_mesh_is_not_exported(env):
    project_id = env.project()
    mesh = env.store.read_manifest(SPACE, project_id).objects[0].mesh
    paths.model_mesh_path(SPACE, project_id, mesh).write_bytes(b"x" * 10)
    with pytest.raises(ProjectArchiveError, match="damaged"):
        env.export(project_id)


def test_export_of_another_space(env):
    with pytest.raises(ProjectNotFoundError):
        env.export(env.project(OTHER), SPACE)


@pytest.mark.parametrize("name, expected", [
    ("Hall", "Hall.sibproj"), ("a/b\\c:d*?\"<>|\r\n", "a_b_c_d.sibproj"), ("../..", "project.sibproj"),
    ("CON", "_CON.sibproj"), ("  .. ", "project.sibproj"), ("Große Halle 好", "Große Halle 好.sibproj"),
])
def test_download_names(name, expected):
    assert project_archive.download_name(name) == expected


def test_path_helpers_refuse_other_ids():
    for bad in ("..", "a" * 31, "A" * 32, "a" * 32 + "\n", ""):
        for helper in (paths.export_path, paths.upload_project_path):
            with pytest.raises(ValueError):
                helper(SPACE, bad)
            with pytest.raises(ValueError):
                helper(bad, "a" * 32)


def test_an_unreadable_result_stays_behind_and_is_named(env, monkeypatch):
    monkeypatch.setattr(project_archive, "ATOMIC_JSON_RETRY_DELAY_S", 0)
    project_id = env.project()
    folder = paths.project_dir(SPACE, project_id)
    (folder / "analysis" / "half.json").write_text('{"a": [1, 2', encoding="utf-8")
    (folder / "pffdtd_x_results.json").write_text("", encoding="utf-8")
    job = env.upload(env.export(project_id))
    assert env.exported["skipped"] == ["analysis/half.json", "pffdtd_x_results.json"]
    assert env.run(job)["status"] == "committed"
    (folder / "soundscape.json").write_text("{", encoding="utf-8")
    with pytest.raises(ProjectArchiveError, match="scene"):
        env.export(project_id)


def test_the_limits_count_the_manifest_and_the_file_list(env, monkeypatch):
    archive = env.export(env.project())
    with zipfile.ZipFile(archive) as z:
        total, directory = sum(i.file_size for i in z.infolist()), archive.stat().st_size - z.start_dir
    project_id = env.metadata.list_projects(SPACE)[0]["project_id"]
    for limit, value in (("PROJECT_ARCHIVE_MAX_UNPACKED_BYTES", total), ("PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES", directory)):
        with monkeypatch.context() as m:
            m.setattr(project_archive, limit, value + 100)
            env.export(project_id)
            m.setattr(project_archive, limit, value - 100)
            with pytest.raises(ProjectArchiveError, match="too large"):
                env.export(project_id)


def test_both_jobs_need_a_free_disk(env, monkeypatch):
    project_id = env.project()
    job = env.upload(env.export(project_id))
    before = env.data_files()
    size = sum(len(c) for c in env.files(project_id).values())
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", lambda: 20 * GB + size // 2)
    for work in (lambda: env.export(project_id), lambda: env.run(job)):
        with pytest.raises(upload_sessions.DiskFullError):
            work()
    assert env.data_files() == before


# ── import: refusals ─────────────────────────────────────────────────────
class Archive:
    """The entries of a good archive, to be spoiled and written again."""

    def __init__(self, env: Env):
        self.env = env
        with zipfile.ZipFile(env.export(env.project())) as z:
            self.entries: list[tuple[zipfile.ZipInfo | str, bytes]] = [(n, z.read(n)) for n in z.namelist()]
        self.before = env.data_files()

    def get(self, name: str) -> bytes:
        return next(content for entry, content in self.entries if entry == name)

    def set(self, name: str, content: bytes) -> None:
        self.entries = [(n, c) for n, c in self.entries if n != name] + [(name, content)]

    def edit_json(self, entry: str, /, **changes) -> None:
        self.set(entry, json.dumps({**json.loads(self.get(entry)), **changes}).encode())

    def mesh_name(self) -> str:
        return next(n for n, _ in self.entries if n.startswith("model/meshes/"))

    def write(self, deflated=()) -> Path:
        file = self.env.root / "spoiled.sibproj"
        with zipfile.ZipFile(file, "w") as z:
            for entry, content in self.entries:
                z.writestr(entry, content, zipfile.ZIP_DEFLATED if entry in deflated else zipfile.ZIP_STORED)
        return file

    def refused(self, match: str, file: Path | None = None) -> None:
        job = self.env.upload(file or self.write())
        with pytest.raises(ProjectArchiveError, match=match):
            self.env.run(job)
        assert self.env.data_files() == self.before
        assert self.env.metadata.get_project(SPACE, job["project_id"]) is None
        assert not paths.project_dir(SPACE, job["project_id"]).exists()
        assert not (self.env.root / "evil.wav").exists()


@pytest.fixture
def archive(env):
    return Archive(env)


def test_the_rewritten_archive_is_accepted(env, archive):
    """Otherwise the refusals below would prove nothing."""
    archive.entries.insert(0, ("audio/", b""))  # a folder entry, as other zip programs write them
    assert env.run(env.upload(archive.write()))["status"] == "committed"


def test_an_archive_exported_before_project_id_imports(env, archive):
    """A .sibproj written before S5.1 names the project ``model_id`` in soundscape.json; format 1 is unchanged."""
    old_scene = (Path(__file__).parent / "fixtures" / "soundscape_before_project_id.json").read_text(encoding="utf-8")
    archive.set("soundscape.json", old_scene.replace("@@project@@", "@@sib-project@@").encode())
    job = env.upload(archive.write())
    assert env.run(job)["status"] == "committed"
    loaded = ProjectSceneService(env.metadata).read(SPACE, job["project_id"])
    assert loaded is not None and loaded.project_id == job["project_id"]


@pytest.mark.parametrize("name", [
    "../evil.wav", "audio/../../evil.wav", "audio/../evil.wav", "/audio/evil.wav", "C:/evil.wav", "C:evil.wav",
    "//host/share/evil.wav", "audio/./evil.wav", "audio//evil.wav", "audio/evil.wav:stream", "audio/evil.wav.",
    "audio/evil.wav ", "audio/CON.wav", "audio/nul .wav", "audio/e\x01vil.wav", "audio/" + "e" * 300 + ".wav",
])
def test_unsafe_paths(archive, name):
    archive.entries.append((zipfile.ZipInfo(name), b"x"))
    archive.refused("unsafe")


def test_backslashes_in_a_path(archive):
    archive.entries.append(("audio/..#evil.wav", b"x"))
    file = archive.write()
    file.write_bytes(file.read_bytes().replace(b"audio/..#evil.wav", b"audio/..\\evil.wav"))
    archive.refused("unsafe", file)


def test_symlinks_and_devices(archive):
    good = list(archive.entries)
    for kind in (stat.S_IFLNK, stat.S_IFIFO, stat.S_IFCHR):
        link = zipfile.ZipInfo("audio/link.wav")
        link.create_system, link.external_attr = 3, (kind | 0o777) << 16
        archive.entries = [*good, (link, b"../../../app.db")]
        archive.refused("unsafe")


@pytest.mark.parametrize("name", [
    "evil.exe", "notes.txt", "audio/page.html", "audio/image.svg", "audio/deep/a.wav", "audio", "secrets/a.wav",
    "analysis/a.wav", "grid_heatmaps/a.json", "evil_results.json", "model/source/latest.obj", "model/x.json",
    "model/revisions/1.json", "model/meshes/00/" + "0" * 32 + ".bin", "project.json/x.json",
])
def test_unexpected_entries(archive, name):
    archive.entries.append((name, b"{}"))
    archive.refused("does not belong")


def test_two_entries_for_one_file(archive):
    archive.entries.append(("audio/SILENCE.wav", b"x"))  # the same file on Windows
    archive.refused("twice")


@pytest.mark.parametrize("limit, value, match", [
    ("PROJECT_ARCHIVE_MAX_BYTES", 100, "limit"), ("PROJECT_ARCHIVE_MAX_UNPACKED_BYTES", 10_000, "limit"),
    ("PROJECT_ARCHIVE_MAX_ENTRIES", 5, "limit"), ("PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES", 100, "limit"),
    ("PROJECT_ARCHIVE_MAX_JSON_BYTES", 50, "limit"), ("MODEL_MAX_OBJECTS", 2, "limit"),
    ("MODEL_MAX_TRIANGLES", 5, "limit"),
])
def test_size_limits(archive, monkeypatch, limit, value, match):
    archive.set("audio/silence.wav", os.urandom(1000))
    monkeypatch.setattr(project_archive_reader, limit, value)
    archive.refused(match)


def test_a_zip_bomb(archive):
    archive.set("audio/silence.wav", bytes(20 * 1024**2))  # deflated about 1000 : 1
    archive.refused("compressed", archive.write(deflated=["audio/silence.wav"]))


def test_a_lying_size_does_not_unpack_more_than_announced(archive):
    archive.set("audio/bomb.wav", bytes(1024**2 - 1))
    file = archive.write(deflated=["audio/bomb.wav"])
    content = bytearray(file.read_bytes())
    with zipfile.ZipFile(file) as z:
        z_info = z.getinfo("audio/bomb.wav")
        directory = content.index(b"PK\x01\x02", z.start_dir)
    while content[directory + 46:directory + 46 + len("audio/bomb.wav")] != b"audio/bomb.wav":
        directory = content.index(b"PK\x01\x02", directory + 4)
    for offset in (z_info.header_offset + 22, directory + 24):
        struct.pack_into("<I", content, offset, 10)
    file.write_bytes(content)
    archive.refused("damaged", file)


def test_encrypted_or_exotic_entries(archive):
    file = archive.env.root / "spoiled.sibproj"
    with zipfile.ZipFile(file, "w", zipfile.ZIP_LZMA) as z:
        for entry, content in archive.entries:
            z.writestr(entry, content)
    archive.refused("compression", file)


@pytest.mark.parametrize("changes, match", [
    ({"format": 2}, "newer version"), ({"format": 0}, "not a project file"), ({"format": "1"}, "not a project file"),
    ({"format": True}, "not a project file"), ({"format": None}, "not a project file"),
    ({"name": ""}, "project.json"), ({"name": "x" * 201}, "project.json"), ({"model_revision": 0}, "project.json"),
    ({"import_units": "parsec"}, "project.json"), ({"import_up_axis": "x"}, "project.json"),
    ({"model_revision": 3}, "does not belong"), ({"model_revision": None}, "does not belong"),
])
def test_the_header_is_checked(archive, changes, match):
    archive.edit_json("project.json", **changes)
    archive.refused(match)


@pytest.mark.parametrize("content", [b"", b"[]", b"{", b"\xff\xfe", b"[" * 200_000],
                         ids=["empty", "list", "cut off", "no text", "deep"])
@pytest.mark.parametrize("name", ["project.json", "soundscape.json", "model/revisions/2.json"])
def test_json_that_is_not_an_object(archive, name, content):
    archive.set(name, content)
    archive.refused("project file|cannot be read")


def test_a_header_or_manifest_that_is_missing(archive):
    entries = archive.entries
    archive.entries = [e for e in entries if e[0] != "project.json"]
    archive.refused("not a project file")
    archive.entries = [e for e in entries if e[0] != "model/revisions/2.json"]
    archive.refused("missing")


def test_files_that_are_no_zip(env, archive):
    file = env.root / "spoiled.sibproj"
    for content in (b"", b"PK", b"hello" * 1000, archive.write().read_bytes()[:-200]):
        file.write_bytes(content)
        archive.refused("not a project file", file)


def test_a_mesh_that_was_changed(archive):
    name = archive.mesh_name()
    content = bytearray(archive.get(name))
    content[20] ^= 1
    archive.set(name, bytes(content))
    archive.refused("damaged")


def test_a_mesh_of_another_size_than_the_manifest_says(archive):
    archive.set(archive.mesh_name(), b"SBM1")
    archive.refused("damaged")


def test_a_mesh_that_is_missing(archive):
    name = archive.mesh_name()
    archive.entries = [e for e in archive.entries if e[0] != name]
    archive.refused("missing")


def test_a_manifest_that_does_not_fit_its_content(archive):
    manifest = json.loads(archive.get("model/revisions/2.json"))
    good = list(archive.entries)
    doubled = [manifest["objects"][0], *manifest["objects"]]
    for changes in ({"revision": 3}, {"format": 2}, {"layers": []}, {"objects": doubled}, {"source": {}}):
        archive.entries = list(good)
        archive.edit_json("model/revisions/2.json", **changes)
        archive.refused("model in this project file")


def test_a_failed_copy_leaves_nothing(env, archive, monkeypatch):
    job = env.upload(archive.write())

    def full_disk(*_, **__):
        raise OSError("No space left on device")

    monkeypatch.setattr(ModelStore, "commit", full_disk)
    with pytest.raises(OSError):
        env.run(job)
    assert env.data_files() == archive.before
    assert env.metadata.get_project(SPACE, job["project_id"]) is None


def test_a_kill_while_copying_leaves_nothing_in_the_data_folder(env, archive, monkeypatch):
    copy, copied = project_archive_reader.shutil.copyfile, []

    def killed(source, target):
        copied.append(copy(source, target))
        assert env.data_files() == archive.before and not paths.project_dir(SPACE, job["project_id"]).exists()

    job = env.upload(archive.write())
    with monkeypatch.context() as m:
        m.setattr(project_archive_reader.shutil, "copyfile", killed)
        env.run(job)
    assert len(copied) > 5


def test_the_space_id_is_filled_into_urls_only(env, archive):
    """Anywhere else it could end up on the screen, or in a share link."""
    tokens = "@@sib-space@@/@@sib-project@@"
    archive.edit_json("soundscape.json", model_name=f"Hall {tokens}", extra={"audioUrl": f"/x/{tokens}/a.wav"})
    archive.set("analysis/a.json", json.dumps({"name": tokens, "url": tokens}).encode())
    job = env.upload(archive.write())
    env.run(job)
    files, ids = env.files(job["project_id"]), f"{SPACE}/{job['project_id']}"
    saved = json.loads(files["soundscape.json"])
    assert SPACE not in saved["model_name"] and saved["extra"]["audioUrl"] == f"/x/{ids}/a.wav"
    found = json.loads(files["analysis/a.json"])
    assert SPACE not in found["name"] and found["url"] == ids


# ── needs_space and repeated jobs ────────────────────────────────────────
def test_needs_space_then_retry_without_unpacking_again(env, archive, monkeypatch):
    used = env.metadata.space_model_bytes(SPACE)
    job = env.upload(archive.write())
    result = env.run(job, limit_bytes=used + 10)
    needed = result.pop("needed_bytes")
    assert result == {"status": "needs_space", "project_id": job["project_id"], "upload_id": job["upload_id"],
                      "used_bytes": used, "limit_bytes": used + 10}
    assert env.data_files() == archive.before and len(env.metadata.list_projects(SPACE)) == 1

    def fail(*_):
        raise AssertionError("unpacked again")

    monkeypatch.setattr(worker, "read_archive", fail)
    assert env.run(job, limit_bytes=used + needed - 1)["status"] == "needs_space"
    assert env.run(job, limit_bytes=used + needed)["status"] == "committed"
    assert env.metadata.space_model_bytes(SPACE) == used + needed
    assert "audio/silence.wav" in env.files(job["project_id"])
    assert not paths.upload_dir(SPACE, job["upload_id"]).exists()


def test_a_retry_after_the_janitor_took_a_part_unpacks_again(env, archive):
    job = env.upload(archive.write())
    env.run(job, limit_bytes=1)
    folder = paths.upload_dir(SPACE, job["upload_id"])
    next(p for p in folder.rglob("*") if p.is_file() and p.parent != folder).unlink()
    assert env.run(job)["status"] == "committed"
    assert "soundscape.json" in env.files(job["project_id"]) and "audio/silence.wav" in env.files(job["project_id"])


def test_the_limit_reached_between_check_and_commit(env, archive, monkeypatch):
    job = env.upload(archive.write())
    with monkeypatch.context() as m:
        m.setattr(ModelStore, "check_not_full", lambda *_: None)
        assert env.run(job, limit_bytes=1)["status"] == "needs_space"
    assert env.data_files() == archive.before
    assert env.metadata.get_project(SPACE, job["project_id"]) is None
    assert env.run(job)["status"] == "committed"


def test_a_job_that_was_killed_runs_again(env, archive, monkeypatch):
    job = env.upload(archive.write())
    project_id = job["project_id"]
    # killed before the commit: files and a row without a model
    stale = paths.project_dir(SPACE, project_id) / "audio" / "stale.wav"
    stale.parent.mkdir(parents=True)
    stale.write_bytes(b"x")
    env.metadata.create_project(SPACE, "Half", project_id=project_id)
    # ... and, the second time, after it but before the upload was removed
    remove, upload = worker.shutil.rmtree, paths.upload_dir(SPACE, job["upload_id"])
    with monkeypatch.context() as m:
        m.setattr(worker.shutil, "rmtree", lambda path, **k: None if path == upload else remove(path, **k))
        first = env.run(job)
    assert first["status"] == "committed"
    assert upload.exists() and not stale.exists()
    assert env.run(job) == first
    assert len(env.metadata.list_project_revisions(project_id)) == 1
    assert len([p for p in env.metadata.list_projects(SPACE) if p["project_id"] == project_id]) == 1


def test_an_expired_upload(env, archive):
    job = env.upload(archive.write())
    paths.upload_project_path(SPACE, job["upload_id"]).unlink()
    with pytest.raises(ProjectArchiveError, match="no longer"):
        env.run(job)


# ── the jobs, in a spawned process ───────────────────────────────────────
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
    # Imported here only: it loads TensorFlow, which aborts pytest on Linux when a later test file loads torch.
    from workers.cpu_runner import CpuRunner

    use_root(Path(root))
    worker.ProjectEvents = quiet_events
    target, resolved = CpuRunner._resolve(None, SimpleNamespace(payload={"variant": variant, "kwargs": kwargs}))
    target(**resolved, progress_file=progress_file, result_file=result_file)


def _run_job(env, job_type: str, kwargs: dict) -> FakeJobStore:
    jobs = FakeJobStore()
    files = {k: str(env.root / "job" / f"{k}.json") for k in ("progress_file", "result_file")}
    run_subprocess_job(
        jobs, SimpleNamespace(should_stop=lambda job_id: False), "test",
        SimpleNamespace(job_id="j", type=job_type, payload={}, session_id=SPACE), _child,
        {"root": str(env.root), "variant": job_type, "kwargs": kwargs, **files}, *files.values())
    return jobs


@pytest.mark.usefixtures("redis_for_child_processes")
def test_both_variants_in_spawned_processes(env):
    assert JOB_TYPE_QUEUE[JOB_TYPE_PROJECT_EXPORT] == JOB_TYPE_QUEUE[JOB_TYPE_PROJECT_IMPORT] == QUEUE_CPU_LIGHT
    export_id = uuid.uuid4().hex
    exported = _run_job(env, JOB_TYPE_PROJECT_EXPORT, {
        "space_id": SPACE, "project_id": env.project(), "export_id": export_id})
    assert exported.error is None and exported.result["export_id"] == export_id
    assert exported.result["file_name"] == "Große Halle.sibproj"
    job = env.upload(paths.export_path(SPACE, export_id))
    imported = _run_job(env, JOB_TYPE_PROJECT_IMPORT, job)
    assert imported.error is None and imported.result["status"] == "committed"
    assert env.store.read_manifest(SPACE, job["project_id"]).stats.n_objects == 3

    broken = env.root / "broken.sibproj"
    broken.write_bytes(b"nothing")
    failed = _run_job(env, JOB_TYPE_PROJECT_IMPORT, env.upload(broken))
    assert failed.result is None and "not a project file" in failed.error


def test_progress_rises(env):
    values = []
    project_id, export_id = env.project(), uuid.uuid4().hex
    project_archive.export_project(
        env.metadata, env.store, SPACE, project_id, export_id, lambda value, _: values.append(value))
    assert values == sorted(values) and 0 < values[0] < values[-1] <= 100
    values.clear()
    worker.import_project(env.metadata, env.store, **env.upload(paths.export_path(SPACE, export_id)),
                          progress=lambda value, _: values.append(value))
    assert values == sorted(values) and 0 < values[0] < values[-1] <= 100


# ── routes ───────────────────────────────────────────────────────────────
class Api:
    """The routes with fakeredis as the queue, and the stand-in for the CPU worker."""

    def __init__(self, env: Env):
        self.env = env
        server = fakeredis.FakeServer()
        self.queue = WorkerJobStore(client=fakeredis.FakeRedis(server=server, decode_responses=True))
        jobs = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=server, decode_responses=True))
        projects.init_projects_router(
            ProjectService(env.metadata, env.store, quiet_events()), env.store,
            UploadSessions(env.metadata, env.store, jobs), quiet_events(),
            ModelVersionImpactService(model_store=env.store))
        archive_routes.init_project_archive_router(ProjectExports(env.metadata, jobs))
        self.app = FastAPI()
        self.app.add_middleware(session.SessionMiddleware)
        self.app.include_router(projects.router)
        self.app.include_router(archive_routes.router)

    def space(self, cookie: str) -> str:
        return self.env.metadata.ensure_space_id(
            self.env.metadata.get_or_create_user(f"anon+{cookie}@local")["user_hash"])

    def work(self, variant: str) -> dict:
        job = self.queue.lease([QUEUE_CPU_LIGHT], timeout=1)
        assert job is not None and job.payload["variant"] == variant == job.type
        files = {name: str(self.env.root / f"{name}.json") for name in ("progress_file", "result_file")}
        run = {"project_export": worker.run_project_export, "project_import": worker.run_project_import}[variant]
        run(**job.payload["kwargs"], **files)
        outcome = json.loads((self.env.root / "result_file.json").read_text(encoding="utf-8"))
        assert outcome["type"] == "done", outcome
        self.queue.complete(job.job_id, outcome["result"])
        return outcome["result"]


@pytest.fixture
def api(env, monkeypatch):
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    monkeypatch.setattr(session, "metadata_store", env.metadata)
    monkeypatch.setattr(worker, "ProjectEvents", quiet_events)
    api = Api(env)
    monkeypatch.setattr(worker, "open_model_store", partial(open_model_store, jobs=api.queue))
    return api


@pytest.fixture
def alice(api):
    with TestClient(api.app, cookies={session.SESSION_COOKIE: "alice"}) as client:
        yield client


@pytest.fixture
def bob(api, alice):
    return TestClient(api.app, cookies={session.SESSION_COOKIE: "bob"})


def test_export_and_import_over_the_api(env, api, alice, bob, monkeypatch):
    project_id = env.project(api.space("alice"), 'Hall "1"/2 好')
    queued = alice.post(f"/api/projects/{project_id}/export")
    assert queued.status_code == 200 and set(queued.json()) == {"job_id", "position", "total"}
    result = api.work("project_export")

    url = f"/api/projects/exports/{result['export_id']}"
    download = alice.get(url)
    assert download.status_code == 200 and len(download.content) == result["size_bytes"]
    assert "attachment" in download.headers["content-disposition"]
    assert "Hall%20_1__2%20%E5%A5%BD.sibproj" in download.headers["content-disposition"]
    assert bob.get(url).status_code == 404
    for bad in ("0" * 32, "x", "..%5c..%5cx"):
        assert alice.get(f"/api/projects/exports/{bad}").status_code == 404

    content = download.content
    start = {"kind": "project", "file_name": "Mine.SIBPROJ", "size": len(content)}
    upload = alice.post("/api/uploads", json=start).json()
    assert upload["n_parts"] == 1
    path = f"/api/uploads/{upload['upload_id']}"
    assert alice.put(f"{path}/parts/0", content=content).status_code == 200
    done = alice.post(f"{path}/complete").json()
    # the id is known at once, the project exists when the job is done
    assert done["project_id"] != project_id and alice.get("/api/projects").json()[0]["project_id"] == project_id
    with monkeypatch.context() as m:
        m.setattr(worker, "open_model_store", partial(open_model_store, jobs=api.queue, limit_bytes=1))
        assert api.work("project_import")["status"] == "needs_space"
    assert len(alice.get("/api/projects").json()) == 1
    again = alice.post(f"{path}/complete").json()
    assert again["project_id"] == done["project_id"] and again["job_id"] != done["job_id"]
    assert api.work("project_import")["status"] == "committed"
    assert alice.get(path).status_code == 404
    assert alice.get(f"/api/projects/{done['project_id']}/model").json()["source"]["kind"] == "import"


def test_export_of_a_project_in_another_space(env, api, alice, bob):
    project_id = env.project(api.space("alice"))
    assert bob.post(f"/api/projects/{project_id}/export").status_code == 404
    assert alice.post("/api/projects/nonsense/export").status_code == 404
    assert api.queue.lease([QUEUE_CPU_LIGHT], timeout=1) is None


def test_export_needs_a_free_disk(env, api, alice, monkeypatch):
    project_id = env.project(api.space("alice"))
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", lambda: 19 * GB)
    assert alice.post(f"/api/projects/{project_id}/export").status_code == 503


def test_project_uploads_are_checked_at_the_start(alice):
    def start(status, **changes):
        body = {"kind": "project", "file_name": "a.sibproj", "size": 5, **changes}
        assert alice.post("/api/uploads", json=body).status_code == status

    start(201)
    start(415, file_name="a.zip")
    start(415, file_name="a.obj")
    start(415, kind="model")
    start(201, size=PROJECT_ARCHIVE_MAX_BYTES)
    start(413, size=PROJECT_ARCHIVE_MAX_BYTES + 1)
    start(422, project_id="0" * 16)  # an import always makes a new project
