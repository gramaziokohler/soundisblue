# backend/tests/test_wave_preflight.py
"""The wave-based card's single geometry check (services/wave_preflight.py).

The mesh checks keep only what matters on a grid; the grid's own answers (voxel preview problems) replace the
mesh estimates for leaks and seed clearance; one job writes the mesh issues first (progress partial
``mesh_checked``), then voxelises. The voxeliser is faked here, except in the last test (soundisblue-pffdtd env).
"""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/
sys.path.insert(0, str(Path(__file__).resolve().parent))  # shared fixtures

from config.constants import WAVE_CHECK_STAGE_MESH_CHECKED  # noqa: E402
from models.schemas import PreflightIssue, PreflightSeedFix  # noqa: E402
from services import pffdtd_preview_job  # noqa: E402
from services.pffdtd_job import pffdtd_available  # noqa: E402
from services.simulation_preflight_service import ENGINE_PFFDTD, ENGINE_PYROOMACOUSTICS  # noqa: E402
from services.wave_preflight import merge_grid_problems, run_wave_preflight  # noqa: E402
from test_pffdtd_preflight import SEEDS, _box, _run  # noqa: E402

DIMS = [3.2, 2.5, 2.1]


def _issue(code, severity="warning", **kw):
    return PreflightIssue(id=f"{code}-0", severity=severity, code=code, title=kw.pop("title", code), detail="d", **kw)


def _preview(problems, leak_done=True):
    return {"grid": {"h": 0.035}, "problems": problems, "leak_check": {"done": leak_done, "leak": False}}


def _grid_problem(code, severity="error", seed=None, positions=([1.0, 1.0, 1.0],)):
    return {"id": f"{code}-0", "severity": severity, "code": code, "title": code, "detail": "grid",
            "positions": [list(p) for p in positions], "radius_m": 0.06, **({"seed": seed} if seed else {})}


# --- the mesh checks a wave run keeps ---------------------------------------------------------------------------

def _open_box_codes(engine):
    import numpy as np

    from models.schemas import MeshPrepSettings
    from services.simulation_mesh_service import MeshPrepOptions, SimulationMeshService
    from services.simulation_preflight_service import PreflightContext, SeedMeta, SimulationPreflightService
    from test_pffdtd_preflight import MAT

    v, f = _box(DIMS)
    f = f[2:]  # no floor: open edges and a leak
    mesh = SimulationMeshService.prepare(
        v, f, {"room": [0, len(f) - 1]}, {i: MAT for i in range(len(f))}, None,
        [s["position"] for s in SEEDS],
        MeshPrepOptions.from_settings(MeshPrepSettings().model_copy(update={"merge_coplanar": False})),
    )
    ctx = PreflightContext(engine=engine, seeds=[SeedMeta(**s) for s in SEEDS], pairs=[("s", "r")],
                           pffdtd_fmax=500.0, pffdtd_ppw=20.0, pffdtd_duration=1.0)
    assert np.asarray(mesh.faces).size
    return {i.code for i in SimulationPreflightService.analyze(mesh, ctx).issues}


def test_wave_check_drops_topology_but_geometric_keeps_it():
    geometric = _open_box_codes(ENGINE_PYROOMACOUSTICS)
    wave = _open_box_codes(ENGINE_PFFDTD)
    assert "closed_not_welded" in geometric
    assert not {"open_edges", "non_manifold", "closed_not_welded", "direct_path_blocked"} & wave
    assert "sound_leak" in wave   # the leak estimate stays until the grid answers it


# --- merging the grid's answers ---------------------------------------------------------------------------------

def test_grid_leak_check_replaces_the_ray_walk_leaks():
    issues = [_issue("sound_leak"), _issue("leaking_hole"), _issue("no_acoustic_path"), _issue("model_units", "info")]
    merged = merge_grid_problems(issues, _preview([_grid_problem("pffdtd_leak", "warning",
                                                                 positions=[[0, 0, 0], [1, 1, 1]])]), {})
    codes = [i.code for i in merged]
    assert "sound_leak" not in codes and "leaking_hole" not in codes and "no_acoustic_path" not in codes
    leak = next(i for i in merged if i.code == "pffdtd_leak")
    assert leak.positions == [[0, 0, 0], [1, 1, 1]] and leak.position == [0, 0, 0]
    assert "model_units" in codes


def test_ray_walk_leaks_stay_when_the_grid_skipped_its_leak_check():
    issues = [_issue("sound_leak")]
    preview = _preview([], leak_done=False)
    preview["leak_check"]["note"] = "Skipped: too big."
    merged = merge_grid_problems(issues, preview, {})
    leak = next(i for i in merged if i.code == "sound_leak")
    assert "grid" in leak.detail.lower()


def test_grid_clearance_is_the_only_clearance_issue_and_carries_the_fix():
    fix = PreflightSeedFix(seed_id="r", seed_kind="receiver", from_position=[1, 1, 0.05], to_position=[1, 1, 0.1],
                           moved_m=0.05, clearance_m=0.1)
    issues = [_issue("pffdtd_seed_clearance", "error", title="Receiver 'r' too close"),
              _issue("seed_on_surface", "error", title="Receiver 'r' on a surface")]
    grid = _grid_problem("pffdtd_seed_clearance", seed={"kind": "receiver", "id": "r"})
    merged = merge_grid_problems(issues, _preview([grid]), {("receiver", "r"): fix})
    clearance = [i for i in merged if i.code in ("pffdtd_seed_clearance", "seed_on_surface")]
    assert len(clearance) == 1 and clearance[0].detail == "grid"
    assert clearance[0].fix == fix and clearance[0].radius_m == 0.06


def test_merged_issues_are_sorted_by_severity():
    merged = merge_grid_problems([_issue("model_units", "info"), _issue("flipped_faces", "warning")],
                                 _preview([_grid_problem("pffdtd_voxel_asymmetric", positions=[])]), {})
    assert [i.severity for i in merged] == ["error", "warning", "info"]


# --- the job ----------------------------------------------------------------------------------------------------

def _wave_job(tmp_path, seeds=SEEDS):
    mesh, ctx, _ = _run(DIMS, seeds)
    pairs = [{"source_id": "s", "source_position": seeds[0]["position"],
              "receiver_id": "r", "receiver_position": seeds[1]["position"]}]
    progress = tmp_path / "progress.json"
    written: list[list[dict]] = []
    payload: dict = {}

    def build(analysis):
        payload["issues"] = [i.model_dump() for i in analysis.issues]
        return payload

    def write(p):
        written.append(json.loads(json.dumps(p["issues"])))

    result = run_wave_preflight("00000000-0000-0000-0000-000000000001", str(progress), mesh, ctx, pairs,
                                str(tmp_path), build, write, precision=None)
    return result, written, payload, progress


def test_mesh_issues_are_published_before_voxelising(tmp_path, monkeypatch):
    seen = {}

    def fake_voxelise(preview_id, mesh, pairs_data, fmax, ppw, payload_dir, progress_file, **kw):
        seen["progress"] = json.loads(Path(progress_file).read_text())
        return _preview([_grid_problem("pffdtd_leak", "warning")])

    monkeypatch.setattr(pffdtd_preview_job, "voxelise_prepared_mesh", fake_voxelise)
    monkeypatch.setattr("services.wave_preflight.pffdtd_available", lambda: None)
    result, written, payload, _ = _wave_job(tmp_path)
    assert seen["progress"]["partial"]["stage"] == WAVE_CHECK_STAGE_MESH_CHECKED
    assert seen["progress"]["partial"]["preflight_id"] == "00000000-0000-0000-0000-000000000001"
    assert len(written) == 2   # mesh issues, then the merged list
    assert "pffdtd_leak" not in {i["code"] for i in written[0]}
    assert "pffdtd_leak" in {i["code"] for i in written[1]}
    assert result["voxel_preview_id"] == "00000000-0000-0000-0000-000000000001"
    assert result["n_warnings"] >= 1


def test_grid_flagged_seed_gets_a_fix_even_when_the_triangles_did_not_flag_it(tmp_path, monkeypatch):
    grid = _grid_problem("pffdtd_seed_clearance", seed={"kind": "receiver", "id": "r"})
    monkeypatch.setattr(pffdtd_preview_job, "voxelise_prepared_mesh", lambda *a, **k: _preview([grid]))
    monkeypatch.setattr("services.wave_preflight.pffdtd_available", lambda: None)
    # 0.12 m clears the triangle check (3 cells of ~3.3 cm) but not the grid's (boundary nodes sit nearer)
    near = [SEEDS[0], {"id": "r", "kind": "receiver", "position": [2.2, 1.6, 0.12]}]
    result, written, payload, _ = _wave_job(tmp_path, near)
    assert "pffdtd_seed_clearance" not in {i["code"] for i in written[0]}
    issues = [i for i in payload["issues"] if i["code"] == "pffdtd_seed_clearance"]
    assert len(issues) == 1 and issues[0]["fix"] is not None
    assert issues[0]["fix"]["to_position"][2] >= 4 * 0.035
    assert result["n_errors"] >= 1


def test_no_grid_without_the_solver(tmp_path, monkeypatch):
    monkeypatch.setattr("services.wave_preflight.pffdtd_available", lambda: "not set up")
    result, _, payload, _ = _wave_job(tmp_path)
    assert result["voxel_preview_id"] is None
    assert any(i["code"] == "pffdtd_grid_skipped" for i in payload["issues"])


@pytest.mark.skipif(pffdtd_available() is not None, reason=str(pffdtd_available()))
def test_open_shoebox_grid_leak_replaces_the_ray_walk(tmp_path):
    from services.pffdtd_job import prepare_pffdtd_mesh
    from services.simulation_preflight_service import PreflightContext, SeedMeta
    from test_pffdtd_pipeline import FMAX, PPW, _geometry, _pairs

    geometry = _geometry()
    a, b = geometry["object_face_ranges"].pop("ceiling")
    keep = [i for i in range(len(geometry["faces"])) if not a <= i <= b]
    remap = {old: new for new, old in enumerate(keep)}
    geometry["faces"] = [geometry["faces"][i] for i in keep]
    geometry["object_face_ranges"] = {k: [remap[x], remap[y]] for k, (x, y) in geometry["object_face_ranges"].items()}
    geometry["face_materials"] = {remap[i]: m for i, m in geometry["face_materials"].items() if i in remap}
    pairs = _pairs()
    mesh, seed_meta = prepare_pffdtd_mesh(geometry, pairs, None)
    ctx = PreflightContext(engine=ENGINE_PFFDTD, seeds=[SeedMeta(**s) for s in seed_meta],
                           pairs=[(p["source_id"], p["receiver_id"]) for p in pairs],
                           pffdtd_fmax=FMAX, pffdtd_ppw=PPW, pffdtd_duration=0.5)
    payload: dict = {}
    result = run_wave_preflight("00000000-0000-0000-0000-000000000002", str(tmp_path / "p.json"), mesh, ctx, pairs,
                                str(tmp_path), lambda a: payload, lambda p: None, precision=None)
    codes = {i["code"] for i in payload["issues"]}
    assert "pffdtd_leak" in codes and "sound_leak" not in codes
    assert result["voxel_preview_id"]
    json_path, bin_path = pffdtd_preview_job.preview_paths(str(tmp_path), result["voxel_preview_id"])
    assert json_path.exists() and bin_path.exists()
