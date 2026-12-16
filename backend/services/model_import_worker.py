"""Model import: CPU-queue subprocess worker (variant ``model_import``).

Job contract (``JOB_TYPE_MODEL_IMPORT``), what the upload route enqueues::

    {"variant": "model_import",
     "kwargs": {"space_id": ..., "project_id": ..., "upload_id": ..., "file_name": ...}}

Before that the route has created the project and put the complete file at
``services.paths.upload_model_path(space_id, upload_id, file_name)``. ``file_name`` is the client's name: it is stored
as the version's file name, and only its extension is used in a path. Forced units and up axis are read from the
project row (``import_units``, a key of ``MODEL_UNITS_TO_M``; ``import_up_axis``, "y" or "z").

Same progress_file / result_file contract as the other workers (directivity_import_worker.py):

Progress file: {"value": 0-100, "status": "<human text>"}
Result file:   {"type": "done", "result": {"status": "committed", "project_id", "revision", "version", "n_objects",
                "n_triangles", "n_skipped", "warnings": [{"code", "source_type", "count", "remedy"}]}}
            or {"type": "done", "result": {"status": "needs_space", "project_id", "upload_id", "needed_bytes",
                "used_bytes", "limit_bytes"}}    (free at least needed + used - limit bytes)
            or {"type": "error", "message": "<text for the user>"}

After a commit the job publishes ``model.revision`` (services/project_events.py), once per commit.

``needs_space`` keeps the conversion in the upload's folder. Once there is space, either enqueue the same job again or
call ``commit_converted_upload``: neither reads the model file again. The folder is deleted after a commit only; after
a failure it stays until the janitor takes it (24 h), so the job can be run again with other import options.
"""

import shutil
import sqlite3
import sys
import traceback
from collections import Counter
from pathlib import Path
from typing import Callable, Optional

from redis.exceptions import RedisError

from config.constants import (
    MODEL_COMMIT_ATTEMPTS,
    MODEL_IMPORT_REMEDIES,
    MODEL_MAX_FILE_BYTES,
    MODEL_UNITS_TO_M,
    MODEL_UP_AXES,
)
from models.schemas import ConvertedModel, ModelObject, ProjectRevisionInfo
from services.metadata_store import MetadataStore
from services.model_import import ImportOptions, ModelImportError, read_model
from services.model_import.converted import convert, load_converted, objects_with_ids, save_converted
from services.model_store import ModelStore
from services.model_use import open_model_store
from services.model_versions import (
    ModelStoreBusyError,
    ProjectNotFoundError,
    RevisionNotFoundError,
    StaleRevisionError,
    StorageLimitError,
)
from services.paths import upload_dir, upload_model_path
from services.project_events import ProjectEvents
from utils.atomic_json import write_json, write_progress_json

_UPLOAD_GONE = "The uploaded file is no longer on the server. Upload it again."
Progress = Callable[[int, str], None]


def run_model_import(
    space_id: str, project_id: str, upload_id: str, file_name: str, progress_file: str, result_file: str
) -> None:
    metadata: Optional[MetadataStore] = None

    def progress(value: int, status: str) -> None:
        write_progress_json(progress_file, {"value": value, "status": status})

    try:
        metadata = MetadataStore()
        metadata.init_db()
        store = open_model_store(metadata)
        result = import_upload(metadata, store, space_id, project_id, upload_id, file_name, progress)
        if result["status"] == "committed":
            ProjectEvents().publish_revision(store, space_id, project_id, result["revision"])
        write_json(result_file, {"type": "done", "result": result})
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[model_import] Error: {exc}\n{tb}", file=sys.stderr)
        write_json(result_file, {"type": "error", "message": user_message(exc), "traceback": tb})
    finally:
        if metadata is not None:
            metadata.close()


def user_message(exc: Exception) -> str:
    """What the user reads."""
    if isinstance(exc, ProjectNotFoundError):
        return "The project no longer exists."
    if isinstance(exc, (ModelStoreBusyError, sqlite3.OperationalError, RedisError)):
        return "The server is busy with other changes. Try again in a moment."
    if isinstance(exc, MemoryError):
        return "The model needs more memory than the server has free. Simplify it or upload a part of it."
    return str(exc) or type(exc).__name__


def import_upload(
    metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str, upload_id: str, file_name: str,
    progress: Progress,
) -> dict:
    """Convert the uploaded file, unless an earlier run already did, and commit it. Returns the job's result."""
    options = _options(metadata, space_id, project_id)
    folder = upload_dir(space_id, upload_id)
    saved = load_converted(folder, options)
    if saved is None:
        source_file = upload_model_path(space_id, upload_id, file_name)
        _check_file(source_file)
        progress(5, "Reading the model file...")
        result = read_model(str(source_file), options)
        progress(60, f"Preparing {len(result.objects):,} objects...")
        model, blobs = convert(result, file_name, options)
    else:
        model, blobs = saved
    progress(80, "Saving the model...")
    return _commit(store, space_id, project_id, upload_id, model, blobs, is_saved=saved is not None)


def commit_converted_upload(
    metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str, upload_id: str
) -> dict:
    """Commit what a ``needs_space`` job left behind, without reading the model file. Returns what the job would:
    ``committed``, or ``needs_space`` again. Blocks for seconds on a large model: call it in a thread.

    ModelImportError when there is nothing to commit: the upload expired, was committed already, or the project's
    import options changed since. Enqueue the job again in that last case.
    """
    saved = load_converted(upload_dir(space_id, upload_id), _options(metadata, space_id, project_id))
    if saved is None:
        raise ModelImportError(_UPLOAD_GONE)
    return _commit(store, space_id, project_id, upload_id, *saved, is_saved=True)


def _options(metadata: MetadataStore, space_id: str, project_id: str) -> ImportOptions:
    project = metadata.get_project(space_id, project_id)
    if project is None:
        raise ProjectNotFoundError(project_id)
    units, up_axis = project["import_units"], project["import_up_axis"]
    if units and units not in MODEL_UNITS_TO_M or up_axis and up_axis not in MODEL_UP_AXES:
        raise ModelImportError(f"The project's import options are not valid: units {units}, up axis {up_axis}.")
    return ImportOptions(units or None, up_axis or None)


def _check_file(path: Path) -> None:
    if not path.is_file():
        raise ModelImportError(_UPLOAD_GONE)
    size = path.stat().st_size
    if size > MODEL_MAX_FILE_BYTES:
        raise ModelImportError(
            f"The file has {size / 1024**2:,.0f} MB; the limit is {MODEL_MAX_FILE_BYTES / 1024**2:,.0f} MB.")


def _commit(
    store: ModelStore, space_id: str, project_id: str, upload_id: str, model: ConvertedModel, blobs: dict[str, bytes],
    *, is_saved: bool,
) -> dict:
    folder = upload_dir(space_id, upload_id)
    source_file = upload_model_path(space_id, upload_id, model.source.file_name or "")
    if not source_file.is_file():
        raise ModelImportError(_UPLOAD_GONE)
    try:
        revision = _commit_on_head(store, space_id, project_id, model, blobs, source_file)
    except StorageLimitError as exc:
        if not is_saved:
            save_converted(folder, model, blobs)
        return {
            "status": "needs_space", "project_id": project_id, "upload_id": upload_id,
            "needed_bytes": exc.needed_bytes, "used_bytes": exc.used_bytes, "limit_bytes": exc.limit_bytes,
        }
    shutil.rmtree(folder, ignore_errors=True)
    return {
        "status": "committed", "project_id": project_id, "revision": revision.revision, "version": revision.version,
        "n_objects": revision.n_objects, "n_triangles": revision.n_triangles, "n_skipped": model.n_skipped,
        "warnings": _warning_groups(model),
    }


def _commit_on_head(
    store: ModelStore, space_id: str, project_id: str, model: ConvertedModel, blobs: dict[str, bytes],
    source_file: Path,
) -> ProjectRevisionInfo:
    """An upload always replaces the head, but derived ids follow from it: start over when it moved meanwhile."""
    def commit(objects: list[ModelObject], base_revision: Optional[int]) -> ProjectRevisionInfo:
        return store.commit(
            space_id, project_id, source=model.source, layers=model.layers, objects=objects, blobs=blobs,
            warnings=model.warnings, n_skipped=model.n_skipped, base_revision=base_revision, source_file=source_file,
            materials=model.materials)

    if not model.derived_ids:
        return commit(model.objects, None)
    for _ in range(MODEL_COMMIT_ATTEMPTS):
        try:
            head = store.read_manifest(space_id, project_id)
        except RevisionNotFoundError:
            head = None
        try:
            return commit(objects_with_ids(model, head), head.revision if head else 0)
        except StaleRevisionError:
            continue
    raise ModelStoreBusyError(f"the model of project {project_id} keeps changing")


def _warning_groups(model: ConvertedModel) -> list[dict]:
    """Thousands of objects can share one problem: one line per code and type. The manifest lists each object."""
    counts = Counter((w.code, w.source_type) for w in model.warnings)
    return [
        {"code": code, "source_type": source_type, "count": count, "remedy": MODEL_IMPORT_REMEDIES[code]}
        for (code, source_type), count in counts.most_common()
    ]
