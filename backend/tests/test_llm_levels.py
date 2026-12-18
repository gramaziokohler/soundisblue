# backend/tests/test_llm_levels.py
"""LLM levels in dB(A) at 1 m from the source.

* the foley agent gives each sound a ``levelDbA`` (required in its structured output), guided by a
  reference ladder of source levels (anchors of sources, not of places);
* code fills ``OrchestrateEntry.spl`` as ``"NN dB(A)"``: a foley sound's level clamped to its
  category band (category default when a legacy entry has none), a speech entry's level from its
  delivery style (ISO 9921 vocal effort); the orchestrate LLM sets no level;
* the shared beds of a split scene and the sound-list prompt speak the same scale.
"""

import asyncio
import math
import re

import pytest

from config.constants import (
    LEVEL_DBA_CLAMP,
    LEVEL_DBA_DEFAULTS,
    SPEECH_EFFORT_LEVELS_DBA,
    SPEECH_EFFORT_NORMAL_DBA,
)
from models.schemas import FoleyOutput, OrchestrateLLMEntry, SharedBedsOutput
from services.llm_service import LLMService, _entry_level_dba

EFFORT = {row["key"]: row["level"] for row in SPEECH_EFFORT_LEVELS_DBA}


def _service() -> LLMService:
    # Prompt builders and the merge need no LLM client.
    return LLMService.__new__(LLMService)


def _merge(foley_sounds: list[dict], speeches: list[dict] | None = None, llm: list[dict] | None = None) -> dict:
    merged = _service()._merge_orchestrate_playlist(
        {"playlist": llm or []}, {"sounds": foley_sounds}, {"speeches": speeches or []},
    )
    return {e["id"]: e for e in merged["playlist"]}


def _sound(sid: str, category: str = "sound event", **extra) -> dict:
    return {"id": sid, "soundName": sid, "description": sid, "category": category,
            "timestamps": ["00:00" if "background" in category else "00:05"],
            "objectsInvolved": [], "position": [1, 1, 1], **extra}


# ── _entry_level_dba ──────────────────────────────────────────────────────────

def test_foley_entry_without_level_gets_its_category_default():
    assert _entry_level_dba({}, "sound event") == LEVEL_DBA_DEFAULTS["sound_event"]
    assert _entry_level_dba({}, "background sound") == LEVEL_DBA_DEFAULTS["background"]
    assert _entry_level_dba({"levelDbA": None}, "background") == LEVEL_DBA_DEFAULTS["background"]
    # Not a usable number: the default, never a crash.
    for bad in ("loud", float("nan"), float("inf"), True, [70]):
        assert _entry_level_dba({"levelDbA": bad}, "sound event") == LEVEL_DBA_DEFAULTS["sound_event"]


def test_foley_level_is_kept_inside_its_category_band():
    assert _entry_level_dba({"levelDbA": 72.5}, "sound event") == 72.5
    assert _entry_level_dba({"levelDbA": "72"}, "sound event") == 72.0  # a number sent as text
    assert _entry_level_dba({"levelDbA": 200}, "sound event") == LEVEL_DBA_CLAMP["sound_event"][1]
    assert _entry_level_dba({"levelDbA": 5}, "sound event") == LEVEL_DBA_CLAMP["sound_event"][0]
    assert _entry_level_dba({"levelDbA": 95}, "background sound") == LEVEL_DBA_CLAMP["background"][1]
    assert _entry_level_dba({"levelDbA": 0}, "background") == LEVEL_DBA_CLAMP["background"][0]


def test_speech_level_comes_from_its_delivery_style():
    assert _entry_level_dba({}, "speech", "whispering") == EFFORT["whisper"] == 45.0
    assert _entry_level_dba({}, "speech", "shouting across the room") == EFFORT["shouted"] == 78.0
    assert _entry_level_dba({}, "speech", "") == SPEECH_EFFORT_NORMAL_DBA == 60.0
    assert _entry_level_dba({}, "speech", "excited and fast") == 60.0  # no effort keyword: normal talk
    # A level on a speech entry does not override its style.
    assert _entry_level_dba({"levelDbA": 90}, "speech", "") == 60.0


# ── Orchestrate merge ─────────────────────────────────────────────────────────

def test_merge_writes_each_level_as_dba_text():
    merged = _merge(
        [
            _sound("cup_1", levelDbA=64),
            _sound("slam_1", levelDbA=86.5),
            _sound("hvac_1", "background sound", levelDbA=42),
            _sound("legacy_1"),  # a foley result saved before levels: category default
            _sound("legacy_bed_1", "background sound"),
        ],
        [
            {"id": "Ana_1", "character": "Ana", "script": "Hi", "timestamps": ["00:01"], "style": "whispering"},
            {"id": "Ben_1", "character": "Ben", "script": "Hey", "timestamps": ["00:03"]},
        ],
    )
    assert merged["cup_1"]["spl"] == "64 dB(A)"
    assert merged["slam_1"]["spl"] == "86.5 dB(A)"
    assert merged["hvac_1"]["spl"] == "42 dB(A)"
    assert merged["legacy_1"]["spl"] == f"{LEVEL_DBA_DEFAULTS['sound_event']:g} dB(A)"
    assert merged["legacy_bed_1"]["spl"] == f"{LEVEL_DBA_DEFAULTS['background']:g} dB(A)"
    assert merged["Ana_1"]["spl"] == "45 dB(A)"
    assert merged["Ben_1"]["spl"] == "60 dB(A)"


def test_merge_ignores_any_level_the_orchestrate_llm_still_writes():
    trigger = {"type": "absolute", "expression": ["00:05"], "delay": [0.0]}
    merged = _merge(
        [_sound("cup_1", levelDbA=64), _sound("hvac_1", "background sound", levelDbA=38)],
        llm=[
            {"id": "cup_1", "trigger": trigger, "variants": [1], "spl": "-3 dBFS"},
            {"id": "hvac_1", "spl": "-20 dBFS"},
        ],
    )
    assert merged["cup_1"]["spl"] == "64 dB(A)"
    assert merged["hvac_1"]["spl"] == "38 dB(A)"


def test_merge_names_the_vocal_effort_of_speech_entries():
    merged = _merge([_sound("cup_1", levelDbA=64)], [
        {"id": "Ana_1", "character": "Ana", "script": "Hi", "timestamps": ["00:01"], "style": "whispering"},
        {"id": "Ben_1", "character": "Ben", "script": "Hey", "timestamps": ["00:03"], "style": "projecting"},
        {"id": "Cy_1", "character": "Cy", "script": "Yo", "timestamps": ["00:05"]},
    ])
    assert merged["Ana_1"]["effort"] == "whisper"
    assert merged["Ben_1"]["effort"] == "raised"
    assert merged["Cy_1"]["effort"] == "normal"
    assert merged["cup_1"]["effort"] == ""


# ── Structured outputs ────────────────────────────────────────────────────────

def test_foley_schema_requires_a_level():
    schema = LLMService._to_json_schema(FoleyOutput)
    sound = schema["$defs"]["FoleySoundEvent"]
    assert "levelDbA" in sound["required"]
    assert sound["properties"]["levelDbA"]["type"] == "number"


def test_shared_beds_schema_requires_a_level():
    schema = LLMService._to_json_schema(SharedBedsOutput)
    bed = schema["$defs"]["SharedBedProposal"]
    assert "levelDbA" in bed["required"] and "spl" not in bed["properties"]


def test_orchestrate_llm_sets_no_level():
    assert "spl" not in OrchestrateLLMEntry.model_fields


# ── Prompts ───────────────────────────────────────────────────────────────────

LADDER_RULE = "at 1 m from the source, not at the listener"


def test_foley_prompt_quotes_the_reference_ladder():
    _, user = _service()._build_foley_prompts("{}", "{}")
    assert "REFERENCE LADDER" in user and LADDER_RULE in user
    assert '"levelDbA"' in user
    assert "HVAC supply grille 35-45" in user and "door slam 80-90" in user
    assert "closed window about -30 dB" in user
    assert "dBFS" not in user


def test_orchestrate_prompt_asks_for_no_level():
    system, user = _service()._build_orchestrate_prompts("{}", "{}", "{}")
    for text in (system, user):
        assert "dBFS" not in text and not re.search(r"\bspl\b", text, re.IGNORECASE)


def test_shared_beds_and_sound_list_prompts_speak_dba_at_1_m():
    svc = _service()
    _, beds = svc._build_shared_beds_prompts("a flat", "apartment", "calm", 4, None)
    assert LADDER_RULE in beds and '"levelDbA"' in beds and "dBFS" not in beds
    sound_list = svc._create_base_sound_prompt("a busy cafe", 5)
    assert LADDER_RULE in sound_list and "dBFS" not in sound_list


def test_sound_list_levels_are_dba_clamped_to_their_category():
    svc = _service()
    bed = svc._parse_prompt_and_name(
        "PROMPT: Low HVAC drone\nNAME: HVAC\nSPL: 95\nINTERVAL: 0\nDURATION: 30.0\nENTITY: NONE")
    event = svc._parse_prompt_and_name(
        "PROMPT: Cup set on saucer\nNAME: Cup\nSPL: 64\nINTERVAL: 20\nDURATION: 0.8\nENTITY: NONE")
    entity_loop = svc._parse_prompt_and_name(
        "PROMPT: Espresso machine hum\nNAME: Espresso\nSPL: 70\nINTERVAL: 0\nDURATION: 20.0\nENTITY: 2")
    missing = svc._parse_prompt_and_name(
        "PROMPT: Door closing\nNAME: Door\nINTERVAL: 60\nDURATION: 1.0\nENTITY: NONE")
    assert bed["level_dba"] == LEVEL_DBA_CLAMP["background"][1]
    assert event["level_dba"] == 64.0 and entity_loop["level_dba"] == 70.0
    assert missing["level_dba"] == LEVEL_DBA_DEFAULTS["sound_event"]
    assert "dbfs" not in event


# ── Shared beds ───────────────────────────────────────────────────────────────

class _FakeLLM:
    def __init__(self, result: dict):
        self.result = result

    async def __call__(self, *_args, **_kwargs):
        return self.result


@pytest.mark.parametrize("proposed, expected", [
    (42, 42.0), (95, LEVEL_DBA_CLAMP["background"][1]), (None, LEVEL_DBA_DEFAULTS["background"]),
])
def test_shared_bed_level_is_clamped_to_the_background_band(monkeypatch, proposed, expected):
    svc = _service()
    bed = {"id": "hvac_1", "soundName": "HVAC", "description": "air handler hum", "duration": "00:20"}
    if proposed is not None:
        bed["levelDbA"] = proposed
    monkeypatch.setattr(svc, "_call_llm", _FakeLLM({"beds": [bed]}))
    (out,) = asyncio.run(svc.async_shared_beds(furniture_list=None))["beds"]
    assert math.isclose(out["levelDbA"], expected)
    assert "spl" not in out
