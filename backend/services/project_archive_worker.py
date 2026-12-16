"""Project file jobs: CPU-queue subprocess workers (variants ``project_export`` and ``project_import``).

Job contracts::

    JOB_TYPE_PROJECT_EXPORT  {"variant": "project_export", "kwargs": {"space_id", "project_id", "export_id"}}
    JOB_TYPE_PROJECT_IMPORT  {"variant": "project_import", "kwargs": {"space_id", "project_id", "upload_id"}}

The import finds the complete file at ``services.paths.upload_project_path(space_id, upload_id)``. Its ``project_id``
was reserved by the upload route and names no project yet: the job creates it, under the same id however often it runs.

Same progress_file / result_file contract as the other workers (model_import_worker.py). Results of a done job:

    export: {"status": "exported", "export_id", "file_name", "size_bytes", "n_skipped", "skipped": [<path>, …]}
            ``skipped``: files of the project folder that are no part of a project file, the first 20
    import: {"status": "committed", "project_id", "name", "revision", "version", "n_objects", "n_triangles"}
            ``revision`` and ``version`` are null for a project without a model
         or {"status": "needs_space", "project_id", "upload_id", "needed_bytes", "used_bytes", "limit_bytes"}

``needs_space`` leaves no project behind and keeps the unpacked file in the upload's folder: enqueue the same job again
once there is space. The folder is deleted after a successful import only, else by the janitor (24 h).
"""

import shutil
import sys
import traceback
from functools import partial
from typing import Callable

from models.schemas import ProjectRevisionInfo
from services.metadata_store import MetadataStore
from services.model_import_worker import user_message
from services.model_store import ModelStore
from services.model_use import open_model_store
from services.model_versions import StorageLimitError
from services.paths import project_dir, upload_dir, upload_project_path
from services.project_archive import Progress, ProjectArchiveError, export_project
from services.project_archive_reader import UnpackedProject, load_unpacked, read_archive, save_unpacked
from services.project_events import ProjectEvents
from utils.atomic_json import write_json, write_progress_json


# ── entry points ─────────────────────────────────────────────────────────
def run_project_export(
    space_id: str, project_id: str, export_id: str, progress_file: str, result_file: str
) -> None:
    _run("project_export", partial(
        export_project, space_id=space_id, project_id=project_id, export_id=export_id), progress_file, result_file)


def run_project_import(
    space_id: str, project_id: str, upload_id: str, progress_file: str, result_file: str
) -> None:
    def work(metadata: MetadataStore, store: ModelStore, progress: Progress) -> dict:
        result = import_project(metadata, store, space_id, project_id, upload_id, progress)
        if result["status"] == "committed" and result["revision"]:
            ProjectEvents().publish_revision(store, space_id, project_id, result["revision"])
        return result

    _run("project_import", work, progress_file, result_file)


def _run(name: str, work: Callable[..., dict], progress_file: str, result_file: str) -> None:
    metadata = None

    def progress(value: int, status: str) -> None:
        write_progress_json(progress_file, {"value": value, "status": status})

    try:
        metadata = MetadataStore()
        metadata.init_db()
        write_json(result_file, {"type": "done", "result": work(metadata, open_model_store(metadata), progress=progress)})
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[{name}] Error: {exc}\n{tb}", file=sys.stderr)
        write_json(result_file, {"type": "error", "message": user_message(exc), "traceback": tb})
    finally:
        if metadata is not None:
            metadata.close()


# ── import ───────────────────────────────────────────────────────────────
def import_project(
    metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str, upload_id: str, progress: Progress
) -> dict:
    """Check and unpack the uploaded file, unless an earlier run already did, and make it the project
    ``project_id``. Returns the job's result."""
    folder = upload_dir(space_id, upload_id)
    unpacked = load_unpacked(folder)
    is_saved = unpacked is not None
    if unpacked is None:
        file = upload_project_path(space_id, upload_id)
        if not file.is_file():
            raise ProjectArchiveError("The uploaded file is no longer on the server. Upload it again.")
        unpacked = read_archive(file, folder, space_id, project_id, progress)
    progress(80, "Saving the project...")
    if not _is_complete(metadata, space_id, project_id, unpacked):
        _discard(metadata, store, space_id, project_id)  # what a killed run left
        try:
            store.check_not_full(space_id, sum(len(blob) for blob in unpacked.blobs.values()))
            _create(metadata, store, space_id, project_id, unpacked)
        except StorageLimitError as exc:
            if not is_saved:
                save_unpacked(unpacked)
            return {
                "status": "needs_space", "project_id": project_id, "upload_id": upload_id,
                "needed_bytes": exc.needed_bytes, "used_bytes": exc.used_bytes, "limit_bytes": exc.limit_bytes,
            }
    result = _committed(metadata, space_id, project_id)
    shutil.rmtree(folder, ignore_errors=True)
    return result


def _is_complete(metadata: MetadataStore, space_id: str, project_id: str, unpacked: UnpackedProject) -> bool:
    """Did an earlier run finish, and only not get as far as deleting the upload? Its last step was the commit, or the
    row when there is no model."""
    project = metadata.get_project(space_id, project_id)
    return project is not None and (unpacked.model is None or project["model_revision"] is not None)


def _create(
    metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str, unpacked: UnpackedProject
) -> None:
    """The files come before the row, so that the user never sees a project without its scene. Killed during the
    commit, it stays listed without its model until the job runs again, which starts over."""
    header, model = unpacked.header, unpacked.model
    target = project_dir(space_id, project_id)
    assembled = unpacked.assemble()
    try:
        if assembled:
            if target.exists():  # move() would put the folder inside it
                raise PermissionError(f"{target} cannot be replaced")
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(assembled, target)
        metadata.create_project(
            space_id, header.name, project_id=project_id, save_revision=1, import_units=header.import_units,
            import_up_axis=header.import_up_axis)
        if model:
            store.commit(
                space_id, project_id, source=model.source, layers=model.layers, objects=model.objects,
                blobs=unpacked.blobs, warnings=model.warnings, n_skipped=model.n_skipped, base_revision=0,
                materials=model.materials)
    except BaseException:
        _discard(metadata, store, space_id, project_id)
        raise


def _discard(metadata: MetadataStore, store: ModelStore, space_id: str, project_id: str) -> None:
    if metadata.get_project(space_id, project_id) is not None:
        store.free(space_id, project_ids=[project_id])
    shutil.rmtree(project_dir(space_id, project_id), ignore_errors=True)


def _committed(metadata: MetadataStore, space_id: str, project_id: str) -> dict:
    project = metadata.get_project(space_id, project_id) or {}
    rows = metadata.list_project_revisions(project_id)
    first = ProjectRevisionInfo(**rows[-1]) if rows else None
    return {
        "status": "committed", "project_id": project_id, "name": project.get("name"),
        "revision": first.revision if first else None, "version": first.version if first else None,
        "n_objects": first.n_objects if first else 0, "n_triangles": first.n_triangles if first else 0,
    }
