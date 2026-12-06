# backend/tests/test_pffdtd_duration.py
"""Wave-based card IR length -- CPU only, no GPU or soundisblue-pffdtd needed.

A card that leaves ``duration`` unset (None, "Length from the room's decay") runs as long as the
hybrid's wave part would: HYBRID_WAVE_DURATION_T60_FACTOR x the Eyring T60 of the prepared mesh
(services/hybrid_job.wave_duration / predicted_rt60). A set duration is kept.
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
    monkeypatch.setattr(hybrid_job, "predicted_rt60", lambda room: rt60)
    sim_id = f"test_duration_{duration}_{rt60}"
    try:
        with pytest.raises(_Captured):
            pffdtd_job._run_from_geometry(
                sim_id, str(tmp_path / "progress.json"), str(tmp_path / "result.json"), _cube_geometry(),
                PAIRS, "mono", 500.0, 12.0, duration, True, "duration-test", str(tmp_path), str(tmp_path), None,
            )
    finally:
        shutil.rmtree(Path(pffdtd_job.PFFDTD_TEMP_DIR) / sim_id, ignore_errors=True)
    return captured["duration"]


def test_unset_duration_follows_the_room_decay(tmp_path, monkeypatch):
    assert _job_duration(tmp_path, monkeypatch, None, 0.5) == pytest.approx(HYBRID_WAVE_DURATION_T60_FACTOR * 0.5)


def test_unset_duration_without_a_decay_estimate_falls_back_like_the_hybrid(tmp_path, monkeypatch):
    assert _job_duration(tmp_path, monkeypatch, None, None) == pytest.approx(hybrid_job.wave_duration(None, None))


def test_set_duration_is_kept(tmp_path, monkeypatch):
    assert _job_duration(tmp_path, monkeypatch, 0.25, 0.5) == pytest.approx(0.25)
