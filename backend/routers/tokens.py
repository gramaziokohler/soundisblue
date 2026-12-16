# backend/routers/tokens.py
# Runtime API token management

"""Router that reports and updates the runtime API tokens (Google, OpenAI, Anthropic, ElevenLabs) and resets the
Google client.

The keys serve every user of the process, so only an administrator may replace them
(``access_service.may_change_api_keys``). Key values are never logged nor returned.
"""

import os
import logging
from fastapi import APIRouter, HTTPException, Request

from config.constants import ELEVENLABS_API_KEY_ENV
from models.schemas import TokenStatusResponse, TokenUpdateRequest
from services.access_service import may_change_api_keys

router = APIRouter(prefix="/api/tokens", tags=["tokens"])
logger = logging.getLogger(__name__)

_NOT_ADMIN = "Only an administrator can change the server's API keys."


@router.get("", response_model=TokenStatusResponse)
async def get_token_status(http_request: Request) -> TokenStatusResponse:
    """Return which tokens are currently configured (values are never exposed) and whether the caller may edit them."""
    return TokenStatusResponse(
        google_api_key_set=bool(os.environ.get("GOOGLE_API_KEY")),
        openai_api_key_set=bool(os.environ.get("OPENAI_API_KEY")),
        anthropic_api_key_set=bool(os.environ.get("ANTHROPIC_API_KEY")),
        elevenlabs_api_key_set=bool(os.environ.get(ELEVENLABS_API_KEY_ENV, "").strip()),
        can_edit=may_change_api_keys(http_request),
    )


@router.post("", response_model=TokenStatusResponse)
async def update_tokens(request: TokenUpdateRequest, http_request: Request) -> TokenStatusResponse:
    """Update API tokens at runtime (overwrites environment variables in-process). Administrators only: 403 else."""
    if not may_change_api_keys(http_request):
        logger.warning("Refused an API key change from a non-administrator (%s)", getattr(http_request.state, "user_hash", None))
        raise HTTPException(status_code=403, detail=_NOT_ADMIN)
    if request.google_api_key is not None:
        if request.google_api_key:
            os.environ["GOOGLE_API_KEY"] = request.google_api_key
        else:
            os.environ.pop("GOOGLE_API_KEY", None)
        _reset_google_client()

    if request.openai_api_key is not None:
        if request.openai_api_key:
            os.environ["OPENAI_API_KEY"] = request.openai_api_key
        else:
            os.environ.pop("OPENAI_API_KEY", None)

    if request.anthropic_api_key is not None:
        if request.anthropic_api_key:
            os.environ["ANTHROPIC_API_KEY"] = request.anthropic_api_key
        else:
            os.environ.pop("ANTHROPIC_API_KEY", None)

    if request.elevenlabs_api_key is not None:  # read when used (services/elevenlabs_service.py)
        if request.elevenlabs_api_key.strip():
            os.environ[ELEVENLABS_API_KEY_ENV] = request.elevenlabs_api_key.strip()
        else:
            os.environ.pop(ELEVENLABS_API_KEY_ENV, None)

    logger.info("Runtime tokens updated by %s", getattr(http_request.state, "user_hash", None))
    return await get_token_status(http_request)


def _reset_google_client():
    try:
        from services.llm_service import GOOGLE_GENAI_AVAILABLE
        from routers.generation import llm_service
        if llm_service and GOOGLE_GENAI_AVAILABLE:
            import google.genai as genai
            llm_service.gemini_client = genai.Client()
            logger.info("Google AI client reset")
        elif not GOOGLE_GENAI_AVAILABLE:
            logger.warning("Cannot reset Google AI client: google-genai package not installed")
    except Exception as e:
        logger.warning(f"Could not reset Google AI client: {e}")
