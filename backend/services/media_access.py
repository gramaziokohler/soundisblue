"""Which space may read a media file: the owner check of the /static and /project-files mounts.

The check runs on the path the mount is about to serve, after Starlette decoded the URL and normalised it
(``os.path.normpath``: ``..``, encoded slashes and backslashes are already resolved), so what is checked is what is
served. Every name is compared exactly: on Windows another letter case would reach the same file, and is refused.

/static (``temp/static``), relative path:
  sounds/generated/<space_id>/…          generated sounds of that space
  impulse_responses/<space_id>/…         uploaded impulse responses of that space
  pyroomacoustics_rir/sim_<sim_id>_…     solver IRs: a space that ran or loaded the simulation (simulation_owners)
  pffdtd_rir/pffdtd_<sim_id>_…           idem
  anything else                          nobody (also files of older builds outside a space folder)
/project-files (``data/projects``), relative path: <space_id>/<project_id>/<audio|ir_files>/<file> of that space.
"""

import re
from typing import Optional

from config.constants import (
    GENERATED_SOUND_URL_PREFIX,
    IMPULSE_RESPONSE_URL_PREFIX,
    PFFDTD_IR_FILE_PREFIX,
    PFFDTD_RIR_URL_PREFIX,
    PYROOMACOUSTICS_IR_FILE_PREFIX,
    PYROOMACOUSTICS_RIR_URL_PREFIX,
    SIMULATION_ID_PATTERN,
    STATIC_MOUNT_PATH,
)
from services import simulation_owners


def _under_static(url_prefix: str) -> tuple[str, ...]:
    return tuple(url_prefix[len(STATIC_MOUNT_PATH):].strip("/").split("/"))


_GENERATED = _under_static(GENERATED_SOUND_URL_PREFIX)  # ("sounds", "generated")
_IMPULSE_RESPONSES = _under_static(IMPULSE_RESPONSE_URL_PREFIX)
_SOLVER_IRS = {
    _under_static(PYROOMACOUSTICS_RIR_URL_PREFIX): re.compile(
        rf"^{re.escape(PYROOMACOUSTICS_IR_FILE_PREFIX)}({SIMULATION_ID_PATTERN})_"),
    _under_static(PFFDTD_RIR_URL_PREFIX): re.compile(rf"^{re.escape(PFFDTD_IR_FILE_PREFIX)}({SIMULATION_ID_PATTERN})_"),
}


def _parts(path: str) -> Optional[list[str]]:
    """The segments of a served path, or None when one could still step elsewhere (``..``, a drive, a stream)."""
    parts = path.replace("\\", "/").split("/")
    if any(p in ("", ".", "..") or ":" in p for p in parts):
        return None
    return parts


def static_file_allowed(path: str, space_id: str) -> bool:
    """May the space read ``path`` (relative to the /static folder)?"""
    parts = _parts(path)
    if not parts or not space_id:
        return False
    n = len(_GENERATED)
    if tuple(parts[:n]) == _GENERATED and len(parts) > n + 1:
        return parts[n] == space_id
    n = len(_IMPULSE_RESPONSES)
    if tuple(parts[:n]) == _IMPULSE_RESPONSES and len(parts) > n + 1:
        return parts[n] == space_id
    for folder, name in _SOLVER_IRS.items():
        if tuple(parts[:-1]) == folder:
            match = name.match(parts[-1])
            return bool(match) and simulation_owners.owns(match.group(1), space_id)
    return False


def solver_ir_allowed(name: str, space_id: str) -> bool:
    """May the space read the solver IR ``name`` (pyroomacoustics or PFFDTD output): a space that ran or loaded the
    simulation its name starts with."""
    for pattern in _SOLVER_IRS.values():
        match = pattern.match(name or "")
        if match:
            return simulation_owners.owns(match.group(1), space_id)
    return False


def project_file_allowed(path: str, space_id: str) -> bool:
    """May the space read ``path`` (relative to the projects folder)? Only files in its own space folder."""
    parts = _parts(path)
    return bool(parts) and bool(space_id) and parts[0] == space_id
