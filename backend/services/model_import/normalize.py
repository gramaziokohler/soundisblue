"""What the model readers share: the per-object result, its limits, and the units, axis and triangle rules."""

from collections import Counter
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from config.constants import (
    MODEL_DEFAULT_LAYER,
    MODEL_MAX_MATERIALS,
    MODEL_MAX_OBJECTS,
    MODEL_MAX_TRIANGLES,
    MODEL_UNITLESS_METRE_MAX_EXTENT,
    MODEL_UNITS_TO_M,
)
from models.schemas import ModelLayer, ModelMaterial, ModelWarning
from services.model_import.material_merge import merge_materials
from services.model_import.stable_ids import layer_id


MESH_SOURCE_TYPE = "Mesh"  # ModelObject.source_type of every format but .3dm


class ModelImportError(ValueError):
    """The file cannot be imported; the message is shown to the user."""


@dataclass(frozen=True)
class ImportOptions:
    """Units (a key of MODEL_UNITS_TO_M) and up axis ("y" / "z") that replace what the file says or implies."""
    units: Optional[str] = None
    up_axis: Optional[str] = None


@dataclass
class ImportedObject:
    id: Optional[str]  # None: derived from layer, name and the previous revision (stable_ids.assign_ids)
    name: str
    layer: str  # layer id
    positions: np.ndarray  # float64 (n, 3)
    triangles: np.ndarray  # uint32 (m, 3)
    source_type: str
    visible: bool = True
    material: Optional[str] = None  # id in ImportResult.materials; None: no render material


@dataclass
class ImportResult:
    """Filled by a reader in the units and axes of the file, then converted once by ``to_metres_z_up``."""
    units: Optional[str] = None  # None: the format has no units
    up_axis: str = "z"
    scale_to_m: float = 1.0
    layers: list[ModelLayer] = field(default_factory=list)
    objects: list[ImportedObject] = field(default_factory=list)
    materials: list[ModelMaterial] = field(default_factory=list)  # those the objects use, in order of first use
    warnings: list[ModelWarning] = field(default_factory=list)
    n_skipped: int = 0
    n_triangles: int = 0
    _derived_layers: dict[str, str] = field(default_factory=dict)
    _material_ids: set[str] = field(default_factory=set)

    def layer_for(self, path: str = MODEL_DEFAULT_LAYER) -> str:
        """Id of the top-level layer of this name, added when it is new (formats without layer ids)."""
        if path not in self._derived_layers:
            self._derived_layers[path] = layer_id(path)
            self.layers.append(ModelLayer(id=self._derived_layers[path], name=path, path=path))
        return self._derived_layers[path]

    def warn(self, code: str, object_id: Optional[str], name: str, layer: str, source_type: str, *, skipped: bool) -> None:
        self.warnings.append(
            ModelWarning(code=code, object_id=object_id, name=name, layer=layer, source_type=source_type))
        self.n_skipped += skipped

    def add(
        self, object_id: Optional[str], name: str, layer: str, positions: np.ndarray, triangles: np.ndarray,
        source_type: str, visible: bool = True, material: Optional[ModelMaterial] = None,
    ) -> None:
        """Add an object without its degenerate triangles, or a warning when none is left. ``material`` joins
        ``materials`` with the first object that is added with it; of two with one id, the first stays. Call
        ``finish_materials`` once all objects are in."""
        positions, triangles, n_invalid = clean_mesh(positions, triangles)
        what = (object_id, name, layer, source_type)
        if n_invalid:
            self.warn("invalid_vertices", *what, skipped=not len(triangles))
        elif not len(triangles):
            self.warn("empty_mesh", *what, skipped=True)
        if not len(triangles):
            return
        self.n_triangles += len(triangles)
        check_limit(self.n_triangles, MODEL_MAX_TRIANGLES, "triangle")
        check_limit(len(self.objects) + 1, MODEL_MAX_OBJECTS, "object")
        if material is not None and material.id not in self._material_ids:
            self._material_ids.add(material.id)
            self.materials.append(material)
        self.objects.append(ImportedObject(
            object_id, name, layer, positions, triangles, source_type, visible, material.id if material else None))

    def finish_materials(self) -> None:
        """Merge materials that look the same, and similar ones past MODEL_MAX_MATERIALS (``material_merge``). If
        that is still too many, the most used stay and the other objects keep the viewer's grey, with a warning."""
        uses = Counter(o.material for o in self.objects if o.material is not None)
        kept, remap = merge_materials(self.materials, uses, MODEL_MAX_MATERIALS)
        if len(kept) > MODEL_MAX_MATERIALS:
            merged_uses = Counter(remap[o.material] for o in self.objects if o.material is not None)
            most_used = {m.id for m in sorted(kept, key=lambda m: -merged_uses[m.id])[:MODEL_MAX_MATERIALS]}
            kept = [m for m in kept if m.id in most_used]  # sorted() is stable: ties keep the first
        kept_ids = {m.id for m in kept}
        for o in self.objects:
            if o.material is None:
                continue
            o.material = remap[o.material]
            if o.material not in kept_ids:
                self.warn("materials_limited", o.id, o.name, o.layer, o.source_type, skipped=False)
                o.material = None
        self.materials = kept

    def to_metres_z_up(self, options: ImportOptions) -> None:
        self.units = options.units or self.units or _guess_units(self.objects)
        if self.units not in MODEL_UNITS_TO_M:
            raise ModelImportError(
                f"The model has no usable length unit ({self.units}). Set one in Rhino (File > Properties > Units), "
                "or choose the units in the project's import options.")
        self.up_axis = options.up_axis or self.up_axis
        self.scale_to_m = MODEL_UNITS_TO_M[self.units]
        for obj in self.objects:
            positions = y_up_to_z_up(obj.positions) if self.up_axis == "y" else obj.positions
            # Adding zero turns -0.0 into 0.0: equal meshes must have equal bytes.
            obj.positions = positions * self.scale_to_m + 0.0


def check_limit(count: int, limit: int, what: str) -> None:
    if count > limit:
        plural = what if limit == 1 else f"{what}s"
        raise ModelImportError(
            f"The model has more than {limit:,} {plural}, which is the limit. Simplify it or upload a part of it.")


def clean_mesh(positions: np.ndarray, triangles: np.ndarray) -> tuple[np.ndarray, np.ndarray, int]:
    """``(positions, triangles, number of triangles with invalid coordinates)`` without zero-area and invalid
    triangles and without the vertices nothing uses any more; the order of what stays is kept."""
    positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
    triangles = np.asarray(triangles, dtype=np.int64).reshape(-1, 3)
    if len(triangles) and (triangles.min() < 0 or triangles.max() >= len(positions)):
        raise ModelImportError("The file is damaged: a face uses a vertex that does not exist.")
    finite = np.isfinite(positions).all(axis=1)[triangles].all(axis=1)
    n_invalid = int(len(triangles) - finite.sum())
    triangles = triangles[finite]
    a, b, c = (positions[triangles[:, i]] for i in range(3))
    triangles = triangles[np.cross(b - a, c - a).any(axis=1)]
    used = np.zeros(len(positions), dtype=bool)
    used[triangles] = True
    if not used.all():
        triangles = (np.cumsum(used) - 1)[triangles]
        positions = positions[used]
    return positions, triangles.astype(np.uint32), n_invalid


def weld_equal_vertices(positions: np.ndarray, triangles: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Merge vertices with exactly equal coordinates; the first of each stays, in order."""
    positions = np.asarray(positions, dtype=np.float64) + 0.0  # -0.0 equals 0.0
    if not len(positions):
        return positions, triangles
    # Sorting one 64-bit mix per vertex is several times faster than sorting rows of three doubles.
    bits = positions.view(np.uint64).reshape(-1, 3)
    mix = bits[:, 0] * np.uint64(0x9E3779B97F4A7C15)
    mix = (mix ^ (mix >> np.uint64(29)) ^ bits[:, 1]) * np.uint64(0xBF58476D1CE4E5B9)
    mix = (mix ^ (mix >> np.uint64(32)) ^ bits[:, 2]) * np.uint64(0x94D049BB133111EB)
    _, first, inverse = np.unique(mix ^ (mix >> np.uint64(31)), return_index=True, return_inverse=True)
    if not np.array_equal(bits[first[inverse]], bits):  # two different vertices with one mix
        _, first, inverse = np.unique(bits, axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first)
    rank = np.empty(len(order), dtype=np.int64)
    rank[order] = np.arange(len(order))
    return positions[first[order]], rank[inverse.reshape(-1)][triangles]


# The two functions below spell the arithmetic out instead of using matmul, whose result can differ in the last bit
# between processors: the same file has to give the same bytes, and so the same mesh hash, everywhere.
def transform_points(matrix: np.ndarray, points: np.ndarray) -> np.ndarray:
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    return np.stack([x * row[0] + y * row[1] + z * row[2] + row[3] for row in matrix[:3]], axis=1)


def compose(outer: np.ndarray, inner: np.ndarray) -> np.ndarray:
    """4x4 matrix that applies ``inner`` first."""
    return sum(outer[:, i, None] * inner[i] for i in range(4))


def is_mirrored(matrix: np.ndarray) -> bool:
    """A mirroring transform turns triangles over: their winding has to be flipped back."""
    return bool(np.linalg.det(matrix[:3, :3]) < 0)


def y_up_to_z_up(positions: np.ndarray) -> np.ndarray:
    """(x, y, z) -> (x, -z, y): a rotation, so triangle winding is kept."""
    return np.stack((positions[:, 0], -positions[:, 2], positions[:, 1]), axis=1)


def _guess_units(objects: list[ImportedObject]) -> str:
    low = np.min([o.positions.min(axis=0) for o in objects], axis=0)
    high = np.max([o.positions.max(axis=0) for o in objects], axis=0)
    return "mm" if (high - low).max() > MODEL_UNITLESS_METRE_MAX_EXTENT else "m"
