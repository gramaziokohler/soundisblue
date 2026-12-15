"""services/finished_simulations.py: durable records of finished simulation jobs."""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from config.constants import MODEL_SIMULATION_VARIANT  # noqa: E402
from services import finished_simulations as fs  # noqa: E402


PROJECT = "0123456789abcdef"


def _run(revision=3, project=PROJECT, variant=MODEL_SIMULATION_VARIANT):
    return {"variant": variant, "kwargs": {"space_id": "a" * 32, "project_id": project, "model_revision": revision}}


def test_records_simulation_jobs_and_lists_them_per_model_newest_first(tmp_path, monkeypatch):
    monkeypatch.setattr(fs, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path))
    meta = {"projectId": "m1", "configId": "sim_1"}
    fs.write_record("job-a", "pyroomacoustics", "ws1", _run(), meta, {"simulation_id": "a"})
    monkeypatch.setattr(fs.time, "time", lambda: 9e9)
    fs.write_record("job-b", "pffdtd", "ws1", {"variant": "hybrid"}, {"projectId": "m1"}, {"simulation_id": "b"})
    fs.write_record("job-c", "pffdtd", "ws1", {}, {"projectId": "m2"}, {"simulation_id": "c"})

    records = fs.list_records("ws1", "m1")
    assert [r["job_id"] for r in records] == ["job-b", "job-a"]
    assert records[1]["meta"] == meta
    assert records[1]["result"] == {"simulation_id": "a"}
    assert fs.list_records("ws2", "m1") == []
    assert fs.list_records("ws1", "m2")[0]["job_id"] == "job-c"


def test_skips_jobs_that_are_not_card_simulations(tmp_path, monkeypatch):
    monkeypatch.setattr(fs, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path))
    for job_type, payload in (
        ("pyroomacoustics", {"variant": "pyroomacoustics_preflight"}),
        ("pyroomacoustics", {"variant": "grid_point_ir"}),
        ("pffdtd_animation", {}),
        ("sed", {"variant": "sed"}),
    ):
        assert fs.write_record("j", job_type, "ws1", payload, {"projectId": "m1"}, {}) is None
    assert fs.write_record("j", "pyroomacoustics", "", _run(), {"projectId": "m1"}, {}) is None
    assert fs.list_records("ws1", "m1") == []


def test_project_id_falls_back_to_the_payload_and_names_are_sanitised(tmp_path, monkeypatch):
    monkeypatch.setattr(fs, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path))
    path = fs.write_record("../evil", "pyroomacoustics", "../ws", _run(), None, {})
    assert path is not None and tmp_path in path.parents
    assert fs.list_records("../ws", PROJECT)[0]["project_id"] == PROJECT


def test_a_record_written_before_project_id_is_still_listed(tmp_path, monkeypatch):
    """Records written before S5.1 name the project ``model_id`` and the client meta ``modelId``."""
    from models.schemas import FinishedSimulationRecord

    monkeypatch.setattr(fs, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path))
    (tmp_path / "ws1").mkdir()
    old = {"job_id": "job-old", "job_type": "pyroomacoustics", "completed": 1.0, "model_id": PROJECT,
           "simulated_revision": 3, "meta": {"modelId": PROJECT, "configId": "sim_1"}, "result": {}}
    (tmp_path / "ws1" / f"{PROJECT}_r3_job-old.json").write_text(json.dumps(old), encoding="utf-8")

    (record,) = fs.list_records("ws1", PROJECT)
    assert record["project_id"] == PROJECT and "model_id" not in record
    assert FinishedSimulationRecord(**record).project_id == PROJECT
    assert record["meta"] == {"modelId": PROJECT, "configId": "sim_1"}  # client data: the client reads it


def test_an_inline_geometry_run_submitted_before_project_id_is_still_listed(tmp_path, monkeypatch):
    """Its payload names no project: only the client meta does, as ``modelId`` before S5.1."""
    monkeypatch.setattr(fs, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path))
    fs.write_record("job-g", "pyroomacoustics", "ws1", {"variant": "pyroomacoustics_geometry"}, {"modelId": PROJECT}, {})
    assert [r["job_id"] for r in fs.list_records("ws1", PROJECT)] == ["job-g"]


def test_records_name_the_revision_their_run_read(tmp_path, monkeypatch):
    monkeypatch.setattr(fs, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path))
    assert fs.simulated_revisions(PROJECT) == set()  # no folder yet
    fs.write_record("job_1", "pyroomacoustics", "ws1", _run(2), None, {})
    fs.write_record("job_2", "pffdtd", "ws2", _run(12, variant="hybrid"), None, {})
    fs.write_record("job_3", "pffdtd", "ws1", _run(5, project="f" * 16, variant=None), None, {})
    fs.write_record("job_4", "pyroomacoustics", "ws1", {"variant": "pyroomacoustics_geometry"}, {"projectId": PROJECT}, {})
    assert fs.simulated_revisions(PROJECT) == {2, 12}
    assert fs.simulated_revisions("*") == set()
    assert {r["job_id"]: r["simulated_revision"] for r in fs.list_records("ws1", PROJECT)} == {"job_1": 2, "job_4": None}


def test_only_the_result_of_a_run_on_a_stored_model_names_its_revision():
    result = {"simulation_id": "a"}
    for job_type, variant in (("pyroomacoustics", MODEL_SIMULATION_VARIANT), ("pyroomacoustics", "hybrid_rays"),
                              ("pffdtd", None), ("pffdtd", "hybrid")):
        named = fs.with_simulated_revision(job_type, _run(4, variant=variant), result)
        assert named == {"simulation_id": "a", "simulated_revision": 4}
    assert fs.with_simulated_revision("pyroomacoustics", _run(variant="pyroomacoustics_preflight"), result) == result
    assert fs.with_simulated_revision("pyroomacoustics", {"variant": "pyroomacoustics_geometry"}, result) == result
