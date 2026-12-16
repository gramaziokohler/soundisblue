"""Files a project's scene needs, copied between ``temp/`` and the project folder.

Generated sounds, impulse responses, analyses and simulation results are born in ``temp/``, where the janitor removes
them after 24 h. A save copies those the scene refers to into ``data/projects/<space_id>/<project_id>/``; a load puts
back what the running session reads from ``temp/``.

``folder`` is always the project's folder (``services.paths.project_dir``). Names come from the client: one that is not
a plain file name is never used, it counts as missing. A file is copied only when its space may read it, the rule of
the /static mount (``services/media_access.py``), in every login mode: its own generated sounds and impulse
responses, and solver IRs of runs it owns. Never a file of a shared folder or of another space.
"""

import logging
import os
import re
import shutil
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Callable, Iterable, Iterator, Optional
from urllib.parse import unquote, urlparse

from config.constants import (
    IMPULSE_RESPONSE_DIR,
    PFFDTD_RIR_DIR,
    PROJECT_AUDIO_SUBDIR,
    PROJECT_IR_SUBDIR,
    PYROOMACOUSTICS_RIR_DIR,
    SIMULATION_RESULTS_FILE_PREFIXES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    STATIC_MOUNT_PATH,
    TEMP_SIMULATIONS_DIR,
    TEMP_STATIC_DIR,
)
from models.schemas import SoundscapeData
from services.media_access import solver_ir_allowed, static_file_allowed
from services.paths import analysis_dir, project_file_from_url, user_sounds_dir
from utils.safe_path import is_plain_name

logger = logging.getLogger(__name__)

ANALYSIS_SUBDIR = "analysis"
_AUDIO_KEYS = ("audio_filename", "persisted_audio_filename")


class CopiedBytes:
    """What the copies made inside ``counting_copies()`` wrote (services/media_quota.py follows it)."""

    def __init__(self) -> None:
        self.nbytes = 0


_counting: ContextVar[Optional[CopiedBytes]] = ContextVar("project_scene_files_counting", default=None)


@contextmanager
def counting_copies() -> Iterator[CopiedBytes]:
    """Count the bytes the copies of this thread write until the block ends."""
    counted = CopiedBytes()
    token = _counting.set(counted)
    try:
        yield counted
    finally:
        _counting.reset(token)


def _copy(source: Path, dest: Path) -> bool:
    """Copy unless it is there already; a copy that fails is logged, never fatal to the save or load."""
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not _is_same(source, dest):
            shutil.copy2(source, dest)
            counted = _counting.get()
            if counted is not None:
                counted.nbytes += dest.stat().st_size
        return True
    except OSError as e:
        logger.warning("Could not copy %s: %s", source.name, e)
        return False


def _is_same(source: Path, dest: Path) -> bool:
    """The file itself, or an earlier copy of it: ``copy2`` keeps the time stamp. Autosave asks every few seconds."""
    if not dest.exists():
        return False
    a, b = source.stat(), dest.stat()
    return source.samefile(dest) or (a.st_size == b.st_size and a.st_mtime_ns == b.st_mtime_ns)


# ── audio ────────────────────────────────────────────────────────────────
def _audio_name(url: str) -> str:
    """File name of a sound URL, the one the static mount serves it under."""
    return unquote(os.path.basename(urlparse(url).path))


def _audio_source(url: str, space_id: str) -> Optional[Path]:
    """File behind a sound URL: under ``/static`` when the space may read it there, in one of the caller's own
    projects, or, when the file is not where the URL says, the space's generated sound of that name. Never a file of
    another space."""
    name = _audio_name(url)
    if url.startswith("blob:") or not is_plain_name(name):
        return None
    url_path = urlparse(url).path
    candidates = []
    if url_path.startswith(f"{STATIC_MOUNT_PATH}/"):
        relative = unquote(url_path[len(STATIC_MOUNT_PATH) + 1:])
        if static_file_allowed(relative, space_id):
            static = Path(TEMP_STATIC_DIR).resolve()
            direct = (static / relative).resolve()
            if direct.is_relative_to(static):
                candidates.append(direct)
    elif own := project_file_from_url(url, space_id):
        candidates.append(own)
    candidates.append(user_sounds_dir(space_id) / name)
    return next((c for c in candidates if c.is_file()), None)


def copy_audio(folder: Path, urls: Iterable[str], space_id: str) -> int:
    """Copy the sounds behind ``urls`` into the project; how many are there now."""
    copied, missing = 0, []
    for url in urls:
        source = _audio_source(url, space_id)
        if source is None:
            missing.append(url)
        else:
            copied += _copy(source, folder / PROJECT_AUDIO_SUBDIR / _audio_name(url))
    if missing:
        logger.warning("Missing audio sources (%d): %s", len(missing), missing)
    return copied


def _visit_audio_refs(scene: SoundscapeData, visit: Callable[[str], Optional[str]]) -> None:
    """Call ``visit`` with every audio file name of the scene (events and analysis cards); a string it returns
    takes the name's place."""
    for event in scene.sound_events:
        for key in ("audio_filename", "fx_audio_filename"):
            name = (getattr(event, key) or "").strip()
            if name and (new := visit(name)) is not None:
                setattr(event, key, new)
                if key == "fx_audio_filename":
                    event.fx_enabled = False

    def walk(node: object) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if key in _AUDIO_KEYS and isinstance(value, str):
                    if value.strip() and (new := visit(value.strip())) is not None:
                        node[key] = new
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(scene.analysis_state)


def recover_audio(folder: Path, scene: SoundscapeData, space_id: str) -> list[str]:
    """Make the scene's audio names match the project's files.

    A sound generated after the last copy may still be in ``temp/``: it is copied in. The references to one that is
    gone are emptied, so that the client builds no URL for it; the card keeps everything else. Returns the gone ones.
    """
    missing: dict[str, None] = {}

    def check(name: str) -> Optional[str]:
        if name not in missing and is_plain_name(name):
            dest = folder / PROJECT_AUDIO_SUBDIR / name
            if dest.is_file():
                return None
            source = user_sounds_dir(space_id) / name
            if source.is_file() and _copy(source, dest):
                return None
        missing[name] = None
        return ""

    _visit_audio_refs(scene, check)
    return list(missing)


# ── impulse responses ────────────────────────────────────────────────────
def _ir_library_dir(space_id: str) -> Path:
    return Path(IMPULSE_RESPONSE_DIR) / space_id


def copy_irs(folder: Path, urls: Iterable[str], space_id: str) -> int:
    """Copy impulse responses from the user's library, or from the solvers' output for runs the space owns, into the
    project."""
    copied = 0
    for url in urls:
        name = os.path.basename(url)
        roots = [_ir_library_dir(space_id)]
        if is_plain_name(name) and solver_ir_allowed(name, space_id):
            roots += [Path(PYROOMACOUSTICS_RIR_DIR), Path(PFFDTD_RIR_DIR)]
        source = next((r / name for r in roots if (r / name).is_file()), None) if is_plain_name(name) else None
        if source is None:
            logger.warning("IR source not found: %s", name)
        else:
            copied += _copy(source, folder / PROJECT_IR_SUBDIR / name)
    return copied


def restore_irs(folder: Path, space_id: str) -> None:
    for source in (folder / PROJECT_IR_SUBDIR).glob("*.wav"):
        dest = _ir_library_dir(space_id) / source.name
        if not dest.exists():
            _copy(source, dest)


# ── analyses and simulation results ──────────────────────────────────────
def copy_analyses(folder: Path, space_id: str, analysis_ids: Iterable[str], scenario_ids: Iterable[str]) -> None:
    """Copy the analyses and scenarios of the caller's space only: an id of another space counts as missing."""
    names = [f"analysis_{i}.json" for i in analysis_ids] + [f"scenarios_{i}.json" for i in scenario_ids]
    _copy_existing(analysis_dir(space_id), folder / ANALYSIS_SUBDIR, names)


def restore_analyses(folder: Path, space_id: str) -> None:
    """Put a project's analyses back into the analysis folder of the space that opens it."""
    for source in (folder / ANALYSIS_SUBDIR).glob("*.json"):
        dest = analysis_dir(space_id) / source.name
        if not dest.exists():
            _copy(source, dest)


def copy_results(folder: Path, simulation_ids: Iterable[Optional[str]]) -> None:
    """Copy the results JSON of each run, whichever engine wrote it."""
    names = [
        f"{prefix}{simulation_id}{SIMULATION_RESULTS_FILE_SUFFIX}"
        for simulation_id in simulation_ids if simulation_id
        for prefix in SIMULATION_RESULTS_FILE_PREFIXES
    ]
    _copy_existing(Path(TEMP_SIMULATIONS_DIR), folder, names)


def results_files(folder: Path) -> list[Path]:
    """The saved results JSON files, of every engine."""
    pattern = re.compile(
        rf"({'|'.join(map(re.escape, SIMULATION_RESULTS_FILE_PREFIXES))}).*{re.escape(SIMULATION_RESULTS_FILE_SUFFIX)}")
    return [f for f in folder.iterdir() if f.is_file() and pattern.fullmatch(f.name)] if folder.is_dir() else []


def _copy_existing(source_dir: Path, dest_dir: Path, names: Iterable[str]) -> None:
    for name in names:
        if is_plain_name(name) and (source_dir / name).is_file():
            _copy(source_dir / name, dest_dir / name)
