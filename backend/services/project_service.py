"""Projects of one space and the geometry they serve: what the routes need on top of the model store.

All methods block (files, SQLite): the routes call them in a thread. ``space_id`` is always the caller's own, and a
project outside it raises ProjectNotFoundError, like one that does not exist.
"""

import threading
from collections import OrderedDict
from typing import Iterable, Optional

from config.constants import (
    API_ERROR_PROJECT_LIMIT,
    FREE_PROJECTS_MAX,
    MODEL_MESH_BATCH_BYTES,
    MODEL_MESH_INDEX_CACHE_SIZE,
)
from models.schemas import ModelHeadEvent, ProjectInfo, ProjectRevisionInfo
from services.api_errors import ApiError
from services.metadata_store import MetadataStore
from services.model_content import sizes_of
from services.model_store import ModelStore
from services.model_versions import MissingBlobsError, ProjectNotFoundError, RevisionNotFoundError, live_rows
from services.plan_service import is_member
from services.project_events import ProjectEvents

_LENGTH_BYTES = 4


def set_import_options(metadata: MetadataStore, project: dict, changes: dict) -> None:
    """Store the given ones of ``import_units`` and ``import_up_axis`` (values already validated)."""
    if changes.keys() & {"import_units", "import_up_axis"}:
        options = {**project, **changes}
        metadata.set_project_import_options(
            project["space_id"], project["project_id"], options["import_units"], options["import_up_axis"])


class ProjectService:
    def __init__(self, metadata: MetadataStore, store: ModelStore, events: ProjectEvents):
        self._metadata = metadata
        self._store = store
        self._events = events
        self._mesh_sizes: OrderedDict[tuple[str, int], dict[str, int]] = OrderedDict()
        self._mesh_sizes_lock = threading.Lock()

    # ── projects ─────────────────────────────────────────────────────────
    def list_projects(self, space_id: str) -> list[ProjectInfo]:
        return [ProjectInfo(**row) for row in self._metadata.list_projects(space_id)]

    def create(self, space_id: str, name: str, plan: Optional[str]) -> ProjectInfo:
        """A new project; a free account's space holds at most FREE_PROJECTS_MAX (403 "project_limit")."""
        if is_member(plan):
            return ProjectInfo(**self._metadata.create_project(space_id, name))
        with self._metadata.transaction():
            if self._metadata.count_projects(space_id) >= FREE_PROJECTS_MAX:
                raise ApiError(403, f"A free account keeps at most {FREE_PROJECTS_MAX} projects. Delete one first.",
                               API_ERROR_PROJECT_LIMIT)
            return ProjectInfo(**self._metadata.create_project(space_id, name))

    def update(self, space_id: str, project_id: str, changes: dict) -> ProjectInfo:
        """Apply the given ones of ``name``, ``import_units`` and ``import_up_axis`` (values already validated)."""
        with self._metadata.transaction():
            project = self._project(space_id, project_id)
            if "name" in changes:
                self._metadata.rename_project(space_id, project_id, changes["name"])
            set_import_options(self._metadata, project, changes)
            return ProjectInfo(**self._project(space_id, project_id))

    def delete(self, space_id: str, project_id: str) -> int:
        """Delete the project with its whole folder; returns the model bytes freed."""
        return self._store.free(space_id, project_ids=[project_id])

    def _project(self, space_id: str, project_id: str) -> dict:
        project = self._metadata.get_project(space_id, project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        return project

    # ── model ────────────────────────────────────────────────────────────
    def head(self, space_id: str, project_id: str) -> ModelHeadEvent:
        revision = self._project(space_id, project_id)["model_revision"]
        row = self._metadata.get_project_revision(project_id, revision) if revision else None
        return ModelHeadEvent(revision=revision, source_kind=row["source_kind"] if row else None)

    def manifest_json(self, space_id: str, project_id: str, revision: int | None) -> str:
        """Serialised here, in the caller's thread: a large model has megabytes of it."""
        return self._store.read_manifest(space_id, project_id, revision).model_dump_json()

    def restore(self, space_id: str, project_id: str, version: int) -> ProjectRevisionInfo:
        revision = self._store.restore(space_id, project_id, version)
        self._events.publish_revision(self._store, space_id, project_id, revision.revision)
        return revision

    def mesh_batch(
        self, space_id: str, project_id: str, hashes: Iterable[str], *, only_head: bool = False
    ) -> bytes:
        """Frames of ``16-byte hash, uint32 little-endian length, blob`` in the order asked, each hash once.

        The batch stops before the blob that would take it past MODEL_MESH_BATCH_BYTES, but holds at least one: the
        caller asks again for what is missing. MissingBlobsError, with nothing read, when one of the hashes is in no
        version of this project that still has its geometry; with ``only_head``, when one is not in the latest.
        """
        wanted = list(dict.fromkeys(hashes))
        sizes = self._sizes(space_id, project_id, wanted, only_head)
        chosen, total = [], 0
        for mesh_hash in wanted:
            total += len(mesh_hash) // 2 + _LENGTH_BYTES + sizes[mesh_hash]
            if chosen and total > MODEL_MESH_BATCH_BYTES:
                break
            chosen.append(mesh_hash)
        blobs = self._store.read_blobs(space_id, project_id, chosen)
        parts = []
        for mesh_hash, blob in blobs.items():
            parts += (bytes.fromhex(mesh_hash), len(blob).to_bytes(_LENGTH_BYTES, "little"), blob)
        return b"".join(parts)

    def _sizes(self, space_id: str, project_id: str, hashes: list[str], only_head: bool) -> dict[str, int]:
        """Blob size per hash, from the project's manifests: the allow-list of what may be read. Newest first,
        because almost every request is about the head."""
        head = self._project(space_id, project_id)["model_revision"]
        found: dict[str, int] = {}
        missing = hashes
        for row in live_rows(self._metadata.list_project_revisions(project_id)):
            if only_head and row["revision"] != head:
                continue
            try:
                sizes = self._revision_sizes(space_id, project_id, row["revision"])
            except RevisionNotFoundError:
                continue  # retired since its row was read
            found.update((h, sizes[h]) for h in missing if h in sizes)
            missing = [h for h in missing if h not in sizes]
            if not missing:
                return found
        raise MissingBlobsError(missing)

    def _revision_sizes(self, space_id: str, project_id: str, revision: int) -> dict[str, int]:
        """``{hash: bytes}`` of a revision. Cached: a model arrives in many requests, and a manifest never changes."""
        key = (project_id, revision)
        with self._mesh_sizes_lock:
            if key in self._mesh_sizes:
                self._mesh_sizes.move_to_end(key)
                return self._mesh_sizes[key]
        sizes = sizes_of(self._store.read_manifest(space_id, project_id, revision).objects)
        with self._mesh_sizes_lock:
            self._mesh_sizes[key] = sizes
            while len(self._mesh_sizes) > MODEL_MESH_INDEX_CACHE_SIZE:
                self._mesh_sizes.popitem(last=False)
        return sizes
