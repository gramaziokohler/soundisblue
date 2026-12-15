"""SBM1 mesh blobs: the binary form of one object's triangles in the local model store.

Little-endian: ``b"SBM1"``, ``uint32 nV``, ``uint32 nT``, ``float64[nV*3]`` positions in metres (Z up),
``uint32[nT*3]`` triangles. A blob is named by its content (``mesh_hash``), so equal meshes are stored once and
comparing two revisions is comparing hashes. Float64 keeps models far from the origin exact.
"""

import hashlib
import struct

import numpy as np

from config.constants import MODEL_MESH_MAGIC

_COUNTS = struct.Struct("<II")
_HEADER_BYTES = len(MODEL_MESH_MAGIC) + _COUNTS.size
_VERTEX_BYTES = 3 * 8
_TRIANGLE_BYTES = 3 * 4
_HASH_CHARS = 32


def blob_size(n_vertices: int, n_triangles: int) -> int:
    return _HEADER_BYTES + n_vertices * _VERTEX_BYTES + n_triangles * _TRIANGLE_BYTES


def mesh_hash(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()[:_HASH_CHARS]


def _check_values(positions: np.ndarray, triangles: np.ndarray) -> None:
    if not np.isfinite(positions).all():
        raise ValueError("mesh positions must be finite")
    if triangles.size and (triangles.min() < 0 or triangles.max() >= len(positions)):
        raise ValueError(f"mesh triangle index out of range (the mesh has {len(positions)} vertices)")


def encode(positions, triangles) -> bytes:
    """Blob of a mesh given as (nV, 3) coordinates and (nT, 3) vertex indices; ValueError when it is not one."""
    positions, triangles = np.asarray(positions), np.asarray(triangles)
    if positions.ndim != 2 or positions.shape[1] != 3:
        raise ValueError(f"mesh positions must have shape (n, 3), got {positions.shape}")
    if triangles.ndim != 2 or triangles.shape[1] != 3:
        raise ValueError(f"mesh triangles must have shape (n, 3), got {triangles.shape}")
    if triangles.dtype.kind not in "iu":
        raise ValueError(f"mesh triangles must be integers, got {triangles.dtype}")
    positions = positions.astype("<f8")
    _check_values(positions, triangles)
    return b"".join((
        MODEL_MESH_MAGIC,
        _COUNTS.pack(len(positions), len(triangles)),
        positions.tobytes(),
        triangles.astype("<u4").tobytes(),
    ))


def decode(blob: bytes) -> tuple[np.ndarray, np.ndarray]:
    """``(positions (nV, 3) float64, triangles (nT, 3) uint32)``, read-only views of ``blob``; ValueError if invalid."""
    if len(blob) < _HEADER_BYTES:
        raise ValueError("truncated mesh blob")
    if not blob.startswith(MODEL_MESH_MAGIC):
        raise ValueError("not a mesh blob (wrong magic)")
    n_vertices, n_triangles = _COUNTS.unpack_from(blob, len(MODEL_MESH_MAGIC))
    expected = blob_size(n_vertices, n_triangles)
    if len(blob) != expected:
        raise ValueError(f"mesh blob has length {len(blob)}, its header announces {expected}")
    positions = np.frombuffer(blob, "<f8", n_vertices * 3, _HEADER_BYTES).reshape(-1, 3)
    triangles = np.frombuffer(
        blob, "<u4", n_triangles * 3, _HEADER_BYTES + n_vertices * _VERTEX_BYTES).reshape(-1, 3)
    _check_values(positions, triangles)
    return positions, triangles


def bbox_of(positions: np.ndarray) -> list[float]:
    """``[min x, y, z, max x, y, z]`` of a mesh's vertices, as the manifest stores it; the mesh must have one."""
    return [*positions.min(axis=0).tolist(), *positions.max(axis=0).tolist()]
