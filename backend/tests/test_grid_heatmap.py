# backend/tests/test_grid_heatmap.py
"""Grid listeners of a compas_acoustics ray-tracing run: one EnergyMap, IRs on demand.

A 6 x 5 x 3 m shoebox far from the origin, two sources, a 3-point grid (one point above the ceiling):

* the run's grid phase writes a heatmap (spl, t30, edt, c50 per point, band and source; null outside) and a
  store; T30 falls back to T20 where the decay does not reach -35 dB;
* a point's on-demand FOA IR is the one the normal pair path renders at that point: the same early part
  and, as the rays are the same Monte-Carlo estimate, the same decay within a dB;
* rendering twice gives the same IR, the second request finds the files, and the results JSON gains the
  point's entries (without acoustic analysis) without losing the run's;
* the run keeps each point's own sound paths up to the card's paths order;
* the run writes each point's noise-free MTF per source (``speech.bin``, from the heatmap's 4 ms energy bins):
  it reads back as written, outside points have none, and 1000 points x 5 sources stay near 0.5 MB;
* the settings a grid run refuses (SOA, an FDN tail, diffraction).
"""

import json
import uuid
from types import SimpleNamespace

import numpy as np
import pytest

pytest.importorskip("compas_acoustics")
pytest.importorskip("pyFDN")
pytest.importorskip("spharpy")

from scipy.io import wavfile  # noqa: E402

from config.constants import CA_TO_APP_LEVEL_SCALE, PYROOMACOUSTICS_SAMPLE_RATE  # noqa: E402
from models.schemas import MeshPrepSettings  # noqa: E402
from services import grid_heatmap_store, grid_point_ir_service  # noqa: E402
from services.compas_acoustics_engine import EngineSettings, simulate_pairs  # noqa: E402
from services.grid_heatmap_service import grid_settings_error, run_grid_heatmap, split_grid_pairs  # noqa: E402
from services.pyroomacoustics_room_builder import room_offset  # noqa: E402
from utils.room_acoustics.sti import sti_from_mtf  # noqa: E402
from services.simulation_mesh_service import MeshPrepOptions, SimulationMeshService  # noqa: E402

ORIGIN = np.array([120.0, 80.0, 0.0])   # far from the origin: the documents must come back in model coordinates
SOURCES = {"s1": ORIGIN + [1.5, 2.5, 1.5], "s2": ORIGIN + [4.5, 1.5, 1.2]}


def _box():
    lx, ly, lz = 6.0, 5.0, 3.0
    v = [[0, 0, 0], [lx, 0, 0], [lx, ly, 0], [0, ly, 0], [0, 0, lz], [lx, 0, lz], [lx, ly, lz], [0, ly, lz]]
    quads = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    f = []
    for a, b, c, d in quads:
        f += [[a, b, c], [a, c, d]]
    return SimpleNamespace(
        vertices=(np.asarray(v, float) + ORIGIN).tolist(), faces=f, object_face_ranges={"room": [0, len(f) - 1]},
        face_materials={i: 0.3 for i in range(len(f))}, face_scattering=None,
    )


GRID = "grid-listener-abc"
POINTS = [ORIGIN + [3.0, 2.5, 1.2], ORIGIN + [5.0, 4.0, 1.2], ORIGIN + [3.0, 2.5, 10.0]]
SETTINGS = EngineSettings(ambisonic_order=1, max_order=2, n_rays=6000, tail="moments", seed=5, n_jobs=2, paths_max_order=2)


def _pairs():
    pairs = []
    for s_id, pos in SOURCES.items():
        for i, point in enumerate(POINTS):
            pairs.append({"source_id": s_id, "source_position": pos.tolist(), "receiver_id": f"{GRID}-{i}",
                          "receiver_position": point.tolist(), "source_directivity_spec": None,
                          "receiver_kind": "grid", "grid_id": GRID, "point_index": i})
        pairs.append({"source_id": s_id, "source_position": pos.tolist(), "receiver_id": "listener",
                      "receiver_position": (ORIGIN + [2.0, 2.0, 1.2]).tolist(), "source_directivity_spec": None})
    return pairs


@pytest.fixture(scope="module")
def run(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("grid")
    patch = pytest.MonkeyPatch()
    patch.setattr(grid_heatmap_store, "GRID_HEATMAP_DIR", str(tmp / "grids"))
    patch.setattr(grid_point_ir_service, "TEMP_SIMULATIONS_DIR", str(tmp))
    patch.setattr(grid_point_ir_service, "PYROOMACOUSTICS_RIR_DIR", str(tmp))
    box = _box()
    mesh = SimulationMeshService.prepare(
        box.vertices, box.faces, box.object_face_ranges, box.face_materials, None,
        [p.tolist() for p in SOURCES.values()], MeshPrepOptions.from_settings(MeshPrepSettings()),
    )
    offset = room_offset(mesh)
    pairs = _pairs()
    sim = str(uuid.uuid4())
    normal, grid = split_grid_pairs(pairs)
    meta = {"simulation_mode": "foa", "max_order": 2, "ray_tracing": True, "air_absorption": True,
            "num_channels": 4, "n_rays": 6000, "entry_meta": {}, "ray_tracing_entry_meta": None}
    reports = []
    entries, notes = run_grid_heatmap(mesh, offset, pairs, grid, SETTINGS, sim, meta, lambda f, t, partial=None: reports.append((f, t, partial)))
    (tmp / f"simulation_{sim}_results.json").write_text(json.dumps({"results": [{"source_id": "s1", "receiver_id": "listener"}]}))
    yield dict(tmp=tmp, sim=sim, mesh=mesh, offset=offset, pairs=pairs, normal=normal, entries=entries, notes=notes, reports=reports)
    patch.undo()


def test_grid_pairs_are_split_off_by_their_kind():
    normal, grid = split_grid_pairs(_pairs())
    assert len(grid) == 6 and len(normal) == 2


def test_the_heatmap_has_every_parameter_per_point_and_none_outside(run):
    assert run["entries"] == [{"grid_id": GRID, "n_points": 3, "n_inside": 2, "source_ids": ["s1", "s2"], "ambisonic_order": 1}]
    doc = json.loads(grid_heatmap_store.heatmap_path(run["sim"], GRID).read_text())
    assert doc["inside"] == [True, True, False] and doc["point_index"] == [0, 1, 2]
    assert np.allclose(doc["points"], np.round(np.asarray(POINTS), 2))
    assert doc["parameters"] == ["spl", "t30", "edt", "c50"]
    for source in doc["sources"]:
        near, far, outside = source["points"]
        assert outside is None
        assert set(near["single"]) == set(near["bands"]) == set(doc["parameters"]) and len(near["bands"]["t30"]) == 7
        assert 0.1 < near["single"]["t30"] < 3.0 and near["single"]["c50"] is not None
    # the source nearer the first point is louder there
    s1, s2 = (s["points"][0]["single"]["spl"] for s in doc["sources"])
    assert s1 > s2
    assert doc["all"][0]["single"]["spl"] == pytest.approx(10 * np.log10(10 ** (s1 / 10) + 10 ** (s2 / 10)), abs=0.05)


def test_a_point_renders_the_pair_paths_own_foa_ir(run):
    files = grid_point_ir_service.render_point(run["sim"], GRID, 0)
    assert files == [f"sim_{run['sim']}_src_s1_rcv_{GRID}-0.wav", f"sim_{run['sim']}_src_s2_rcv_{GRID}-0.wav"]
    _, stored = wavfile.read(run["tmp"] / files[0])
    point_pair = [p for p in run["pairs"] if p["receiver_id"] == f"{GRID}-0" and p["source_id"] == "s1"][0]
    plain = {k: v for k, v in point_pair.items() if k not in ("receiver_kind", "grid_id", "point_index")}
    reference = simulate_pairs(run["mesh"], run["offset"], [plain], SETTINGS, lambda *a: None).responses[0].rir
    assert stored.shape[1] == 4
    early = int(0.012 * PYROOMACOUSTICS_SAMPLE_RATE)
    assert np.max(np.abs(stored[:early] - reference[:early])) < 1e-3 * np.max(np.abs(reference))

    def edc_db(x, t):
        e = np.cumsum((x[:, 0].astype(float) ** 2)[::-1])[::-1]
        return 10 * np.log10(e[int(t * PYROOMACOUSTICS_SAMPLE_RATE)] / e[0])

    for t in (0.05, 0.15):
        assert edc_db(stored, t) == pytest.approx(edc_db(reference, t), abs=1.0)
    assert np.sum(stored.astype(float) ** 2) == pytest.approx(np.sum(reference ** 2), rel=0.1)
    assert CA_TO_APP_LEVEL_SCALE > 1  # the export is at the app's 1/r level, as the pair's


def test_a_second_request_finds_the_files_and_the_results_keep_the_runs_pairs(run):
    first = grid_point_ir_service.render_point(run["sim"], GRID, 1)
    _, a = wavfile.read(run["tmp"] / first[0])
    again = grid_point_ir_service.render_point(run["sim"], GRID, 1)
    _, b = wavfile.read(run["tmp"] / again[0])
    assert np.array_equal(a, b)
    assert grid_point_ir_service.rendered_files(run["sim"], GRID, 1) == first
    assert grid_point_ir_service.rendered_files(run["sim"], GRID, 99) is None
    results = json.loads((run["tmp"] / f"simulation_{run['sim']}_results.json").read_text())["results"]
    keys = [(r["source_id"], r["receiver_id"]) for r in results]
    assert ("s1", "listener") in keys and keys.count(("s1", f"{GRID}-1")) == 1
    entry = [r for r in results if r["receiver_id"] == f"{GRID}-1"][0]
    # no acoustic analysis on demand: the card shows the heatmap's metrics
    assert "acoustic_parameters" not in entry and entry["rendered_on_demand"] and entry["point_index"] == 1


def test_a_point_outside_the_room_exports_a_silent_ir(run):
    files = grid_point_ir_service.render_point(run["sim"], GRID, 2)
    results = json.loads((run["tmp"] / f"simulation_{run['sim']}_results.json").read_text())["results"]
    assert all(r.get("no_sound_path") for r in results if r["receiver_id"] == f"{GRID}-2") and len(files) == 2


def test_the_run_writes_each_points_speech_transfer(run):
    header, mtf = grid_heatmap_store.read_speech(grid_heatmap_store.speech_path(run["sim"], GRID))
    assert header["sources"] == ["s1", "s2"] and header["points"] == 3
    assert header["bands"] == [125, 250, 500, 1000, 2000, 4000, 8000] and len(header["modulation_frequencies"]) == 14
    assert mtf.shape == (2, 3, 7, 14)
    assert np.all(np.isnan(mtf[:, 2]))                       # the point above the ceiling
    inside = mtf[:, :2]
    assert np.all((inside >= 0) & (inside <= 1))
    # a reverberant room: the MTF falls with the modulation frequency, and a near source keeps more of it
    assert np.all(inside[..., 0] > inside[..., -1])
    doc = json.loads(grid_heatmap_store.heatmap_path(run["sim"], GRID).read_text())
    near = 0 if doc["sources"][0]["points"][0]["single"]["spl"] > doc["sources"][1]["points"][0]["single"]["spl"] else 1
    assert sti_from_mtf(inside[near, 0]) > sti_from_mtf(inside[1 - near, 0]) - 0.02


def test_speech_transfer_round_trip_and_size(tmp_path):
    rng = np.random.default_rng(0)
    n_sources, n_points = 5, 1000
    mtf = rng.uniform(0, 1, (n_sources, n_points, 7, 14))
    mtf[1, 7] = np.nan                                        # a point outside the room
    mtf[3, 9, 6] = np.nan                                     # a band without energy
    path = tmp_path / "grid_g_speech.bin"
    grid_heatmap_store.write_speech(path, [f"s{i}" for i in range(n_sources)], mtf)
    header, back = grid_heatmap_store.read_speech(path)
    assert header["sources"] == [f"s{i}" for i in range(n_sources)] and header["points"] == n_points
    assert np.array_equal(np.isnan(back), np.isnan(mtf))
    finite = ~np.isnan(mtf)
    assert np.max(np.abs(back[finite] - mtf[finite])) <= 0.5 / header["quantisation"]["scale"] + 1e-9
    assert path.stat().st_size < 0.55e6
    with pytest.raises(ValueError):
        grid_heatmap_store.write_speech(path, ["s0"], mtf)


def test_t30_falls_back_to_t20_where_the_decay_is_too_short():
    from config.constants import GRID_HEATMAP_DECAY_RANGES_DB
    from utils.energy_parameters import band_parameters, decay_time, single_numbers

    bin_size = 0.004
    times = (np.arange(100) + 0.5) * bin_size
    fast = np.exp(-13.8 * times / 0.5)    # T = 0.5 s over 0.4 s: the curve falls below -35 dB
    slow = np.exp(-13.8 * times / 1.5)    # T = 1.5 s: the curve ends near -30 dB, below -25 dB
    bands = band_parameters(np.vstack([fast, slow]), bin_size, 0.0, GRID_HEATMAP_DECAY_RANGES_DB)
    assert set(bands) == {"spl", "t30", "edt", "c50"}
    assert bands["t30"][0] == pytest.approx(0.5, rel=0.05)
    edc = np.cumsum(slow[::-1])[::-1]
    edc_db = 10 * np.log10(edc / edc[0])
    assert decay_time(edc_db, times, *GRID_HEATMAP_DECAY_RANGES_DB["t30"]) is None
    t20 = decay_time(edc_db, times, *GRID_HEATMAP_DECAY_RANGES_DB["t20"])
    assert t20 is not None and bands["t30"][1] == t20
    single = single_numbers(bands, (500.0, 1000.0), (500.0, 1000.0))
    assert set(single) == {"spl", "t30", "edt", "c50"}
    assert single["t30"] == pytest.approx((bands["t30"][0] + bands["t30"][1]) / 2)


@pytest.mark.parametrize("changes, message", [
    (dict(ambisonic_order=2), "MONO or FOA"),
    (dict(tail="reference"), "SH-moments"),
    (dict(diffraction="udfa"), "without diffraction"),
    (dict(ray_tracing=False), "ray tracing"),
])
def test_a_grid_run_refuses_what_it_cannot_store(changes, message):
    assert message in grid_settings_error(EngineSettings(**{**SETTINGS.__dict__, **changes}))
    assert grid_settings_error(EngineSettings(**{**SETTINGS.__dict__, "ambisonic_order": 0, "tail": "auto"})) is None


def test_a_point_has_its_own_sound_paths_up_to_the_cards_order(run):
    doc = grid_point_ir_service.point_paths(run["sim"], GRID, 0)
    assert [r["id"] for r in doc["receivers"]] == [f"{GRID}-0"]
    orders = {p["order"] for p in doc["reflections"]["paths"]}
    assert doc["reflections"]["max_order"] == 2 and orders == {0, 1, 2}
    assert {p["r"] for p in doc["reflections"]["paths"]} == {0}


def test_the_grid_phase_reports_its_rays_as_the_pairs_do(run):
    texts = [t for _, t, _ in run["reports"]]
    assert any(t.startswith("Grid listeners · Ray tracing · source ") and t.endswith("2 processes") for t in texts)
    assert any("Image sources" in t for t in texts)
    fractions = [f for f, _, _ in run["reports"]]
    assert fractions == sorted(fractions) and fractions[-1] == 1.0


def test_the_grid_phase_shows_one_row_per_source_then_images_and_heatmaps(run):
    from config.constants import PROGRESS_LANES_PARTIAL_KEY

    partials = [p for _, _, p in run["reports"] if p]
    assert len(partials) == len(run["reports"])
    rows = lambda p: p[PROGRESS_LANES_PARTIAL_KEY]["lanes"]  # noqa: E731
    n_sources = len(run["entries"][0]["source_ids"])
    labels = [r["label"] for r in rows(partials[-1])]
    assert labels[:n_sources] == [f"S{s + 1} → {labels[0].split(' → ')[1]}" for s in range(n_sources)]
    assert labels[n_sources:] == ["Image sources" + labels[0][labels[0].index(" → "):], "Heatmaps"]
    assert all(r["state"] == "done" and r["fraction"] == 1.0 for r in rows(partials[-1]))
    traced = [r["text"] for p in partials for r in rows(p) if r["state"] == "running" and r["label"].startswith("S")]
    assert any(t.startswith("Ray tracing · ") and t.endswith(" rays") for t in traced)
