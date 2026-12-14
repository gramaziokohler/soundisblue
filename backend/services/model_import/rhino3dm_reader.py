""".3dm reader: cached render meshes only, blocks expanded with baked transforms."""
from __future__ import annotations

import numpy as np
import rhino3dm

from services.model_import.normalize import (
    DEFAULT_LAYER,
    LAYER_SEPARATOR,
    ImportedLayer,
    ImportResult,
    ImportWarning,
    ModelImportError,
    derived_id,
    make_object,
)

_UNIT_TO_M = {
    "Microns": 1e-6,
    "Millimeters": 1e-3,
    "Centimeters": 1e-2,
    "Decimeters": 1e-1,
    "Meters": 1.0,
    "Kilometers": 1e3,
    "Inches": 0.0254,
    "Feet": 0.3048,
    "Yards": 0.9144,
    "Miles": 1609.344,
}
_MAX_BLOCK_DEPTH = 32
# Geometry that should carry a surface; anything else (curves, points, annotations, hatches) is ignored silently.
_SURFACE_TYPES = (rhino3dm.Surface, rhino3dm.Brep, rhino3dm.SubD, rhino3dm.Mesh)


def _cached_parts(geometry) -> tuple[list, int]:
    """(cached render meshes, number of parts without one). SubD and bare surfaces expose none."""
    if isinstance(geometry, rhino3dm.Mesh):
        return [geometry], 0
    if isinstance(geometry, rhino3dm.Brep):
        meshes = [geometry.Faces[i].GetMesh(rhino3dm.MeshType.Any) for i in range(len(geometry.Faces))]
    elif isinstance(geometry, rhino3dm.Extrusion):
        meshes = [geometry.GetMesh(rhino3dm.MeshType.Any)]
    else:
        return [], 1
    found = [m for m in meshes if m is not None and len(m.Faces)]
    return found, len(meshes) - len(found)


def _mesh_arrays(mesh) -> tuple[np.ndarray, np.ndarray]:
    vertices = mesh.Vertices
    if vertices.UseDoublePrecisionVertices:
        # ToFloatArray and Vertices[i] are float32; only Point3dAt keeps the doubles.
        points = [vertices.Point3dAt(i) for i in range(len(vertices))]
        positions = np.array([(p.X, p.Y, p.Z) for p in points], dtype=np.float64)
    else:
        positions = np.array(vertices.ToFloatArray(), dtype=np.float64)
    # asTriangles splits each quad, which is the fan triangulation the plan asks for.
    return positions.reshape(-1, 3), np.array(mesh.Faces.ToIntArray(True), dtype=np.int64).reshape(-1, 3)


def _layer_table(model) -> dict[int, ImportedLayer]:
    """Layers by table index. As in Rhino, a layer under a hidden parent is hidden too."""
    by_id = {str(layer.Id): layer for layer in model.Layers}

    def shown(layer) -> bool:
        while layer is not None and layer.IsVisible:
            layer = by_id.get(str(layer.ParentLayerId))
        return layer is None

    return {
        layer.Index: ImportedLayer(layer.FullPath.replace("::", LAYER_SEPARATOR), shown(layer))
        for layer in model.Layers
    }


def _matrix(xform) -> np.ndarray:
    return np.array([[getattr(xform, f"M{row}{col}") for col in range(4)] for row in range(4)], dtype=np.float64)


def read_3dm(path: str) -> ImportResult:
    model = rhino3dm.File3dm.Read(path)
    if model is None:
        raise ModelImportError("The file is not a readable Rhino .3dm file.")
    unit = str(model.Settings.ModelUnitSystem).split(".")[-1]
    scale = _UNIT_TO_M.get(unit)
    if scale is None:
        raise ModelImportError(f"Unsupported model unit system: {unit}.")
    result = ImportResult(units=unit, scale_to_m=scale)

    layers = _layer_table(model)
    result.layers = list(layers.values())
    # One pass over the object table: block members are looked up by id for every instance.
    table = {str(obj.Attributes.ObjectId): obj for obj in model.Objects}

    def emit(obj, object_id: str, transform: np.ndarray, chain: tuple[str, ...]) -> None:
        geometry, attributes = obj.Geometry, obj.Attributes
        if attributes.Mode == rhino3dm.ObjectMode.Hidden:
            return
        name = attributes.Name or ""
        layer = layers[attributes.LayerIndex].path if attributes.LayerIndex in layers else DEFAULT_LAYER

        def warn(code: str) -> None:
            result.warnings.append(ImportWarning(code, object_id, name, layer, type(geometry).__name__))

        if isinstance(geometry, rhino3dm.InstanceReferenceGeometry):
            idef_id = str(geometry.ParentIdefId)
            definition = model.InstanceDefinitions.FindId(geometry.ParentIdefId)
            if definition is None or idef_id in chain or len(chain) >= _MAX_BLOCK_DEPTH:
                warn("missing_block_definition")
                return
            combined = transform @ _matrix(geometry.Xform)
            for member_id in map(str, definition.GetObjectIds()):
                member = table.get(member_id)
                if member is None:  # linked block: the members live in another file
                    warn("missing_block_member")
                    continue
                emit(member, derived_id(f"{object_id}/{member_id}"), combined, (*chain, idef_id))
            return
        if not isinstance(geometry, _SURFACE_TYPES):
            return

        meshes, missing = _cached_parts(geometry)
        if not meshes:
            warn("no_render_mesh")
            return
        if missing:
            warn("partial_render_mesh")
        positions, triangles, offset = [], [], 0
        for mesh in meshes:
            vertices, faces = _mesh_arrays(mesh)
            positions.append(vertices)
            triangles.append(faces + offset)
            offset += len(vertices)
        points = np.concatenate(positions) @ transform[:3, :3].T + transform[:3, 3]
        faces = np.concatenate(triangles)
        if np.linalg.det(transform[:3, :3]) < 0:  # mirrored block: keep the normals outward
            faces = faces[:, ::-1]
        imported = make_object(object_id, name, layer, points * scale, faces, type(geometry).__name__)
        if imported:
            result.objects.append(imported)

    for object_id, obj in table.items():
        if not obj.Attributes.IsInstanceDefinitionObject:
            emit(obj, object_id, np.eye(4), ())
    return result
