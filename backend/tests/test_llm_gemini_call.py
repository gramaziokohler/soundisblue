# backend/tests/test_llm_gemini_call.py
"""Gemini structured calls (services/llm_service.py ``_call_llm``) and their error message.

* Gemini 3 loops at temperatures below its default 1.0 (Google's Gemini 3 guide): the scene
  edit agent, called at 0.2, repeated words inside a JSON string until the output limit and
  the chat showed "Unterminated string…". A caller's temperature is not sent to Gemini.
* An answer that is not complete JSON reaches the user as a plain message, not a parser error.
"""
import asyncio
import json
from types import SimpleNamespace

from models.schemas import SceneEditPlan
from services.llm_service import LLMService
from utils.llm_errors import llm_error_message


def _chunk(text: str) -> SimpleNamespace:
    part = SimpleNamespace(text=text, thought=False)
    return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=[part]))])


class _FakeModels:
    def __init__(self, answer: str):
        self.answer = answer
        self.configs: list = []

    async def generate_content_stream(self, *, model, contents, config):
        self.configs.append(config)

        async def _stream():
            yield _chunk(self.answer)

        return _stream()


def _fake_client(answer: str) -> tuple[SimpleNamespace, _FakeModels]:
    models = _FakeModels(answer)
    return SimpleNamespace(aio=SimpleNamespace(models=models)), models


def test_gemini_call_keeps_the_default_temperature():
    client, models = _fake_client(json.dumps({"ops": [], "reply": "ok"}))
    result = asyncio.run(
        LLMService(client)._call_llm("edit", "system", response_schema=SceneEditPlan, temperature=0.2)
    )
    assert result == {"ops": [], "reply": "ok"}
    assert models.configs[0].temperature is None


def test_cut_off_json_answer_gives_a_plain_message():
    try:
        json.loads('{"ops": [{"title": "Emma Track Node Track Node')
    except json.JSONDecodeError as exc:
        message = llm_error_message(exc)
    assert "Unterminated" not in message
    assert "try again" in message.lower()
