"""POST /api/reprocess-sounds: duplicates are dropped, at most REPROCESS_SOUNDS_MAX sounds a request, and each sound is
one use of a free account's daily audio tools. The decode pool (services/audio_decode.py) serves one decode of a user
at a time, users in turn, and refuses (429) a user with too many decodes waiting."""

import asyncio
import threading
import time

import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from config import constants
from config.constants import PLAN_FREE, PLAN_MEMBER
from routers import reprocess
from services import audio_decode, plan_service
from services import generation_credits as credits_module
from services.api_errors import ApiError, api_error_handler
from services.fair_gate import FairGate
from services.generation_credits import GenerationCredits
from services.metadata_store import MetadataStore, new_space_id
from services.plan_service import enforce_access


class FakeAudio:
    def __init__(self):
        self.calls: list[str] = []

    def reprocess_audio_file(self, path: str, apply_denoising: bool) -> None:
        self.calls.append(path)


@pytest.fixture
def env(tmp_path, monkeypatch):
    store = MetadataStore(str(tmp_path / "app.db"))
    store.init_db()
    monkeypatch.setattr(plan_service, "_credits", GenerationCredits(store))
    audio = FakeAudio()
    monkeypatch.setattr(reprocess, "audio_service", audio)
    monkeypatch.setattr(reprocess, "user_sounds_dir", lambda space_id: tmp_path / "sounds")
    (tmp_path / "sounds").mkdir()
    for name in ("a.wav", "b.wav", "c.wav", "d.wav"):
        (tmp_path / "sounds" / name).write_bytes(b"RIFF")
    users = {}
    for name, plan in (("alice", PLAN_FREE), ("mia", PLAN_MEMBER)):
        users[name] = store.create_user(f"{name}@example.com", name, plan=plan, space_id=new_space_id())

    app = FastAPI(dependencies=[Depends(enforce_access)])
    app.add_exception_handler(ApiError, api_error_handler)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        user = users[request.headers["x-user"]]
        request.state.session_id, request.state.user_hash = user["space_id"], user["user_hash"]
        request.state.plan = user["plan"]
        return await call_next(request)

    app.include_router(reprocess.router)
    client = TestClient(app)
    client.audio = audio
    return client


def send(env, user, urls):
    return env.post("/api/reprocess-sounds", headers={"x-user": user},
                    json={"sound_urls": urls, "apply_denoising": True})


def test_at_most_fifty_sounds_a_request():
    assert constants.REPROCESS_SOUNDS_MAX == 50


def test_duplicates_are_reprocessed_once(env):
    url = "/static/sounds/generated/s/a.wav"
    response = send(env, "mia", [url, url, "/static/sounds/generated/s/b.wav", url])
    assert response.json()["sounds"] == [url, "/static/sounds/generated/s/b.wav"]
    assert len(env.audio.calls) == 2


def test_each_sound_is_one_tool_use_of_a_free_account(env, monkeypatch):
    monkeypatch.setattr(credits_module, "FREE_AUDIO_TOOLS_PER_DAY", 5)
    urls = [f"/static/sounds/generated/s/{n}.wav" for n in "abc"]
    assert send(env, "alice", urls + urls).status_code == 200  # 3 different sounds: 3 uses
    refused = send(env, "alice", urls)  # 3 more would make 6
    assert refused.status_code == 429 and refused.json()["code"] == "daily_limit"
    assert len(env.audio.calls) == 3  # nothing of the refused request ran
    # Like every metered route, the access check counted one use before the route refused: one is left
    assert send(env, "alice", urls[:1]).status_code == 200
    assert send(env, "alice", urls[:1]).status_code == 429
    assert all(send(env, "mia", urls).status_code == 200 for _ in range(3))  # members are not counted


# ── the decode pool ──────────────────────────────────────────────────────
def test_one_user_never_holds_both_decode_slots(monkeypatch):
    monkeypatch.setattr(audio_decode, "_gate", FairGate(2, per_owner=1, queue_per_owner=2))
    started: list[str] = []
    release = threading.Event()

    def work(name: str) -> str:
        started.append(name)
        release.wait(5)
        return name

    async def run():
        alice = [asyncio.create_task(audio_decode.run_decode("alice", work, f"alice{n}")) for n in range(3)]
        await asyncio.sleep(0.1)
        bob = asyncio.create_task(audio_decode.run_decode("bob", work, "bob0"))
        deadline = time.monotonic() + 5
        while "bob0" not in started:
            assert time.monotonic() < deadline
            await asyncio.sleep(0.01)
        assert started == ["alice0", "bob0"]  # alice's others wait, bob gets the second slot
        with pytest.raises(ApiError) as refused:  # alice has 2 waiting already
            await audio_decode.run_decode("alice", work, "alice3")
        assert refused.value.status_code == 429 and refused.value.code == "rate_limited"
        release.set()
        return await asyncio.gather(*alice, bob)

    assert asyncio.run(run()) == ["alice0", "alice1", "alice2", "bob0"]
