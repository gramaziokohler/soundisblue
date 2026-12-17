"""ElevenLabs sound effects made by the server, with the server's key (``ELEVENLABS_API_KEY``, read when used).

The request is the one frontend/src/services/elevenlabs.ts sent from the browser: ``POST /v1/sound-generation`` with
the pinned model, ``duration_seconds`` only within its range, ``loop`` and ``prompt_influence``, asking for raw PCM at
the master rate (``pcm_<AUDIO_SAMPLE_RATE>``, interleaved stereo int16), which comes back downmixed to mono and
wrapped in a WAV header. A tier that refuses PCM (ELEVENLABS_FORMAT_REJECTED_STATUSES) gets one retry with the default
format (MP3).

The answer is streamed with a byte cap and a timeout on an ``httpx.AsyncClient``: the event loop never waits on it.
Errors carry clear texts of our own: neither the key nor what ElevenLabs answered reaches a response or a log.
"""

import asyncio
import io
import logging
import os
import wave
from typing import Optional

import httpx
import numpy as np

from config.constants import (
    API_ERROR_NOT_CONFIGURED,
    API_ERROR_RATE_LIMITED,
    API_ERROR_UPSTREAM,
    API_ERROR_UPSTREAM_QUOTA,
    AUDIO_SAMPLE_RATE,
    ELEVENLABS_API_KEY_ENV,
    ELEVENLABS_API_URL,
    ELEVENLABS_DEFAULT_PROMPT_INFLUENCE,
    ELEVENLABS_DURATION_MAX_S,
    ELEVENLABS_DURATION_MIN_S,
    ELEVENLABS_FORMAT_REJECTED_STATUSES,
    ELEVENLABS_MAX_RESPONSE_BYTES,
    ELEVENLABS_MODEL_ID,
    ELEVENLABS_PCM_CHANNELS,
    ELEVENLABS_TIMEOUT_S,
)
from services.api_errors import ApiError

logger = logging.getLogger(__name__)

_PCM_FORMAT = f"pcm_{AUDIO_SAMPLE_RATE}"
_WAV = "audio/wav"
_MP3 = "audio/mpeg"
_SAMPLE_BYTES = 2


def _failed() -> ApiError:
    return ApiError(502, "ElevenLabs could not make this sound. Try again later.", API_ERROR_UPSTREAM)


def _refusal(status: int) -> ApiError:
    """Our text for an ElevenLabs error status; the answer's body is never read."""
    if status == 401:
        return ApiError(503, "The server's ElevenLabs key was refused. Tell the administrator.",
                        API_ERROR_NOT_CONFIGURED)
    if status == 402:
        return ApiError(503, "The server's ElevenLabs credit is used up. Tell the administrator.",
                        API_ERROR_UPSTREAM_QUOTA)
    if status == 429:
        return ApiError(429, "ElevenLabs is busy. Wait a moment, then try again.", API_ERROR_RATE_LIMITED)
    return _failed()


class _Rejected(Exception):
    """ElevenLabs answered with an error status."""

    def __init__(self, status: int) -> None:
        super().__init__(status)
        self.status = status


def _pcm_to_wav(pcm: bytes) -> bytes:
    """Interleaved int16 PCM of ELEVENLABS_PCM_CHANNELS channels -> mono 16-bit WAV at AUDIO_SAMPLE_RATE."""
    frames = len(pcm) // (_SAMPLE_BYTES * ELEVENLABS_PCM_CHANNELS)
    samples = np.frombuffer(pcm, dtype="<i2", count=frames * ELEVENLABS_PCM_CHANNELS)
    mono = np.round(samples.reshape(frames, ELEVENLABS_PCM_CHANNELS).mean(axis=1)).astype("<i2")
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(_SAMPLE_BYTES)
        wav.setframerate(AUDIO_SAMPLE_RATE)
        wav.writeframes(mono.tobytes())
    return out.getvalue()


class ElevenLabsService:
    def __init__(self, transport: Optional[httpx.AsyncBaseTransport] = None) -> None:
        self._transport = transport  # tests: an httpx.MockTransport

    async def sound_effect(
        self, text: str, duration_seconds: Optional[float] = None, loop: bool = False,
        prompt_influence: float = ELEVENLABS_DEFAULT_PROMPT_INFLUENCE,
    ) -> tuple[bytes, str]:
        """The sound's bytes and content type. Raises ApiError (503 "not_configured" without a key)."""
        key = os.environ.get(ELEVENLABS_API_KEY_ENV, "").strip()
        if not key:
            raise ApiError(503, "ElevenLabs is not set up on this server.", API_ERROR_NOT_CONFIGURED)
        body: dict = {"text": text, "model_id": ELEVENLABS_MODEL_ID}
        if duration_seconds is not None and ELEVENLABS_DURATION_MIN_S <= duration_seconds <= ELEVENLABS_DURATION_MAX_S:
            body["duration_seconds"] = duration_seconds
        body["loop"] = loop
        body["prompt_influence"] = prompt_influence
        try:
            async with httpx.AsyncClient(timeout=ELEVENLABS_TIMEOUT_S, transport=self._transport) as client:
                try:
                    pcm = await self._fetch(client, key, body, {"output_format": _PCM_FORMAT})
                except _Rejected as exc:
                    if exc.status not in ELEVENLABS_FORMAT_REJECTED_STATUSES:
                        raise
                    logger.warning("ElevenLabs refused %s (HTTP %d): retrying as MP3", _PCM_FORMAT, exc.status)
                    return await self._fetch(client, key, body, {}), _MP3
        except _Rejected as exc:
            logger.warning("ElevenLabs answered HTTP %d", exc.status)
            raise _refusal(exc.status) from None
        except httpx.HTTPError as exc:  # never the message: it may hold the request
            logger.warning("ElevenLabs could not be reached (%s)", type(exc).__name__)
            raise _failed() from None
        return await asyncio.to_thread(_pcm_to_wav, pcm), _WAV

    @staticmethod
    async def _fetch(client: httpx.AsyncClient, key: str, body: dict, params: dict) -> bytes:
        async with client.stream("POST", ELEVENLABS_API_URL, params=params, json=body,
                                 headers={"xi-api-key": key}) as response:
            if response.status_code != 200:
                raise _Rejected(response.status_code)
            content = bytearray()
            async for chunk in response.aiter_bytes():
                content += chunk
                if len(content) > ELEVENLABS_MAX_RESPONSE_BYTES:
                    logger.warning("ElevenLabs answered more than %d bytes: refused", ELEVENLABS_MAX_RESPONSE_BYTES)
                    raise _failed()
        return bytes(content)
