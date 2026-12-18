"""Levels of the sounds router (routers/sounds.py).

* POST /api/sounds/level-profiles (services/level_profile_service.py): the level profile of each sound file of the
  caller's space, by the URL or file name the client plays it from; null for anything else;
* a generated sound's level is dB(A) at 1 m (``level_dba``), the legacy ``dbfs`` still read; a clip carries both.
"""

import uuid

import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from config.constants import (
    GENERATED_SOUND_URL_PREFIX,
    LEVEL_DBA_MAX,
    LEVEL_PROFILES_MAX_FILES,
    PLAN_MEMBER,
    PROJECT_AUDIO_SUBDIR,
    PROJECT_FILES_URL_PREFIX,
    SPL_AT_0_DBFS,
)
from routers import sounds
from services import paths
from services.level_profile_service import LevelProfileService
from utils.request_numbers import BadNumber

SR = 48000
SPACE_HEADER = "x-space"
PROJECT = "0123456789abcdef"


def _tone(seconds: float = 2.0) -> np.ndarray:
    return 0.3 * np.sin(2 * np.pi * 1000 * np.arange(int(seconds * SR)) / SR)


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "GENERATED_SOUNDS_PARENT", str(tmp_path / "generated"))
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(sounds, "_level_profiles", LevelProfileService())
    app = FastAPI()

    @app.middleware("http")
    async def space_from_header(request: Request, call_next):
        request.state.session_id = request.headers.get(SPACE_HEADER)
        request.state.user_hash, request.state.plan = request.state.session_id, PLAN_MEMBER
        return await call_next(request)

    app.include_router(sounds.router)
    return tmp_path, app


def _client(app: FastAPI, space: str | None) -> TestClient:
    client = TestClient(app)
    if space:
        client.headers[SPACE_HEADER] = space
    return client


def _generated(root, space: str, name: str, audio: np.ndarray) -> str:
    folder = root / "generated" / space
    folder.mkdir(parents=True, exist_ok=True)
    sf.write(folder / name, audio, SR)
    return f"{GENERATED_SOUND_URL_PREFIX}/{space}/{name}"


def test_a_generated_and_a_saved_sound_are_measured(env):
    root, app = env
    space = uuid.uuid4().hex
    generated = _generated(root, space, "tone.wav", _tone())
    saved_folder = root / "projects" / space / PROJECT / PROJECT_AUDIO_SUBDIR
    saved_folder.mkdir(parents=True)
    sf.write(saved_folder / "saved.wav", np.stack([_tone(), _tone()], axis=1), SR)  # stereo: measured as mono
    saved = f"http://localhost:8000{PROJECT_FILES_URL_PREFIX}/{space}/{PROJECT}/{PROJECT_AUDIO_SUBDIR}/saved.wav"

    answer = _client(app, space).post("/api/sounds/level-profiles", json={"files": [generated, saved, "tone.wav"]})

    assert answer.status_code == 200
    profiles = answer.json()["profiles"]
    assert set(profiles) == {generated, saved, "tone.wav"}
    for profile in profiles.values():
        assert profile["a_correction_db"] == pytest.approx(0.0, abs=0.3)
        assert len(profile["octave_db"]) == 7 and profile["octave_db"][3] == pytest.approx(0.0, abs=0.2)


def test_files_of_another_space_outside_the_folder_missing_or_silent_have_no_profile(env):
    root, app = env
    space, other = uuid.uuid4().hex, uuid.uuid4().hex
    theirs = _generated(root, other, "theirs.wav", _tone())
    silent = _generated(root, space, "silent.wav", np.zeros(SR))
    asked = [
        theirs,
        f"{GENERATED_SOUND_URL_PREFIX}/{space}/../{other}/theirs.wav",
        f"{PROJECT_FILES_URL_PREFIX}/{other}/{PROJECT}/{PROJECT_AUDIO_SUBDIR}/theirs.wav",
        f"{PROJECT_FILES_URL_PREFIX}/{space}/not-a-project/{PROJECT_AUDIO_SUBDIR}/x.wav",
        f"{GENERATED_SOUND_URL_PREFIX}/{space}/missing.wav",
        "..",
        "",
        silent,
    ]

    answer = _client(app, space).post("/api/sounds/level-profiles", json={"files": asked})

    assert answer.status_code == 200
    assert answer.json()["profiles"] == {name: None for name in asked}


def test_a_file_that_is_not_audio_has_no_profile(env):
    root, app = env
    space = uuid.uuid4().hex
    folder = root / "generated" / space
    folder.mkdir(parents=True)
    (folder / "notes.wav").write_bytes(b"RIFF-but-not-audio")
    url = f"{GENERATED_SOUND_URL_PREFIX}/{space}/notes.wav"

    answer = _client(app, space).post("/api/sounds/level-profiles", json={"files": [url]})

    assert answer.json() == {"profiles": {url: None}}


def test_the_route_needs_a_space_and_a_bounded_list(env):
    _, app = env
    assert _client(app, None).post("/api/sounds/level-profiles", json={"files": []}).status_code == 401
    too_many = ["a.wav"] * (LEVEL_PROFILES_MAX_FILES + 1)
    assert _client(app, uuid.uuid4().hex).post(
        "/api/sounds/level-profiles", json={"files": too_many}).status_code == 422


# ── Levels of a generation request ───────────────────────────────────────
def test_a_sound_level_in_dba_gives_its_dbfs_and_a_legacy_dbfs_its_dba():
    assert sounds._level({"level_dba": 60}, -18.0) == (60.0, 60.0 - SPL_AT_0_DBFS)
    assert sounds._level({"dbfs": -20}, -18.0) == (-20.0 + SPL_AT_0_DBFS, -20.0)
    assert sounds._level({"level_dba": 61, "dbfs": -37}, -18.0) == (61.0, -37.0)  # a client sending both
    assert sounds._level({}, -18.0) == (-18.0 + SPL_AT_0_DBFS, -18.0)
    with pytest.raises(BadNumber):
        sounds._level({"level_dba": float("nan")}, -18.0)


def test_each_clip_carries_its_level_in_dba_and_dbfs():
    clips = sounds._build_clip_plan([{"prompt": "rain", "level_dba": 45, "seed_copies": 2}], False, "tangoflux", None)
    assert [(c["level_dba"], c["dbfs"]) for c in clips] == [(45.0, 45.0 - SPL_AT_0_DBFS)] * 2
    clips = sounds._build_sa3_clip_plan([{"prompt": "rain", "dbfs": -30}], None)
    assert (clips[0]["level_dba"], clips[0]["dbfs"]) == (-30.0 + SPL_AT_0_DBFS, -30.0)


def test_a_free_sound_keeps_its_level_in_dba_within_the_scale():
    assert sounds._free_config({"prompt": "rain", "level_dba": 500})["level_dba"] == LEVEL_DBA_MAX
