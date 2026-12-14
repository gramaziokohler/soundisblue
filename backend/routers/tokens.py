# backend/routers/tokens.py
# Runtime API token management

"""Router that reports and updates the runtime API tokens (Google, OpenAI, Anthropic) and resets the Google client."""

import os
import logging
from fastapi import APIRouter
from pydantic import BaseModel
from typing import Optional

router = APIRouter(prefix="/api/tokens", tags=["tokens"])
logger = logging.getLogger(__name__)


class TokenUpdateRequest(BaseModel):
    google_api_key: Optional[str] = None
    openai_api_key: Optional[str] = None
    anthropic_api_key: Optional[str] = None


class TokenStatusResponse(BaseModel):
    google_api_key_set: bool
    openai_api_key_set: bool
    anthropic_api_key_set: bool


@router.get("", response_model=TokenStatusResponse)
async def get_token_status():
    """Return which tokens are currently configured (values are never exposed)."""
    return {
        "google_api_key_set": bool(os.environ.get("GOOGLE_API_KEY")),
        "openai_api_key_set": bool(os.environ.get("OPENAI_API_KEY")),
        "anthropic_api_key_set": bool(os.environ.get("ANTHROPIC_API_KEY")),
    }


@router.post("", response_model=TokenStatusResponse)
async def update_tokens(request: TokenUpdateRequest):
    """Update API tokens at runtime (overwrites environment variables in-process)."""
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

    logger.info("Runtime tokens updated")
    return await get_token_status()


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
