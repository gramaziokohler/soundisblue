""".3dm reader: the render meshes stored in the file, with blocks expanded, and their render materials.

``rhino3dm`` cannot mesh: an object whose file has no mesh for it is skipped and listed in the warnings.
"""

import math
from collections import defaultdict
from dataclasses import dataclass
from typing import Optional

import numpy as np
import rhino3dm

from config.constants import (
    MODEL_LAYER_SEPARATOR,
    MODEL_MATERIAL_CHANNEL_MAX,
    MODEL_MATERIAL_DECIMALS,
    MODEL_MATERIAL_MIN_OPACITY,
    MODEL_MAX_BLOCK_DEPTH,
    MODEL_MAX_BLOCK_MEMBERS,
    MODEL_RHINO_UNITS,
)
from models.schemas import ModelLayer, ModelMaterial
from services.model_import.normalize import (
    ImportResult,
    ModelImportError,
    compose,
    is_mirrored,
    transform_points,
)
from services.model_import.stable_ids import block_member_id

# Geometry that has a surface; anything else (curves, points, annotations, hatches) is ignored without a warning.
_SURFACE_TYPES = (rhino3dm.Surface, rhino3dm.Brep, rhino3dm.SubD, rhino3dm.Mesh)
# Of these, the types whose cached mesh rhino3dm can read.
_MESHED_TYPES = (rhino3dm.Brep, rhino3dm.Extrusion, rhino3dm.Mesh)


def read_3dm(path: str) -> ImportResult:
    model = rhino3dm.File3dm.Read(path)
    if model is None:
        raise ModelImportError("The file is not a readable Rhino .3dm file.")
    return _Reader(model).read()


@dataclass
class BlockMembers:
    """The block definition members of a file, and where the import puts them."""
    boxes: dict[str, tuple[float, ...]]  # member GUID -> (min x, y, z, max x, y, z), the definition's own coordinates
    copies: dict[str, list[str]]  # member GUID -> sorted ids of its copies in the import, one per placement


def read_block_members(path: str) -> BlockMembers:
    """Read the file as ``read_3dm`` does and list, for each definition member, the objects it became (a member of a
    nested block: one per placement of the outermost instance). File units, as Rhino stores them."""
    model = rhino3dm.File3dm.Read(path)
    if model is None:
        raise ModelImportError("The file is not a readable Rhino .3dm file.")
    reader = _Reader(model)
    imported = {obj.id for obj in reader.read().objects}
    copies: dict[str, list[str]] = defaultdict(list)
    for object_id, member in reader.members.items():
        if object_id in imported:  # an object left without triangles is no copy
            copies[member].append(object_id)
    boxes = {}
    for obj in model.Objects:
        if obj.Attributes.IsInstanceDefinitionObject and not isinstance(
                obj.Geometry, rhino3dm.InstanceReferenceGeometry):
            box = obj.Geometry.GetBoundingBox(True)
            if box.IsValid:
                boxes[str(obj.Attributes.ObjectId).lower()] = (
                    box.Min.X, box.Min.Y, box.Min.Z, box.Max.X, box.Max.Y, box.Max.Z)
    return BlockMembers(boxes, {member: sorted(ids) for member, ids in copies.items()})


def _cached_meshes(geometry) -> tuple[list, int]:
    """(cached render meshes, number of parts without one)."""
    if isinstance(geometry, rhino3dm.Mesh):
        return [geometry], 0
    if isinstance(geometry, rhino3dm.Brep):
        meshes = [geometry.Faces[i].GetMesh(rhino3dm.MeshType.Any) for i in range(len(geometry.Faces))]
    else:
        meshes = [geometry.GetMesh(rhino3dm.MeshType.Any)]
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
    # True splits each quad (a, b, c, d) into (a, b, c) and (c, d, a).
    return positions.reshape(-1, 3), np.array(mesh.Faces.ToIntArray(True), dtype=np.int64).reshape(-1, 3)


def _joined(meshes: list) -> tuple[np.ndarray, np.ndarray]:
    positions, triangles, offset = [], [], 0
    for mesh in meshes:
        vertices, faces = _mesh_arrays(mesh)
        positions.append(vertices)
        triangles.append(faces + offset)
        offset += len(vertices)
    return np.concatenate(positions), np.concatenate(triangles)


def _layer_table(model) -> dict[int, ModelLayer]:
    """Layers by table index. As in Rhino, a layer under a hidden parent is hidden too."""
    by_id = {str(layer.Id): layer for layer in model.Layers}

    def shown(layer) -> bool:
        seen = set()
        while layer is not None and layer.IsVisible and str(layer.Id) not in seen:
            seen.add(str(layer.Id))
            layer = by_id.get(str(layer.ParentLayerId))
        return layer is None or layer.IsVisible

    return {
        layer.Index: ModelLayer(
            id=str(layer.Id), name=layer.Name, path=layer.FullPath.replace("::", MODEL_LAYER_SEPARATOR),
            parent=str(layer.ParentLayerId) if str(layer.ParentLayerId) in by_id else None, visible=shown(layer))
        for layer in model.Layers
    }


def _matrix(xform) -> np.ndarray:
    return np.array([[getattr(xform, f"M{row}{col}") for col in range(4)] for row in range(4)], dtype=np.float64)


def _model_material(material) -> ModelMaterial:
    """A Rhino material as the manifest stores it: the PBR values when it has them, else the legacy ones mapped."""
    if material.IsPhysicallyBased:
        pbr = material.PhysicallyBased
        color, emissive = _hex(_bytes(pbr.BaseColor)), _hex(_bytes(pbr.Emission))
        opacity, roughness, metalness = pbr.Opacity, pbr.Roughness, pbr.Metallic
    else:
        # DiffuseColor and EmissionColor are (r, g, b, a) tuples of 0..255.
        color, emissive = _hex(material.DiffuseColor[:3]), _hex(material.EmissionColor[:3])
        opacity, roughness, metalness = (
            1.0 - material.Transparency, 1.0 - material.Shine / rhino3dm.Material.MaxShine, 0.0)
    return ModelMaterial(
        id=str(material.Id).lower(), name=material.Name or "", color=color, emissive=emissive,
        opacity=_fraction(opacity, MODEL_MATERIAL_MIN_OPACITY, default=1.0),
        roughness=_fraction(roughness, default=1.0), metalness=_fraction(metalness, default=0.0))


def _bytes(color) -> tuple[int, ...]:
    """A Color4f (float channels 0..1) as 0..255 channels; a channel that is not finite (damaged file) is 0."""
    return tuple(round(c * MODEL_MATERIAL_CHANNEL_MAX) if math.isfinite(c) else 0 for c in (color.R, color.G, color.B))


def _hex(channels) -> str:
    return "#" + "".join(f"{min(max(int(channel), 0), MODEL_MATERIAL_CHANNEL_MAX):02x}" for channel in channels)


def _fraction(value: float, low: float = 0.0, *, default: float) -> float:
    """``value`` clamped to low..1 and rounded; ``default`` when it is not finite (damaged file)."""
    value = float(value) if math.isfinite(value) else default
    # Adding zero turns -0.0 into 0.0, so that equal materials compare equal.
    return round(min(max(value, low), 1.0), MODEL_MATERIAL_DECIMALS) + 0.0


class _Reader:
    def __init__(self, model):
        self._definitions = model.InstanceDefinitions
        self._layers = _layer_table(model)
        self._layer_materials = {layer.Index: layer.RenderMaterialIndex for layer in model.Layers}
        self._material_table = model.Materials
        self._materials: dict[int, Optional[ModelMaterial]] = {}  # by material table index
        # One pass over the object table: block members are looked up by id for every instance.
        self._table = {str(obj.Attributes.ObjectId): obj for obj in model.Objects}
        self._member_meshes: dict[str, tuple] = {}  # a block is often placed hundreds of times
        self._members_visited = 0
        self.members: dict[str, str] = {}  # id of an expanded block member -> its member GUID
        unit = str(model.Settings.ModelUnitSystem).rsplit(".", 1)[-1]
        self._result = ImportResult(units=MODEL_RHINO_UNITS.get(unit, unit), layers=list(self._layers.values()))

    def read(self) -> ImportResult:
        for object_id, obj in self._table.items():
            if not obj.Attributes.IsInstanceDefinitionObject:
                self._emit(obj, (object_id,), None, (), True, None)
        return self._result

    def _layer(self, obj) -> tuple[str, bool]:
        """(id, visible) of the object's layer."""
        layer = self._layers.get(obj.Attributes.LayerIndex)
        return (layer.id, layer.visible) if layer else (self._result.layer_for(), True)

    def _material_index(self, attributes, parent: Optional[int]) -> int:
        """Material table index of the object's render material (-1: none). ``parent``: the index resolved for the
        block instance that holds the object; None at the top level, where "by parent" falls back to the layer."""
        source = attributes.MaterialSource
        if source == rhino3dm.ObjectMaterialSource.MaterialFromObject:
            return attributes.MaterialIndex
        if source == rhino3dm.ObjectMaterialSource.MaterialFromParent and parent is not None:
            return parent
        return self._layer_materials.get(attributes.LayerIndex, -1)

    def _material(self, index: int) -> Optional[ModelMaterial]:
        """The material at a table index, converted once; None for -1 or an index the table does not have."""
        if index not in self._materials:
            found = self._material_table.FindIndex(index)
            self._materials[index] = _model_material(found) if found is not None else None
        return self._materials[index]

    def _emit(
        self, obj, path: tuple[str, ...], transform: Optional[np.ndarray], definitions: tuple[str, ...], visible: bool,
        parent_material: Optional[int],
    ) -> None:
        """Add an object, or the members of a block instance. ``path``: the ids from the top-level instance down to
        this object; ``visible``: no instance on the way sits on a hidden layer; ``parent_material``: the material
        index of the instance that holds the object (None at the top level)."""
        geometry, attributes = obj.Geometry, obj.Attributes
        if attributes.Mode == rhino3dm.ObjectMode.Hidden or attributes.Space == rhino3dm.ActiveSpace.PageSpace:
            return
        material = self._material_index(attributes, parent_material)
        if isinstance(geometry, rhino3dm.InstanceReferenceGeometry):
            self._emit_members(obj, path, transform, definitions, visible, material)
            return
        if not isinstance(geometry, _SURFACE_TYPES):
            return
        if not isinstance(geometry, _MESHED_TYPES):
            self._warn("not_meshable", obj, path, skipped=True)
            return

        member_id = path[-1]
        if member_id in self._member_meshes:
            arrays, missing = self._member_meshes[member_id]
        else:
            meshes, missing = _cached_meshes(geometry)
            arrays = _joined(meshes) if meshes else None
            if transform is not None:
                self._member_meshes[member_id] = arrays, missing
        if arrays is None:
            self._warn("no_render_mesh", obj, path, skipped=True)
            return
        if missing:
            self._warn("partial_render_mesh", obj, path, skipped=False)
        positions, triangles = arrays
        if transform is not None:
            positions = transform_points(transform, positions)
            if is_mirrored(transform):
                triangles = triangles[:, ::-1]
        if len(path) > 1:
            self.members[_object_id(path)] = path[-1].lower()
        self._result.add(_object_id(path), attributes.Name or "", self._layer(obj)[0], positions, triangles,
                         type(geometry).__name__, visible, self._material(material))

    def _emit_members(
        self, obj, path: tuple[str, ...], transform: Optional[np.ndarray], definitions: tuple[str, ...], visible: bool,
        material: int,
    ) -> None:
        geometry = obj.Geometry
        definition_id = str(geometry.ParentIdefId)
        definition = self._definitions.FindId(geometry.ParentIdefId)
        if definition is None or definition_id in definitions or len(definitions) >= MODEL_MAX_BLOCK_DEPTH:
            self._warn("missing_block", obj, path, skipped=True)
            return
        placed = _matrix(geometry.Xform)
        if transform is not None:
            placed = compose(transform, placed)
        visible = visible and self._layer(obj)[1]
        for member_id in map(str, definition.GetObjectIds()):
            self._members_visited += 1
            if self._members_visited > MODEL_MAX_BLOCK_MEMBERS:
                raise ModelImportError(
                    f"The blocks expand to more than {MODEL_MAX_BLOCK_MEMBERS:,} block members, which is the limit.")
            member = self._table.get(member_id)
            if member is None:  # linked block: the members live in another file
                self._warn("missing_block", obj, (*path, member_id), skipped=True)
                continue
            self._emit(member, (*path, member_id), placed, (*definitions, definition_id), visible, material)

    def _warn(self, code: str, obj, path: tuple[str, ...], *, skipped: bool) -> None:
        self._result.warn(code, _object_id(path), obj.Attributes.Name or "", self._layer(obj)[0],
                          type(obj.Geometry).__name__, skipped=skipped)


def _object_id(path: tuple[str, ...]) -> str:
    return path[0] if len(path) == 1 else block_member_id(path)
