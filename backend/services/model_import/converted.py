"""A read model as ``ModelStore.commit`` takes it, and its copy on disk while it waits for storage space.

The copy lives in the upload's folder: ``converted.json`` (a ``ConvertedModel``) and ``converted.bin`` (its mesh blobs
one after the other). A retry commits it without reading the model file again.
"""

import os
from pathlib import Path
from typing import Mapping, Optional

from models.schemas import ConvertedModel, ModelLayer, ModelManifest, ModelObject, ModelSource
from services.model_import.normalize import ImportedObject, ImportOptions, ImportResult
from services.model_import.stable_ids import Identity, assign_ids
from utils.atomic_json import write_json
from utils.model_mesh import encode, mesh_hash

_MANIFEST = "converted.json"
_MESHES = "converted.bin"


def convert(result: ImportResult, file_name: str, options: ImportOptions) -> tuple[ConvertedModel, dict[str, bytes]]:
    """Encode the meshes; ``result`` loses them on the way, so that a large model is not in memory twice."""
    blobs: dict[str, bytes] = {}
    objects = []
    derived_ids = any(obj.id is None for obj in result.objects)
    result.objects.reverse()
    while result.objects:
        objects.append(_convert_object(result.objects.pop(), blobs))
    model = ConvertedModel(
        source=ModelSource(
            kind="upload", file_name=file_name, format=Path(file_name).suffix.lower().lstrip("."), units=result.units,
            scale_to_m=result.scale_to_m, up_axis=result.up_axis),
        import_units=options.units, import_up_axis=options.up_axis, layers=result.layers, objects=objects,
        materials=result.materials, derived_ids=derived_ids, warnings=result.warnings, n_skipped=result.n_skipped)
    return model, blobs


def _convert_object(obj: ImportedObject, blobs: dict[str, bytes]) -> ModelObject:
    blob = encode(obj.positions, obj.triangles)
    name = mesh_hash(blob)
    blobs.setdefault(name, blob)
    bbox = [*obj.positions.min(axis=0).tolist(), *obj.positions.max(axis=0).tolist()]
    return ModelObject(
        id=obj.id or "", name=obj.name, layer=obj.layer, mesh=name, n_vertices=len(obj.positions),
        n_triangles=len(obj.triangles), bbox=bbox, source_type=obj.source_type, visible=obj.visible,
        material=obj.material)


def objects_with_ids(model: ConvertedModel, head: Optional[ModelManifest]) -> list[ModelObject]:
    """The objects with derived ids, which continue those of ``head``, the revision about to be replaced."""
    previous = dict(zip((o.id for o in head.objects), _identities(head.objects, head.layers))) if head else {}
    ids = assign_ids(_identities(model.objects, model.layers), previous)
    return [obj.model_copy(update={"id": new_id}) for obj, new_id in zip(model.objects, ids)]


def _identities(objects: list[ModelObject], layers: list[ModelLayer]) -> list[Identity]:
    paths = {layer.id: layer.path for layer in layers}
    return [
        Identity((paths[o.layer], o.name), o.mesh, tuple((o.bbox[i] + o.bbox[i + 3]) / 2 for i in range(3)))
        for o in objects
    ]


def save_converted(folder: Path, model: ConvertedModel, blobs: Mapping[str, bytes]) -> None:
    """The JSON file goes first and comes back last: it only exists next to the meshes it describes."""
    (folder / _MANIFEST).unlink(missing_ok=True)
    staged = folder / f"{_MESHES}.tmp"
    with open(staged, "wb") as f:
        for blob in blobs.values():
            f.write(blob)
    os.replace(staged, folder / _MESHES)
    meshes = [(name, len(blob)) for name, blob in blobs.items()]
    write_json(str(folder / _MANIFEST), model.model_copy(update={"meshes": meshes}).model_dump(mode="json"))


def load_converted(folder: Path, options: ImportOptions) -> Optional[tuple[ConvertedModel, dict[str, bytes]]]:
    """The saved conversion, or None when there is none for these options."""
    try:
        model = ConvertedModel.model_validate_json((folder / _MANIFEST).read_bytes())
        if ImportOptions(model.import_units, model.import_up_axis) != options:
            return None
        with open(folder / _MESHES, "rb") as f:
            return model, {name: f.read(size) for name, size in model.meshes}
    except FileNotFoundError:
        return None
