"""Speech delivery style: effort levels in dB(A) at 1 m (ISO 9921), orchestrate clamp, TTS annotation,
scene-edit proposal."""
from config.constants import (
    SPEECH_DBFS_DEFAULT,
    SPEECH_DBFS_MAX,
    SPEECH_DBFS_MIN,
    SPEECH_EFFORT_BAND_DB,
    SPEECH_EFFORT_NORMAL_DBA,
    TTS_CHARACTER_NAMES,
)
from models.schemas import SceneEditOp, SceneEditPlan, SceneEditSnapshot
from services.llm_service import _entry_spl
from services.scene_edit_service import normalise_plan
from services.tts_service import TTSService
from utils.speech_style import clean_style, proposed_speech_level, speech_level_band, style_level

# The orchestrator still writes dBFS (until its levels move to dB(A)): normal talk keeps its old band.
_ORCHESTRATOR_DBFS_OFFSET = SPEECH_DBFS_DEFAULT - SPEECH_EFFORT_NORMAL_DBA


def test_style_level_matches_keywords():
    assert style_level("Whispering softly")["key"] == "whisper"
    assert style_level("shouting across the hall")["key"] == "shouted"
    assert style_level("tired and slow")["key"] == "relaxed"
    assert style_level("projecting to the room")["key"] == "raised"
    assert style_level("excited and fast") is None
    assert style_level("") is None


def test_neutral_style_is_normal_speech_at_60_dba():
    band = SPEECH_EFFORT_BAND_DB
    assert speech_level_band("") == (60.0 - band, 60.0 + band, 60.0)
    assert proposed_speech_level("excited") is None


def test_styles_follow_the_iso_9921_vocal_efforts():
    # ISO 9921:2003 Table A.1, dB(A) at 1 m; whisper is the app's placeholder (ISO 9921 has none).
    assert proposed_speech_level("soft and quiet") == 54.0
    assert proposed_speech_level("projecting") == 66.0
    assert proposed_speech_level("angry") == 72.0
    assert proposed_speech_level("shouting") == 78.0
    assert proposed_speech_level("whispering") == 45.0


def test_clean_style_collapses_and_truncates():
    assert clean_style("  a \n b  ") == "a b"
    assert len(clean_style("x" * 1000)) == 200


def test_orchestrate_clamps_speech_to_style_band():
    lo, hi, default = (level + _ORCHESTRATOR_DBFS_OFFSET for level in speech_level_band("whispering"))
    # The LLM left a whisper at normal talk level: pulled down into the whisper band, 15 dB under talk.
    assert _entry_spl("-18 dBFS", "speech", "whispering") == f"{hi:g} dBFS"
    # No level at all: the band default is proposed.
    assert _entry_spl("", "speech", "whispering") == f"{default:g} dBFS"
    assert default == SPEECH_DBFS_DEFAULT - 15
    # Neutral speech keeps the old band.
    assert _entry_spl("-30 dBFS", "speech", "") == f"{SPEECH_DBFS_MIN:g} dBFS"
    assert _entry_spl("-2 dBFS", "speech", "") == f"{SPEECH_DBFS_MAX:g} dBFS"
    # Foley ignores style.
    assert _entry_spl("-20 dBFS", "sound event", "whispering") == "-20 dBFS"


def test_tts_content_annotates_style_over_whole_text():
    text = "Café ouvert"
    content = TTSService._text_content(text, " whispering ")
    assert content["text"] == text
    (note,) = content["annotations"]
    assert note == {"type": "speech_metadata", "style": "whispering", "start_index": 0,
                    "end_index": len(text.encode("utf-8"))}
    assert "annotations" not in TTSService._text_content(text, "")


def _snapshot() -> SceneEditSnapshot:
    return SceneEditSnapshot.model_validate({
        "duration_s": 60,
        "cards": [{"ref": "S1", "kind": "speech", "name": "Clara", "character": TTS_CHARACTER_NAMES[0],
                   "lines": ["Hi"]}],
        "objects": [],
        "room": None,
    })


def test_scene_edit_proposes_level_for_style():
    free = TTS_CHARACTER_NAMES[1]
    plan = SceneEditPlan(reply="ok", ops=[
        SceneEditOp(op="set_style", targets=["S1"], style="whispering"),
        SceneEditOp(op="set_style", targets=["S1"], style="shouting", db=70),
        SceneEditOp(op="add_speaker", character=free, lines=["Hey!"], position=[1, 1, 1.6], style="yelling"),
        SceneEditOp(op="add_speaker", character=TTS_CHARACTER_NAMES[2], lines=["Hi"], position=[1, 1, 1.6]),
        SceneEditOp(op="set_style", targets=["S1"], style=""),
    ])
    ops, _ = normalise_plan(plan, _snapshot())
    assert [o.op for o in ops] == ["set_style", "set_style", "add_speaker", "add_speaker", "set_style"]
    assert ops[0].db == proposed_speech_level("whispering") == 45.0
    assert ops[1].db == 70  # the agent's own level wins (dB(A) at 1 m)
    assert ops[2].db == proposed_speech_level("yelling") == 78.0
    assert ops[3].db is None  # neutral new speaker: orchestration sets the level
    assert ops[4].db == SPEECH_EFFORT_NORMAL_DBA  # back to normal talk
