# backend/services/simulation_geometry_loader.py
# Read a model's geometry from the app's own model store and expand per-object materials / scattering to per-face
# maps. Shared by the pyroomacoustics worker, the PFFDTD and hybrid jobs, the geometry preflight and the voxel preview,
# so all of them see exactly the same inputs.

"""Loads the geometry of a simulation and expands per-object materials and scattering to per-face maps."""

from __future__ import annotations

from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from typing import Any, Callable, Iterator, Optional

from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from utils.geometry import map_object_values_to_faces


@dataclass
class SimulationGeometryInputs:
    vertices: list
    faces: list
    object_ids: list[str]
    object_face_ranges: dict[str, list[int]]
    face_materials: dict[int, Any]
    face_scattering: dict[int, float]
    units: str
    n_material_matched: int
    n_material_skipped: int


@contextmanager
def _own_model_store() -> Iterator[ModelStore]:
    """A store for this call only: the jobs run in child processes, which share no service with the API. The
    tables exist since the API started, so a read does not run the migrations."""
    metadata = MetadataStore()
    try:
        yield ModelStore(metadata)
    finally:
        metadata.close()


def load_simulation_geometry(
    space_id: str,
    project_id: str,
    model_revision: int,
    layer_name: Optional[str],
    object_ids_filter: Optional[list],
    object_materials: dict,
    object_scattering: Optional[dict] = None,
    progress: Optional[Callable[[int, str], None]] = None,
    *,
    store: Optional[ModelStore] = None,
) -> SimulationGeometryInputs:
    """
    Read the acoustic objects of a stored model revision and build the face maps.

    Materials and scattering are keyed by the model's stable object ids, matched exactly: an id that is not among
    the loaded objects counts as skipped. Without ``store`` the call opens its own and closes it again.

    Raises:
        RuntimeError: no usable geometry.
        ModelStoreError: unknown project or revision, or its geometry was deleted.
    """
    report = progress or (lambda _v, _s: None)
    report(2, "Opening the model...")
    with nullcontext(store) if store else _own_model_store() as source:
        report(5, "Reading the model geometry...")
        data = source.read_geometry(space_id, project_id, model_revision, layer_name, object_ids_filter)

    ranges = data["object_face_ranges"]
    if not data["faces"]:
        if object_ids_filter:
            raise RuntimeError(
                f"No geometry found for the {len(object_ids_filter)} selected objects. "
                "They may have been removed from this version of the model."
            )
        raise RuntimeError(
            f"No geometry found in layer '{layer_name}'. Ensure the layer contains objects with a mesh."
            if layer_name else "The model has no geometry."
        )

    report(12, "Processing materials...")
    materials = {i: v for i, v in object_materials.items() if i in ranges}
    scattering = {i: v for i, v in (object_scattering or {}).items() if i in ranges}
    face_materials, matched, _ = map_object_values_to_faces(materials, ranges)
    face_scattering, _, _ = map_object_values_to_faces(scattering, ranges, cast=float)
    return SimulationGeometryInputs(
        vertices=data["vertices"],
        faces=data["faces"],
        object_ids=data["object_ids"],
        object_face_ranges=ranges,
        face_materials=face_materials,
        face_scattering=face_scattering,
        units=data["units"],
        n_material_matched=matched,
        n_material_skipped=len(object_materials) - matched,
    )


def model_source(project_id: str, model_revision: int, layer_name: Optional[str]) -> dict:
    """Header of a results JSON: the geometry the run read. The space id stays out, the file is served."""
    return {"model_source": {"project_id": project_id, "model_revision": model_revision, "layer_name": layer_name}}
