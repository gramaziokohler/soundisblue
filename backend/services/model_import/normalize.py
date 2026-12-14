"""Per-object shape shared by the model readers (plan 2026-12-14-local-models, sections 2.4 and 3).

Spike code: S1.3 productionises it and moves the literals to config/constants.py.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field

import numpy as np

# Spike value: S1.3 fixes the namespace in docs/reference/model-format.md; ids change if it does.
ID_NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "https://soundisblue.com/model-format/1")
DEFAULT_LAYER = "Model"
LAYER_SEPARATOR = "/"
# Formats without units: a larger extent than this means millimetres (today's threshold).
MM_EXTENT_THRESHOLD = 200.0
MM_TO_M = 0.001


class ModelImportError(ValueError):
    """The file cannot be imported; the message is shown to the user."""


@dataclass
class ImportedObject:
    id: str
    name: str
    layer_path: str
    positions: np.ndarray  # float64 (n, 3), metres, Z-up
    triangles: np.ndarray  # uint32 (m, 3)
    source_type: str


@dataclass
class ImportWarning:
    code: str
    object_id: str
    name: str
    layer_path: str
    source_type: str


@dataclass
class ImportedLayer:
    path: str
    visible: bool  # False when the layer or one of its parents is off: the app starts it hidden


@dataclass
class ImportResult:
    layers: list[ImportedLayer] = field(default_factory=list)  # .3dm only; a layer not listed is visible
    objects: list[ImportedObject] = field(default_factory=list)
    warnings: list[ImportWarning] = field(default_factory=list)
    units: str = "m"
    scale_to_m: float = 1.0
    up_axis: str = "z"


def derived_id(key: str) -> str:
    return str(uuid.uuid5(ID_NAMESPACE, key))


def make_object(
    object_id: str,
    name: str,
    layer_path: str,
    positions: np.ndarray,
    triangles: np.ndarray,
    source_type: str,
) -> ImportedObject | None:
    """Drop zero-area triangles and fix the dtypes; None when nothing is left."""
    positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
    triangles = np.asarray(triangles, dtype=np.int64).reshape(-1, 3)
    a, b, c = (positions[triangles[:, i]] for i in range(3))
    triangles = triangles[np.cross(b - a, c - a).any(axis=1)]
    if not len(triangles):
        return None
    return ImportedObject(object_id, name, layer_path, positions, triangles.astype(np.uint32), source_type)


def y_up_to_z_up(positions: np.ndarray) -> np.ndarray:
    """(x, y, z) -> (x, -z, y): a rotation, so triangle winding is kept."""
    return np.stack((positions[:, 0], -positions[:, 2], positions[:, 1]), axis=1)


def guess_scale(objects: list[ImportedObject]) -> float:
    """Unit scale of a unit-less file from the extent of the whole model."""
    if not objects:
        return 1.0
    low = np.min([o.positions.min(axis=0) for o in objects], axis=0)
    high = np.max([o.positions.max(axis=0) for o in objects], axis=0)
    return MM_TO_M if (high - low).max() > MM_EXTENT_THRESHOLD else 1.0
