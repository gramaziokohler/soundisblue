"""One simulation mesh out of a revision's objects, in the dict shape of ``SpeckleService.get_model_geometry``."""

from typing import Mapping, Optional

import numpy as np

from models.schemas import ModelManifest, ModelObject
from utils.model_mesh import decode


def select_objects(
    manifest: ModelManifest, layer_name: Optional[str], object_ids_filter: Optional[list]
) -> list[ModelObject]:
    """Objects with triangles that pass the filters; the rules are those of the Speckle path: ``layer_name`` (a
    full layer path, any case) only applies without ``object_ids_filter``, and an empty list selects everything."""
    objects = [o for o in manifest.objects if o.n_triangles]
    if object_ids_filter:
        wanted = set(object_ids_filter)
        return [o for o in objects if o.id in wanted]
    if object_ids_filter is None and layer_name:
        layers = {layer.id for layer in manifest.layers if layer.path.lower() == layer_name.lower()}
        return [o for o in objects if o.layer in layers]
    return objects


def build_geometry(
    manifest: ModelManifest, objects: list[ModelObject], blobs: Mapping[str, bytes], *, as_arrays: bool = False
) -> dict:
    """``as_arrays`` leaves vertices and faces as numpy arrays: turning millions of them into lists takes seconds,
    during which no other thread runs."""
    meshes = {h: decode(blob) for h, blob in blobs.items()}
    paths = {layer.id: layer.path for layer in manifest.layers}
    vertices, faces = [np.zeros((0, 3))], [np.zeros((0, 3), dtype=np.int64)]
    ranges: dict[str, list[int]] = {}
    n_vertices = n_faces = 0
    for o in objects:
        positions, triangles = meshes[o.mesh]
        vertices.append(positions)
        faces.append(triangles.astype(np.int64) + n_vertices)
        ranges[o.id] = [n_faces, n_faces + len(triangles) - 1]  # inclusive
        n_vertices += len(positions)
        n_faces += len(triangles)
    all_vertices, all_faces = np.concatenate(vertices), np.concatenate(faces)
    return {
        "vertices": all_vertices if as_arrays else all_vertices.tolist(),
        "faces": all_faces if as_arrays else all_faces.tolist(),
        "object_ids": [o.id for o in objects],
        "object_names": [o.name for o in objects],
        "object_application_ids": [o.id for o in objects],  # our ids are the stable ones
        "object_face_ranges": ranges,
        "object_layers": {o.id: paths[o.layer] for o in objects},
        "units": "m",
    }
