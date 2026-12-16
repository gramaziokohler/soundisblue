"""Checks of the content of a model commit, and the stored size of each revision's meshes."""

from typing import Mapping, Sequence

from config.constants import MODEL_MAX_MATERIALS
from models.schemas import ModelLayer, ModelMaterial, ModelObject
from services.model_files import ModelFiles
from services.model_versions import live_rows
from utils.model_mesh import blob_size, decode, mesh_hash


class BlobSizes:
    """``{hash: bytes}`` of each revision, from the manifests. Those never change once their row exists, so they
    are read before the write lock and only looked up inside it."""

    def __init__(self, files: ModelFiles):
        self._files = files
        self._known: dict[int, dict[str, int]] = {}

    def load(self, rows: list[dict]) -> None:
        for row in live_rows(rows):
            try:
                self.of(row["revision"])
            except FileNotFoundError:
                continue  # retired since the rows were read; the lookup under the lock does not ask for it

    def add(self, revision: int, sizes: dict[str, int]) -> None:
        self._known[revision] = sizes

    def of(self, revision: int) -> dict[str, int]:
        if revision not in self._known:
            self._known[revision] = sizes_of(self._files.read_manifest(revision).objects)
        return self._known[revision]

    def union(self, rows: list[dict]) -> dict[str, int]:
        return {h: size for row in live_rows(rows) for h, size in self.of(row["revision"]).items()}


def sizes_of(objects: Sequence[ModelObject]) -> dict[str, int]:
    return {o.mesh: blob_size(o.n_vertices, o.n_triangles) for o in objects}


def check_blobs(blobs: Mapping[str, bytes]) -> dict[str, tuple[int, int]]:
    """Refuse a blob that is malformed or not named by its content; returns ``{hash: (vertices, triangles)}``."""
    counts = {}
    for name, blob in blobs.items():
        if mesh_hash(blob) != name:
            raise ValueError(f"mesh blob {name} does not match its hash")
        positions, triangles = decode(blob)
        counts[name] = (len(positions), len(triangles))
    return counts


def check_content(
    layers: Sequence[ModelLayer],
    objects: Sequence[ModelObject],
    counts: dict[str, tuple[int, int]],
    materials: Sequence[ModelMaterial] = (),
) -> None:
    layer_ids = {layer.id for layer in layers}
    if len(layer_ids) != len(layers):
        raise ValueError("a layer id is used twice")
    if len({o.id for o in objects}) != len(objects):
        raise ValueError("an object id is used twice")
    material_ids = {m.id for m in materials}
    if len(material_ids) != len(materials):
        raise ValueError("a material id is used twice")
    if len(materials) > MODEL_MAX_MATERIALS:
        raise ValueError(f"{len(materials)} materials, more than the limit of {MODEL_MAX_MATERIALS}")
    counts = dict(counts)
    for o in objects:
        if o.layer not in layer_ids:
            raise ValueError(f"object {o.id} is on an unknown layer: {o.layer}")
        if o.material is not None and o.material not in material_ids:
            raise ValueError(f"object {o.id} has an unknown material: {o.material}")
        announced = (o.n_vertices, o.n_triangles)
        if counts.setdefault(o.mesh, announced) != announced:
            raise ValueError(f"object {o.id}: vertex and triangle counts do not match its mesh")
