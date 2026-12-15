"""Deletes the model files no revision needs, under the same write lock that commits take (``model_store.py``)."""

import logging
import shutil
import time

from config.constants import MODEL_ORPHAN_MIN_AGE_S, MODEL_SWEEP_BATCH
from services.metadata_store import MetadataStore
from services.model_content import BlobSizes
from services.model_files import ModelFiles, remove_files

logger = logging.getLogger(__name__)


def sweep(metadata: MetadataStore, space_id: str, project_id: str, doomed: set[str]) -> None:
    """Delete the files no revision needs: the ``doomed`` blobs, and leftovers of refused or crashed commits.

    Never raises: the rows are already right, and what stays on disk is found again by the next sweep.
    """
    try:
        _sweep_files(metadata, space_id, project_id, doomed)
    except Exception:
        logger.exception("model files of project %s were not cleaned", project_id)


def _sweep_files(metadata: MetadataStore, space_id: str, project_id: str, doomed: set[str]) -> None:
    files = ModelFiles(space_id, project_id)
    with metadata.transaction():
        if metadata.get_project(space_id, project_id) is None:
            shutil.rmtree(files.dir, ignore_errors=True)  # deleted while a commit was writing
            return
        rows = metadata.list_project_revisions(project_id)
        orphans = files.manifest_revisions() - {r["revision"] for r in rows}
        remove_files(files.manifest_path(n) for n in orphans)
        remove_files(files.outdated_sources())

    too_old = time.time() - MODEL_ORPHAN_MIN_AGE_S
    remove_files(files.stale_temp_files(too_old))
    sizes = BlobSizes(files)
    sizes.load(rows)
    needed = sizes.union(rows)
    candidates = [
        h for h, stat in files.blobs().items() if h not in needed and (h in doomed or stat.modified < too_old)]
    for start in range(0, len(candidates), MODEL_SWEEP_BATCH):
        with metadata.transaction():
            needed = sizes.union(metadata.list_project_revisions(project_id))
            remove_files(
                files.blob_path(h) for h in candidates[start:start + MODEL_SWEEP_BATCH] if h not in needed)
