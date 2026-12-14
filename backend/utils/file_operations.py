"""
File Operations Utilities

Centralized file handling operations to eliminate code duplication.
Provides consistent file upload, sanitization, and cleanup functionality.
"""

import os
import re
import time
from pathlib import Path
from config.constants import (
    TEMP_UPLOADS_DIR, TEMP_PARENT_DIR, TEMP_LIBRARY_DIR, TEMP_SIMULATIONS_DIR,
    TEMP_STATIC_DIR, IMPULSE_RESPONSE_DIR, PYROOMACOUSTICS_RIR_DIR,
    PROJECTS_DATA_DIR, SOUNDSCAPE_DATA_DIR, GENERATED_SOUNDS_DIR,
    DIRECTIVITY_DATA_DIR, DIRECTIVITY_PRESET_DIR, DIRECTIVITY_UPLOAD_DIR,
    PFFDTD_RIR_DIR, PFFDTD_TEMP_DIR,
    TEMP_JANITOR_MAX_AGE_H,
)


def sanitize_filename(filename: str) -> str:
    """
    Sanitize a filename by removing or replacing invalid characters.

    Ensures cross-platform compatibility by removing characters that are
    problematic on Windows, Linux, or macOS filesystems.

    Args:
        filename: The original filename to sanitize

    Returns:
        str: Sanitized filename safe for filesystem use

    Examples:
        >>> sanitize_filename("my file<name>.txt")
        'my_file_name_.txt'
        >>> sanitize_filename("data/file:name|test.csv")
        'data_file_name_test.csv'
    """
    # Replace path separators with underscores
    filename = filename.replace('/', '_').replace('\\', '_')

    # Remove invalid characters (Windows + common problematic chars)
    invalid_chars = r'[<>:"|?*\n\r\t]'
    filename = re.sub(invalid_chars, '', filename)

    # Trim whitespace and ensure non-empty
    filename = filename.strip()
    if not filename:
        filename = "unnamed_file"

    return filename


def ensure_directory(directory_path: str | Path) -> Path:
    """
    Ensure a directory exists, creating it if necessary.

    Args:
        directory_path: Path to the directory

    Returns:
        Path: The directory path as a Path object

    Raises:
        OSError: If directory cannot be created
    """
    path = Path(directory_path)
    path.mkdir(parents=True, exist_ok=True)
    return path


def ensure_all_temp_directories() -> None:
    """Create all application directories if they don't exist."""
    dirs = [
        TEMP_UPLOADS_DIR, TEMP_LIBRARY_DIR, TEMP_SIMULATIONS_DIR,
        TEMP_STATIC_DIR, GENERATED_SOUNDS_DIR, IMPULSE_RESPONSE_DIR,
        PYROOMACOUSTICS_RIR_DIR,
        PFFDTD_RIR_DIR, PFFDTD_TEMP_DIR,
        SOUNDSCAPE_DATA_DIR, PROJECTS_DATA_DIR,
        DIRECTIVITY_DATA_DIR, DIRECTIVITY_PRESET_DIR, DIRECTIVITY_UPLOAD_DIR,
    ]
    for d in dirs:
        ensure_directory(d)
    print(f"Ensured {len(dirs)} application directories exist.")


def janitor_cleanup_temp(max_age_h: float = TEMP_JANITOR_MAX_AGE_H) -> dict[str, int]:
    """
    Age-based janitor for `temp/` — the distributed-backend replacement for the
    boot-time temp wipe that used to run on every API start.

    Deleting everything at boot would destroy every user's live session audio
    and IRs on every redeploy. Instead this deletes files whose mtime is older
    than `max_age_h` (default 24 h) and then prunes directories that were
    emptied by that pass. It is intended to run periodically (hourly) from the
    API lifespan, NOT on every restart.

    Returns:
        dict[str, int]: {"files": <deleted>, "directories": <removed>}
    """
    parent_path = Path(TEMP_PARENT_DIR)
    if not parent_path.exists():
        return {"files": 0, "directories": 0}

    cutoff = time.time() - float(max_age_h) * 3600.0
    files_deleted = 0
    dirs_removed = 0

    for dirpath, _dirnames, filenames in os.walk(parent_path, topdown=False):
        for filename in filenames:
            file_path = Path(dirpath) / filename
            try:
                if file_path.stat().st_mtime < cutoff:
                    file_path.unlink()
                    files_deleted += 1
            except OSError:
                pass

        # Remove directories that this pass emptied (never the temp root).
        dir_path = Path(dirpath)
        if dir_path != parent_path:
            try:
                if not any(dir_path.iterdir()) and dir_path.stat().st_mtime < cutoff:
                    dir_path.rmdir()
                    dirs_removed += 1
            except OSError:
                pass

    # The janitor may have pruned emptied temp dirs that other code assumes
    # exist (e.g. temp/simulations for worker progress/result files). Recreate
    # the required set so a pruned dir never breaks a later write.
    if dirs_removed:
        ensure_all_temp_directories()

    if files_deleted or dirs_removed:
        print(f"Janitor: deleted {files_deleted} file(s) older than {max_age_h}h, "
              f"removed {dirs_removed} emptied directory/ies")
    return {"files": files_deleted, "directories": dirs_removed}
