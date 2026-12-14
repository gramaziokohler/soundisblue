""".obj / .stl / .ply / .glb reader on top of trimesh.

trimesh fails silently in places (it merges or renames parts, or returns wrong vertices). Files are therefore
prepared before they reach it: names become tokens that survive, and what it would misread is converted or refused.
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
    ImportResult,
    ModelImportError,
    is_mirrored,
    transform_points,
    weld_equal_vertices,
)
from services.model_import.stable_ids import format_id

_SOURCE_TYPE = "Mesh"
_OBJ_TAG = re.compile(r"^[ \t]*([og])(?:[ \t]+(.*))?$", re.MULTILINE)
_OBJ_RELATIVE_FACE = re.compile(r"^f[ \t].*-\d", re.MULTILINE)
_GLB_HEADER = struct.Struct("<4sIII4s")
_GL_FLOAT = 5126


def read_mesh_file(path: str, file_type: str) -> ImportResult:
    with open(path, "rb") as handle:
        data = handle.read()
    try:
        if file_type == "glb":
            return _read_glb(data)
        if file_type == "obj":
            return _read_obj(data)
        return _read_single(data, file_type)
    except (ModelImportError, MemoryError):
        raise
    except Exception as exc:  # whatever a damaged file makes trimesh raise
        raise ModelImportError(f"The file is not a readable .{file_type} file.") from exc


def _load(data: bytes, file_type: str, **options) -> Iterator[tuple[str, trimesh.Trimesh, np.ndarray]]:
    """(node name, mesh, world matrix) for every node that carries triangles."""
    scene = trimesh.load_scene(io.BytesIO(data), file_type=file_type, process=False, **options)
    for node in scene.graph.nodes_geometry:
        matrix, geometry_name = scene.graph[node]
        geometry = scene.geometry[geometry_name]
        if isinstance(geometry, trimesh.Trimesh) and len(geometry.faces):
            yield node, geometry, matrix


# ── .obj ─────────────────────────────────────────────────────────────────
def _absolute_indices(text: str) -> str:
    """Replace negative face indices, which count back from their own line. trimesh counts from the end of the file."""
    counts = {"v": 0, "vt": 0, "vn": 0}
    lines = text.split("\n")
    for number, line in enumerate(lines):
        words = line.split()
        if not words:
            continue
        if words[0] in counts:
            counts[words[0]] += 1
        elif words[0] == "f" and "-" in line:
            corners = (
                "/".join(str(total + 1 + int(index)) if index.startswith("-") else index
                         for index, total in zip(corner.split("/"), counts.values()))
                for corner in words[1:])
            lines[number] = " ".join(["f", *corners])
    return "\n".join(lines)


def _read_obj(data: bytes) -> ImportResult:
    """One object per distinct (group, object) pair. trimesh joins the two names into one label, which is ambiguous,
    so each name is replaced by a token first."""
    tokens: dict[str, dict[str, str]] = {"o": {}, "g": {}}

    def tokenise(match: re.Match) -> str:
        kind, name = match[1], (match[2] or "").strip()
        return f"{kind} {tokens[kind].setdefault(name, f'{kind}{len(tokens[kind])}')}"

    text = data.decode("utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\\\n", " ")
    text = _OBJ_TAG.sub(tokenise, text)
    if _OBJ_RELATIVE_FACE.search(text):
        text = _absolute_indices(text)
    names = {token: name for table in tokens.values() for name, token in table.items()}

    result = ImportResult()
    nodes = _load(text.encode(), "obj", split_objects=True, split_groups=True, group_material=False,
                  skip_materials=True)
    for node, mesh, _ in reversed(list(nodes)):  # trimesh returns the parts last to first
        labels = {label[0]: names[label] for label in node.split("_") if label in names}
        group = labels.get("g", "")
        name = labels.get("o") or group or MODEL_DEFAULT_OBJECT_NAME
        result.add(None, name, result.layer_for(group or MODEL_DEFAULT_LAYER), mesh.vertices, mesh.faces, _SOURCE_TYPE)
    return result


# ── .stl and .ply ────────────────────────────────────────────────────────
def _read_single(data: bytes, file_type: str) -> ImportResult:
    """One object; the solids of an ASCII STL are joined."""
    meshes = [mesh for _, mesh, _ in _load(data, file_type)]
    if not meshes:
        raise ModelImportError(f"The .{file_type} file has no faces: a point cloud cannot be imported.")
    offsets = np.cumsum([0, *(len(m.vertices) for m in meshes)])
    positions = np.concatenate([m.vertices for m in meshes])
    triangles = np.concatenate([m.faces + offset for m, offset in zip(meshes, offsets)])
    if file_type == "stl":  # the format repeats every vertex for every triangle
        positions, triangles = weld_equal_vertices(positions, triangles)
    result = ImportResult()
    result.add(format_id(file_type), MODEL_DEFAULT_LAYER, result.layer_for(), positions, triangles, _SOURCE_TYPE)
    return result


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


def _refuse_misread_geometry(tree: dict) -> None:
    for extension in chain(tree.get("extensionsUsed", []), tree.get("extensionsRequired", [])):
        if label := MODEL_UNSUPPORTED_GLB_EXTENSIONS.get(extension):
            raise ModelImportError(f"This .glb uses {label} ({extension}). Export it again without it.")
    for mesh in tree.get("meshes", []):
        for primitive in mesh["primitives"]:
            position = primitive["attributes"].get("POSITION")
            if position is None:
                continue
            accessor = tree["accessors"][position]
            if accessor.get("normalized") and accessor["componentType"] != _GL_FLOAT:
                raise ModelImportError(
                    "This .glb has quantised vertex positions (KHR_mesh_quantization). Export it again without "
                    "compression.")


def _clean_name(name) -> str:
    """JSON can hold halves of surrogate pairs, which no file or id can."""
    return str(name or "").strip().encode("utf-8", "replace").decode("utf-8")


def _read_glb(data: bytes) -> ImportResult:
    """One object per mesh node, on the layer of its top-level node. trimesh numbers unnamed nodes and renames equal
    ones, so it gets node indices as names and the names are taken from the JSON."""
    tree, chunks = _split_glb(data)
    _refuse_misread_geometry(tree)
    nodes, meshes = tree.get("nodes", []), tree.get("meshes", [])
    parents = {child: index for index, node in enumerate(nodes) for child in node.get("children", [])}
    # Without "camera": trimesh drops a camera's node and so loses the nodes below it.
    tokenised = [{**{k: v for k, v in node.items() if k != "camera"}, "name": f"n{index}"}
                 for index, node in enumerate(nodes)]
    result = ImportResult(units="m", up_axis="y")
    placed = _load(_join_glb({**tree, "nodes": tokenised}, chunks), "glb", merge_primitives=True, skip_materials=True)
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
                   transform_points(matrix, mesh.vertices), faces, _SOURCE_TYPE)
    return result
