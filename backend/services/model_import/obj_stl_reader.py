""".obj and .stl readers.

Not trimesh: it scans every vertex once per .obj group (minutes for 30,000 groups), counts relative indices from the
end of the file, joins ``o`` and ``g`` names ambiguously, and drops lines that are indented or use tabs.
"""

import io
import re
from array import array

import numpy as np

from config.constants import MODEL_DEFAULT_LAYER, MODEL_DEFAULT_OBJECT_NAME, MODEL_MAX_OBJECTS
from services.model_import.normalize import (
    MESH_SOURCE_TYPE,
    ImportResult,
    ModelImportError,
    check_limit,
    weld_equal_vertices,
)
from services.model_import.stable_ids import format_id

_LINE_CONTINUATION = re.compile(rb"\\\r?\n")
_STL_HEADER_BYTES = 80
_STL_TRIANGLE = np.dtype([("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("attribute", "<u2")])
_STL_VERTEX = re.compile(rb"^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)", re.MULTILINE | re.IGNORECASE)


def _decode(name: bytes) -> str:
    try:
        return name.decode("utf-8")
    except UnicodeDecodeError:
        return name.decode("cp1252", errors="replace")


# ── .obj ─────────────────────────────────────────────────────────────────
def read_obj(data: bytes) -> ImportResult:
    """One object per distinct (``g``, ``o``) pair, in order of appearance. Everything but ``v``, ``f``, ``o`` and
    ``g`` lines is ignored."""
    if b"\\" in data:
        data = _LINE_CONTINUATION.sub(b" ", data)
    coordinates = array("d")
    parts: dict[tuple[bytes, bytes], array] = {}  # (group, object) -> triangles
    group = name = b""
    current = None
    for line in io.BytesIO(data.removeprefix(b"\xef\xbb\xbf")):
        words = line.split()
        if not words:
            continue
        keyword = words[0]
        if keyword == b"v":
            x, y, z = words[1:4]
            coordinates.extend((float(x), float(y), float(z)))
        elif keyword == b"f":
            if current is None:
                current = parts.setdefault((group, name), array("q"))
                check_limit(len(parts), MODEL_MAX_OBJECTS, "object")
            _add_face(words, len(coordinates) // 3, current)
        elif keyword in (b"g", b"o"):
            text = line.strip()[1:].strip()
            group, name = (text, name) if keyword == b"g" else (group, text)
            current = None
    return _obj_result(np.frombuffer(coordinates, dtype=np.float64).reshape(-1, 3), parts)


def _add_face(words: list[bytes], n_vertices: int, triangles: array) -> None:
    """Append the fan of a face line. Indices count from 1, negative ones back from the last vertex so far."""
    corners = []
    for word in words[1:]:
        if word.startswith(b"#"):
            break
        index = int(word.split(b"/", 1)[0])
        corners.append(index - 1 if index > 0 else n_vertices + index if index else -1)
    for i in range(1, len(corners) - 1):
        triangles.extend((corners[0], corners[i], corners[i + 1]))


def _obj_result(positions: np.ndarray, parts: dict[tuple[bytes, bytes], array]) -> ImportResult:
    result = ImportResult()
    for (group, name), indices in parts.items():
        if not len(indices):
            continue
        used, triangles = np.unique(np.frombuffer(indices, dtype=np.int64), return_inverse=True)
        if used[0] < 0 or used[-1] >= len(positions):
            raise ModelImportError("The file is damaged: a face uses a vertex that does not exist.")
        layer = _decode(group)
        result.add(None, _decode(name) or layer or MODEL_DEFAULT_OBJECT_NAME,
                   result.layer_for(layer or MODEL_DEFAULT_LAYER), positions[used], triangles.reshape(-1, 3),
                   MESH_SOURCE_TYPE)
    return result


# ── .stl ─────────────────────────────────────────────────────────────────
def read_stl(data: bytes) -> ImportResult:
    """One object; the solids of an ASCII file are joined."""
    corners = _stl_corners(data)
    if not len(corners):
        raise ModelImportError("The .stl file has no faces.")
    # The format repeats every vertex for every triangle.
    positions, triangles = weld_equal_vertices(corners, np.arange(len(corners)).reshape(-1, 3))
    result = ImportResult()
    result.add(format_id("stl"), MODEL_DEFAULT_LAYER, result.layer_for(), positions, triangles, MESH_SOURCE_TYPE)
    return result


def _stl_corners(data: bytes) -> np.ndarray:
    start = _STL_HEADER_BYTES + 4
    if len(data) >= start:
        count = int.from_bytes(data[_STL_HEADER_BYTES:start], "little")
        # Text read as a count is far larger than any file, so this is never true for an ASCII file.
        if start + count * _STL_TRIANGLE.itemsize <= len(data):
            return np.frombuffer(data, _STL_TRIANGLE, count, start)["corners"].reshape(-1, 3).astype(np.float64)
    coordinates = array("d")
    for match in _STL_VERTEX.finditer(data):
        coordinates.extend(map(float, match.groups()))
    return np.frombuffer(coordinates, dtype=np.float64).reshape(-1, 3)
