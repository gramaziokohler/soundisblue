"""Routes that build a file path from request input: only files of the route's own folder, whatever the request says."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from routers import library_search, pffdtd, pyroomacoustics, sed_analysis
from services import simulation_owners

SECRET = b"every user's space id"
SPACE = "space1"  # the caller's space, owner of run1 (tests/test_simulation_owner_routes.py checks other spaces)
# What follows the prefix a route asks for. Each would name a file outside the folder on Windows, some on Linux too.
ESCAPES = ["/../../secret.db", "\\..\\..\\secret.db", "..\\..\\..\\secret.db", "/../..\\secret.db", "C:\\secret.db", "a:b.wav"]
ABSOLUTE = ["/etc/passwd", "C:\\secret.db", "C:secret.db", "\\\\host\\share\\secret.db", "../../secret.db", "..", "."]


@pytest.fixture
def folders(tmp_path, monkeypatch):
    """Both engines' folders two levels below a secret file, with one legitimate run ``run1`` in each."""
    (tmp_path / "secret.db").write_bytes(SECRET)
    (tmp_path / "secret_results.json").write_bytes(SECRET)
    irs, results = tmp_path / "temp" / "irs", tmp_path / "temp" / "results"
    for folder in (irs, results):
        folder.mkdir(parents=True)
    for module in (pyroomacoustics, pffdtd):
        monkeypatch.setattr(module, "RIR_OUTPUT_DIR", irs)
        monkeypatch.setattr(module, "TEMP_DIR", results)
    monkeypatch.setattr(pffdtd, "FIELD_DIR", results)
    monkeypatch.setattr(simulation_owners, "SIMULATION_OWNERS_DIR", str(tmp_path / "temp" / "owners"))
    simulation_owners.claim("run1", SPACE)
    for prefix in ("sim_", "pffdtd_"):
        (irs / f"{prefix}run1_src_a b_rcv.wav").write_bytes(b"IR")
    (results / "simulation_run1_results.json").write_text("{}")
    (results / "pffdtd_run1_results.json").write_text("{}")
    return tmp_path


@pytest.fixture
def client(folders):
    app = FastAPI()

    @app.middleware("http")
    async def space(request: Request, call_next):  # stands in for middleware/session.py
        request.state.session_id = SPACE
        return await call_next(request)

    for module in (pyroomacoustics, pffdtd, library_search, sed_analysis):
        app.include_router(module.router)
    return TestClient(app)


ENGINES = [("pyroomacoustics", "sim_"), ("pffdtd", "pffdtd_")]


@pytest.mark.parametrize("engine, prefix", ENGINES)
def test_result_files_of_a_run_are_served(client, engine, prefix):
    base = f"/api/{engine}/get-result-file/run1"
    named = client.get(f"{base}/wav", params={"ir_filename": f"{prefix}run1_src_a b_rcv.wav"})
    assert (named.status_code, named.content) == (200, b"IR")
    assert client.get(f"{base}/wav").content == b"IR"
    assert client.get(f"{base}/json").text == "{}"
    assert client.get(f"{base}/wav", params={"ir_filename": f"{prefix}run1_gone.wav"}).status_code == 404


@pytest.mark.parametrize("engine, prefix", ENGINES)
@pytest.mark.parametrize("escape", [f"{{prefix}}run1_{e}" for e in ESCAPES] + ABSOLUTE)
def test_an_ir_file_name_never_leaves_the_folder(client, engine, prefix, escape):
    answer = client.get(
        f"/api/{engine}/get-result-file/run1/wav", params={"ir_filename": escape.replace("{prefix}", prefix)})
    assert answer.status_code == 400
    assert SECRET not in answer.content


@pytest.mark.parametrize("engine, file_types", [("pyroomacoustics", ("json", "jpg", "wav")), ("pffdtd", ("json", "wav"))])
@pytest.mark.parametrize("simulation_id", ["x%5C..%5C..%5C..%5Csecret", "..%5C..%5Csecret", "C%3Ax", "%2A", "x%3F"])
def test_a_simulation_id_is_a_plain_name(client, engine, file_types, simulation_id):
    for file_type in file_types:
        answer = client.get(f"/api/{engine}/get-result-file/{simulation_id}/{file_type}")
        assert answer.status_code == 400, file_type
        assert SECRET not in answer.content


@pytest.mark.parametrize("engine", ["pyroomacoustics", "pffdtd"])
def test_a_simulation_id_is_no_search_pattern(client, engine):
    assert client.get(f"/api/{engine}/get-result-file/run[0-9]/wav").status_code == 404


@pytest.mark.parametrize("escape", ESCAPES)
def test_a_field_file_name_never_leaves_the_folder(client, escape):
    answer = client.get("/api/pffdtd/get-result-file/run1/field", params={"name": f"pffdtd_run1_{escape}"})
    assert answer.status_code == 400


@pytest.fixture
def downloads(folders, monkeypatch):
    """The library's folder; the download writes the file it is asked for. Returns the list of written paths."""
    folder = folders / "temp" / "library"
    folder.mkdir()
    monkeypatch.setattr(library_search, "LIBRARY_DOWNLOADS_DIR", folder)
    written = []

    def download(location, path):
        path.write_bytes(b"BBC")
        written.append(path)
        return True

    monkeypatch.setattr(library_search, "download_sound", download)
    return written


def test_a_library_sound_is_downloaded(client, downloads):
    answer = client.post("/api/library/download", json={"location": "07070175", "description": "Rain: on a roof"})
    assert (answer.status_code, answer.content) == (200, b"BBC")


@pytest.mark.parametrize("location", ESCAPES + ["../../secret", "..\\..\\secret"])
def test_a_library_location_never_leaves_the_folder(client, downloads, location):
    answer = client.post("/api/library/download", json={"location": location, "description": "x"})
    assert answer.status_code == 400
    assert downloads == []


@pytest.mark.parametrize("name", ["hall.WAV", "x/../../../planted.py", "x\\..\\..\\..\\planted.py", "C:\\planted.py", "noextension"])
def test_an_uploaded_sound_is_stored_in_the_upload_folder(client, folders, monkeypatch, name):
    uploads = folders / "temp" / "uploads"
    jobs = []

    async def enqueue(_type, _session, payload):
        jobs.append(payload)
        return "job"

    async def get(_job_id):
        return SimpleNamespace(position=1, total=1)

    monkeypatch.setattr(sed_analysis, "TEMP_UPLOADS_DIR", str(uploads))
    monkeypatch.setattr(sed_analysis, "job_store", SimpleNamespace(enqueue=enqueue, get=get))
    before = {p for p in folders.rglob("*") if p.is_file()}
    answer = client.post("/api/analyze-sound-events", files={"file": (name, b"sound")})
    assert answer.status_code == 200
    new = [p for p in folders.rglob("*") if p.is_file() and p not in before]
    assert [p.parent for p in new] == [uploads]
    assert new[0].read_bytes() == b"sound"
    assert jobs[0]["kwargs"]["audio_file_path"] == str(new[0])
