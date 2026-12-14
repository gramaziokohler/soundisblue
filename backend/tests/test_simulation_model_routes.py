# backend/tests/test_simulation_model_routes.py
"""The five simulation routes on the app's own models: which project and revision they accept, what the job gets, and
the job entries reading that revision from the store."""

import json
import sys
from pathlib import Path

import fakeredis
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from scipy.io import wavfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

import middleware.session as session  # noqa: E402
from config.constants import (  # noqa: E402
    JOB_TYPE_PFFDTD,
    JOB_TYPE_PYROOMACOUSTICS,
    MODEL_SIMULATION_VARIANT,
    SESSION_COOKIE,
)
from models.schemas import ModelLayer, ModelObject, ModelSource  # noqa: E402
from routers import hybrid, model_deps, pffdtd, pyroomacoustics, simulation_deps, simulation_preflight  # noqa: E402
from services import finished_simulations, hybrid_job, paths, pffdtd_job, pffdtd_preview_job  # noqa: E402
from services import simulation_geometry_loader as loader  # noqa: E402
from services.job_store import AsyncJobStore, WorkerJobStore  # noqa: E402
from services.metadata_store import MetadataStore, user_hash_for_email  # noqa: E402
from services.model_use import open_model_store  # noqa: E402
from services.pyroomacoustics_worker import run_pyroomacoustics_simulation  # noqa: E402
from services.simulation_preflight_worker import run_simulation_preflight  # noqa: E402
from utils.model_mesh import encode, mesh_hash  # noqa: E402

# route -> (job type, payload variant, extra form fields)
ROUTES = {
    "/api/pyroomacoustics/run-simulation": (JOB_TYPE_PYROOMACOUSTICS, MODEL_SIMULATION_VARIANT, {"max_order": 1}),
    "/api/simulation/preflight": (JOB_TYPE_PYROOMACOUSTICS, "pyroomacoustics_preflight", {"max_order": 1}),
    "/api/pffdtd/run-simulation": (JOB_TYPE_PFFDTD, None, {}),
    "/api/pffdtd/voxel-preview": (JOB_TYPE_PYROOMACOUSTICS, "pffdtd_voxel_preview", {}),
    "/api/hybrid/run-simulation": (JOB_TYPE_PFFDTD, "hybrid", {}),
}
PAIRS = [{"source_id": "s", "source_position": [1, 1, 1.5], "receiver_id": "r", "receiver_position": [4, 3, 1.5]}]
BOX_TRIANGLES = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
]


def room_mesh(height: float) -> tuple[np.ndarray, np.ndarray]:
    corners = [[0, 0], [6, 0], [6, 5], [0, 5]]
    return np.array([[*c, z] for z in (0, height) for c in corners], dtype=float), np.array(BOX_TRIANGLES)


class Env:
    def __init__(self, root: Path, monkeypatch):
        self.root = root
        self.metadata = MetadataStore()
        self.metadata.init_db()
        self.server = fakeredis.FakeServer()
        self.worker = WorkerJobStore(client=fakeredis.FakeRedis(server=self.server, decode_responses=True))
        jobs = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=self.server, decode_responses=True))
        self.store = open_model_store(self.metadata, self.worker)
        simulation_deps.init_simulation_deps(self.store)
        app = FastAPI()
        app.add_middleware(session.SessionMiddleware)
        for module in (pyroomacoustics, pffdtd, hybrid, simulation_preflight):
            monkeypatch.setattr(module, "job_store", jobs)
            app.include_router(module.router)
        self.owner, self.space = self.user(app, "owner")
        self.stranger, _ = self.user(app, "stranger")
        self.project = self.metadata.create_project(self.space, "Hall")["project_id"]

    def user(self, app: FastAPI, name: str) -> tuple[TestClient, str]:
        token = name.ljust(32, "x")
        client = TestClient(app, cookies={SESSION_COOKIE: token})
        user = self.metadata.get_or_create_user(f"anon+{token}@local")
        assert user["user_hash"] == user_hash_for_email(f"anon+{token}@local")
        return client, self.metadata.ensure_space_id(user["user_hash"])

    def commit(self, height: float) -> int:
        positions, triangles = room_mesh(height)
        blob = encode(positions, triangles)
        room = ModelObject(id="room", name="Room", layer="l", mesh=mesh_hash(blob), n_vertices=8, n_triangles=12,
                           bbox=[0, 0, 0, 6, 5, height], source_type="Mesh")
        return self.store.commit(
            self.space, self.project, objects=[room], blobs={room.mesh: blob},
            layers=[ModelLayer(id="l", name="Acoustics", path="Acoustics")],
            source=ModelSource(kind="upload", file_name="hall.3dm", format="3dm", units="m", scale_to_m=1, up_axis="z"),
        ).revision

    def post(self, route: str, *, revision=1, project=None, client=None, **fields):
        return (client or self.owner).post(route, data={
            "simulation_name": "Run", "project_id": project or self.project, "model_revision": revision,
            "object_materials": json.dumps({"room": "rough_concrete"}), "source_receiver_pairs": json.dumps(PAIRS),
            "geometry_object_ids": json.dumps(["room"]), **ROUTES[route][2], **fields})

    def payloads(self) -> list[dict]:
        return self.worker.unfinished_payloads()

    def result(self, entry, **kwargs) -> dict:
        """Run a job entry as the worker's child process does."""
        files = {name: str(self.root / f"{name}.json") for name in ("progress_file", "result_file")}
        entry(**kwargs, **files)
        return json.loads(Path(files["result_file"]).read_text(encoding="utf-8"))


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(finished_simulations, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
    monkeypatch.setattr(MetadataStore.__init__, "__defaults__", (str(tmp_path / "app.db"),))
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    monkeypatch.setattr(pffdtd, "pffdtd_available", lambda: None)
    monkeypatch.setattr(hybrid, "hybrid_unavailable", lambda _parts: None)
    e = Env(tmp_path, monkeypatch)
    for module in (session, model_deps):
        monkeypatch.setattr(module, "metadata_store", e.metadata)
    e.commit(3.0)
    e.commit(4.0)
    yield e
    e.metadata.close()


# ── routes ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize("route", ROUTES)
def test_the_job_gets_space_project_and_revision(env, route):
    response = env.post(route)
    assert response.status_code == 200, response.text
    assert set(response.json()) == {"job_id", "position", "total"}
    [payload] = env.payloads()
    assert payload.get("variant") == ROUTES[route][1]
    assert env.worker.redis.hget(f"job:{response.json()['job_id']}", "type") == ROUTES[route][0]
    kwargs = payload["kwargs"]
    assert (kwargs["space_id"], kwargs["project_id"], kwargs["model_revision"]) == (env.space, env.project, 1)
    assert not [key for key in kwargs if "speckle" in key]
    assert env.store._in_use(env.space, env.project) == {1}


@pytest.mark.parametrize("route", ROUTES)
def test_unknown_or_foreign_models_are_not_found(env, route):
    for case in (
        {"client": env.stranger},
        {"project": "0" * 16},
        {"project": "../../etc"},
        {"revision": 9},
        {"revision": 0},
        {"revision": -1},
    ):
        response = env.post(route, **case)
        assert response.status_code == 404, (case, response.text)
        assert env.space not in response.text
    assert env.payloads() == []


@pytest.mark.parametrize("route", ROUTES)
def test_a_version_without_geometry_is_gone(env, route):
    run = {"variant": MODEL_SIMULATION_VARIANT, "kwargs": {
        "space_id": env.space, "project_id": env.project, "model_revision": 1}}
    finished_simulations.write_record("job", JOB_TYPE_PYROOMACOUSTICS, "ws", run, None, {})  # keeps its manifest
    env.store.delete_version(env.space, env.project, 1)
    response = env.post(route)
    assert (response.status_code, response.json()["detail"]) == (410, "The geometry of this version was deleted.")
    assert env.payloads() == []
    assert env.post(route, revision=2).status_code == 200


@pytest.mark.parametrize("route", ROUTES)
def test_no_layer_and_no_objects_means_the_whole_model(env, route):
    assert env.post(route, layer_name="", geometry_object_ids="").status_code == 200
    [payload] = env.payloads()
    assert (payload["kwargs"]["layer_name"], payload["kwargs"]["object_ids_filter"]) == ("", None)


def test_a_hybrid_card_without_its_wave_part_runs_on_the_model_too(env):
    assert env.post("/api/hybrid/run-simulation", parts="rays").status_code == 200
    [payload] = env.payloads()
    assert payload["variant"] == "hybrid_rays" and payload["kwargs"]["model_revision"] == 1


# ── jobs ─────────────────────────────────────────────────────────────────


def job_kwargs(env, route: str, **fields) -> dict:
    assert env.post(route, **fields).status_code == 200
    kwargs = env.payloads()[-1]["kwargs"]
    folders = {k: str(env.root / "out") for k in ("rir_output_dir", "temp_dir", "payload_dir") if k in kwargs}
    (env.root / "out").mkdir(exist_ok=True)
    return {**kwargs, **folders}


def test_the_run_simulates_the_revision_it_was_asked_for(env):
    """From the request to the results file: the older version's 3 m room, not the newest one's 4 m."""
    volumes = {}
    for revision in (1, 2):
        kwargs = job_kwargs(env, "/api/pyroomacoustics/run-simulation", revision=revision, ray_tracing="false")
        outcome = env.result(run_pyroomacoustics_simulation, **kwargs)
        assert outcome["type"] == "done", outcome
        text = (env.root / "out" / outcome["result"]["results_file"]).read_text(encoding="utf-8")
        results = json.loads(text)
        assert results["model_source"] == {
            "project_id": env.project, "model_revision": revision, "layer_name": ""}
        assert env.space not in text and "speckle" not in text.lower()
        volumes[revision] = results["geometry_diagnostics"]["stats"]["air_volume_m3"]
        for name in outcome["result"]["ir_files"]:
            assert np.abs(wavfile.read(str(env.root / "out" / name))[1]).max() > 0
        for job in env.worker.redis.keys("job:*"):
            env.worker.redis.delete(job)
    assert volumes[2] / volumes[1] == pytest.approx(4 / 3, rel=0.05)


def test_the_check_shows_the_revision_it_was_asked_for(env):
    kwargs = job_kwargs(env, "/api/simulation/preflight", revision=2)
    outcome = env.result(run_simulation_preflight, **kwargs)
    assert outcome["type"] == "done", outcome
    payload = json.loads((env.root / "out" / outcome["result"]["payload_file"]).read_text(encoding="utf-8"))
    assert max(payload["vertices"][2::3]) == pytest.approx(4.0)


@pytest.mark.parametrize("route, module, entry, inner, position", [
    ("/api/pffdtd/run-simulation", pffdtd_job, "run_pffdtd_simulation", "_run_from_geometry", 3),
    ("/api/pffdtd/voxel-preview", pffdtd_preview_job, "run_pffdtd_voxel_preview", "run_voxel_preview_from_geometry", 3),
    ("/api/hybrid/run-simulation", hybrid_job, "run_hybrid_simulation", "run_hybrid_from_geometry", 3),
])
def test_the_wave_jobs_read_the_revision_they_were_asked_for(env, monkeypatch, route, module, entry, inner, position):
    """The solver is replaced: what reaches it is the stored geometry."""
    seen = {}
    monkeypatch.setattr(module, "pffdtd_available", lambda: None)
    monkeypatch.setattr(module, inner, lambda *args, **kwargs: seen.update(geometry=args[position], **kwargs))
    kwargs = job_kwargs(env, route, revision=2)
    getattr(module, entry)(progress_file=str(env.root / "p.json"), result_file=str(env.root / "r.json"), **kwargs)
    assert max(v[2] for v in seen["geometry"]["vertices"]) == 4.0 and len(seen["geometry"]["faces"]) == 12
    assert set(seen["geometry"]["face_materials"]) == set(range(12))
    if "header_meta" in seen:
        assert seen["header_meta"] == loader.model_source(env.project, 2, "")


def test_a_job_whose_version_was_deleted_meanwhile_says_so(env):
    kwargs = job_kwargs(env, "/api/pyroomacoustics/run-simulation")
    env.worker.redis.flushall()  # the job no longer protects it
    env.store.delete_version(env.space, env.project, 1)
    outcome = env.result(run_pyroomacoustics_simulation, **kwargs)
    assert outcome["type"] == "error" and "revision 1" in outcome["message"]
