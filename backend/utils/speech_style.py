"""Speech delivery style -> vocal effort level in dB(A) at 1 m (stateless).

A TTS delivery style ("whispering", "shouting across the room") is sent to Gemini
as a turn-level ``speech_metadata.style``. Every TTS file is then calibrated to the
same loudness anchor, so the playback level is the only thing that makes a
whisper quieter than normal talk. This module maps a free-text style to the vocal
effort it describes, in dB(A) at 1 m from the talker (ISO 9921:2003 Table A.1;
``SPEECH_EFFORT_LEVELS_DBA`` in config/constants.py). No matching keyword is normal
talk (``SPEECH_EFFORT_NORMAL_DBA``).
"""
from __future__ import annotations

from config.constants import (
    SPEECH_EFFORT_BAND_DB,
    SPEECH_EFFORT_LEVELS_DBA,
    SPEECH_EFFORT_NORMAL_DBA,
    TTS_STYLE_MAX_CHARS,
)


def clean_style(style: str | None) -> str:
    """A style instruction trimmed to one line of at most TTS_STYLE_MAX_CHARS."""
    text = " ".join((style or "").split())
    return text[:TTS_STYLE_MAX_CHARS]


def style_level(style: str | None) -> dict | None:
    """The SPEECH_EFFORT_LEVELS_DBA row a style falls in, or None for a neutral delivery."""
    text = clean_style(style).lower()
    if not text:
        return None
    for row in SPEECH_EFFORT_LEVELS_DBA:
        if any(keyword in text for keyword in row["keywords"]):
            return row
    return None


def speech_level_band(style: str | None) -> tuple[float, float, float]:
    """(min, max, default) dB(A) at 1 m of a speech entry with this delivery style: its effort
    level +- SPEECH_EFFORT_BAND_DB (normal talk for a neutral style)."""
    row = style_level(style)
    return _band(row["level"] if row else SPEECH_EFFORT_NORMAL_DBA)


def _band(level: float) -> tuple[float, float, float]:
    return level - SPEECH_EFFORT_BAND_DB, level + SPEECH_EFFORT_BAND_DB, level


def proposed_speech_level(style: str | None) -> float | None:
    """Level (dB(A) at 1 m) to propose for a speaker with this style, or None when it is neutral."""
    row = style_level(style)
    return row["level"] if row else None


def style_level_guidance(offset_db: float = 0.0, unit: str = "dB(A) at 1 m") -> str:
    """Prompt text listing the level band of each delivery style, each level shifted by
    ``offset_db`` and written in ``unit`` (a prompt that still works in dBFS passes its offset)."""
    parts = []
    for row in SPEECH_EFFORT_LEVELS_DBA:
        lo, hi, _ = _band(row["level"])
        parts.append(f"{row['key']} ({lo + offset_db:g} to {hi + offset_db:g} {unit})")
    return "speech with a delivery 'style' uses that style's band instead: " + ", ".join(parts)
