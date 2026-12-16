"""ElevenLabs sound effects with the server's key (members only, config/access_policy.py).

POST /api/elevenlabs/sound-effects answers the audio itself (WAV, or MP3 when the account's tier has no PCM output):
an async call that holds no thread, so it needs no job.
"""

from typing import Optional

from fastapi import APIRouter
from fastapi.responses import Response

from models.schemas import ElevenLabsSoundEffectRequest
from services.elevenlabs_service import ElevenLabsService

router = APIRouter(prefix="/api/elevenlabs", tags=["elevenlabs"])

_service: Optional[ElevenLabsService] = None


def init_elevenlabs_router(service: ElevenLabsService) -> None:
    global _service
    _service = service


@router.post("/sound-effects", response_class=Response)
async def sound_effect(body: ElevenLabsSoundEffectRequest) -> Response:
    """503 "not_configured" without a server key; 429 "rate_limited", 503 "upstream_quota" and 502 "upstream_error"
    when ElevenLabs refuses."""
    content, media_type = await _service.sound_effect(
        body.text, body.duration_seconds, body.loop, body.prompt_influence)
    return Response(content, media_type=media_type, headers={"Cache-Control": "no-store"})
