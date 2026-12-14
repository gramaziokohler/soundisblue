""".ply / .glb reader on top of trimesh.

trimesh returns wrong vertices for some .glb features instead of failing: those files are refused first.
"""

import io
import json
import re
import struct
from itertools import chain
from typing import Iterator

import numpy as np
import trimesh

from config.constants import (
    MODEL_DEFAULT_LAYER,
    MODEL_DEFAULT_OBJECT_NAME,
    MODEL_UNSUPPORTED_GLB_EXTENSIONS,
)
from services.model_import.normalize import (
    MESH_SOURCE_TYPE,
    ImportResult,
    ModelImportError,
    is_mirrored,
    transform_points,
)
from services.model_import.stable_ids import format_id

_GLB_HEADER = struct.Struct("<4sIII4s")
_GL_FLOAT = 5126
# Primitive modes: the others are points and lines, which the import ignores.
_GL_TRIANGLES, _GL_TRIANGLE_STRIP, _GL_TRIANGLE_FAN = 4, 5, 6


def _load(data: bytes, file_type: str, **options) -> Iterator[tuple[str, trimesh.Trimesh, np.ndarray]]:
    """(node name, mesh, world matrix) for every node that carries triangles."""
    scene = trimesh.load_scene(io.BytesIO(data), file_type=file_type, process=False, **options)
    for node in scene.graph.nodes_geometry:
        matrix, geometry_name = scene.graph[node]
        geometry = scene.geometry[geometry_name]
        if isinstance(geometry, trimesh.Trimesh) and len(geometry.faces):
            yield node, geometry, matrix


# ── .ply ─────────────────────────────────────────────────────────────────
def read_ply(data: bytes) -> ImportResult:
    result = ImportResult()
    for _, mesh, _ in _load(data, "ply"):  # at most one
        result.add(format_id("ply"), MODEL_DEFAULT_LAYER, result.layer_for(), mesh.vertices, mesh.faces,
                   MESH_SOURCE_TYPE)
        return result
    raise ModelImportError("The .ply file has no faces: a point cloud cannot be imported.")


# ── .glb ─────────────────────────────────────────────────────────────────
def _split_glb(data: bytes) -> tuple[dict, bytes]:
    """(JSON header, the chunks after it)."""
    magic, _, _, length, _ = _GLB_HEADER.unpack_from(data)
    tree = json.loads(data[_GLB_HEADER.size:_GLB_HEADER.size + length])
    if magic != b"glTF" or not isinstance(tree, dict):
        raise ValueError("no glTF header")
    return tree, data[_GLB_HEADER.size + length:]


def _join_glb(tree: dict, chunks: bytes) -> bytes:
    body = json.dumps(tree).encode()
    body += b" " * (-len(body) % 4)
    total = _GLB_HEADER.size + len(body) + len(chunks)
    return _GLB_HEADER.pack(b"glTF", 2, total, len(body), b"JSON") + body + chunks


def _refuse_extensions(tree: dict) -> None:
    for extension in chain(tree.get("extensionsUsed", []), tree.get("extensionsRequired", [])):
        if label := MODEL_UNSUPPORTED_GLB_EXTENSIONS.get(extension):
            raise ModelImportError(f"This .glb uses {label} ({extension}). Export it again without it.")


def _surface_primitives(mesh: dict, accessors: list[dict]) -> list[dict]:
    """The triangle primitives of a glTF mesh; refuses those trimesh would misread or drop."""
    surfaces = []
    for primitive in mesh.get("primitives", []):
        mode = primitive.get("mode", _GL_TRIANGLES)
        if mode == _GL_TRIANGLE_FAN:
            raise ModelImportError("This .glb uses triangle fans. Export it again with plain triangles.")
        if mode not in (_GL_TRIANGLES, _GL_TRIANGLE_STRIP) or "POSITION" not in primitive["attributes"]:
            continue
        position = accessors[primitive["attributes"]["POSITION"]]
        if position.get("normalized") and position["componentType"] != _GL_FLOAT:
            raise ModelImportError("This .glb has quantised vertex positions (KHR_mesh_quantization). Export it "
                                   "again without compression.")
        if "sparse" in position or "sparse" in accessors[primitive.get("indices", primitive["attributes"]["POSITION"])]:
            raise ModelImportError("This .glb stores vertices or faces in sparse accessors. Export it again without.")
        surfaces.append(primitive)
    return surfaces


def _clean_name(name) -> str:
    """JSON can hold halves of surrogate pairs, which no file or id can."""
    return str(name or "").strip().encode("utf-8", "replace").decode("utf-8")


def read_glb(data: bytes) -> ImportResult:
    """One object per mesh node, on the layer of its top-level node. trimesh numbers unnamed nodes and renames equal
    ones, so it gets node indices as names and the names are taken from the JSON."""
    tree, chunks = _split_glb(data)
    _refuse_extensions(tree)
    nodes, meshes = tree.get("nodes", []), tree.get("meshes", [])
    surfaces = [{**mesh, "primitives": _surface_primitives(mesh, tree.get("accessors", []))} for mesh in meshes]
    parents = {child: index for index, node in enumerate(nodes) for child in node.get("children", [])}

    def prepared(index: int, node: dict) -> dict:
        # trimesh drops a camera's node and so loses the nodes below it, and fails on a mesh without surfaces.
        dropped = {"camera"}
        if "mesh" in node and not surfaces[node["mesh"]]["primitives"]:
            dropped.add("mesh")
        return {**{k: v for k, v in node.items() if k not in dropped}, "name": f"n{index}"}

    prepared_tree = {**tree, "nodes": [prepared(i, n) for i, n in enumerate(nodes)], "meshes": surfaces}
    result = ImportResult(units="m", up_axis="y")
    placed = _load(_join_glb(prepared_tree, chunks), "glb", merge_primitives=True, skip_materials=True)
    indexed = ((int(re.match(r"n(\d+)", label)[1]), mesh, matrix) for label, mesh, matrix in placed)
    for index, mesh, matrix in sorted(indexed, key=lambda item: item[0]):
        top, seen = index, {index}
        while top in parents and parents[top] not in seen:
            top = parents[top]
            seen.add(top)
        layer = _clean_name(nodes[top].get("name")) if top != index else ""
        node = nodes[index]
        name = _clean_name(node.get("name")) or _clean_name(meshes[node["mesh"]].get("name"))
        faces = mesh.faces[:, ::-1] if is_mirrored(matrix) else mesh.faces
        result.add(None, name or MODEL_DEFAULT_OBJECT_NAME, result.layer_for(layer or MODEL_DEFAULT_LAYER),
                   transform_points(matrix, mesh.vertices), faces, MESH_SOURCE_TYPE)
    return result
