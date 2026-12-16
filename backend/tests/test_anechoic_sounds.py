"""Anechoic sample sounds: the local copy of the package library, and its two routes."""

import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI
from fastapi.testclient import TestClient

import services.anechoic_sound_service as service_module
from config.constants import ANECHOIC_SOUND_CATALOGUE
from routers import anechoic_sounds
from services.anechoic_sound_service import AnechoicSoundService

SAMPLE_RATE = 8000
IDS = [entry["id"] for entry in ANECHOIC_SOUND_CATALOGUE]


def _write_wav(path, seconds):
    sf.write(str(path), np.zeros(int(SAMPLE_RATE * seconds), dtype="float32"), SAMPLE_RATE, subtype="PCM_16")


@pytest.fixture
def package_dir(tmp_path, monkeypatch):
    folder = tmp_path / "package" / "anechoic_soundfiles_library"
    folder.mkdir(parents=True)
    for index, sound_id in enumerate(IDS):
        _write_wav(folder / f"{sound_id}.wav", 1.0 + index * 0.5)
    (folder / "README.md").write_text("readme", encoding="utf-8")
    monkeypatch.setattr(service_module, "locate_package_library", lambda: folder)
    return folder


@pytest.fixture
def service(package_dir, tmp_path):
    return AnechoicSoundService(tmp_path / "local")


@pytest.fixture
def client(service):
    app = FastAPI()
    app.include_router(anechoic_sounds.router)
    anechoic_sounds.init_anechoic_sounds_router(service)
    return TestClient(app)


def test_copies_catalogue_and_readme(service, tmp_path):
    local = tmp_path / "local"
    assert sorted(p.name for p in local.iterdir()) == sorted([f"{i}.wav" for i in IDS] + ["README.md"])


def test_lists_in_catalogue_order_with_durations(service):
    sounds = service.list_sounds()
    assert [s["id"] for s in sounds] == IDS
    assert [s["duration_s"] for s in sounds] == [1.0, 1.5, 2.0, 2.5, 3.0]
    assert sounds[0]["label"] == "Viola"
    assert sounds[0]["licence"] == "CC BY 4.0"
    assert sounds[0]["credit"] == "OpenAIR, University of York"


def test_ensure_library_recopies_a_file_of_another_size_and_is_idempotent(service, package_dir, tmp_path):
    local_file = tmp_path / "local" / "viola.wav"
    local_file.write_bytes(b"broken")
    service.ensure_library()
    assert local_file.stat().st_size == (package_dir / "viola.wav").stat().st_size
    before = local_file.stat().st_mtime_ns
    service.ensure_library()
    assert local_file.stat().st_mtime_ns == before


def test_missing_file_is_not_listed(service, tmp_path):
    (tmp_path / "local" / "guitar.wav").unlink()
    assert "guitar" not in [s["id"] for s in service.list_sounds()]
    assert service.sound_path("guitar") is None


def test_missing_package_gives_an_empty_list(monkeypatch, tmp_path):
    monkeypatch.setattr(service_module, "locate_package_library", lambda: None)
    assert AnechoicSoundService(tmp_path / "empty").list_sounds() == []


def test_unknown_id_has_no_path(service):
    assert service.sound_path("nope") is None
    assert service.sound_path("../viola") is None


def test_list_route(client):
    body = client.get("/api/anechoic-sounds").json()
    assert [s["id"] for s in body["sounds"]] == IDS
    assert set(body["sounds"][0]) == {"id", "label", "duration_s", "licence", "credit"}


def test_sound_route_returns_the_wav(client, package_dir):
    response = client.get("/api/anechoic-sounds/viola")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content == (package_dir / "viola.wav").read_bytes()


@pytest.mark.parametrize("sound_id", ["nope", "..%2Fviola", "..%2F..%2Fapp.db", "viola.wav"])
def test_sound_route_404_for_unknown_or_traversal_ids(client, sound_id):
    assert client.get(f"/api/anechoic-sounds/{sound_id}").status_code == 404
