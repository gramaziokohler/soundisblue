"""Per-object statistics of one model version (centroid, extents, area, plane normal), from a Speckle geometry or from
a model store manifest. Input of the version comparison in ``model_version_impact_service.py``."""

from dataclasses import dataclass, field
from typing import Dict, Hashable, Mapping, Optional, Sequence

import numpy as np

from config.constants import MODEL_VERSION_PLANAR_EIGEN_SHARE, SPECKLE_LAYER_SEPARATOR
from models.schemas import ModelLayer, ModelManifest
from utils.geometry import canonical_object_id


@dataclass
class ObjectStats:
    key: str
    name: str
    layer: Optional[str]
    app_id: Optional[str]
    layer_keys: frozenset = frozenset()  # every name that selects the object by layer: its layer and those above
    content: Hashable = None  # equal in two versions = identical geometry
    raw_ids: set = field(default_factory=set)
    aliases: set = field(default_factory=set)
    face_indices: Sequence[int] = field(default_factory=list)
    area: Optional[float] = 0.0  # None: not measured
    centroid: np.ndarray = field(default_factory=lambda: np.zeros(3))
    bbox_min: np.ndarray = field(default_factory=lambda: np.full(3, np.inf))
    bbox_max: np.ndarray = field(default_factory=lambda: np.full(3, -np.inf))
    principal_normal: Optional[np.ndarray] = None

    @property
    def extents(self) -> np.ndarray:
        return np.maximum(self.bbox_max - self.bbox_min, 0.0)


@dataclass
class VersionStats:
    vertices: np.ndarray
    faces: np.ndarray
    objects: Dict[str, ObjectStats]
    measured: bool = True  # False: only names, layers, mesh hashes and bounds are known


def stats_from_speckle_geometry(geometry: dict) -> VersionStats:
    """Objects keyed by applicationId, else by the raw Speckle hash; a shared applicationId merges them."""
    verts, faces = _mesh_arrays(geometry)
    ranges = geometry.get("object_face_ranges") or {}
    layers = geometry.get("object_layers") or {}
    names = geometry.get("object_names") or []
    app_ids = geometry.get("object_application_ids") or []

    objects: Dict[str, ObjectStats] = {}
    for i, raw_id in enumerate(geometry.get("object_ids") or []):
        app_id = app_ids[i] if i < len(app_ids) else None
        key = app_id or raw_id
        face_range = ranges.get(raw_id)
        if not face_range:
            continue
        obj = objects.get(key)
        if obj is None:
            layer = layers.get(raw_id)
            obj = ObjectStats(
                key=key,
                name=names[i] if i < len(names) else key,
                layer=layer,
                app_id=app_id,
                layer_keys=_speckle_layer_keys(layer),
            )
            objects[key] = obj
        obj.raw_ids.add(raw_id)
        obj.aliases.update({raw_id, canonical_object_id(raw_id)})
        if app_id:
            obj.aliases.update({app_id, canonical_object_id(app_id)})
        obj.face_indices.extend(range(face_range[0], face_range[1] + 1))

    for obj in objects.values():
        obj.content = frozenset(obj.raw_ids)  # a raw id is a content hash
        _measure(obj, verts, faces[obj.face_indices])
    return VersionStats(vertices=verts, faces=faces, objects=objects)


def stats_from_manifest(
    manifest: ModelManifest, geometry: Optional[dict] = None, known: Mapping[Hashable, ObjectStats] = {}
) -> VersionStats:
    """Objects of a model store revision, keyed by their stable id. ``geometry`` is the whole revision as
    ``ModelStore.read_geometry`` returns it; without it nothing is measured and the bounds are the manifest's.
    Objects without triangles are left out, as in the simulations. ``known``: measured objects of other revisions by
    mesh hash, whose measurements are taken over."""
    layers = {layer.id: layer for layer in manifest.layers}
    layer_keys = {layer_id: _manifest_layer_keys(layers, layer_id) for layer_id in layers}
    verts, faces = _mesh_arrays(geometry or {})
    objects: Dict[str, ObjectStats] = {}
    for o in manifest.objects:
        if not o.n_triangles:
            continue
        obj = ObjectStats(
            key=o.id, name=o.name, layer=layers[o.layer].path, app_id=o.id, layer_keys=layer_keys[o.layer],
            content=o.mesh, raw_ids={o.id}, aliases={o.id}, area=None,
            bbox_min=np.array(o.bbox[:3]), bbox_max=np.array(o.bbox[3:]),
        )
        if geometry is not None:
            first, last = geometry["object_face_ranges"][o.id]
            obj.face_indices = range(first, last + 1)
            if o.mesh in known:
                _copy_measurements(known[o.mesh], obj)
            else:
                _measure(obj, verts, faces[first:last + 1])
        objects[o.id] = obj
    return VersionStats(vertices=verts, faces=faces, objects=objects, measured=geometry is not None)


def _mesh_arrays(geometry: dict) -> tuple[np.ndarray, np.ndarray]:
    vertices, faces = geometry.get("vertices"), geometry.get("faces")
    return (
        np.asarray([] if vertices is None else vertices, dtype=np.float64).reshape(-1, 3),
        np.asarray([] if faces is None else faces, dtype=np.int64).reshape(-1, 3),
    )


def _speckle_layer_keys(path: Optional[str]) -> frozenset:
    """``A::B`` -> A, B and A::B."""
    segments = (path or "").split(SPECKLE_LAYER_SEPARATOR)
    return frozenset(segments) | {SPECKLE_LAYER_SEPARATOR.join(segments[:n + 1]) for n in range(len(segments))}


def _manifest_layer_keys(layers: Dict[str, ModelLayer], layer_id: str) -> frozenset:
    """Names and paths of a layer and of every layer above it."""
    keys, seen = set(), set()
    current: Optional[str] = layer_id
    while current in layers and current not in seen:
        seen.add(current)
        layer = layers[current]
        keys |= {layer.name, layer.path}
        current = layer.parent
    return frozenset(keys)


def _copy_measurements(source: ObjectStats, target: ObjectStats) -> None:
    target.area, target.centroid, target.principal_normal = source.area, source.centroid, source.principal_normal
    target.bbox_min, target.bbox_max = source.bbox_min, source.bbox_max


def _measure(obj: ObjectStats, verts: np.ndarray, faces: np.ndarray) -> None:
    """Area, area-weighted centroid, bounds and normal tensor of an object's faces."""
    if len(faces) == 0:
        return
    tri = verts[faces]  # (F, 3, 3)
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    doubled = np.linalg.norm(cross, axis=1)
    area = float(doubled.sum() / 2.0)
    centroids = tri.mean(axis=1)
    if area > 0:
        obj.centroid = (centroids * doubled[:, None]).sum(axis=0) / doubled.sum()
    else:
        obj.centroid = centroids.mean(axis=0)
    obj.area = area
    pts = tri.reshape(-1, 3)
    obj.bbox_min = pts.min(axis=0)
    obj.bbox_max = pts.max(axis=0)

    # Area-weighted normal tensor: its dominant eigenvector is the plane normal of
    # a planar object (wall, slab, panel). Sign-free, so face winding is irrelevant.
    ok = doubled > 0
    if ok.any():
        n = cross[ok] / doubled[ok, None]
        tensor = (n[:, :, None] * n[:, None, :] * doubled[ok, None, None]).sum(axis=0)
        values, vectors = np.linalg.eigh(tensor)
        if values.sum() > 0 and values[-1] / values.sum() >= MODEL_VERSION_PLANAR_EIGEN_SHARE:
            obj.principal_normal = vectors[:, -1]
