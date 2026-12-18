"""Speech characters ↔ TTS voices: names by gender, and the speech agent's picks made safe.

A speech card's character name sets its voice (``TTS_VOICE_CHARACTERS``). The
speech agent sometimes writes a name from the scenario that is not a voice name
("Peter"), or a voice name of the other gender. The frontend then gave such a
card an arbitrary voice, often a female one for a male name.
``normalize_speech_characters`` replaces each such name with a free voice name
of the person's gender, the same replacement for every block of that person.
"""
from __future__ import annotations

from config.constants import (
    TTS_CHARACTER_NAMES,
    TTS_CUSTOM_VOICE_GENDERS,
    TTS_VOICE_CHARACTERS,
    TTS_VOICE_GENDERS,
)


def character_gender(name: str) -> str | None:
    """Gender of a voice character name ("Clara" → "female"), None when unknown."""
    canonical = canonical_character(name)
    return TTS_VOICE_GENDERS.get(TTS_VOICE_CHARACTERS[canonical]) if canonical else None


def canonical_character(name: str) -> str | None:
    """The allowed character name matching ``name`` (case-insensitive), or None."""
    wanted = (name or "").strip().lower()
    return next((c for c in TTS_CHARACTER_NAMES if c.lower() == wanted), None)


def characters_by_gender(part: int = 0, parts: int = 1) -> str:
    """Prompt listing of the allowed names, grouped by the gender of their voice. With ``parts`` > 1,
    only part ``part`` of each gender's names (every ``parts``-th name): the parts share no name, so
    scenes written separately (the zones of a split space) can each draw from their own."""
    parts = max(1, parts)

    def names(gender: str) -> list[str]:
        own = [n for n in TTS_CHARACTER_NAMES if character_gender(n) == gender]
        return own[part % parts::parts]

    return "; ".join(f"{gender} voices: " + ", ".join(names(gender)) for gender in TTS_CUSTOM_VOICE_GENDERS)


def _stated_gender(entry: dict) -> str | None:
    gender = str(entry.get("gender") or "").strip().lower()
    return gender if gender in TTS_CUSTOM_VOICE_GENDERS else None


def normalize_speech_characters(speeches: list | None) -> None:
    """Make every entry's ``character`` an allowed name whose voice has the person's gender.

    In place. A name is kept when it is allowed and matches the stated ``gender``
    (or no gender was stated). Otherwise the person (keyed by the agent's name) gets
    the first unused allowed name of their gender, so distinct people keep distinct
    voices and one person's blocks (Clara_1, Clara_2) keep one voice.
    """
    entries = [e for e in (speeches or []) if isinstance(e, dict)]
    replacements: dict[str, str] = {}
    used: set[str] = set()
    pending: list[tuple[dict, str, str | None]] = []
    for entry in entries:
        raw = str(entry.get("character") or "").strip()
        gender = _stated_gender(entry)
        canonical = canonical_character(raw)
        if canonical and (gender is None or character_gender(canonical) == gender):
            entry["character"] = canonical
            used.add(canonical)
        else:
            pending.append((entry, raw, gender))
    for entry, raw, gender in pending:
        key = raw.lower()
        if key not in replacements:
            pool = [n for n in TTS_CHARACTER_NAMES if gender is None or character_gender(n) == gender]
            free = [n for n in pool if n not in used]
            replacements[key] = (free or pool)[0]
            used.add(replacements[key])
        entry["character"] = replacements[key]
