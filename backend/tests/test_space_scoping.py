# backend/tests/test_space_scoping.py
"""Files and routes that every user once shared are private to the caller's space, and uploads are size limited.

* analyses, scenarios, foley and speech results live in ``temp/analysis/<space_id>/``: an id of another space answers
  404 exactly like an unknown id (patch, duplicate, foley, speech, orchestrate) and feeds no agent;
* the analysis job and the agents write their results into the caller's folder; a save and a load move them between
  that folder and the project;
* the audio, sound-event and impulse-response uploads refuse a body over their cap with 413 and need a space;
* the screenshot routes are gone, and a library download leaves no file behind.

A tiny middleware stands in for ``middleware/session.py``: it sets the space id the ``x-space`` header names, for a
member (the free plan's counts are tests/test_free_plan_routes.py's).
"""

import asyncio
import json
import shutil
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from config.constants import PLAN_MEMBER
from routers import generation, impulse_responses, reprocess, sed_analysis, sed_extract, sounds
from services import paths
from services import project_scene_files as files
from services.generation_credits import GenerationCredits
from services.llm_service import LLMService
from services.metadata_store import MetadataStore

SPACE_HEADER = "x-space"


def _space() -> str:
    return uuid.uuid4().hex


def _id() -> str:
    return str(uuid.uuid4())


def _app(*routers) -> FastAPI:
    app = FastAPI()

    @app.middleware("http")
    async def space_from_header(request: Request, call_next):
        request.state.session_id = request.headers.get(SPACE_HEADER)
        request.state.user_hash, request.state.plan = request.state.session_id, PLAN_MEMBER
        return await call_next(request)

    for router in routers:
        app.include_router(router)
    return app


def _client(app: FastAPI, space: str | None) -> TestClient:
    client = TestClient(app)
    if space:
        client.headers[SPACE_HEADER] = space
    return client


def _write(space: str, prefix: str, file_id: str, data: dict) -> Path:
    folder = paths.analysis_dir(space)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{prefix}_{file_id}.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


@pytest.fixture
def analysis_root(tmp_path, monkeypatch) -> Path:
    root = tmp_path / "analysis"
    monkeypatch.setattr(paths, "TEMP_ANALYSIS_DIR", str(root))
    return root


@pytest.fixture
def started(analysis_root, monkeypatch, tmp_path) -> list:
    """The jobs the generation routes start: (space id, the job's coroutine function)."""
    jobs: list = []
    metadata = MetadataStore(str(tmp_path / "app.db"))
    metadata.init_db()
    monkeypatch.setattr(generation, "_credits", GenerationCredits(metadata))

    async def start_io_job(_job_type, space_id, run):
        jobs.append((space_id, run))
        return "job-1"

    monkeypatch.setattr(generation, "start_io_job", start_io_job)
    return jobs


# ── analyses and agent results ───────────────────────────────────────────
def test_analysis_dir_is_one_folder_per_space(analysis_root):
    space = _space()
    assert paths.analysis_dir(space) == analysis_root / space
    for bad in ("..", "../x", "ABC", ""):
        with pytest.raises(ValueError):
            paths.analysis_dir(bad)


def test_a_file_of_another_space_answers_like_an_unknown_one(started):
    owner, thief = _space(), _space()
    analysis_id, scenario_id, foley_id, speech_id = _id(), _id(), _id(), _id()
    analysis = _write(owner, "analysis", analysis_id, {"objects": [{"name": "Desk"}]})
    _write(owner, "scenarios", scenario_id, {"scenario_id": scenario_id, "scenarios": [{"title": "Office"}]})
    _write(owner, "foley", foley_id, {"sounds": []})
    _write(owner, "speech", speech_id, {"speeches": []})
    own_scenario = _id()
    _write(thief, "scenarios", own_scenario, {"scenario_id": own_scenario, "scenarios": []})
    them = _client(_app(generation.router), thief)

    def both(method: str, url: str, body: dict | None, unknown_url: str, unknown_body: dict | None) -> None:
        theirs = them.request(method, url, json=body)
        unknown = them.request(method, unknown_url, json=unknown_body)
        assert theirs.status_code == unknown.status_code == 404
        assert theirs.json() == unknown.json()

    both("PATCH", f"/api/analyze-3dmodel-result/{analysis_id}/objects/0", {"name": "Bed"},
         f"/api/analyze-3dmodel-result/{_id()}/objects/0", {"name": "Bed"})
    both("POST", f"/api/scenarios/{scenario_id}/duplicate", None, f"/api/scenarios/{_id()}/duplicate", None)
    for url in ("/api/foley-artist", "/api/speech-agent"):
        both("POST", url, {"scenario_id": scenario_id}, url, {"scenario_id": _id()})
    both("POST", "/api/orchestrate", {"scenario_id": scenario_id, "foley_data": {}, "speech_data": {}},
         "/api/orchestrate", {"scenario_id": _id(), "foley_data": {}, "speech_data": {}})

    assert started == []
    assert json.loads(analysis.read_text(encoding="utf-8"))["objects"][0]["name"] == "Desk"
    assert [p.name for p in paths.analysis_dir(thief).iterdir()] == [f"scenarios_{own_scenario}.json"]


def test_the_owner_still_patches_duplicates_and_runs_the_agents(started):
    owner = _space()
    analysis_id, scenario_id, foley_id, speech_id = _id(), _id(), _id(), _id()
    analysis = _write(owner, "analysis", analysis_id, {"objects": [{"name": "Desk"}]})
    _write(owner, "scenarios", scenario_id, {"scenario_id": scenario_id, "scenarios": [{"title": "Office"}]})
    _write(owner, "foley", foley_id, {"sounds": []})
    _write(owner, "speech", speech_id, {"speeches": []})
    me = _client(_app(generation.router), owner)

    patched = me.patch(f"/api/analyze-3dmodel-result/{analysis_id}/objects/0", json={"name": "Bed"})
    assert patched.status_code == 200 and patched.json()["name"] == "Bed"
    assert json.loads(analysis.read_text(encoding="utf-8"))["objects"][0]["name"] == "Bed"

    copy_id = me.post(f"/api/scenarios/{scenario_id}/duplicate").json()["scenario_id"]
    assert (paths.analysis_dir(owner) / f"scenarios_{copy_id}.json").is_file()

    for url, body in (
        ("/api/foley-artist", {"scenario_id": scenario_id, "analysis_id": analysis_id}),
        ("/api/speech-agent", {"scenario_id": scenario_id}),
        ("/api/orchestrate", {"scenario_id": scenario_id, "foley_data": {"sounds": []}, "speech_data": {"speeches": []}}),
        ("/api/scenarist", {"analysis_id": analysis_id}),
    ):
        assert me.post(url, json=body).status_code == 200, url
    assert [space for space, _ in started] == [owner] * 4


def test_a_request_id_that_leaves_the_folder_is_refused(started):
    me = _client(_app(generation.router), _space())
    assert me.post("/api/foley-artist", json={"scenario_id": "../x"}).status_code == 400
    assert me.post("/api/scenarios/..%2fx/duplicate").status_code in (400, 404)
    assert me.patch("/api/analyze-3dmodel-result/..%2fx/objects/0", json={}).status_code in (400, 404)
    assert started == []


def test_an_analysis_of_another_space_feeds_no_agent(analysis_root):
    owner, thief = _space(), _space()
    analysis_id = _id()
    bounds = {"min": [0, 0, 0], "max": [4, 5, 3], "width": 4, "depth": 5, "height": 3}
    _write(owner, "analysis", analysis_id, {"objects": [{"name": "Desk"}], "meta": {"total_bounds": bounds}})

    assert generation._load_analysis_groups(thief, analysis_id) == ([], "")
    assert generation._load_analysis_groups(_space(), _id()) == ([], "")
    assert generation._load_analysis_groups(owner, analysis_id)[0][0]["name"] == "Desk"

    theirs = generation._load_furniture_list(thief, analysis_id)
    assert theirs["architecturalObjects"] == [] and theirs["meta"]["room_source"] == "default"
    mine = generation._load_furniture_list(owner, analysis_id)
    assert mine["architecturalObjects"] == [{"name": "Desk"}] and mine["meta"]["total_bounds"] == bounds


def test_the_analysis_job_writes_into_the_callers_folder(started, monkeypatch):
    space = _space()

    class Llm:
        async def stream_analyze_3dmodel(self, *_args, **_kwargs):
            yield {"type": "space_title", "text": "Hall"}
            yield {"type": "object", "name": "Desk"}

    async def nothing(*_args, **_kwargs):
        return None

    async def not_cancelled(*_args, **_kwargs):
        return False

    monkeypatch.setattr(generation, "llm_service", Llm())
    for name in ("set_progress", "complete", "mark_cancelled"):
        monkeypatch.setattr(generation.job_store, name, nothing)
    monkeypatch.setattr(generation.job_store, "is_cancel_requested", not_cancelled)

    assert _client(_app(generation.router), space).post("/api/analyze-3dmodel", json={"entities": []}).status_code == 200
    [(job_space, run)] = started
    asyncio.run(run("job-1"))

    [written] = list(paths.analysis_dir(space).parent.rglob("analysis_*.json"))
    assert job_space == space and written.parent == paths.analysis_dir(space)
    assert json.loads(written.read_text(encoding="utf-8"))["objects"] == [{"name": "Desk"}]


def _quiet_job_store(monkeypatch) -> list:
    """Job store calls replaced; returns the payloads ``complete`` received."""
    completed: list = []

    async def nothing(*_args, **_kwargs):
        return None

    async def complete(_job_id, payload):
        completed.append(payload)
        return True

    async def not_cancelled(*_args, **_kwargs):
        return False

    for name in ("set_progress", "mark_cancelled"):
        monkeypatch.setattr(generation.job_store, name, nothing)
    monkeypatch.setattr(generation.job_store, "complete", complete)
    monkeypatch.setattr(generation.job_store, "is_cancel_requested", not_cancelled)
    return completed


def test_the_analysis_job_keeps_the_zones(started, monkeypatch):
    space = _space()
    zones = [{"id": "zone_1", "title": "Kitchen", "typology": "kitchen", "object_ids": ["a"], "people_share": 1.0,
              "outline": {"polygon": [[0, 0], [1, 0], [1, 1]], "z_min": 0, "z_max": 3}}]

    class Llm:
        async def stream_analyze_3dmodel(self, *_args, **_kwargs):
            yield {"type": "object", "name": "Desk"}
            yield {"type": "zones", "zones": zones}

    monkeypatch.setattr(generation, "llm_service", Llm())
    completed = _quiet_job_store(monkeypatch)

    assert _client(_app(generation.router), space).post("/api/analyze-3dmodel", json={"entities": []}).status_code == 200
    [(_, run)] = started
    asyncio.run(run("job-1"))

    [written] = list(paths.analysis_dir(space).glob("analysis_*.json"))
    saved = json.loads(written.read_text(encoding="utf-8"))
    assert saved["objects"] == [{"name": "Desk"}]  # the zones event is not an object
    assert saved["zones"] == zones and completed[0]["zones"] == zones


def test_the_shared_beds_job_returns_the_beds(started, monkeypatch):
    space = _space()
    analysis_id = _id()
    bounds = {"min": [0, 0, 0], "max": [4, 5, 3], "width": 4, "depth": 5, "height": 3}
    _write(space, "analysis", analysis_id, {"objects": [], "meta": {"total_bounds": bounds}})
    seen: dict = {}

    class Llm:
        async def async_shared_beds(self, **kwargs):
            seen.update(kwargs)
            return {"beds": [{"id": "hvac_1"}]}

    monkeypatch.setattr(generation, "llm_service", Llm())
    completed = _quiet_job_store(monkeypatch)

    body = {"user_context": "a flat", "space_typology": "apartment", "liveliness": "calm", "people_count": 4,
            "analysis_id": analysis_id}
    assert _client(_app(generation.router), space).post("/api/shared-beds", json=body).status_code == 200
    [(job_space, run)] = started
    asyncio.run(run("job-1"))

    assert job_space == space
    assert completed == [{"kind": "shared_beds", "beds": [{"id": "hvac_1"}]}]
    assert seen["space_typology"] == "apartment" and seen["people_count"] == 4
    assert seen["furniture_list"]["meta"]["total_bounds"] == bounds


def test_the_agents_write_into_the_callers_folder(analysis_root, monkeypatch):
    space = _space()
    svc = LLMService.__new__(LLMService)  # no LLM client: every call below is replaced

    async def call_llm(*_args, **_kwargs):
        return {"scenarios": []}

    async def foley(**_kwargs):
        return {"sounds": [{"prompt": "steps"}]}

    async def speech(**_kwargs):
        return {"speeches": []}

    async def orchestrate(**_kwargs):
        return {"playlist": []}

    monkeypatch.setattr(svc, "_call_llm", call_llm)
    monkeypatch.setattr(svc, "async_foley_artist", foley)
    monkeypatch.setattr(svc, "async_speech_agent", speech)
    monkeypatch.setattr(svc, "async_orchestrate_agent", orchestrate)

    async def last(stream) -> dict:
        return [event async for event in stream][-1]

    furniture = generation._load_furniture_list(space, None)
    ids = {
        "scenarios": asyncio.run(last(svc.stream_scenarist_agent(space, furniture_list=furniture)))["scenario_id"],
        "foley": asyncio.run(last(svc.stream_foley_artist(space, scenarist_agent_result={})))["foley_id"],
        "speech": asyncio.run(last(svc.stream_speech_agent(space, scenarist_agent_result={})))["speech_id"],
        "orchestrate": asyncio.run(last(svc.stream_orchestrate_agent(
            space, scenarist_agent_result={}, foley_result={}, speech_result={})))["orchestrate_id"],
    }

    written = sorted(p.relative_to(analysis_root).as_posix() for p in analysis_root.rglob("*") if p.is_file())
    assert written == sorted(f"{space}/{prefix}_{file_id}.json" for prefix, file_id in ids.items())


def test_a_save_and_a_load_move_analyses_within_the_space(analysis_root, tmp_path):
    owner, other = _space(), _space()
    _write(owner, "analysis", "a1", {"objects": ["Desk"]})
    _write(owner, "scenarios", "s1", {"scenarios": []})
    _write(other, "analysis", "a2", {"objects": ["Secret"]})
    project = tmp_path / "project"

    files.copy_analyses(project, owner, ["a1", "a2", "../a1"], ["s1"])
    assert sorted(p.name for p in (project / files.ANALYSIS_SUBDIR).iterdir()) == ["analysis_a1.json", "scenarios_s1.json"]

    shutil.rmtree(analysis_root)  # the janitor
    files.restore_analyses(project, owner)
    assert json.loads((paths.analysis_dir(owner) / "analysis_a1.json").read_text(encoding="utf-8")) == {"objects": ["Desk"]}
    assert (paths.analysis_dir(owner) / "scenarios_s1.json").is_file()
    assert not paths.analysis_dir(other).exists()


# ── uploads ──────────────────────────────────────────────────────────────
CAP = 1024

UPLOAD_ROUTES = [
    # (router module, cap constant, url, file field, other form fields)
    (sounds, "AUDIO_UPLOAD_MAX_BYTES", "/api/calibrate-audio", "audio", {}),
    (sounds, "AUDIO_UPLOAD_MAX_BYTES", "/api/audio/post-process", "audio", {}),
    (sed_extract, "AUDIO_UPLOAD_MAX_BYTES", "/api/extract-sed-segments", "file", {"segments_json": "[]"}),
    (sed_analysis, "AUDIO_UPLOAD_MAX_BYTES", "/api/analyze-sound-events", "file", {}),
    (impulse_responses, "IR_UPLOAD_MAX_BYTES", "/api/impulse-responses/upload", "file", {"name": "Hall"}),
]


@pytest.fixture
def services_ready(monkeypatch):
    """The routes check that main.py injected their service before anything else."""
    monkeypatch.setattr(sounds, "audio_service", SimpleNamespace())
    monkeypatch.setattr(sounds, "_level_profiles", SimpleNamespace())
    monkeypatch.setattr(sed_extract, "_audio_service", SimpleNamespace())
    monkeypatch.setattr(impulse_responses, "ir_service", SimpleNamespace())


@pytest.mark.usefixtures("services_ready")
@pytest.mark.parametrize("module, cap, url, field, form", UPLOAD_ROUTES, ids=[r[2] for r in UPLOAD_ROUTES])
def test_an_oversized_upload_is_refused(monkeypatch, module, cap, url, field, form):
    monkeypatch.setattr(module, cap, CAP)
    client = _client(_app(module.router), _space())
    refused = client.post(url, files={field: ("a.wav", b"x" * (CAP * 4), "audio/wav")}, data=form)
    assert refused.status_code == 413
    assert "MB" in refused.json()["detail"]


def test_the_caps_fit_through_the_tunnel():
    """Cloudflare refuses a request of 100 MB, with a page the app cannot explain."""
    from config import constants

    assert constants.AUDIO_UPLOAD_MAX_BYTES < 100 * 1000**2
    assert constants.IR_UPLOAD_MAX_BYTES < 100 * 1000**2
    assert sounds.AUDIO_UPLOAD_MAX_BYTES == sed_extract.AUDIO_UPLOAD_MAX_BYTES == sed_analysis.AUDIO_UPLOAD_MAX_BYTES
    assert impulse_responses.IR_UPLOAD_MAX_BYTES == constants.IR_UPLOAD_MAX_BYTES


NEEDS_SPACE = [
    (sounds, "POST", "/api/generate-sounds", {"json": {"sounds": [{"prompt": "rain"}]}}),
    (sounds, "POST", "/api/cleanup-generated-sounds", {}),
    (sounds, "POST", "/api/delete-generated-sounds", {"json": {"urls": []}}),
    (sounds, "POST", "/api/sounds/level-profiles", {"json": {"files": []}}),
    (sounds, "POST", "/api/calibrate-audio", {"files": {"audio": ("a.wav", b"RIFF")}}),
    (sounds, "POST", "/api/audio/post-process", {"files": {"audio": ("a.wav", b"RIFF")}}),
    (sed_extract, "POST", "/api/extract-sed-segments", {"files": {"file": ("a.wav", b"RIFF")}, "data": {"segments_json": "[]"}}),
    (sed_analysis, "POST", "/api/analyze-sound-events", {"files": {"file": ("a.wav", b"RIFF")}}),
    (impulse_responses, "POST", "/api/impulse-responses/upload", {"files": {"file": ("a.wav", b"RIFF")}, "data": {"name": "x"}}),
    (impulse_responses, "GET", "/api/impulse-responses", {}),
    (impulse_responses, "DELETE", "/api/impulse-responses/abc", {}),
    (reprocess, "POST", "/api/reprocess-sounds", {"json": {"sound_urls": [], "apply_denoising": False}}),
]


@pytest.mark.parametrize("module, method, url, kwargs", NEEDS_SPACE, ids=[f"{r[1]} {r[2]}" for r in NEEDS_SPACE])
@pytest.mark.usefixtures("services_ready")
def test_the_audio_routes_need_a_space(module, method, url, kwargs):
    assert _client(_app(module.router), None).request(method, url, **kwargs).status_code == 401


@pytest.mark.usefixtures("services_ready")
def test_a_small_upload_keeps_its_fields_and_answer(tmp_path, monkeypatch):
    space = _space()
    monkeypatch.setattr(paths, "GENERATED_SOUNDS_PARENT", str(tmp_path / "generated"))
    seen: dict = {}

    def calibrate_audio_file(input_path, output_path, target_dbfs, apply_denoising):
        seen.update(body=Path(input_path).read_bytes(), dbfs=target_dbfs, denoise=apply_denoising)
        Path(output_path).write_bytes(b"RIFF-out")

    monkeypatch.setattr(sounds, "audio_service", SimpleNamespace(calibrate_audio_file=calibrate_audio_file))
    answer = _client(_app(sounds.router), space).post(
        "/api/calibrate-audio", files={"audio": ("a.wav", b"RIFF-in")}, data={"dbfs": "-20.5", "apply_denoising": "true"},
    )

    assert answer.status_code == 200
    assert seen == {"body": b"RIFF-in", "dbfs": -20.5, "denoise": True}
    url = answer.json()["url"]
    assert url.startswith(f"/static/sounds/generated/{space}/calibrated_") and url.endswith("_-20dBFS.wav")
    assert (tmp_path / "generated" / space / url.rsplit("/", 1)[1]).read_bytes() == b"RIFF-out"


def test_a_sound_event_upload_is_queued_for_the_callers_space(monkeypatch, tmp_path):
    space = _space()
    monkeypatch.setattr(sed_analysis, "TEMP_UPLOADS_DIR", str(tmp_path / "uploads"))
    queued: list = []

    async def enqueue(job_type, job_space, payload):
        queued.append((job_space, payload))
        return "job-1"

    async def get(_job_id):
        return SimpleNamespace(position=1, total=1)

    monkeypatch.setattr(sed_analysis.job_store, "enqueue", enqueue)
    monkeypatch.setattr(sed_analysis.job_store, "get", get)
    answer = _client(_app(sed_analysis.router), space).post(
        "/api/analyze-sound-events", files={"file": ("../../a.wav", b"RIFF")}, data={"num_sounds": "4"},
    )

    assert answer.json() == {"job_id": "job-1", "position": 1, "total": 1}
    [(job_space, payload)] = queued
    kwargs = payload["kwargs"]
    assert job_space == space and kwargs["num_sounds"] == 4 and kwargs["analyze_amplitudes"] is True
    saved = Path(kwargs["audio_file_path"])
    assert saved.parent == tmp_path / "uploads" and saved.suffix == ".wav" and saved.read_bytes() == b"RIFF"


# ── removed and private files ────────────────────────────────────────────
def test_the_screenshot_routes_are_gone():
    client = _client(_app(sounds.router), _space())
    for method in ("GET", "POST", "DELETE"):
        assert client.request(method, "/api/screenshot").status_code == 404


def test_an_orchestration_takes_the_foley_and_speech_results_inline(started):
    """The app always sends the foley and speech results it holds on the scene card; there is no by-id lookup."""
    owner = _space()
    scenario_id, foley_id, speech_id = _id(), _id(), _id()
    _write(owner, "scenarios", scenario_id, {"scenario_id": scenario_id, "scenarios": []})
    _write(owner, "foley", foley_id, {"sounds": []})
    _write(owner, "speech", speech_id, {"speeches": []})
    me = _client(_app(generation.router), owner)
    for body in (
        {"scenario_id": scenario_id, "foley_id": foley_id, "speech_id": speech_id},
        {"scenario_id": scenario_id, "foley_id": foley_id, "speech_data": {}},
        {"scenario_id": scenario_id, "foley_data": {}, "speech_id": speech_id},
    ):
        assert me.post("/api/orchestrate", json=body).status_code == 422, body
    assert started == []
