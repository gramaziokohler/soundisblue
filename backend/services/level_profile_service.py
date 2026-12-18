"""Level profiles of the sound files of a space (POST /api/sounds/level-profiles).

A profile (``utils/loudness.measure_level_profile``: A-weighted correction, octave spectrum) is measured on the
stored, calibrated file, so every way a sound file is made (generation, speech, upload, library, FX save) gets one
the same way, and old scenes get theirs on their next load.

The client names a file by the URL it plays it from: its generated sound (``/static/sounds/generated/<space>/<name>``)
or a saved project's sound (``/project-files/<space>/<project>/audio/<name>``), or by a bare file name of its
generated sounds. Only files of the caller's own space are read; every name goes through ``utils/safe_path.file_in``.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urlparse

import numpy as np

from config.constants import PROJECT_AUDIO_SUBDIR
from services.paths import project_file_from_url, user_sounds_dir
from utils.audio_guard import read_audio
from utils.loudness import measure_level_profile
from utils.safe_path import file_in

logger = logging.getLogger(__name__)


def _sound_file(space_id: str, ref: str) -> Optional[Path]:
    """The existing file of the caller's space that ``ref`` names, or None."""
    name = unquote(urlparse(ref).path).rsplit("/", 1)[-1]
    candidates: list[Optional[Path]] = []
    saved = project_file_from_url(ref, space_id)
    if saved is not None and saved.parent.name == PROJECT_AUDIO_SUBDIR:
        candidates.append(file_in(saved.parent, saved.name))
    # A loaded project's sounds are also put back among the generated sounds (services/project_scene_files.py).
    candidates.append(file_in(user_sounds_dir(space_id), name))
    return next((path for path in candidates if path is not None and path.is_file()), None)


def _measure(path: Path) -> Optional[dict]:
    """Profile of the file (channels averaged), or None when it is silent or cannot be read."""
    try:
        audio, sample_rate = read_audio(str(path))
    except Exception as exc:  # not audio, or above the decode limits: no profile, the others still come back
        logger.warning("No level profile for %s: %s", path.name, exc)
        return None
    if audio.ndim == 2:
        audio = audio.mean(axis=1)
    return measure_level_profile(np.asarray(audio, dtype=np.float64), sample_rate)


class LevelProfileService:
    """Measures the level profile of sound files of a space."""

    def profiles(self, space_id: str, files: list[str]) -> dict[str, Optional[dict]]:
        """``{ref: profile or None}`` for each distinct ref in ``files``."""
        out: dict[str, Optional[dict]] = {}
        for ref in dict.fromkeys(files):
            path = _sound_file(space_id, ref) if ref else None
            out[ref] = _measure(path) if path is not None else None
        return out
