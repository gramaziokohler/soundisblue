"""The free plan at the routes: a scene generation spends one credit (refunded when it does not finish), its steps,
clips and speech lines are capped, the models are the defaults, and the audio tools have a daily cap. Members see
exactly what they saw before. Import and the project count are also refused inside the services."""

import asyncio
import json
import time
import uuid
from types import SimpleNamespace

import fakeredis
import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from config.constants import (
    AUDIO_MODEL_SA3,
    AUDIO_MODEL_TANGOFLUX,
    DEFAULT_AUDIO_MODEL,
    DEFAULT_LLM_MODEL,
    DEFAULT_TTS_MODEL,
    FREE_CLIP_MAX_DURATION_S,
    FREE_CLIPS_PER_GENERATION,
    FREE_PROJECTS_MAX,
    FREE_PROMPT_MAX_CHARS,
    FREE_SEED_COPIES_MAX,
    FREE_SPEECH_LINES_PER_GENERATION,
    FREE_STEP_RUNS,
    FREE_TTS_LINE_MAX_CHARS,
    JOB_STATUS_CANCELLED,
    JOB_STATUS_COMPLETED,
    JOB_STATUS_ERROR,
    DBFS_MAX,
    FREE_SCENARIO_DURATION_MAX_S,
    FREE_SCENARIO_PEOPLE_MAX,
    PLAN_FREE,
    PLAN_MEMBER,
    SCENARIO_LIKELINESS_MIN,
    SOUND_CLIP_MAX_DURATION_S,
    SOUND_DURATION_PADDING_MAX_S,
    SOUND_GUIDANCE_MAX,
    SOUND_STEPS_MAX,
    STABLE_AUDIO_DEFAULT_DURATION_PADDING_S,
    STABLE_AUDIO_DEFAULT_GUIDANCE,
    STABLE_AUDIO_DEFAULT_SAMPLER,
    STABLE_AUDIO_DEFAULT_STEPS,
    TTS_MODEL_GEMINI_FLASH_LITE,
)
from models.schemas import UploadStartRequest
from routers import auth, generation, sounds, tts
from services import generation_credits as credits_module
from services import io_jobs, paths, plan_service
from services.api_errors import ApiError, api_error_handler
from services.generation_credits import GenerationCredits
from services.job_store import AsyncJobStore
from services.metadata_store import MetadataStore, new_space_id
from services.network_limits import NetworkLimits
from services.plan_service import enforce_access
from services.project_service import ProjectService
from services.upload_sessions import UploadSessions

_TERMINAL = (JOB_STATUS_COMPLETED, JOB_STATUS_ERROR, JOB_STATUS_CANCELLED)


class FakeLLM:
    """The agents: a scenarist that writes its scenario file like the real one, and steps that answer at once."""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.outcome = "done"  # "error" | "none" | "raise" | "cancel" | "hang" | "late_cancel"
        self.on_done = None  # called before the "done" event (late_cancel: the user cancels then)

    async def _run(self, name: str, on_progress, kwargs: dict, done: dict):
        self.calls.append((name, kwargs))
        if self.outcome == "raise":
            raise RuntimeError("the model failed")
        if self.outcome == "error":
            yield {"type": "error", "message": "the model refused"}
            return
        if self.outcome == "cancel":
            while True:  # until the job is cancelled: on_progress raises
                await on_progress({"thought": "thinking"})
                await asyncio.sleep(0.01)
        if self.outcome == "hang":
            await on_progress({"thought": "thinking"})
            await asyncio.sleep(60)
        if self.outcome == "none":
            return
        if self.on_done is not None:
            self.on_done()
        yield done

    def stream_scenarist_agent(self, *, space_id, on_progress, **kwargs):
        scenario_id = str(uuid.uuid4())
        if self.outcome in ("done", "late_cancel"):
            folder = paths.analysis_dir(space_id)
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"scenarios_{scenario_id}.json").write_text(
                json.dumps({"scenario_id": scenario_id, "scenarios": [{"title": "Lobby"}]}), encoding="utf-8")
        done = {"type": "done", "scenario_id": scenario_id, "result": {"scenarios": [{"title": "Lobby"}]}}
        return self._run("scenarist", on_progress, kwargs, done)

    def stream_foley_artist(self, *, on_progress, **kwargs):
        return self._run("foley", on_progress, kwargs, {"type": "done", "foley_id": "f", "result": {"sounds": []}})

    def stream_speech_agent(self, *, on_progress, **kwargs):
        return self._run("speech", on_progress, kwargs, {"type": "done", "speech_id": "s", "result": {}})

    def stream_orchestrate_agent(self, *, on_progress, **kwargs):
        return self._run("orchestrate", on_progress, kwargs, {"type": "done", "result": {"playlist": []}})

    def last(self, name: str) -> dict:
        return [kwargs for n, kwargs in self.calls if n == name][-1]


class Env:
    def __init__(self, tmp_path, monkeypatch):
        self.monkeypatch = monkeypatch
        self.store = MetadataStore(str(tmp_path / "app.db"))
        self.store.init_db()
        self.credits = GenerationCredits(self.store)
        server = fakeredis.FakeServer()
        self.jobs = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=server, decode_responses=True))
        self.redis = fakeredis.FakeRedis(server=server, decode_responses=True)
        for module in (generation, io_jobs, sounds, tts):
            monkeypatch.setattr(module, "job_store", self.jobs)
        monkeypatch.setattr(paths, "TEMP_ANALYSIS_DIR", str(tmp_path / "analysis"))
        monkeypatch.setattr(paths, "GENERATED_SOUNDS_PARENT", str(tmp_path / "sounds"))
        self.llm = FakeLLM()
        monkeypatch.setattr(generation, "llm_service", self.llm)
        for module in (generation, sounds, tts, auth, plan_service):
            monkeypatch.setattr(module, "_credits", self.credits)
        monkeypatch.setattr(auth, "metadata_store", self.store)
        self.tts_calls: list[dict] = []
        self._fake_tts(monkeypatch)
        self.users: dict[str, dict] = {}

        app = FastAPI(dependencies=[Depends(enforce_access)])
        app.add_exception_handler(ApiError, api_error_handler)

        @app.middleware("http")
        async def identity(request: Request, call_next):
            user = self.users.get(request.headers.get("x-user", ""))
            state = request.state
            state.session_id = user["space_id"] if user else ""
            state.user_hash = user["user_hash"] if user else None
            state.user_email, state.access_email = (user["email"] if user else None), None
            state.plan = user["plan"] if user else None
            state.user_status = "active"
            return await call_next(request)

        for module in (generation, sounds, tts, auth):
            app.include_router(module.router)
        self.app = app

    def _fake_tts(self, monkeypatch):
        async def generate_tts_item(_service, text, output_path, voice, language_code, tts_model, dbfs, style,
                                    on_wait=None):
            self.tts_calls.append({"text": text, "tts_model": tts_model})
            return 1.0

        monkeypatch.setattr(tts, "generate_tts_item", generate_tts_item)
        monkeypatch.setattr(tts, "voice_catalog", SimpleNamespace(dialects=lambda: []))
        monkeypatch.setattr(tts, "resolve_language", lambda *a, **k: SimpleNamespace(language_code="en-US"))
        monkeypatch.setattr(tts, "pick_voice", lambda *a: "Kore")
        monkeypatch.setattr(tts, "metadata_store", self.store)

    def user(self, name: str, plan: str = PLAN_FREE) -> str:
        email = f"{name}@example.com"
        row = self.store.create_user(email, name, plan=plan, space_id=new_space_id())
        self.users[name] = row
        return name

    def post(self, name: str, path: str, **kwargs):
        return self.client.post(path, headers={"x-user": name}, **kwargs)

    def wait(self, job_id: str) -> dict:
        deadline = time.time() + 5
        while time.time() < deadline:
            job = self.redis.hgetall(f"job:{job_id}")
            if job.get("status") in _TERMINAL:
                return job
            time.sleep(0.01)
        raise AssertionError(f"job {job_id} did not end")

    def run_job(self, name: str, path: str, body: dict) -> dict:
        response = self.post(name, path, json=body)
        assert response.status_code == 200, response.text
        return self.wait(response.json()["job_id"])

    def scenario(self, name: str) -> str:
        job = self.run_job(name, "/api/scenarist", {"user_context": "a lobby"})
        assert job["status"] == JOB_STATUS_COMPLETED, job
        return json.loads(job["result"])["scenario_id"]

    def generations(self) -> list:
        return self.store._query("SELECT user_hash, status, foley_runs, clips, speech_lines FROM generations")

    def allowance(self, name: str):
        return self.client.get("/api/me", headers={"x-user": name}).json()["generations"]


@pytest.fixture
def env(tmp_path, monkeypatch):
    environment = Env(tmp_path, monkeypatch)
    with TestClient(environment.app) as client:
        environment.client = client
        yield environment


def code(response) -> str:
    return response.json().get("code")


# ── a scene generation ───────────────────────────────────────────────────
def test_a_free_scene_generation_spends_one_credit(env):
    env.user("alice")
    assert env.allowance("alice") == {"used": 0, "limit": 3, "running": False}
    scenario_id = env.scenario("alice")
    assert env.allowance("alice") == {"used": 1, "limit": 3, "running": False}
    assert [tuple(r)[1] for r in env.generations()] == ["spent"]
    assert env.credits.generation_of(plan_service.Account(env.users["alice"]["user_hash"], PLAN_FREE), scenario_id)


@pytest.mark.parametrize("outcome, status", [
    ("error", JOB_STATUS_ERROR), ("none", JOB_STATUS_ERROR), ("raise", JOB_STATUS_ERROR),
    ("cancel", JOB_STATUS_CANCELLED)])
def test_a_scene_that_does_not_finish_gives_the_credit_back(env, outcome, status):
    env.user("alice")
    env.llm.outcome = outcome
    response = env.post("alice", "/api/scenarist", json={"user_context": "a lobby"})
    job_id = response.json()["job_id"]
    if outcome == "cancel":
        time.sleep(0.05)
        env.redis.hset(f"job:{job_id}", "cancel_requested", "1")
    assert env.wait(job_id)["status"] == status
    deadline = time.time() + 2
    while env.allowance("alice")["used"] and time.time() < deadline:
        time.sleep(0.01)
    assert env.allowance("alice") == {"used": 0, "limit": 3, "running": False}
    assert [tuple(r)[1] for r in env.generations()] == ["refunded"]


def test_a_scene_that_cannot_start_gives_the_credit_back(env, monkeypatch):
    env.user("alice")

    async def down(*_args, **_kwargs):
        raise ConnectionError("redis is down")

    monkeypatch.setattr(env.jobs, "enqueue_io", down)
    with pytest.raises(ConnectionError):
        env.post("alice", "/api/scenarist", json={"user_context": "a lobby"})
    assert [tuple(r)[1] for r in env.generations()] == ["refunded"]


def test_a_free_scenarist_runs_the_default_model_with_capped_input(env):
    env.user("alice")
    image = "data:image/jpeg;base64," + "A" * 400
    env.run_job("alice", "/api/scenarist", {
        "user_context": "x" * (FREE_PROMPT_MAX_CHARS + 500), "llm_model": "gemini-pro-latest",
        "screenshots": [image] * 6})
    call = env.llm.last("scenarist")
    assert call["llm_model"] == DEFAULT_LLM_MODEL
    assert len(call["user_context"]) == FREE_PROMPT_MAX_CHARS
    assert len(call["screenshots"]) == 3


def test_a_reference_image_above_the_size_limit_is_refused(env, monkeypatch):
    env.user("alice")
    env.user("mia", PLAN_MEMBER)
    monkeypatch.setattr(generation, "REFERENCE_IMAGE_MAX_BYTES", 30)
    monkeypatch.setattr(generation, "FREE_REFERENCE_IMAGE_MAX_BYTES", 30)
    image = "data:image/jpeg;base64," + "A" * 400
    for name in ("alice", "mia"):
        response = env.post(name, "/api/scenarist", json={"user_context": "x", "screenshots": [image]})
        assert response.status_code == 413
    assert env.generations() == []


def test_a_members_scene_is_not_counted_and_keeps_its_model(env):
    env.user("mia", PLAN_MEMBER)
    job = env.run_job("mia", "/api/scenarist", {"user_context": "a lobby", "llm_model": "gemini-pro-latest"})
    result = json.loads(job["result"])
    assert result["kind"] == "scenarist" and result["scenario_id"]
    assert env.llm.last("scenarist")["llm_model"] == "gemini-pro-latest"
    assert env.generations() == []
    assert env.allowance("mia") is None


# ── the steps of a generation ────────────────────────────────────────────
def test_a_step_needs_a_scenario_of_the_callers_own_spent_generation(env):
    env.user("alice")
    env.user("bob")
    scenario_id = env.scenario("alice")
    for name, scenario in (("bob", scenario_id), ("alice", str(uuid.uuid4()))):
        response = env.post(name, "/api/foley-artist", json={"scenario_id": scenario})
        assert response.status_code == 404 and response.json()["detail"] == "scenario_id not found"


def test_each_step_runs_three_times_and_a_failed_run_does_not_count(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    env.llm.outcome = "error"
    assert env.run_job("alice", "/api/foley-artist", {"scenario_id": scenario_id})["status"] == JOB_STATUS_ERROR
    env.llm.outcome = "done"
    for _ in range(FREE_STEP_RUNS):
        assert env.run_job("alice", "/api/foley-artist", {"scenario_id": scenario_id})["status"] == \
            JOB_STATUS_COMPLETED
    response = env.post("alice", "/api/foley-artist", json={"scenario_id": scenario_id})
    assert response.status_code == 403 and code(response) == "generation_limit"
    assert env.generations()[0]["foley_runs"] == FREE_STEP_RUNS


def test_free_steps_run_the_default_models(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    env.run_job("alice", "/api/foley-artist", {"scenario_id": scenario_id, "llm_model": "gemini-pro-latest",
                                                "audio_model": "elevenlabs"})
    assert env.llm.last("foley")["llm_model"] == DEFAULT_LLM_MODEL
    assert env.llm.last("foley")["audio_model"] == DEFAULT_AUDIO_MODEL
    env.run_job("alice", "/api/speech-agent", {"scenario_id": scenario_id, "llm_model": "gemini-pro-latest"})
    assert env.llm.last("speech")["llm_model"] == DEFAULT_LLM_MODEL
    job = env.run_job("alice", "/api/orchestrate", {
        "scenario_id": scenario_id, "foley_data": {"sounds": []}, "speech_data": {"speeches": []},
        "llm_model": "gemini-pro-latest", "mode": "reorchestrate", "edit_instruction": "y" * 5000})
    assert job["status"] == JOB_STATUS_COMPLETED
    assert env.llm.last("orchestrate")["llm_model"] == DEFAULT_LLM_MODEL
    assert len(env.llm.last("orchestrate")["edit_instruction"]) == FREE_PROMPT_MAX_CHARS


def test_a_duplicated_scene_belongs_to_the_same_generation_and_user(env):
    env.user("alice")
    env.user("bob")
    scenario_id = env.scenario("alice")
    copy = env.post("alice", f"/api/scenarios/{scenario_id}/duplicate").json()["scenario_id"]
    assert env.run_job("alice", "/api/speech-agent", {"scenario_id": copy})["status"] == JOB_STATUS_COMPLETED
    response = env.post("bob", f"/api/scenarios/{scenario_id}/duplicate")
    assert response.status_code == 404 and response.json()["detail"] == "scenario_id not found"


# ── sounds and speech of a generation ────────────────────────────────────
def _sounds(n: int, **cfg) -> list[dict]:
    return [{"prompt": f"door {i}", **cfg} for i in range(n)]


def test_free_sounds_need_a_scene(env):
    env.user("alice")
    response = env.post("alice", "/api/generate-sounds", json={"sounds": _sounds(1)})
    assert response.status_code == 403 and code(response) == "members_only"


def test_free_sounds_run_the_default_model_with_capped_clips_in_the_free_queue(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    sounds_ = _sounds(1, duration_seconds=FREE_CLIP_MAX_DURATION_S * 4, seed_copies=FREE_SEED_COPIES_MAX + 7)
    sounds_[0]["prompt"] = "p" * (FREE_PROMPT_MAX_CHARS + 100)
    response = env.post("alice", "/api/generate-sounds", json={
        "sounds": sounds_, "audio_model": AUDIO_MODEL_TANGOFLUX, "scenario_id": scenario_id})
    assert response.status_code == 200, response.text
    job = env.redis.hgetall(f"job:{response.json()['job_id']}")
    payload = json.loads(job["payload"])
    assert job["type"] == "sa3" and job["queue"] == "queue:sa3:free"
    assert payload["audio_model"] == AUDIO_MODEL_SA3 == DEFAULT_AUDIO_MODEL
    assert len(payload["clips"]) == FREE_SEED_COPIES_MAX
    assert {c["duration"] for c in payload["clips"]} == {FREE_CLIP_MAX_DURATION_S}
    assert {len(c["prompt"]) for c in payload["clips"]} == {FREE_PROMPT_MAX_CHARS}
    assert env.generations()[0]["clips"] == FREE_SEED_COPIES_MAX


def test_free_sounds_are_capped_per_generation(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    response = env.post("alice", "/api/generate-sounds", json={
        "sounds": _sounds(FREE_CLIPS_PER_GENERATION + 1), "scenario_id": scenario_id})
    assert response.status_code == 403 and code(response) == "generation_limit"
    assert env.generations()[0]["clips"] == 0


def test_clips_that_could_not_be_queued_are_given_back(env, monkeypatch):
    env.user("alice")
    scenario_id = env.scenario("alice")

    async def down(*_args, **_kwargs):
        raise ConnectionError("redis is down")

    monkeypatch.setattr(env.jobs, "enqueue", down)
    response = env.post("alice", "/api/generate-sounds", json={"sounds": _sounds(4), "scenario_id": scenario_id})
    assert response.status_code == 500
    assert env.generations()[0]["clips"] == 0


def test_a_members_sounds_are_unchanged(env):
    env.user("mia", PLAN_MEMBER)
    response = env.post("mia", "/api/generate-sounds", json={
        "sounds": _sounds(2, seed_copies=FREE_SEED_COPIES_MAX + 1, duration_seconds=SOUND_CLIP_MAX_DURATION_S),
        "audio_model": AUDIO_MODEL_TANGOFLUX})
    assert response.status_code == 200
    job = env.redis.hgetall(f"job:{response.json()['job_id']}")
    payload = json.loads(job["payload"])
    assert job["type"] == "sound" and job["queue"] == "queue:gpu"
    assert payload["audio_model"] == AUDIO_MODEL_TANGOFLUX
    assert len(payload["clips"]) == 2 * (FREE_SEED_COPIES_MAX + 1)
    assert {c["duration"] for c in payload["clips"]} == {SOUND_CLIP_MAX_DURATION_S}
    assert sorted(payload) == ["apply_denoising", "audio_model", "clips", "completed_sounds", "output_dir",
                               "total_clips", "trim_silence", "url_prefix"]
    assert env.generations() == []


def test_free_speech_runs_the_default_model_with_capped_lines(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    texts = [{"text": "t" * (FREE_TTS_LINE_MAX_CHARS + 50)}, {"text": "hello"}, {"text": "  "}]
    response = env.post("alice", "/api/generate-tts", json={
        "texts": texts, "tts_model": TTS_MODEL_GEMINI_FLASH_LITE, "scenario_id": scenario_id})
    assert response.status_code == 200, response.text
    assert env.wait(response.json()["job_id"])["status"] == JOB_STATUS_COMPLETED
    assert {c["tts_model"] for c in env.tts_calls} == {DEFAULT_TTS_MODEL}
    assert sorted(len(c["text"]) for c in env.tts_calls) == [5, FREE_TTS_LINE_MAX_CHARS]
    assert env.generations()[0]["speech_lines"] == 2


def test_free_speech_needs_a_scene_and_is_capped(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    response = env.post("alice", "/api/generate-tts", json={"texts": [{"text": "hi"}]})
    assert response.status_code == 403 and code(response) == "members_only"
    lines = [{"text": f"line {i}"} for i in range(FREE_SPEECH_LINES_PER_GENERATION + 1)]
    response = env.post("alice", "/api/generate-tts", json={"texts": lines, "scenario_id": scenario_id})
    assert response.status_code == 403 and code(response) == "generation_limit"


def test_a_members_speech_keeps_its_model(env):
    env.user("mia", PLAN_MEMBER)
    response = env.post("mia", "/api/generate-tts", json={
        "texts": [{"text": "hello"}], "tts_model": TTS_MODEL_GEMINI_FLASH_LITE})
    assert env.wait(response.json()["job_id"])["status"] == JOB_STATUS_COMPLETED
    assert env.tts_calls == [{"text": "hello", "tts_model": TTS_MODEL_GEMINI_FLASH_LITE}]


# ── daily audio tools ────────────────────────────────────────────────────
def test_audio_tools_have_a_daily_cap_for_free_users_only(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_AUDIO_TOOLS_PER_DAY", 2)
    env.user("alice")
    env.user("mia", PLAN_MEMBER)
    assert [env.post("alice", "/api/calibrate-audio").status_code for _ in range(2)] == [422, 422]
    response = env.post("alice", "/api/audio/post-process")
    assert response.status_code == 429 and code(response) == "daily_limit"
    assert all(env.post("mia", "/api/calibrate-audio").status_code == 422 for _ in range(4))


# ── /api/me ──────────────────────────────────────────────────────────────
def test_me_tells_a_free_user_the_generations_and_a_member_nothing(env):
    env.user("alice")
    env.user("mia", PLAN_MEMBER)
    env.scenario("alice")
    assert env.allowance("alice") == {"used": 1, "limit": 3, "running": False}
    assert env.allowance("mia") is None


# ── inside the services ──────────────────────────────────────────────────
def test_a_free_space_holds_at_most_the_free_number_of_projects(env):
    service = ProjectService(env.store, None, None)
    space = new_space_id()
    for n in range(FREE_PROJECTS_MAX):
        service.create(space, f"p{n}", PLAN_FREE)
    with pytest.raises(ApiError) as info:
        service.create(space, "one more", PLAN_FREE)
    assert info.value.status_code == 403 and info.value.code == "project_limit"
    assert service.create(space, "a member's", PLAN_MEMBER).name == "a member's"


def test_import_is_refused_inside_the_upload_service(env):
    uploads = UploadSessions(env.store, None, env.jobs)
    space = new_space_id()
    request = UploadStartRequest(kind="model", file_name="hall.obj", size=10)
    for call in (lambda: uploads.start(space, request, PLAN_FREE),
                 lambda: asyncio.run(uploads.complete(space, "a" * 32, PLAN_FREE)),
                 lambda: asyncio.run(uploads.reimport(space, "b" * 32, {}, PLAN_FREE)),
                 lambda: uploads.start(space, request, None)):
        with pytest.raises(ApiError) as info:
            call()
        assert info.value.status_code == 403 and info.value.code == "members_only"


# ── what a cancel or a failure gives back ────────────────────────────────
def _cancel_when_running(env, job_id: str) -> None:
    time.sleep(0.05)
    env.redis.hset(f"job:{job_id}", "cancel_requested", "1")


def test_a_cancelled_scenes_partial_text_is_cleared(env):
    env.user("alice")
    env.llm.outcome = "cancel"
    job_id = env.post("alice", "/api/scenarist", json={"user_context": "a lobby"}).json()["job_id"]
    _cancel_when_running(env, job_id)
    job = env.wait(job_id)
    assert job["status"] == JOB_STATUS_CANCELLED and job.get("partial", "") == ""


def test_a_scene_cancelled_after_its_scenario_was_written_spends_the_credit(env):
    env.user("alice")
    env.llm.outcome = "late_cancel"
    holder: dict = {}
    env.llm.on_done = lambda: env.redis.hset(f"job:{holder['job_id']}", "cancel_requested", "1")
    original = env.jobs.enqueue_io

    async def remember(*args, **kwargs):
        holder["job_id"] = await original(*args, **kwargs)
        return holder["job_id"]

    env.monkeypatch.setattr(env.jobs, "enqueue_io", remember)
    job_id = env.post("alice", "/api/scenarist", json={"user_context": "a lobby"}).json()["job_id"]
    env.wait(job_id)
    assert [tuple(r)[1] for r in env.generations()] == ["spent"]


def test_a_step_cancelled_after_its_model_started_keeps_its_count(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    env.llm.outcome = "cancel"
    job_id = env.post("alice", "/api/foley-artist", json={"scenario_id": scenario_id}).json()["job_id"]
    _cancel_when_running(env, job_id)
    assert env.wait(job_id)["status"] == JOB_STATUS_CANCELLED
    time.sleep(0.05)
    assert env.generations()[0]["foley_runs"] == 1


def test_a_step_that_raised_gives_its_count_back(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    env.llm.outcome = "raise"
    assert env.run_job("alice", "/api/foley-artist", {"scenario_id": scenario_id})["status"] == JOB_STATUS_ERROR
    time.sleep(0.05)
    assert env.generations()[0]["foley_runs"] == 0


def _cancelled_at_once(env):
    """Every IO job is created already cancelled: as if the user cancelled it while it waited for its slot."""
    original = env.jobs.enqueue_io

    async def cancelled(*args, **kwargs):
        job_id = await original(*args, **kwargs)
        await env.jobs.cancel(job_id)
        return job_id

    env.monkeypatch.setattr(env.jobs, "enqueue_io", cancelled)


def test_jobs_cancelled_before_their_model_started_give_everything_back(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    _cancelled_at_once(env)
    foley = env.post("alice", "/api/foley-artist", json={"scenario_id": scenario_id}).json()["job_id"]
    scene = env.post("alice", "/api/scenarist", json={"user_context": "a lobby"}).json()["job_id"]
    for job_id in (foley, scene):
        assert env.wait(job_id)["status"] == JOB_STATUS_CANCELLED
    deadline = time.time() + 2
    while len([r for r in env.generations() if tuple(r)[1] == "refunded"]) < 1 and time.time() < deadline:
        time.sleep(0.01)
    rows = env.generations()
    assert [tuple(r)[1] for r in rows] == ["spent", "refunded"]
    assert rows[0]["foley_runs"] == 0
    assert env.llm.calls == [("scenarist", env.llm.calls[0][1])]  # no model call after the first scene


def test_a_free_agent_job_that_runs_too_long_is_stopped_and_refunded(env):
    env.monkeypatch.setattr(generation, "FREE_AGENT_JOB_TIMEOUT_S", 0.2)
    env.user("alice")
    env.llm.outcome = "hang"
    job = env.run_job("alice", "/api/scenarist", {"user_context": "a lobby"})
    assert job["status"] == JOB_STATUS_ERROR and "too long" in job["error"]
    deadline = time.time() + 2
    while env.allowance("alice")["used"] and time.time() < deadline:
        time.sleep(0.01)
    assert [tuple(r)[1] for r in env.generations()] == ["refunded"]


def test_a_scene_records_its_job_on_the_generation(env):
    env.user("alice")
    job_id = env.post("alice", "/api/scenarist", json={"user_context": "a lobby"}).json()["job_id"]
    env.wait(job_id)
    assert env.store._query("SELECT job_id FROM generations")[0]["job_id"] == job_id


def test_a_spent_scene_whose_result_could_not_be_stored_is_refunded(env):
    env.user("alice")
    original = env.jobs.complete

    async def broken(job_id, result):
        if isinstance(result, dict) and result.get("kind") == "scenarist":
            raise ConnectionError("redis went away")
        return await original(job_id, result)

    env.monkeypatch.setattr(env.jobs, "complete", broken)
    job = env.run_job("alice", "/api/scenarist", {"user_context": "a lobby"})
    assert job["status"] == JOB_STATUS_ERROR
    deadline = time.time() + 2
    while env.allowance("alice")["used"] and time.time() < deadline:
        time.sleep(0.01)
    assert [tuple(r)[1] for r in env.generations()] == ["refunded"]
    assert env.store._query("SELECT * FROM generation_scenarios") == []


def test_free_agent_jobs_run_in_the_free_pool(env, monkeypatch):
    seen: list[bool] = []
    original = io_jobs.start_io_job

    async def spy(job_type, session_id, factory, **kwargs):
        seen.append(kwargs.get("free", False))
        return await original(job_type, session_id, factory, **kwargs)

    monkeypatch.setattr(generation, "start_io_job", spy)
    monkeypatch.setattr(tts, "start_io_job", spy)
    env.user("alice")
    env.user("mia", PLAN_MEMBER)
    scenario_id = env.scenario("alice")
    env.run_job("alice", "/api/speech-agent", {"scenario_id": scenario_id})
    env.run_job("alice", "/api/generate-tts", {"texts": [{"text": "hi"}], "scenario_id": scenario_id})
    env.run_job("mia", "/api/scenarist", {"user_context": "a lobby"})
    env.run_job("mia", "/api/generate-tts", {"texts": [{"text": "hi"}]})
    assert seen == [True, True, True, False, False]


# ── numbers a request may carry ──────────────────────────────────────────
def _raw(env, name: str, path: str, text: str):
    """A JSON body as written (``NaN`` and ``Infinity`` included, which json.dumps of a test would refuse)."""
    return env.client.post(path, content=text, headers={"x-user": name, "content-type": "application/json"})


def _payload(env, response) -> dict:
    assert response.status_code == 200, response.text
    return json.loads(env.redis.hgetall(f"job:{response.json()['job_id']}")["payload"])


def test_a_free_sound_is_built_from_the_allowed_fields_only(env):
    env.user("alice")
    scenario_id = env.scenario("alice")
    sound = {"prompt": "door", "steps": 10_000, "guidance_scale": 99, "duration_padding_sec": 500,
             "sampler_type": "anything", "seed_copies": 1, "duration_seconds": 4, "dbfs": 40, "evil": "x",
             "entity": {"position": [1, 2, 3], "index": 2}, "one_shot": True}
    clip = _payload(env, env.post("alice", "/api/generate-sounds", json={
        "sounds": [sound], "scenario_id": scenario_id}))["clips"][0]
    assert (clip["steps"], clip["cfg_scale"], clip["duration_padding_sec"], clip["sampler_type"]) == (
        STABLE_AUDIO_DEFAULT_STEPS, STABLE_AUDIO_DEFAULT_GUIDANCE, STABLE_AUDIO_DEFAULT_DURATION_PADDING_S,
        STABLE_AUDIO_DEFAULT_SAMPLER)
    assert clip["duration"] == 4 and clip["dbfs"] == DBFS_MAX and clip["position"] == [1, 2, 3]
    assert clip["trim_silence"] is True and "evil" not in clip


@pytest.mark.parametrize("field, value", [
    ("duration_seconds", "NaN"), ("duration_seconds", "-3"), ("duration_seconds", "Infinity"), ("dbfs", "NaN"),
    ("seed_copies", "NaN"), ("interval_seconds", "-Infinity")])
def test_a_free_sound_with_a_number_that_is_not_finite_or_negative_is_refused(env, field, value):
    env.user("alice")
    scenario_id = env.scenario("alice")
    response = _raw(env, "alice", "/api/generate-sounds",
                    f'{{"sounds": [{{"prompt": "door", "{field}": {value}}}], "scenario_id": "{scenario_id}"}}')
    assert response.status_code == 400
    assert env.generations()[0]["clips"] == 0


@pytest.mark.parametrize("model", [AUDIO_MODEL_SA3, AUDIO_MODEL_TANGOFLUX])
@pytest.mark.parametrize("field, value", [
    ("steps", SOUND_STEPS_MAX + 1), ("steps", 0), ("guidance_scale", SOUND_GUIDANCE_MAX + 1),
    ("guidance_scale", -1), ("duration_seconds", SOUND_CLIP_MAX_DURATION_S + 1),
    ("duration_padding_sec", SOUND_DURATION_PADDING_MAX_S + 1), ("duration_padding_sec", -1),
    ("steps", "NaN"), ("guidance_scale", "Infinity"), ("dbfs", "NaN"), ("base_dbfs", "NaN")])
def test_everyone_has_hard_limits_on_the_clip_numbers(env, model, field, value):
    if field == "duration_padding_sec" and model == AUDIO_MODEL_TANGOFLUX:
        pytest.skip("only Stable Audio 3 reads a duration padding")
    env.user("mia", PLAN_MEMBER)
    sound = {"prompt": "door"}
    body = {"sounds": [sound], "audio_model": model}
    if field == "base_dbfs":
        body["base_dbfs"] = "@"
    else:
        sound[field] = "@"
    response = _raw(env, "mia", "/api/generate-sounds", json.dumps(body).replace('"@"', str(value)))
    assert response.status_code == 400, response.text


@pytest.mark.parametrize("model", [AUDIO_MODEL_SA3, AUDIO_MODEL_TANGOFLUX])
def test_every_value_the_interface_offers_passes_the_hard_limits(env, model):
    env.user("mia", PLAN_MEMBER)
    sounds = [{"prompt": "a", "steps": 100, "guidance_scale": 10, "duration_seconds": 30,
               "duration_padding_sec": 6, "dbfs": -60, "interval_seconds": 300},
              {"prompt": "b", "steps": 10, "guidance_scale": 0, "duration": 1, "seed_copies": 5}]
    clips = _payload(env, env.post("mia", "/api/generate-sounds", json={"sounds": sounds, "audio_model": model}))[
        "clips"]
    assert len(clips) == 6


def test_a_free_scene_request_has_its_numbers_cut_to_range(env):
    env.user("alice")
    env.user("mia", PLAN_MEMBER)
    body = {"user_context": "a lobby", "duration": 100_000, "people_count": 9999, "likeliness": -5}
    env.run_job("alice", "/api/scenarist", body)
    call = env.llm.last("scenarist")
    assert (call["duration"], call["people_count"], call["likeliness"]) == (
        FREE_SCENARIO_DURATION_MAX_S, FREE_SCENARIO_PEOPLE_MAX, SCENARIO_LIKELINESS_MIN)
    env.run_job("mia", "/api/scenarist", body)
    call = env.llm.last("scenarist")
    assert (call["duration"], call["people_count"], call["likeliness"]) == (100_000, 9999, -5)


def test_speech_lines_with_a_level_that_is_not_finite_are_refused(env):
    env.user("alice")
    env.user("mia", PLAN_MEMBER)
    scenario_id = env.scenario("alice")
    for name, extra in (("alice", f', "scenario_id": "{scenario_id}"'), ("mia", "")):
        response = _raw(env, name, "/api/generate-tts", f'{{"texts": [{{"text": "hi", "dbfs": NaN}}]{extra}}}')
        assert response.status_code == 400, response.text
    response = env.post("alice", "/api/generate-tts", json={
        "texts": [{"text": "hi", "dbfs": 50, "position": [1, 2, 3]}], "scenario_id": scenario_id})
    result = json.loads(env.wait(response.json()["job_id"])["result"])
    assert result[0]["volume_dbfs"] == DBFS_MAX


@pytest.mark.parametrize("path, field", [("/api/calibrate-audio", "dbfs"),
                                         ("/api/audio/post-process", "noise_reduction_strength")])
@pytest.mark.parametrize("value", ["nan", "inf", "-inf"])
def test_audio_tools_refuse_numbers_that_are_not_finite(env, path, field, value):
    env.user("mia", PLAN_MEMBER)
    response = env.client.post(path, headers={"x-user": "mia"}, data={field: value},
                               files={"audio": ("a.wav", b"RIFF0000WAVE", "audio/wav")})
    assert response.status_code == 400, response.text


def test_a_full_space_makes_no_more_sounds(env, monkeypatch):
    from services import media_quota as quota_module
    env.user("alice")
    scenario_id = env.scenario("alice")
    monkeypatch.setattr(quota_module, "FREE_MEDIA_MAX_BYTES", 0)
    for path, kwargs in (
            ("/api/generate-sounds", {"json": {"sounds": _sounds(1), "scenario_id": scenario_id}}),
            ("/api/generate-tts", {"json": {"texts": [{"text": "hi"}], "scenario_id": scenario_id}}),
            ("/api/calibrate-audio", {"files": {"audio": ("a.wav", b"RIFF", "audio/wav")}}),
            ("/api/audio/post-process", {"files": {"audio": ("a.wav", b"RIFF", "audio/wav")}})):
        response = env.post("alice", path, **kwargs)
        assert response.status_code == 403 and code(response) == "storage_limit", (path, response.text)
    row = env.generations()[0]
    assert (row["clips"], row["speech_lines"]) == (0, 0)


def test_deleting_generated_sounds_drops_the_cached_media_sum(env):
    from services import paths as paths_module
    from services.media_quota import media_quota
    env.user("alice")
    space = env.users["alice"]["space_id"]
    folder = paths_module.user_sounds_dir(space)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "a.wav").write_bytes(b"x" * 10)
    media_quota.forget(space)
    assert media_quota.used(space) == 10
    response = env.post("alice", "/api/delete-generated-sounds",
                        json={"urls": [f"/static/sounds/generated/{space}/a.wav"]})
    assert response.json() == {"deleted": 1}
    assert media_quota.used(space) == 0


# ── multipliers of the clip plans, for everyone ──────────────────────────
@pytest.mark.parametrize("model", [AUDIO_MODEL_SA3, AUDIO_MODEL_TANGOFLUX])
@pytest.mark.parametrize("copies", [10**9, 0, -1, 2.5, "3", True, None])
def test_everyone_has_a_hard_range_of_copies(env, model, copies):
    """A member's seed_copies used to multiply the plan unchecked: 10**9 copies were built in memory."""
    env.user("mia", PLAN_MEMBER)
    body = {"sounds": [{"prompt": "door", "seed_copies": copies}], "audio_model": model}
    response = env.post("mia", "/api/generate-sounds", json=body)
    assert response.status_code == 400, response.text
    assert "seed_copies" in response.json()["detail"]


def test_the_texts_and_the_clips_of_a_request_have_hard_limits(env, monkeypatch):
    from config import constants

    env.user("mia", PLAN_MEMBER)
    long = env.post("mia", "/api/generate-sounds", json={
        "sounds": [{"prompt": "x" * (constants.SOUND_TEXT_MAX_CHARS + 1)}]})
    assert long.status_code == 400 and "prompt" in long.json()["detail"]
    too_many = env.post("mia", "/api/generate-sounds", json={"sounds": _sounds(
        constants.SOUND_CLIPS_PER_REQUEST_MAX // constants.SOUND_SEED_COPIES_MAX + 1,
        seed_copies=constants.SOUND_SEED_COPIES_MAX)})
    assert too_many.status_code == 400 and "clips" in too_many.json()["detail"]
    assert constants.SOUND_SEED_COPIES_MAX >= FREE_SEED_COPIES_MAX


def test_the_clip_plan_is_built_off_the_event_loop(env, monkeypatch):
    import threading

    env.user("mia", PLAN_MEMBER)
    threads = []
    build = sounds._build_clip_plan
    monkeypatch.setattr(sounds, "_build_clip_plan",
                        lambda *args: threads.append(threading.current_thread().name) or build(*args))
    loop_thread = []

    @env.app.get("/loop-thread")
    async def where() -> dict:
        loop_thread.append(threading.current_thread().name)
        return {}

    env.client.get("/loop-thread", headers={"x-user": "mia"})
    assert env.post("mia", "/api/generate-sounds", json={
        "sounds": _sounds(1), "audio_model": AUDIO_MODEL_TANGOFLUX}).status_code == 200
    assert threads and threads[0] != loop_thread[0]


def test_the_free_accounts_of_one_network_share_a_daily_scene_cap(env):
    """The route passes the client address (``client_ip``) to the credits: the second account of the same client is
    refused once the network's cap is reached, with the network's own code."""
    env.credits._network = NetworkLimits(env.store, secret="s", exempt=(), generations_per_day=1)
    env.user("alice")
    env.user("bob")
    env.scenario("alice")
    response = env.post("bob", "/api/scenarist", json={"user_context": "a lobby"})
    assert response.status_code == 429 and response.json()["code"] == "network_limit"
    assert env.allowance("bob") == {"used": 0, "limit": 3, "running": False}
