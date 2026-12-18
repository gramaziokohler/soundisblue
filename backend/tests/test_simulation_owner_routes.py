"""Routes keyed by a simulation id answer only the space that ran the simulation (or loaded it with a project).

Another space, or a run with no owner on record, gets 404, the same answer as an unknown id. The share view reads
results through ``/api/public/share/...`` only, so it is not affected.
"""

import json
import uuid
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from routers import pffdtd, pffdtd_free, pyroomacoustics
from routers.simulation_deps import new_simulation_id
from services import grid_heatmap_store, grid_point_ir_service, simulation_owners

OWNER, OTHER = "space-owner", "space-other"
GRID = "g1"


class FakeJobs:
    async def enqueue(self, job_type, session_id, payload):
        return "job-1"

    async def get(self, job_id):
        return SimpleNamespace(position=1, total=1)


@pytest.fixture
def env(tmp_path, monkeypatch):
    temp, rirs, grids = tmp_path / "simulations", tmp_path / "rirs", tmp_path / "grids"
    for folder in (temp, rirs, grids):
        folder.mkdir()
    monkeypatch.setattr(simulation_owners, "SIMULATION_OWNERS_DIR", str(tmp_path / "owners"))
    monkeypatch.setattr(grid_heatmap_store, "GRID_HEATMAP_DIR", str(grids))
    for module in (pyroomacoustics, pffdtd):
        monkeypatch.setattr(module, "TEMP_DIR", temp)
        monkeypatch.setattr(module, "RIR_OUTPUT_DIR", rirs)
        monkeypatch.setattr(module, "job_store", FakeJobs())
    monkeypatch.setattr(pffdtd, "_require_available", lambda: None)
    monkeypatch.setattr(grid_point_ir_service, "rendered_files", lambda *a: None)
    points = tmp_path / "points.bin"
    points.write_bytes(b"\0" * 16)
    monkeypatch.setattr(pffdtd_free, "load_meta", lambda sid: {"fixed_ids": []})
    monkeypatch.setattr(pffdtd_free, "points_path", lambda sid: points)

    app = FastAPI()

    @app.middleware("http")
    async def space(request: Request, call_next):  # stands in for middleware/session.py
        request.state.session_id = request.headers.get("x-space", "")
        return await call_next(request)

    for module in (pyroomacoustics, pffdtd, pffdtd_free):
        app.include_router(module.router)

    sim = new_simulation_id(OWNER)
    grid_dir = grid_heatmap_store.grid_dir(sim)
    grid_dir.mkdir(parents=True)
    grid_heatmap_store.store_path(sim, GRID).write_bytes(b"npz")
    grid_heatmap_store.heatmap_path(sim, GRID).write_text("{}", encoding="utf-8")
    grid_heatmap_store.speech_path(sim, GRID).write_bytes(b"speech")
    grid_heatmap_store.paths_path(sim, GRID).write_text(json.dumps({"receivers": [{"id": f"{GRID}-0"}]}), encoding="utf-8")
    (temp / f"simulation_{sim}_results.json").write_text("{}", encoding="utf-8")
    (temp / f"pffdtd_{sim}_results.json").write_text("{}", encoding="utf-8")
    return SimpleNamespace(client=TestClient(app), sim=sim, temp=temp)


def _requests(sim: str):
    return [
        ("get", f"/api/pyroomacoustics/grid-heatmap/{sim}/{GRID}", {}),
        ("get", f"/api/pyroomacoustics/grid-speech/{sim}/{GRID}", {}),
        ("get", f"/api/pyroomacoustics/grid-point-paths/{sim}/{GRID}/0", {}),
        ("post", "/api/pyroomacoustics/grid-point-ir", {"json": {"simulation_id": sim, "grid_id": GRID, "point_index": 0}}),
        ("get", f"/api/pyroomacoustics/get-result-file/{sim}/json", {}),
        ("get", f"/api/pffdtd/get-result-file/{sim}/json", {}),
        ("post", "/api/pffdtd/animation", {"data": {"simulation_id": sim, "plane_z": "1.0"}}),
        ("get", f"/api/pffdtd/free-grid/{sim}/points", {}),
        ("post", "/api/pffdtd/free-ir", {"json": {"simulation_id": sim, "object_id": "r", "position": [0, 0, 0]}}),
    ]


@pytest.mark.parametrize("index", range(len(_requests("x"))))
def test_another_space_gets_404_for_every_simulation_route(env, index):
    method, url, kwargs = _requests(env.sim)[index]
    response = getattr(env.client, method)(url, headers={"x-space": OTHER}, **kwargs)
    assert response.status_code == 404
    anonymous = getattr(env.client, method)(url, **kwargs)
    assert anonymous.status_code == 404


@pytest.mark.parametrize("index", range(len(_requests("x")) - 1))  # free-ir renders through the IR server
def test_the_owner_still_reaches_every_simulation_route(env, index):
    method, url, kwargs = _requests(env.sim)[index]
    response = getattr(env.client, method)(url, headers={"x-space": OWNER}, **kwargs)
    assert response.status_code == 200, response.text


def test_a_run_with_no_owner_on_record_is_nobodys(env):
    unclaimed = str(uuid.uuid4())
    (env.temp / f"simulation_{unclaimed}_results.json").write_text("{}", encoding="utf-8")
    url = f"/api/pyroomacoustics/get-result-file/{unclaimed}/json"
    assert env.client.get(url, headers={"x-space": OWNER}).status_code == 404


def test_owners_are_recorded_per_space_and_ids_are_checked(env):
    sim = env.sim
    assert simulation_owners.owns(sim, OWNER) and not simulation_owners.owns(sim, OTHER)
    simulation_owners.claim(sim, OTHER)
    assert simulation_owners.owns(sim, OTHER)
    assert not simulation_owners.owns("../x", OWNER) and not simulation_owners.owns(sim, "")
    with pytest.raises(ValueError):
        simulation_owners.claim("../x", OWNER)


def test_a_run_queued_before_owner_records_is_found_in_the_spaces_finished_records(env, tmp_path, monkeypatch):
    """Runs finished before this check existed have no owner record; the worker's finished record names them."""
    monkeypatch.setattr(simulation_owners, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
    older = str(uuid.uuid4())
    records = tmp_path / "finished" / OWNER
    records.mkdir(parents=True)
    (records / "p_r1_job.json").write_text(json.dumps({"result": {"simulation_id": older}}), encoding="utf-8")
    assert not simulation_owners.owns(older, OTHER)
    assert simulation_owners.owns(older, OWNER)
    assert (tmp_path / "owners" / older / OWNER).is_file()  # recorded, so the next check reads no record


def test_a_run_id_the_client_put_into_job_meta_claims_nothing(env, tmp_path, monkeypatch):
    """A finished record's ``meta`` is the client's (POST /api/jobs/{id}/meta): only the server-written result counts."""
    monkeypatch.setattr(simulation_owners, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
    victims = env.sim
    records = tmp_path / "finished" / OTHER
    records.mkdir(parents=True)
    record = {"job_id": "j", "meta": {"simulation_id": victims, "nested": {"simulation_id": victims}},
              "result": {"simulation_id": str(uuid.uuid4()), "note": f'"simulation_id": "{victims}"'}}
    (records / "p_r1_j.json").write_text(json.dumps(record), encoding="utf-8")
    assert not simulation_owners.owns(victims, OTHER)
    url = f"/api/pyroomacoustics/get-result-file/{victims}/json"
    assert env.client.get(url, headers={"x-space": OTHER}).status_code == 404
