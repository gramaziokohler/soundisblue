"""ElevenLabs sound effects on the server (services/elevenlabs_service.py, POST /api/elevenlabs/sound-effects).

The request is the one the browser sent before (model, duration in range only, loop, prompt influence, PCM at the
master rate with an MP3 fallback); the key comes from the server's environment only and never reaches a response or
a log, nor does what ElevenLabs answered on an error."""

import io
import json
import logging
import wave

import httpx
import numpy as np
import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from config.constants import (
    AUDIO_SAMPLE_RATE,
    ELEVENLABS_API_KEY_ENV,
    ELEVENLABS_MODEL_ID,
    PLAN_FREE,
    PLAN_MEMBER,
)
from routers import elevenlabs, tokens
from services import elevenlabs_service
from services.api_errors import ApiError, api_error_handler
from services.elevenlabs_service import ElevenLabsService
from services.plan_service import enforce_access

KEY = "xi-secret-never-shown-0123456789"
UPSTREAM_BODY = "upstream says: account ann@example.com over quota"


class Upstream:
    """ElevenLabs as an httpx transport: records requests and answers with a queue of responses."""

    def __init__(self, *responses: httpx.Response):
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responses.pop(0)

    def body(self, n: int = -1) -> dict:
        return json.loads(self.requests[n].content)


def _pcm_stereo(frames: int) -> bytes:
    left = np.arange(frames, dtype="<i2")
    right = left + 2
    return np.stack([left, right], axis=1).astype("<i2").tobytes()


def _client(upstream: Upstream, plan: str = PLAN_MEMBER) -> TestClient:
    elevenlabs.init_elevenlabs_router(ElevenLabsService(transport=httpx.MockTransport(upstream)))
    app = FastAPI(dependencies=[Depends(enforce_access)])
    app.add_exception_handler(ApiError, api_error_handler)

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.session_id, request.state.user_hash, request.state.plan = "s" * 32, "u", plan
        return await call_next(request)

    app.include_router(elevenlabs.router)
    return TestClient(app)


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setenv(ELEVENLABS_API_KEY_ENV, KEY)


def test_a_sound_comes_back_as_mono_wav_at_the_master_rate():
    upstream = Upstream(httpx.Response(200, content=_pcm_stereo(480)))
    response = _client(upstream).post("/api/elevenlabs/sound-effects", json={
        "text": "rain on a tin roof", "duration_seconds": 3, "loop": True, "prompt_influence": 0.5})
    assert response.status_code == 200 and response.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(response.content)) as wav:
        assert (wav.getnchannels(), wav.getframerate(), wav.getsampwidth()) == (1, AUDIO_SAMPLE_RATE, 2)
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
    assert samples.tolist() == (np.arange(480) + 1).tolist()  # the mean of both channels
    request = upstream.requests[0]
    assert request.url.path == "/v1/sound-generation"
    assert request.url.params["output_format"] == f"pcm_{AUDIO_SAMPLE_RATE}"
    assert request.headers["xi-api-key"] == KEY
    assert upstream.body() == {"text": "rain on a tin roof", "model_id": ELEVENLABS_MODEL_ID, "duration_seconds": 3,
                               "loop": True, "prompt_influence": 0.5}


def test_a_duration_out_of_range_is_left_to_the_model():
    upstream = Upstream(httpx.Response(200, content=_pcm_stereo(4)))
    _client(upstream).post("/api/elevenlabs/sound-effects", json={"text": "door", "duration_seconds": 90})
    assert "duration_seconds" not in upstream.body()
    assert upstream.body()["loop"] is False and upstream.body()["prompt_influence"] == 0.3


@pytest.mark.parametrize("status", [400, 403, 422])
def test_a_tier_without_pcm_falls_back_to_mp3(status):
    upstream = Upstream(httpx.Response(status, text=UPSTREAM_BODY), httpx.Response(200, content=b"ID3mp3"))
    response = _client(upstream).post("/api/elevenlabs/sound-effects", json={"text": "door"})
    assert response.status_code == 200 and response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"ID3mp3"
    assert "output_format" not in upstream.requests[1].url.params


@pytest.mark.parametrize("status, expected, code", [
    (401, 503, "not_configured"), (402, 503, "upstream_quota"), (429, 429, "rate_limited"),
    (500, 502, "upstream_error")])
def test_upstream_errors_are_clear_and_never_leak_the_key_or_the_body(status, expected, code, caplog):
    caplog.set_level(logging.DEBUG)
    upstream = Upstream(httpx.Response(status, text=UPSTREAM_BODY), httpx.Response(status, text=UPSTREAM_BODY))
    response = _client(upstream).post("/api/elevenlabs/sound-effects", json={"text": "door"})
    assert response.status_code == expected and response.json()["code"] == code
    for text in (response.text, caplog.text):
        assert KEY not in text and UPSTREAM_BODY not in text


def test_without_a_key_the_route_says_it_is_not_configured(monkeypatch):
    monkeypatch.delenv(ELEVENLABS_API_KEY_ENV)
    upstream = Upstream()
    response = _client(upstream).post("/api/elevenlabs/sound-effects", json={"text": "door"})
    assert response.status_code == 503 and response.json()["code"] == "not_configured"
    assert upstream.requests == []


def test_an_answer_above_the_byte_cap_is_refused(monkeypatch):
    monkeypatch.setattr(elevenlabs_service, "ELEVENLABS_MAX_RESPONSE_BYTES", 100)
    upstream = Upstream(httpx.Response(200, content=b"\0" * 1000))
    response = _client(upstream).post("/api/elevenlabs/sound-effects", json={"text": "door"})
    assert response.status_code == 502 and response.json()["code"] == "upstream_error"


def test_a_network_failure_never_leaks_the_key(caplog):
    caplog.set_level(logging.DEBUG)

    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot reach {request.url} with {KEY}")

    client = _client(Upstream())
    elevenlabs.init_elevenlabs_router(ElevenLabsService(transport=httpx.MockTransport(broken)))
    response = client.post("/api/elevenlabs/sound-effects", json={"text": "door"})
    assert response.status_code == 502 and response.json()["code"] == "upstream_error"
    assert KEY not in response.text and KEY not in caplog.text


def test_free_users_cannot_spend_the_servers_elevenlabs_credit():
    upstream = Upstream()
    response = _client(upstream, PLAN_FREE).post("/api/elevenlabs/sound-effects", json={"text": "door"})
    assert response.status_code == 403 and response.json()["code"] == "members_only"
    assert upstream.requests == []


def test_the_token_status_tells_whether_the_key_is_set(monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "dev")
    app = FastAPI()

    @app.middleware("http")
    async def identity(request: Request, call_next):
        request.state.user_email, request.state.access_email, request.state.user_hash = None, None, "u"
        return await call_next(request)

    app.include_router(tokens.router)
    client = TestClient(app)
    body = client.get("/api/tokens").json()
    assert body["elevenlabs_api_key_set"] is True and KEY not in str(body)
    monkeypatch.setattr(tokens, "_reset_google_client", lambda: None)
    assert client.post("/api/tokens", json={"elevenlabs_api_key": ""}).json()["elevenlabs_api_key_set"] is False
    assert client.post("/api/tokens", json={"elevenlabs_api_key": "new"}).json()["elevenlabs_api_key_set"] is True
