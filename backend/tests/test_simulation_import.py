# backend/tests/test_simulation_import.py
"""Simulation bundles of compas_acoustics: the checked read of the .zip, the IRs it puts into a project, the upload kind
``simulation`` and its job (docs/plans/2026-12-15-simulation-exchange.md)."""

import json
import math
import uuid
from pathlib import Path
from types import SimpleNamespace

import fakeredis
import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from config.constants import (
    CA_TO_APP_LEVEL_SCALE,
    JOB_TYPE_QUEUE,
    JOB_TYPE_SIMULATION_IMPORT,
    PROJECT_IR_SUBDIR,
    QUEUE_CPU_LIGHT,
)
from models.schemas import SimulationImportResult
from routers import projects
from services import paths, simulation_import, simulation_import_worker, upload_sessions
from services.job_store import AsyncJobStore, WorkerJobStore
from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from services.model_version_impact_service import ModelVersionImpactService
from services.model_versions import ProjectNotFoundError
from services.project_events import ProjectEvents
from services.project_service import ProjectService
from services.simulation_import import SimulationImportError
from services.upload_sessions import UploadSessions
from tests.fixtures.simulation_bundle import FACTOR, FS, bundle_entries, bundle_manifest, response, wav_bytes, write_bundle
from workers._subprocess_common import run_subprocess_job

SPACE = "a" * 32
GB = 1024**3


def use_root(root: Path) -> None:
    paths.PROJECTS_DATA_DIR = str(root / "projects")
    paths.TEMP_UPLOADS_DIR = str(root / "uploads")
    MetadataStore.__init__.__defaults__ = (str(root / "app.db"),)
    upload_sessions.free_disk_bytes = lambda: 100 * GB


class Env:
    def __init__(self, root: Path):
        self.root = root
        self.metadata = MetadataStore()
        self.metadata.init_db()

    def project(self, space_id=SPACE) -> str:
        return self.metadata.create_project(space_id, "Hall")["project_id"]

    def upload(self, project_id: str, entries=None, prefix="", space_id=SPACE) -> dict:
        """The arguments of an import job for this bundle, as the upload leaves it."""
        upload_id = uuid.uuid4().hex
        path = paths.upload_simulation_path(space_id, upload_id)
        path.parent.mkdir(parents=True)
        write_bundle(path, entries, prefix)
        return {"space_id": space_id, "project_id": project_id, "upload_id": upload_id, "file_name": "hall.zip"}

    def run(self, job: dict) -> SimulationImportResult:
        progress = []
        result = simulation_import.import_simulation(
            self.metadata, **job, progress=lambda value, text: progress.append(value))
        assert progress == sorted(progress) and progress[-1] <= 100
        return SimulationImportResult(**result)

    def ir_files(self, project_id: str, space_id=SPACE) -> dict[str, Path]:
        folder = paths.project_dir(space_id, project_id) / PROJECT_IR_SUBDIR
        return {p.name: p for p in folder.glob("*")} if folder.is_dir() else {}


@pytest.fixture
def env(tmp_path, monkeypatch):
    for name in ("PROJECTS_DATA_DIR", "TEMP_UPLOADS_DIR"):
        monkeypatch.setattr(paths, name, "")
    monkeypatch.setattr(MetadataStore.__init__, "__defaults__", ("",))
    monkeypatch.setattr(upload_sessions, "free_disk_bytes", None)
    use_root(tmp_path)
    e = Env(tmp_path)
    yield e
    e.metadata.close()


def refused(env, job, match):
    """The import fails with ``match`` and leaves no IR in the project."""
    with pytest.raises(SimulationImportError, match=match):
        env.run(job)
    assert env.ir_files(job["project_id"]) == {}


# ── a valid bundle ───────────────────────────────────────────────────────
def test_a_bundle_becomes_irs_of_the_project(env):
    project_id = env.project()
    job = env.upload(project_id)
    result = env.run(job)

    assert result.project_id == project_id and result.import_id == job["upload_id"]
    assert result.bundle.name == "Hall test" and result.bundle.method == "ambisonics"
    assert [m.name for m in result.bundle.materials] == ["Concrete", "Wood panel"]
    assert result.bundle.objects[0].external_id == "6f1c2a8e-0b1d-4c55-9f8e-1a2b3c4d5e6f"
    assert result.warnings == []

    by_pair = {(p.source_id, p.receiver_id): p.ir for p in result.irs}
    assert set(by_pair) == {("S1", "R1"), ("S1", "R2")}
    mono, foa = by_pair[("S1", "R1")], by_pair[("S1", "R2")]
    assert (mono.format, mono.channels, mono.sample_rate) == ("mono", 1, FS)
    assert (foa.format, foa.channels) == ("foa", 4)
    assert (foa.channel_ordering, foa.normalization_convention) == ("ACN", "SN3D")
    assert mono.name == "Speaker - Seat 1"

    files = env.ir_files(project_id)
    assert set(files) == {mono.filename, foa.filename}
    for ir in (mono, foa):
        assert ir.filename.startswith(f"simimport_{job['upload_id'][:8]}_") and ir.filename.endswith(".wav")
        assert ir.id == ir.filename[: -len(".wav")]
        assert ir.url == f"/project-files/{SPACE}/{project_id}/{PROJECT_IR_SUBDIR}/{ir.filename}"
        assert ir.file_size == files[ir.filename].stat().st_size
        assert sf.info(str(files[ir.filename])).subtype == "FLOAT"
        # measured on import, at the level of the simulation
        assert ir.acoustic_parameters["t30"] == pytest.approx(0.5, rel=0.3)
        assert ir.acoustic_parameters_bands["frequency_bands"]

    # stored at the app's level: the WAV times the sidecar's factor times CA_TO_APP_LEVEL_SCALE
    stored, fs = sf.read(str(files[mono.filename]), always_2d=True)
    assert fs == FS
    assert np.max(np.abs(stored)) == pytest.approx(FACTOR * CA_TO_APP_LEVEL_SCALE, rel=1e-5)
    assert not paths.upload_dir(SPACE, job["upload_id"]).exists()  # the upload is gone once imported


def test_a_bundle_without_responses_brings_its_settings(env):
    manifest = bundle_manifest()
    manifest["responses"] = []
    result = env.run(env.upload(env.project(), bundle_entries(manifest)))
    assert result.irs == [] and len(result.bundle.receivers) == 2 and result.bundle.settings["n_rays"] == 5000


def test_positions_arrive_in_metres_and_z_up(env):
    manifest = bundle_manifest()
    manifest["length_unit"], manifest["up_axis"] = "mm", "y"
    manifest["sources"][0]["position"] = [1000.0, 1500.0, -2000.0]  # y up: height 1.5 m
    result = env.run(env.upload(env.project(), bundle_entries(manifest)))
    assert result.bundle.sources[0].position == pytest.approx([1.0, 2.0, 1.5])
    assert (result.bundle.length_unit, result.bundle.up_axis) == ("m", "z")


def test_a_zipped_bundle_folder_is_read(env):
    result = env.run(env.upload(env.project(), prefix="Hall test/"))
    assert len(result.irs) == 2


def test_n3d_is_stored_as_sn3d(env):
    manifest = bundle_manifest()
    manifest["responses"][1]["normalization"] = "n3d"
    entries = bundle_entries(manifest)
    project_id = env.project()
    result = env.run(env.upload(project_id, entries))
    foa = next(p.ir for p in result.irs if p.receiver_id == "R2")
    stored, _ = sf.read(str(env.ir_files(project_id)[foa.filename]), always_2d=True)
    original = response(4, seed=1).astype(np.float64) * FACTOR * CA_TO_APP_LEVEL_SCALE
    n = len(stored) // 2  # before the fade-out of the trimmed end
    assert np.allclose(stored[:n, 0], original[:n, 0], atol=1e-5)
    assert np.allclose(stored[:n, 1:], original[:n, 1:] / math.sqrt(3), atol=1e-5)


def test_without_level_the_wavs_are_taken_as_they_are(env):
    """No gain_to_raw (a bundle of another writer) and no sidecar: the level is unknown."""
    manifest = bundle_manifest()
    for item in manifest["responses"]:
        del item["gain_to_raw"]
    project_id = env.project()
    result = env.run(env.upload(project_id, bundle_entries(manifest, sidecars=False)))
    assert len(result.irs) == 2 and len(result.warnings) == 1 and "level" in result.warnings[0]
    mono = next(p.ir for p in result.irs if p.receiver_id == "R1")
    stored, _ = sf.read(str(env.ir_files(project_id)[mono.filename]))
    assert np.max(np.abs(stored)) == pytest.approx(1.0, rel=1e-5)


def test_gain_to_raw_gives_the_level_without_sidecars(env):
    """The level comes from simulation.json: the sidecars are not needed, and their factor is never applied twice."""
    manifest = bundle_manifest()
    manifest["responses"][1]["gain_to_raw"] = FACTOR / 4  # the second pair was simulated 12 dB quieter
    for sidecars in (False, True):
        project_id = env.project()
        result = env.run(env.upload(project_id, bundle_entries(manifest, sidecars=sidecars)))
        assert result.warnings == []
        peaks = {}
        for pair in result.irs:
            stored, _ = sf.read(str(env.ir_files(project_id)[pair.ir.filename]), always_2d=True)
            peaks[pair.receiver_id] = np.max(np.abs(stored))
            assert pair.ir.acoustic_parameters["t30"] == pytest.approx(0.5, rel=0.3)
        assert peaks["R1"] == pytest.approx(FACTOR * CA_TO_APP_LEVEL_SCALE, rel=1e-5)
        assert peaks["R2"] == pytest.approx(FACTOR / 4 * CA_TO_APP_LEVEL_SCALE, rel=1e-4)


def test_a_level_that_is_not_on_the_package_scale(env):
    """A bundle whose run was not at compas_acoustics' package scale: the raw level is kept as it is."""
    manifest = bundle_manifest()
    manifest["settings"].pop("scale")
    project_id = env.project()
    result = env.run(env.upload(project_id, bundle_entries(manifest, sidecars=False)))
    mono = next(p.ir for p in result.irs if p.receiver_id == "R1")
    stored, _ = sf.read(str(env.ir_files(project_id)[mono.filename]))
    assert np.max(np.abs(stored)) == pytest.approx(FACTOR, rel=1e-5)


def test_a_scene_exported_without_responses(env):
    """CA writes method null and settings {} when nothing was simulated."""
    manifest = bundle_manifest()
    manifest.update(method=None, settings={}, responses=[])
    result = env.run(env.upload(env.project(), bundle_entries(manifest)))
    assert result.irs == [] and result.bundle.method is None and len(result.bundle.sources) == 1


def test_unknown_fields_are_ignored(env):
    manifest = bundle_manifest()
    manifest["future"] = {"x": 1}
    manifest["sources"][0]["directivity"] = "cardioid"
    assert len(env.run(env.upload(env.project(), bundle_entries(manifest))).irs) == 2


def test_ids_become_safe_file_names(env):
    manifest = bundle_manifest()
    manifest["sources"][0]["id"] = "../S 1\\x"
    for item in manifest["responses"]:
        item["source_id"] = "../S 1\\x"
    project_id = env.project()
    result = env.run(env.upload(project_id, bundle_entries(manifest)))
    assert {p.source_id for p in result.irs} == {"../S 1\\x"}
    assert all(name.startswith("simimport_") and "/" not in name and ".." not in name
               for name in env.ir_files(project_id))


def test_a_second_run_of_the_job_gives_the_same_files(env):
    project_id = env.project()
    job = env.upload(project_id)
    path = paths.upload_simulation_path(SPACE, job["upload_id"])
    content = path.read_bytes()
    first = env.run(job)
    path.parent.mkdir(parents=True)
    path.write_bytes(content)
    second = env.run(job)
    assert [p.ir.filename for p in first.irs] == [p.ir.filename for p in second.irs]
    assert len(env.ir_files(project_id)) == 2


# ── refusals ─────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name", ["../evil.wav", "/abs.wav", "irs/../../x.wav", "C:/x.wav", "irs\\..\\x.wav"])
def test_unsafe_entries(env, name):
    entries = bundle_entries()
    entries[name] = b"x"
    refused(env, env.upload(env.project(), entries), "unsafe")


@pytest.mark.parametrize("file", ["../S1__R1.wav", "simulation.json", "irs/missing.wav", "irs/sub/S1__R1.wav"])
def test_a_response_must_be_a_wav_of_the_irs_folder(env, file):
    manifest = bundle_manifest()
    manifest["responses"][0]["file"] = file
    entries = bundle_entries()
    entries["simulation.json"] = json.dumps(manifest).encode()
    refused(env, env.upload(env.project(), entries), "response")


@pytest.mark.parametrize("change, match", [
    ({"channels": 2}, "2 channels"),
    ({"sample_rate": 44_100}, "44100 Hz"),
])
def test_a_wav_that_does_not_match_the_manifest(env, change, match):
    manifest = bundle_manifest()
    entries = bundle_entries(manifest)
    manifest["responses"][0].update(change)
    entries["simulation.json"] = json.dumps(manifest).encode()
    refused(env, env.upload(env.project(), entries), match)


def test_a_wav_that_cannot_be_read(env):
    entries = bundle_entries()
    entries["irs/S1__R2.wav"] = b"RIFF nonsense"
    refused(env, env.upload(env.project(), entries), "S1__R2.wav")


def test_an_unsupported_channel_count(env):
    manifest = bundle_manifest()
    manifest["responses"][1]["channels"] = 3
    entries = bundle_entries(manifest)
    refused(env, env.upload(env.project(), entries), "3 channels")


def test_another_channel_order(env):
    manifest = bundle_manifest()
    manifest["responses"][1]["channel_order"] = "fuma"
    refused(env, env.upload(env.project(), bundle_entries(manifest)), "fuma")


@pytest.mark.parametrize("change, match", [
    ({"version": 2}, "version 2"),
    ({"format": "something.else"}, "not a simulation"),
    ({"responses": "x"}, "simulation.json"),
    ({"responses": [{**bundle_manifest()["responses"][0], "gain_to_raw": 0}]}, "gain_to_raw"),
    ({"responses": [{**bundle_manifest()["responses"][0], "format": "ambisonics"}]}, "format"),
    ({"length_unit": "furlong"}, "simulation.json"),
])
def test_the_manifest_is_checked(env, change, match):
    manifest = bundle_manifest()
    manifest.update(change)
    entries = bundle_entries()
    entries["simulation.json"] = json.dumps(manifest).encode()
    refused(env, env.upload(env.project(), entries), match)


def test_responses_must_name_listed_points(env):
    manifest = bundle_manifest()
    manifest["responses"][0]["receiver_id"] = "nobody"
    entries = bundle_entries()
    entries["simulation.json"] = json.dumps(manifest).encode()
    refused(env, env.upload(env.project(), entries), "does not list")


@pytest.mark.parametrize("entries", [
    {"irs/S1__R1.wav": b"x"},
    {"simulation.json": b"not json"},
    {"simulation.json": b"[1, 2]"},
])
def test_no_manifest_or_an_unreadable_one(env, entries):
    refused(env, env.upload(env.project(), entries), "simulation")


def test_a_file_that_is_no_zip(env):
    job = env.upload(env.project())
    paths.upload_simulation_path(SPACE, job["upload_id"]).write_bytes(b"nothing")
    refused(env, job, "not a simulation")


@pytest.mark.parametrize("limit, value, match", [
    ("SIMULATION_BUNDLE_MAX_ENTRIES", 3, "entries"),
    ("SIMULATION_BUNDLE_MAX_UNPACKED_BYTES", 10_000, "MB"),
    ("SIMULATION_BUNDLE_MAX_JSON_BYTES", 100, "simulation.json"),
])
def test_size_limits(env, monkeypatch, limit, value, match):
    monkeypatch.setattr(simulation_import, limit, value)
    refused(env, env.upload(env.project()), match)


def test_a_silent_response_is_imported_without_metrics(env):
    """A pair without a sound path: its WAV is silent, and compresses better than any zip bomb."""
    entries = bundle_entries()
    entries["irs/S1__R1.wav"] = wav_bytes(np.zeros((FS * 30, 1), dtype=np.float32))
    result = env.run(env.upload(env.project(), entries))
    mono = next(p.ir for p in result.irs if p.receiver_id == "R1")
    assert mono.acoustic_parameters is None and mono.peak_amplitude == 0.0


def test_a_project_that_is_gone(env):
    job = env.upload(env.project())
    job["project_id"] = "0" * 16
    with pytest.raises(ProjectNotFoundError):
        env.run(job)


def test_an_upload_that_is_gone(env):
    job = env.upload(env.project())
    paths.upload_simulation_path(SPACE, job["upload_id"]).unlink()
    refused(env, job, "no longer")


# ── the job in a spawned worker process ──────────────────────────────────
class FakeJobStore:
    def __init__(self):
        self.result, self.error = None, None

    def is_cancel_requested(self, job_id):
        return False

    def set_progress(self, job_id, value, text, partial=None):
        pass

    def heartbeat(self, job_id, worker_id=None):
        pass

    def complete(self, job_id, result):
        self.result = result

    def fail(self, job_id, err):
        self.error = err


def _child(root: str, kwargs: dict, progress_file: str, result_file: str) -> None:
    from workers.cpu_runner import CpuRunner  # loads TensorFlow: only in the child

    use_root(Path(root))
    target, resolved = CpuRunner._resolve(
        None, SimpleNamespace(payload={"variant": "simulation_import", "kwargs": kwargs}))
    target(**resolved, progress_file=progress_file, result_file=result_file)


def _run_job(env, kwargs: dict) -> FakeJobStore:
    jobs = FakeJobStore()
    files = {k: str(env.root / "job" / f"{k}.json") for k in ("progress_file", "result_file")}
    run_subprocess_job(
        jobs, SimpleNamespace(should_stop=lambda job_id: False), "test",
        SimpleNamespace(job_id="j", type=JOB_TYPE_SIMULATION_IMPORT, payload={}, session_id=SPACE), _child,
        {"root": str(env.root), "kwargs": kwargs, **files}, *files.values())
    return jobs


def test_the_job_in_a_spawned_process(env):
    assert JOB_TYPE_QUEUE[JOB_TYPE_SIMULATION_IMPORT] == QUEUE_CPU_LIGHT
    done = _run_job(env, env.upload(env.project()))
    assert done.error is None and done.result["status"] == "imported" and len(done.result["irs"]) == 2
    broken = env.upload(env.project(), {"simulation.json": b"{}"})
    failed = _run_job(env, broken)
    assert failed.result is None and "simulation.json" in failed.error


# ── the upload kind "simulation" over the routes ─────────────────────────
class Api:
    def __init__(self, env: Env):
        self.env = env
        server = fakeredis.FakeServer()
        self.queue = WorkerJobStore(client=fakeredis.FakeRedis(server=server, decode_responses=True))
        jobs = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=server, decode_responses=True))
        store = ModelStore(env.metadata)
        events = ProjectEvents(publisher=fakeredis.FakeRedis(), subscriber=object())
        projects.init_projects_router(
            ProjectService(env.metadata, store, events), store, UploadSessions(env.metadata, store, jobs), events,
            ModelVersionImpactService(model_store=store))
        self.app = FastAPI()
        self.app.add_middleware(session.SessionMiddleware)
        self.app.include_router(projects.router)

    def space(self, cookie: str) -> str:
        return self.env.metadata.ensure_space_id(
            self.env.metadata.get_or_create_user(f"anon+{cookie}@local")["user_hash"])

    def work(self) -> dict:
        job = self.queue.lease([QUEUE_CPU_LIGHT], timeout=1)
        assert job is not None and job.type == JOB_TYPE_SIMULATION_IMPORT
        assert job.payload["variant"] == "simulation_import"
        files = {name: str(self.env.root / f"{name}.json") for name in ("progress_file", "result_file")}
        simulation_import_worker.run_simulation_import(**job.payload["kwargs"], **files)
        outcome = json.loads((self.env.root / "result_file.json").read_text(encoding="utf-8"))
        assert outcome["type"] == "done", outcome
        return outcome["result"]


@pytest.fixture
def api(env, monkeypatch):
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    monkeypatch.setattr(session, "metadata_store", env.metadata)
    return Api(env)


@pytest.fixture
def alice(api):
    with TestClient(api.app, cookies={session.SESSION_COOKIE: "alice"}) as client:
        yield client


def _start(client, **body):
    return client.post("/api/uploads", json={"kind": "simulation", "file_name": "Hall test.zip", "size": 10, **body})


def test_the_upload_kind_simulation(env, api, alice, tmp_path):
    project_id = env.project(api.space("alice"))
    content = write_bundle(tmp_path / "b.zip").read_bytes()
    upload = _start(alice, project_id=project_id, size=len(content)).json()
    path = f"/api/uploads/{upload['upload_id']}"
    for n in range(upload["n_parts"]):
        chunk = content[n * upload["chunk_bytes"]:(n + 1) * upload["chunk_bytes"]]
        assert alice.put(f"{path}/parts/{n}", content=chunk).status_code == 200
    done = alice.post(f"{path}/complete").json()
    assert done["project_id"] == project_id
    result = api.work()
    assert result["status"] == "imported" and result["import_id"] == upload["upload_id"]
    assert result["file_name"] == "Hall test.zip" and len(result["irs"]) == 2
    assert alice.get(path).status_code == 404  # imported: the upload is gone


def test_a_simulation_upload_needs_a_project_of_the_space(env, api, alice):
    assert _start(alice).status_code == 422
    assert _start(alice, project_id="0" * 16).status_code == 404
    other = env.project(api.space("bob"))
    assert _start(alice, project_id=other).status_code == 404
    mine = env.project(api.space("alice"))
    assert _start(alice, project_id=mine, file_name="hall.3dm").status_code == 415
    assert _start(alice, project_id=mine, size=2 * GB).status_code == 413
