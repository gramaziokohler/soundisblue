"""What the API tells about itself: the interactive docs only in dev mode, and no server path in a status answer."""

import pytest

from services import access_service, pffdtd_job


@pytest.fixture
def mode(monkeypatch):
    monkeypatch.setattr(access_service, "cf_configured", lambda: False)

    def use(value: str) -> None:
        monkeypatch.setenv("AUTH_MODE", value)

    return use


@pytest.mark.parametrize("value", ["clerk", "cloudflare"])
def test_the_docs_and_the_schema_are_off_outside_dev_mode(mode, value, monkeypatch):
    mode(value)
    monkeypatch.setattr(access_service.clerk_service, "settings_problems", lambda: [])
    assert access_service.api_docs_settings() == {"docs_url": None, "redoc_url": None, "openapi_url": None}


def test_the_docs_stay_in_dev_mode(mode):
    mode("dev")
    assert access_service.api_docs_settings() == {
        "docs_url": "/docs", "redoc_url": "/redoc", "openapi_url": "/openapi.json"}


@pytest.mark.parametrize("missing", ["python", "engine"])
def test_the_wave_solver_status_names_no_server_path(tmp_path, monkeypatch, missing):
    python = tmp_path / "secret-folder" / "python.exe"
    engine = tmp_path / "secret-folder" / "engine.exe"
    if missing == "engine":
        python.parent.mkdir()
        python.write_bytes(b"")
    monkeypatch.setattr(pffdtd_job, "PFFDTD_PYTHON", str(python))
    monkeypatch.setattr(pffdtd_job, "PFFDTD_ENGINE_EXE", str(engine))
    reason = pffdtd_job.pffdtd_available()
    assert reason and "secret-folder" not in reason and "\\" not in reason and ":" not in reason.split(" ", 1)[0]
    assert str(tmp_path) not in reason


def test_an_engine_out_of_date_names_no_server_path(tmp_path, monkeypatch):
    python = tmp_path / "secret-folder" / "python.exe"
    python.parent.mkdir()
    python.write_bytes(b"")
    engine = tmp_path / "secret-folder" / "engine.exe"
    engine.write_bytes(b"an old build")
    monkeypatch.setattr(pffdtd_job, "PFFDTD_PYTHON", str(python))
    monkeypatch.setattr(pffdtd_job, "PFFDTD_ENGINE_EXE", str(engine))
    reason = pffdtd_job.pffdtd_available()
    assert reason and "secret-folder" not in reason and ".ps1" not in reason
