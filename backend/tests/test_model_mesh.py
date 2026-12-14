# backend/tests/test_model_mesh.py
"""The SBM1 mesh blob: exact bytes, round trip, and every malformed input it must refuse."""

import hashlib
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from utils.model_mesh import blob_size, decode, encode, mesh_hash  # noqa: E402

POSITIONS = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1e6 + 0.125, -2.5, 3.0]]
TRIANGLES = [[0, 1, 2], [1, 3, 2]]


def test_layout_is_exactly_the_documented_one():
    expected = b"SBM1" + struct.pack("<II", 4, 2)
    expected += struct.pack("<12d", *[c for p in POSITIONS for c in p])
    expected += struct.pack("<6I", *[i for t in TRIANGLES for i in t])
    blob = encode(POSITIONS, TRIANGLES)
    assert blob == expected
    assert len(blob) == blob_size(4, 2)
    assert mesh_hash(blob) == hashlib.sha256(expected).hexdigest()[:32]


def test_round_trip_keeps_every_bit():
    positions, triangles = decode(encode(np.array(POSITIONS), np.array(TRIANGLES)))
    assert positions.tolist() == POSITIONS
    assert triangles.tolist() == TRIANGLES
    assert encode(positions, triangles) == encode(POSITIONS, TRIANGLES)


def test_input_byte_order_and_memory_layout_do_not_change_the_bytes():
    big_endian = np.asfortranarray(np.array(POSITIONS, dtype=">f8"))
    assert encode(big_endian, np.array(TRIANGLES, dtype=">i2")) == encode(POSITIONS, TRIANGLES)


def test_empty_mesh_round_trips():
    positions, triangles = decode(encode(np.zeros((0, 3)), np.zeros((0, 3), dtype=int)))
    assert positions.shape == triangles.shape == (0, 3)


@pytest.mark.parametrize("positions, triangles, message", [
    ([[0.0, 0.0]], [[0, 0, 0]], "positions"),
    ([0.0, 0.0, 0.0], [[0, 0, 0]], "positions"),
    (POSITIONS, [[0, 1]], "triangles"),
    (POSITIONS, [[0.0, 1.0, 2.0]], "integers"),
    (POSITIONS, [[0, 1, 4]], "index"),
    (POSITIONS, [[0, 1, -1]], "index"),
    ([[0.0, 0.0, float("nan")]], [[0, 0, 0]], "finite"),
    ([[0.0, 0.0, float("inf")]], [[0, 0, 0]], "finite"),
])
def test_encode_refuses(positions, triangles, message):
    with pytest.raises(ValueError, match=message):
        encode(positions, triangles)


def _blob(n_vertices=3, n_triangles=1, floats=(0.0,) * 9, indices=(0, 1, 2), magic=b"SBM1"):
    return (magic + struct.pack("<II", n_vertices, n_triangles) + struct.pack(f"<{len(floats)}d", *floats)
            + struct.pack(f"<{len(indices)}I", *indices))


@pytest.mark.parametrize("blob, message", [
    (b"", "truncated"),
    (b"SBM1\x00", "truncated"),
    (_blob(magic=b"SBM2"), "magic"),
    (_blob()[:-1], "length"),
    (_blob() + b"\x00", "length"),
    (_blob(n_vertices=2**32 - 1), "length"),
    (_blob(n_triangles=2), "length"),
    (_blob(indices=(0, 1, 3)), "index"),
    (_blob(floats=(float("nan"),) + (0.0,) * 8), "finite"),
    (_blob(floats=(float("-inf"),) + (0.0,) * 8), "finite"),
])
def test_decode_refuses(blob, message):
    with pytest.raises(ValueError, match=message):
        decode(blob)
