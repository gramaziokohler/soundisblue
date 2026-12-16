"""Anechoic sample recordings shipped with compas_acoustics, kept as a local copy under ``data/anechoic_sounds/``."""

import importlib.util
import logging
import shutil
from pathlib import Path
from typing import Optional

import soundfile as sf

from config.constants import (
    ANECHOIC_SOUND_CATALOGUE,
    ANECHOIC_SOUND_DURATION_DECIMALS,
    ANECHOIC_SOUND_EXTENSION,
    ANECHOIC_SOUNDS_DIR,
    ANECHOIC_SOUNDS_PACKAGE,
    ANECHOIC_SOUNDS_PACKAGE_FOLDER,
    ANECHOIC_SOUNDS_README,
)
from utils.safe_path import file_in

logger = logging.getLogger(__name__)


def locate_package_library() -> Optional[Path]:
    """The package's sample folder, found without importing the (heavy) package."""
    spec = importlib.util.find_spec(ANECHOIC_SOUNDS_PACKAGE)
    if spec is None or not spec.submodule_search_locations:
        return None
    folder = Path(next(iter(spec.submodule_search_locations))) / ANECHOIC_SOUNDS_PACKAGE_FOLDER
    return folder if folder.is_dir() else None


class AnechoicSoundService:
    def __init__(self, library_dir: Optional[Path] = None) -> None:
        self._dir = Path(library_dir if library_dir is not None else ANECHOIC_SOUNDS_DIR)
        self.ensure_library()

    def ensure_library(self) -> None:
        """Copy the catalogue files and the README from the package when missing or of another size; never raises."""
        try:
            source = locate_package_library()
            if source is None:
                logger.warning("Anechoic sample library not found in package %s", ANECHOIC_SOUNDS_PACKAGE)
                return
            self._dir.mkdir(parents=True, exist_ok=True)
            names = [f"{entry['id']}{ANECHOIC_SOUND_EXTENSION}" for entry in ANECHOIC_SOUND_CATALOGUE]
            for name in (*names, ANECHOIC_SOUNDS_README):
                src, dst = source / name, self._dir / name
                if not src.is_file():
                    continue
                if not dst.is_file() or dst.stat().st_size != src.stat().st_size:
                    shutil.copyfile(src, dst)
        except OSError:
            logger.warning("Could not copy the anechoic sample library", exc_info=True)

    def sound_path(self, sound_id: str) -> Optional[Path]:
        """The WAV file of a catalogue id, or None for an unknown id or a missing file."""
        if sound_id not in {entry["id"] for entry in ANECHOIC_SOUND_CATALOGUE}:
            return None
        path = file_in(self._dir, f"{sound_id}{ANECHOIC_SOUND_EXTENSION}")
        return path if path is not None and path.is_file() else None

    def list_sounds(self) -> list[dict]:
        """Catalogue entries whose file is present, in catalogue order, with the duration read from the file."""
        sounds = []
        for entry in ANECHOIC_SOUND_CATALOGUE:
            path = self.sound_path(entry["id"])
            if path is None:
                continue
            try:
                duration = sf.info(str(path)).duration
            except (RuntimeError, OSError):
                logger.warning("Unreadable anechoic sample %s", path, exc_info=True)
                continue
            sounds.append({**entry, "duration_s": round(duration, ANECHOIC_SOUND_DURATION_DECIMALS)})
        return sounds
