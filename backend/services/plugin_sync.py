"""The model side of the Rhino plugin API: head, blob upload and the revision push
(docs/reference/plugin-protocol.md § Model).

A push is a delta on the head (or a whole model). It becomes a manifest here and is committed by the same
``ModelStore.commit`` as a file import, so versions, retention, the storage limit and the browser's ``model.revision``
event behave alike. The session id names the version: consecutive pushes of one session form one version.
All methods block (files, SQLite, Redis): call them from a thread.
"""

import logging
import struct
from typing import Optional

from redis.exceptions import RedisError

from config.constants import (
    MODEL_MAX_OBJECTS,
    MODEL_MAX_TRIANGLES,
    MODEL_UNITS_TO_M,
    PLUGIN_DEFAULT_UNITS,
    PLUGIN_SOURCE_KIND,
    PROJECT_EVENT_REVISION,
)
from models.schemas import (
    ModelLayer,
    ModelManifest,
    ModelObject,
    ModelRevisionEvent,
    ModelSource,
    ModelWarning,
    PluginBlobsResponse,
    PluginHeadResponse,
    PluginRevisionRequest,
    PluginRevisionResponse,
)
from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from services.model_versions import ProjectNotFoundError, StaleRevisionError, StorageLimitError
from services.plugin_errors import PluginError, needs_space
from services.plugin_sessions import PluginSessions
from services.project_events import ProjectEvents
from utils.model_mesh import bbox_of, decode, mesh_hash

logger = logging.getLogger(__name__)

_HASH_BYTES = 16
_LENGTH = struct.Struct("<I")


def _invalid_model(text: str) -> PluginError:
    return PluginError(422, "invalid_model", text)


def parse_batch(body: bytes) -> dict[str, bytes]:
    """``{hash: blob}`` of a framed batch (16 hash bytes, uint32 length, blob), each blob checked against its hash
    and parsed as SBM1. One bad blob refuses all."""
    blobs: dict[str, bytes] = {}
    offset = 0
    while offset < len(body):
        header_end = offset + _HASH_BYTES + _LENGTH.size
        if header_end > len(body):
            raise PluginError(400, "invalid_batch", "The upload is cut short.")
        name = body[offset:offset + _HASH_BYTES].hex()
        (length,) = _LENGTH.unpack_from(body, offset + _HASH_BYTES)
        blob = body[header_end:header_end + length]
        if length == 0 or len(blob) != length:
            raise PluginError(400, "invalid_batch", "The upload is cut short.")
        if mesh_hash(blob) != name:
            raise PluginError(400, "invalid_blob", f"Mesh {name} does not match its hash.", hash=name)
        try:
            decode(blob)
        except ValueError as exc:
            raise PluginError(400, "invalid_blob", f"Mesh {name} is not a valid mesh: {exc}.", hash=name) from None
        blobs[name] = blob
        offset = header_end + length
    return blobs


class PluginSync:
    def __init__(self, metadata: MetadataStore, store: ModelStore, events: ProjectEvents, sessions: PluginSessions):
        self._metadata = metadata
        self._store = store
        self._events = events
        self._sessions = sessions

    def require_project(self, space_id: str, project_id: str) -> dict:
        """The project row; 404 for an unknown project and for one in another space."""
        project = self._metadata.get_project(space_id, project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        return project

    # ── reads ────────────────────────────────────────────────────────────
    def head(self, space_id: str, project_id: str) -> PluginHeadResponse:
        project = self.require_project(space_id, project_id)
        if project["model_revision"] is None:
            return PluginHeadResponse(revision=None, objects={})
        manifest = self._store.read_manifest(space_id, project_id)
        return PluginHeadResponse(revision=manifest.revision, objects={o.id: o.mesh for o in manifest.objects})

    def missing(self, space_id: str, project_id: str, hashes: list[str]) -> list[str]:
        self.require_project(space_id, project_id)
        return [h for h in dict.fromkeys(hashes) if not self._store.blob_exists(space_id, project_id, h)]

    # ── writes ───────────────────────────────────────────────────────────
    def store_blobs(self, space_id: str, project_id: str, body: bytes) -> PluginBlobsResponse:
        self.require_project(space_id, project_id)
        blobs = parse_batch(body)
        new_bytes = sum(len(b) for h, b in blobs.items() if not self._store.blob_exists(space_id, project_id, h))
        try:
            self._store.check_not_full(space_id, new_bytes)
        except StorageLimitError as exc:
            raise needs_space(exc) from None
        stored = self._store.write_blobs(space_id, project_id, blobs)
        return PluginBlobsResponse(stored=len(stored), received=len(blobs))

    def push(self, space_id: str, project_id: str, device_id: str, request: PluginRevisionRequest) -> PluginRevisionResponse:
        """Commit the delta (or the whole model) as the new head. Checks in the order of the protocol document."""
        project = self.require_project(space_id, project_id)
        _check_request(request)
        session = self._sessions.renew_for_push(project_id, request.session_id, device_id)
        if request.base_revision != (project["model_revision"] or 0):
            raise StaleRevisionError(project["model_revision"])
        base = self._store.read_manifest(space_id, project_id, request.base_revision) if request.base_revision else None
        layers, objects, warnings = self._content(space_id, project_id, request, base)
        _check_limits(objects)
        units = request.units or (base.source.units if base else PLUGIN_DEFAULT_UNITS)
        source = ModelSource(
            kind=PLUGIN_SOURCE_KIND, file_name=session["doc_name"] or None, format=None, units=units,
            scale_to_m=MODEL_UNITS_TO_M[units], up_axis="z")
        ids = {o.id for o in objects}
        # The commit stays in the base's version when the base is this session's own revision (`_next_version`).
        base_row = self._metadata.get_project_revision(project_id, request.base_revision) if base else None
        in_place = base_row is not None and base_row["session_id"] == request.session_id
        try:
            info = self._store.commit(
                space_id, project_id, source=source, layers=layers, objects=objects, blobs={}, warnings=warnings,
                n_skipped=len({w.object_id for w in warnings if w.object_id and w.object_id not in ids}),
                base_revision=request.base_revision, session_id=request.session_id)
        except ValueError as exc:
            raise _invalid_model(str(exc)) from None
        self._announce(project_id, info.revision, base, objects, in_place)
        return PluginRevisionResponse(revision=info.revision, version=info.version)

    def _announce(
        self, project_id: str, revision: int, base: Optional[ModelManifest], objects: list[ModelObject],
        in_place: bool,
    ) -> None:
        """``model.revision`` with counts against the base. ``publish_revision`` would read the base from disk, but
        within a live session the commit has just retired it. The commit stands whatever happens here."""
        old = {o.id: o.mesh for o in base.objects} if base else {}
        new = {o.id: o.mesh for o in objects}
        event = ModelRevisionEvent(
            revision=revision, source_kind=PLUGIN_SOURCE_KIND, n_added=len(new.keys() - old.keys()),
            n_changed=sum(1 for i, mesh in new.items() if i in old and old[i] != mesh),
            n_removed=len(old.keys() - new.keys()), in_place=in_place)
        try:
            self._events.publish(project_id, PROJECT_EVENT_REVISION, event.model_dump())
        except (RedisError, OSError) as exc:
            logger.warning("model.revision %s of project %s not published: %s", revision, project_id, exc)

    def _content(
        self, space_id: str, project_id: str, request: PluginRevisionRequest, base: Optional[ModelManifest]
    ) -> tuple[list[ModelLayer], list[ModelObject], list[ModelWarning]]:
        """Layers, objects and warnings of the new revision: the base with the delta applied, or the request alone."""
        whole = request.full or base is None
        if request.layers is not None:
            layers = [ModelLayer(**layer.model_dump()) for layer in request.layers]
        elif whole:
            raise _invalid_model("The first push of a model, and a full push, must send the layer table.")
        else:
            layers = list(base.layers)
        upserted = {o.id: o for o in self._objects(space_id, project_id, request)}
        touched = set(upserted) | set(request.deletes)
        if whole:
            objects = list(upserted.values())
        else:
            kept = [upserted.pop(o.id, o) for o in base.objects if o.id not in request.deletes]
            objects = kept + list(upserted.values())
        if request.warnings is not None:
            warnings = [ModelWarning(**w.model_dump()) for w in request.warnings]
        else:
            warnings = [] if whole else [w for w in base.warnings if w.object_id not in touched]
        return layers, objects, warnings

    def _objects(self, space_id: str, project_id: str, request: PluginRevisionRequest) -> list[ModelObject]:
        """Manifest entries of the upserts, with counts and bounds read from their stored blobs."""
        blobs = self._store.read_blobs(space_id, project_id, {o.mesh for o in request.upserts})
        geometry = {h: decode(blob) for h, blob in blobs.items()}
        objects = []
        for o in request.upserts:
            positions, triangles = geometry[o.mesh]
            if not len(triangles):
                raise _invalid_model(f"Object {o.id} has no triangles.")
            objects.append(ModelObject(
                id=o.id, name=o.name, layer=o.layer, mesh=o.mesh, n_vertices=len(positions),
                n_triangles=len(triangles), bbox=bbox_of(positions), source_type=o.source_type, visible=o.visible))
        return objects


def _check_request(request: PluginRevisionRequest) -> None:
    upsert_ids = [o.id for o in request.upserts]
    if len(set(upsert_ids)) != len(upsert_ids):
        raise _invalid_model("An object is sent twice.")
    if request.full and request.deletes:
        raise _invalid_model("A full push lists no deletes.")
    if set(upsert_ids) & set(request.deletes):
        raise _invalid_model("An object is both sent and deleted.")


def _check_limits(objects: list[ModelObject]) -> None:
    n_objects, n_triangles = len(objects), sum(o.n_triangles for o in objects)
    if n_objects > MODEL_MAX_OBJECTS or n_triangles > MODEL_MAX_TRIANGLES:
        raise PluginError(
            413, "model_too_large",
            f"The model has {n_objects:,} objects and {n_triangles:,} triangles; the limits are "
            f"{MODEL_MAX_OBJECTS:,} and {MODEL_MAX_TRIANGLES:,}.",
            n_objects=n_objects, n_triangles=n_triangles, max_objects=MODEL_MAX_OBJECTS,
            max_triangles=MODEL_MAX_TRIANGLES)
