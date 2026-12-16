"""Speech characters keep a voice of the person's gender (utils/speech_characters.py,
services/tts_voice_service.pick_voice)."""
from config.constants import (
    TTS_CHARACTER_NAMES,
    TTS_LANGUAGE_MATCH_CUSTOM,
    TTS_LANGUAGE_MATCH_LIBRARY,
    TTS_VOICE_CHARACTERS,
    TTS_VOICE_GENDERS,
)
from models.schemas import SpeechOutput
from services.tts_voice_service import pick_voice
from utils.language_resolver import LanguageMatch
from utils.speech_characters import (
    character_gender,
    characters_by_gender,
    normalize_speech_characters,
)


def test_every_character_voice_has_a_gender():
    assert set(TTS_VOICE_GENDERS) == set(TTS_VOICE_CHARACTERS.values())
    assert character_gender("Clara") == "female" and character_gender("lucas") == "male"
    assert character_gender("Peter") is None
    listing = characters_by_gender()
    assert "female voices: Chloe, Emma" in listing and "male voices: Felix, Max" in listing


def test_speech_schema_requires_the_gender():
    entry = SpeechOutput.model_json_schema()["$defs"]["SpeechEntry"]
    assert "gender" in entry["required"]


def test_unknown_or_wrong_gender_names_get_a_free_voice_of_the_right_gender():
    speeches = [
        {"id": "Clara_1", "character": "clara", "gender": "female"},
        {"id": "Peter_1", "character": "Peter", "gender": "male"},
        {"id": "Peter_2", "character": "Peter", "gender": "male"},
        {"id": "Max_1", "character": "Max", "gender": "female"},   # male voice for a woman
        {"id": "Anna_1", "character": "Anna", "gender": "female"},
    ]
    normalize_speech_characters(speeches)
    names = [s["character"] for s in speeches]
    assert names[0] == "Clara"
    assert names[1] == names[2]  # one person, one voice
    for s in speeches:
        assert s["character"] in TTS_CHARACTER_NAMES
        assert character_gender(s["character"]) == s["gender"]
    assert len({names[0], names[1], names[3], names[4]}) == 4  # distinct people, distinct voices


def test_a_valid_name_without_gender_is_kept():
    speeches = [{"character": "Felix"}, {"character": "Somebody"}, "not a dict"]
    normalize_speech_characters(speeches)
    assert speeches[0]["character"] == "Felix"
    assert speeches[1]["character"] in TTS_CHARACTER_NAMES and speeches[1]["character"] != "Felix"


class _Catalog:
    """Voice library that does not list the classic voices (gender_of → None)."""

    def __init__(self, voices):
        self._voices = voices

    def gender_of(self, _voice_id):
        return None

    def voices_for(self, accent, language_code, gender=None):
        matches = [v for v in self._voices if v["accent"] == accent and v["language_code"] == language_code]
        same = [v for v in matches if gender and v["gender"] == gender]
        return sorted(same or matches, key=lambda v: v["id"])


def _regional(accent="Swiss", lang="de-CH"):
    return LanguageMatch(kind=TTS_LANGUAGE_MATCH_LIBRARY, query=accent, label=accent, accent=accent, language_code=lang)


def test_regional_swap_keeps_the_gender_when_the_library_does_not_know_the_classic_voice():
    catalog = _Catalog([
        {"id": "a-female", "gender": "female", "accent": "Swiss", "language_code": "de-CH"},
        {"id": "b-male", "gender": "male", "accent": "Swiss", "language_code": "de-CH"},
    ])
    assert pick_voice(_regional(), "Puck", catalog) == "b-male"
    assert pick_voice(_regional(), "Kore", catalog) == "a-female"


def test_regional_swap_never_crosses_gender():
    catalog = _Catalog([{"id": "a-female", "gender": "female", "accent": "Swiss", "language_code": "de-CH"}])
    assert pick_voice(_regional(), "Puck", catalog) == "Puck"  # classic male voice, not a female one


def test_custom_voice_swap_never_crosses_gender():
    match = LanguageMatch(
        kind=TTS_LANGUAGE_MATCH_CUSTOM, query="x", label="x",
        custom_voices=[{"gender": "female", "gemini_voice_id": "custom-f"}],
    )
    assert pick_voice(match, "Kore", _Catalog([])) == "custom-f"
    assert pick_voice(match, "Charon", _Catalog([])) == "Charon"
