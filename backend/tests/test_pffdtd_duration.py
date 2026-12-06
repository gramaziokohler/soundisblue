# backend/tests/test_pffdtd_duration.py
"""Wave-based card IR length -- CPU only, no GPU or soundisblue-pffdtd needed.

A card that leaves ``duration`` unset (None, "Length from the room's decay") runs as long as the
hybrid's wave part would: HYBRID_WAVE_DURATION_T60_FACTOR x the longest Eyring T60 of the prepared
mesh over the octave bands the run covers (services/hybrid_job.wave_duration / longest_rt60: bands up
to fmax for a wave-only run, every band when rays run above the crossover). A set duration is kept.
The geometry check sizes its runtime estimate with the same length.
"""

import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

import services.compas_acoustics_engine as ca_engine  # noqa: E402
import services.hybrid_job as hybrid_job  # noqa: E402
import services.pffdtd_job as pffdtd_job  # noqa: E402
from config.constants import HYBRID_WAVE_DURATION_T60_FACTOR  # noqa: E402
from tests.test_pffdtd_job_bounds import _cube_geometry  # noqa: E402

PAIRS = [{"source_id": "s1", "source_position": [0.24, 0.25, 0.25],
          "receiver_id": "r1", "receiver_position": [0.26, 0.25, 0.25]}]


class _Captured(Exception):
    pass


def _job_duration(tmp_path, monkeypatch, duration, rt60):
    captured = {}

    def fake_run_pipeline_job(job, work_dir, progress_file):
        captured.update(job)
        raise _Captured

    monkeypatch.setattr(pffdtd_job, "run_pipeline_job", fake_run_pipeline_job)
    monkeypatch.setattr(ca_engine, "room_geometry", lambda mesh, offset: "room")
    monkeypatch.setattr(hybrid_job, "longest_rt60", lambda room, up_to_hz=None: captured.update(up_to_hz=up_to_hz) or rt60)
    sim_id = f"test_duration_{duration}_{rt60}"
    try:
        with pytest.raises(_Captured):
            pffdtd_job._run_from_geometry(
                sim_id, str(tmp_path / "progress.json"), str(tmp_path / "result.json"), _cube_geometry(),
                PAIRS, "mono", 500.0, 12.0, duration, True, "duration-test", str(tmp_path), str(tmp_path), None,
            )
    finally:
        shutil.rmtree(Path(pffdtd_job.PFFDTD_TEMP_DIR) / sim_id, ignore_errors=True)
    assert duration is not None or captured["up_to_hz"] == 500.0   # the run's fmax bounds the bands
    return captured["duration"]


def test_unset_duration_follows_the_room_decay(tmp_path, monkeypatch):
    assert _job_duration(tmp_path, monkeypatch, None, 0.5) == pytest.approx(HYBRID_WAVE_DURATION_T60_FACTOR * 0.5)


def test_unset_duration_without_a_decay_estimate_falls_back_like_the_hybrid(tmp_path, monkeypatch):
    assert _job_duration(tmp_path, monkeypatch, None, None) == pytest.approx(hybrid_job.wave_duration(None, None))


def test_set_duration_is_kept(tmp_path, monkeypatch):
    assert _job_duration(tmp_path, monkeypatch, 0.25, 0.5) == pytest.approx(0.25)


BAND_RT = [1.0, 2.0, 1.5, 1.0, 0.8, 2.5, 0.4, 0.2]   # 62.5 Hz - 8 kHz (SYNTHESIS_BANDS)


@pytest.fixture
def band_rt(monkeypatch):
    import compas_acoustics.room.diffuse as diffuse

    monkeypatch.setattr(diffuse, "predicted_rt", lambda geometry, **kwargs: BAND_RT)


@pytest.mark.usefixtures("band_rt")
def test_longest_rt60_is_the_longest_band():
    assert hybrid_job.longest_rt60("room") == pytest.approx(2.5)          # 2 kHz


@pytest.mark.usefixtures("band_rt")
def test_longest_rt60_stops_at_the_top_frequency_of_a_wave_only_run():
    assert hybrid_job.longest_rt60("room", 500.0) == pytest.approx(2.0)   # 125 Hz; 2 kHz is not simulated
    assert hybrid_job.longest_rt60("room", 40.0) == pytest.approx(1.0)    # below the lowest band: that band


@pytest.mark.usefixtures("band_rt")
def test_hybrid_decay_covers_every_band_unless_the_wave_part_runs_alone():
    assert hybrid_job.decay_rt60("room", "both", 200.0, 0.7) == pytest.approx(2.5)
    assert hybrid_job.decay_rt60("room", "wave", 200.0, 0.7) == pytest.approx(2.0)


def test_hybrid_decay_falls_back_to_the_planning_rt60(monkeypatch):
    monkeypatch.setattr(hybrid_job, "longest_rt60", lambda room, up_to_hz=None: None)
    assert hybrid_job.decay_rt60("room", "both", 200.0, 0.7) == pytest.approx(0.7)


def test_geometry_check_resolves_an_unset_duration_like_the_run(monkeypatch):
    import services.simulation_preflight_worker as worker

    monkeypatch.setattr(pffdtd_job, "run_duration", lambda duration, mesh, fmax: 3.3 if duration is None else duration)
    unset = worker.pffdtd_context_settings({"fmax": 500.0, "ppw": 12.0, "duration": None, "single": False}, "mesh")
    assert unset["pffdtd_duration"] == pytest.approx(3.3)
    assert unset["pffdtd_single"] == 0.0
    assert worker.pffdtd_context_settings({"fmax": 500.0, "duration": 0.5}, "mesh")["pffdtd_duration"] == pytest.approx(0.5)
    assert worker.pffdtd_context_settings(None, "mesh") == {}
