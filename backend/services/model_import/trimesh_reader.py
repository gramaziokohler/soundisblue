""".obj / .stl / .ply / .glb reader on top of trimesh."""
from __future__ import annotations

import io
import json
import re
import struct

import numpy as np
import trimesh

from services.model_import.normalize import (
    DEFAULT_LAYER,
    MM_TO_M,
    ImportResult,
    ModelImportError,
    derived_id,
    guess_scale,
    make_object,
    y_up_to_z_up,
)

# trimesh returns zero vertices (Draco) or garbage (meshopt) instead of failing when it cannot decode these.
_UNSUPPORTED_GLB = {
    "KHR_draco_mesh_compression": "Draco mesh compression",
    "EXT_meshopt_compression": "meshopt compression",
}
_OBJ_TAG = re.compile(r"^([og])[ \t]+([^\r\n]*)", re.MULTILINE)


def _load(data: bytes, file_type: str, **options) -> trimesh.Scene:
    try:
        return trimesh.load_scene(io.BytesIO(data), file_type=file_type, process=False, **options)
    except Exception as exc:
        raise ModelImportError(f"The file is not a readable .{file_type} file: {exc}") from exc


def _meshes(scene: trimesh.Scene):
    """(node, mesh, world matrix) for every node that carries triangles."""
    for node in scene.graph.nodes_geometry:
        matrix, geometry_name = scene.graph[node]
        geometry = scene.geometry[geometry_name]
        if isinstance(geometry, trimesh.Trimesh) and len(geometry.faces):
            yield node, geometry, matrix


def _read_obj(data: bytes, result: ImportResult) -> None:
    """trimesh joins the ``o`` and ``g`` names into one label, so they are replaced by tokens first."""
    tokens: dict[str, dict[str, str]] = {"o": {}, "g": {}}

    def tokenise(match: re.Match) -> str:
        kind, name = match[1], match[2].strip()
        return f"{kind} {tokens[kind].setdefault(name, f'{kind}{len(tokens[kind])}')}"

    text = _OBJ_TAG.sub(tokenise, data.decode("utf-8", errors="replace"))
    scene = _load(text.encode(), "obj", split_objects=True, split_groups=True, group_material=False, skip_materials=True)
    names = {token: name for table in tokens.values() for name, token in table.items()}
    # One object per distinct (o, g) pair: trimesh joins repeated blocks, so (layer, name) keys are unique.
    for node, mesh, _ in _meshes(scene):
        labels = node.split("_")
        group = next((names[t] for t in labels if t in names and t[0] == "g"), "")
        name = next((names[t] for t in labels if t in names and t[0] == "o"), group or "Object")
        layer = group or DEFAULT_LAYER
        imported = make_object(derived_id(f"{layer}|{name}"), name, layer, mesh.vertices, mesh.faces, "obj")
        if imported:
            result.objects.append(imported)


def _read_single(data: bytes, file_type: str, result: ImportResult) -> None:
    """STL and PLY hold one object; several ASCII STL solids are concatenated."""
    meshes = [mesh for _, mesh, _ in _meshes(_load(data, file_type))]
    if not meshes:
        raise ModelImportError(f"The .{file_type} file has no faces: a point cloud cannot be imported.")
    merged = trimesh.util.concatenate(meshes)
    imported = make_object(derived_id(file_type), DEFAULT_LAYER, DEFAULT_LAYER, merged.vertices, merged.faces, file_type)
    if imported:
        result.objects.append(imported)


def _check_glb_extensions(data: bytes) -> None:
    try:
        magic, _, _, length, _ = struct.unpack("<4sIII4s", data[:20])
        tree = json.loads(data[20:20 + length])
    except (struct.error, ValueError) as exc:
        raise ModelImportError("The file is not a readable .glb file.") from exc
    if magic != b"glTF":
        raise ModelImportError("The file is not a readable .glb file.")
    used = set(tree.get("extensionsUsed", [])) | set(tree.get("extensionsRequired", []))
    for extension, label in _UNSUPPORTED_GLB.items():
        if extension in used:
            raise ModelImportError(f"This .glb uses {label} ({extension}). Export it again without compression.")


def _read_glb(data: bytes, result: ImportResult) -> None:
    _check_glb_extensions(data)
    scene = _load(data, "glb", merge_primitives=True, skip_materials=True)
    parents = scene.graph.transforms.parents
    for node, mesh, matrix in _meshes(scene):
        chain = [node]
        while parents.get(chain[-1], scene.graph.base_frame) != scene.graph.base_frame:
            chain.append(parents[chain[-1]])
        chain.reverse()
        layer = chain[0] if len(chain) > 1 else DEFAULT_LAYER
        points = y_up_to_z_up(trimesh.transformations.transform_points(mesh.vertices, matrix))
        faces = mesh.faces[:, ::-1] if np.linalg.det(matrix[:3, :3]) < 0 else mesh.faces
        imported = make_object(derived_id("/".join(chain)), node, layer, points, faces, "glb")
        if imported:
            result.objects.append(imported)
    result.up_axis = "y"


def read_mesh_file(path: str, file_type: str) -> ImportResult:
    with open(path, "rb") as handle:
        data = handle.read()
    result = ImportResult()
    if file_type == "glb":
        _read_glb(data, result)
        return result
    if file_type == "obj":
        _read_obj(data, result)
    else:
        _read_single(data, file_type, result)
    scale = guess_scale(result.objects)
    if scale == MM_TO_M:
        result.units, result.scale_to_m = "mm", scale
        for obj in result.objects:
            obj.positions = obj.positions * scale
    return result
