"""Path helpers: the folders of a user's generated sounds, analyses, projects, uploads and exports.

Local models (``project_dir`` and the ``model_*`` helpers) live under ``data/projects/<space_id>/<project_id>/``.
Those helpers raise ``ValueError`` for any id that is not in its exact format, so a crafted id never leaves the
root. They only build paths: nothing is created or read.
"""

import re
from pathlib import Path
from urllib.parse import unquote, urlparse

from config.constants import (
    BACKEND_DIR,
    BUG_REPORT_ID_PATTERN,
    BUG_REPORTS_DIR,
    DIRECTIVITY_DATA_DIR,
    EXPORT_ID_PATTERN,
    GRID_HEATMAP_DIR,
    IMPULSE_RESPONSE_DIR,
    MESH_HASH_PATTERN,
    MODEL_FILE_EXTENSIONS,
    PFFDTD_FIELD_DIR,
    PFFDTD_FREE_DIR,
    PFFDTD_RIR_DIR,
    PREFLIGHT_PAYLOAD_DIR,
    PROJECT_ARCHIVE_EXTENSION,
    PROJECT_ID_PATTERN,
    PROJECT_FILES_URL_PREFIX,
    PROJECTS_DATA_DIR,
    PYROOMACOUSTICS_RIR_DIR,
    SIMULATION_OWNER_ID_PATTERN,
    SIMULATION_OWNERS_DIR,
    SIMULATION_RESULTS_FILE_PREFIXES,
    SIMULATION_RESULTS_FILE_SUFFIX,
    SPACE_ID_PATTERN,
    STABLE_AUDIO_SOURCE_DIR,
    TEMP_ANALYSIS_DIR,
    TEMP_EXPORTS_DIR,
    TEMP_FINISHED_SIMULATIONS_DIR,
    TEMP_SIMULATIONS_DIR,
    TEMP_UPLOADS_DIR,
    UPLOAD_ID_PATTERN,
    USER_HASH_PATTERN,
)
from utils.safe_path import is_plain_name

GENERATED_SOUNDS_PARENT = str(BACKEND_DIR / "temp" / "static" / "sounds" / "generated")


def user_sounds_dir(session_id: str) -> Path:
    return Path(GENERATED_SOUNDS_PARENT) / session_id


def _checked(value: str, pattern: str, label: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError(f"invalid {label}: {value!r}")
    return value


def project_dir(space_id: str, project_id: str) -> Path:
    return (
        Path(PROJECTS_DATA_DIR)
        / _checked(space_id, SPACE_ID_PATTERN, "space id")
        / _checked(project_id, PROJECT_ID_PATTERN, "project id")
    )


def project_file_from_url(url: str, space_id: str) -> Path | None:
    """File behind a ``/project-files/<space_id>/<project_id>/<folder>/<name>`` URL of the caller's own space.

    None for any other URL, another space's included. The file need not exist.
    """
    parts = unquote(urlparse(url).path).split("/")
    if len(parts) != 6 or f"/{parts[1]}" != PROJECT_FILES_URL_PREFIX or parts[2] != space_id:
        return None
    if not re.fullmatch(PROJECT_ID_PATTERN, parts[3]) or not all(is_plain_name(p) for p in parts[4:]):
        return None
    return project_dir(space_id, parts[3]) / parts[4] / parts[5]


def model_dir(space_id: str, project_id: str) -> Path:
    return project_dir(space_id, project_id) / "model"


def model_revision_path(space_id: str, project_id: str, revision: int) -> Path:
    """Manifest of one revision: ``model/revisions/<n>.json``."""
    if type(revision) is not int or revision < 1:
        raise ValueError(f"invalid revision: {revision!r}")
    return model_dir(space_id, project_id) / "revisions" / f"{revision}.json"


def model_mesh_path(space_id: str, project_id: str, mesh_hash: str) -> Path:
    """Content-addressed mesh blob: ``model/meshes/<hh>/<hash>.bin``."""
    _checked(mesh_hash, MESH_HASH_PATTERN, "mesh hash")
    return model_dir(space_id, project_id) / "meshes" / mesh_hash[:2] / f"{mesh_hash}.bin"


def model_source_path(space_id: str, project_id: str, extension: str) -> Path:
    """Last uploaded file: ``model/source/latest.<ext>``; ``extension`` is one of MODEL_FILE_EXTENSIONS."""
    if extension not in MODEL_FILE_EXTENSIONS:
        raise ValueError(f"invalid model file extension: {extension!r}")
    return model_dir(space_id, project_id) / "source" / f"latest{extension}"


def space_uploads_dir(space_id: str) -> Path:
    """The uploads of one space, ``temp/uploads/<space_id>/``."""
    return Path(TEMP_UPLOADS_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def upload_dir(space_id: str, upload_id: str) -> Path:
    """Working folder of one upload, ``temp/uploads/<space_id>/<upload_id>/`` (the janitor removes it after 24 h)."""
    return space_uploads_dir(space_id) / _checked(upload_id, UPLOAD_ID_PATTERN, "upload id")


def upload_model_path(space_id: str, upload_id: str, file_name: str) -> Path:
    """Assembled upload, ``model.<ext>``: only the extension is taken from the client's file name."""
    extension = Path(file_name).suffix.lower()
    if extension not in MODEL_FILE_EXTENSIONS:
        raise ValueError(f"invalid model file extension: {extension!r}")
    return upload_dir(space_id, upload_id) / f"model{extension}"


def upload_project_path(space_id: str, upload_id: str) -> Path:
    """Assembled upload of a project file."""
    return upload_dir(space_id, upload_id) / f"project{PROJECT_ARCHIVE_EXTENSION}"


def analysis_dir(space_id: str) -> Path:
    """Model analyses and agent results of one space, ``temp/analysis/<space_id>/<prefix>_<id>.json`` (the janitor
    removes them after 24 h; a saved project keeps its own copies)."""
    return Path(TEMP_ANALYSIS_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


# ── Folders of one space or user (services/account_deletion_service.py deletes every helper of this kind) ──────
# A helper whose only parameter is ``space_id``, ``session_id`` or ``user_hash`` names a folder that holds that
# space's or user's data and nothing else; tests/test_account_deletion.py fails while one is missing from the
# deletion's registry.
def space_projects_dir(space_id: str) -> Path:
    """Every project of one space, ``data/projects/<space_id>/``."""
    return Path(PROJECTS_DATA_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def space_impulse_responses_dir(space_id: str) -> Path:
    """The space's impulse-response library, ``temp/static/impulse_responses/<space_id>/``."""
    return Path(IMPULSE_RESPONSE_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def space_exports_dir(space_id: str) -> Path:
    """Exported project files of one space, ``temp/exports/<space_id>/``."""
    return Path(TEMP_EXPORTS_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def space_finished_simulations_dir(space_id: str) -> Path:
    """Records of the space's finished simulations, ``temp/finished_simulations/<space_id>/``."""
    return Path(TEMP_FINISHED_SIMULATIONS_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def space_preflight_dir(space_id: str) -> Path:
    """Preflight payloads of one space, ``temp/simulations/preflight/<space_id>/``."""
    return Path(PREFLIGHT_PAYLOAD_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def space_sa3_sources_dir(space_id: str) -> Path:
    """Source clips of the space's Stable Audio transforms, ``temp/sa3_sources/<space_id>/``."""
    return Path(STABLE_AUDIO_SOURCE_DIR) / _checked(space_id, SPACE_ID_PATTERN, "space id")


def user_directivities_dir(user_hash: str) -> Path:
    """The user's directivity library, ``data/directivities/<user_hash>/``."""
    return Path(DIRECTIVITY_DATA_DIR) / _checked(user_hash, USER_HASH_PATTERN, "user hash")


# ── Files of one simulation (named by its id, in folders shared by every space) ────────────────────────────────
def simulation_owners_root() -> Path:
    """The owner records of every simulation (services/simulation_owners.py)."""
    return Path(SIMULATION_OWNERS_DIR)


def simulation_owners_dir(simulation_id: str) -> Path:
    """The owner records of one simulation, ``temp/simulation_owners/<simulation_id>/<space_id>``."""
    return Path(SIMULATION_OWNERS_DIR) / _checked(simulation_id, SIMULATION_OWNER_ID_PATTERN, "simulation id")


def simulation_temp_paths(simulation_id: str) -> list[Path]:
    """The files and folders of a simulation in temp/ that are named exactly by its id."""
    sim = _checked(simulation_id, SIMULATION_OWNER_ID_PATTERN, "simulation id")
    results = [Path(TEMP_SIMULATIONS_DIR) / f"{prefix}{sim}{SIMULATION_RESULTS_FILE_SUFFIX}"
               for prefix in SIMULATION_RESULTS_FILE_PREFIXES]
    return results + [Path(GRID_HEATMAP_DIR) / sim, Path(PFFDTD_FREE_DIR) / sim]


def simulation_temp_globs(simulation_id: str) -> list[tuple[Path, str]]:
    """``(folder, pattern)`` of a simulation's impulse responses and field files in temp/; the id has no glob
    characters, and each pattern names it between fixed separators."""
    sim = _checked(simulation_id, SIMULATION_OWNER_ID_PATTERN, "simulation id")
    return [
        (Path(PYROOMACOUSTICS_RIR_DIR), f"sim_{sim}_src_*"),
        (Path(PFFDTD_RIR_DIR), f"pffdtd_{sim}_src_*"),
        (Path(PFFDTD_RIR_DIR), f"pffdtd_{sim}_free_*"),
        (Path(PFFDTD_FIELD_DIR), f"pffdtd_{sim}_*"),
    ]


def bug_report_dir(report_id: str) -> Path:
    """Screenshot folder of one bug report, ``data/bug_reports/<report_id>/``."""
    return Path(BUG_REPORTS_DIR) / _checked(report_id, BUG_REPORT_ID_PATTERN, "bug report id")


def export_path(space_id: str, export_id: str) -> Path:
    """Exported project file, ``temp/exports/<space_id>/<export_id>.sibproj`` (the janitor removes it after 24 h)."""
    return (
        Path(TEMP_EXPORTS_DIR)
        / _checked(space_id, SPACE_ID_PATTERN, "space id")
        / f"{_checked(export_id, EXPORT_ID_PATTERN, 'export id')}{PROJECT_ARCHIVE_EXTENSION}"
    )
