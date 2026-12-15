"""Writes tests/fixtures/meshes.json: SBM1 blobs and hashes made by the backend's own import code.

The plugin's core library must produce the same bytes for the same input (SoundIsBlue.Sync.Tests/FixtureParityTests).
Run with the backend environment from anywhere:

    <soundisblue python> rhino-plugin/tests/make_fixtures.py

Each case gives meshes in document units (face meshes joined in order), an optional block transform chain
(outermost first), and the unit; the expected blob goes through the same steps as the .3dm import:
join -> transform (composed outermost on the left) -> flip if mirrored -> clean_mesh -> to metres (+ 0.0) -> encode.
"""

import base64
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from config.constants import MODEL_UNITS_TO_M  # noqa: E402
from services.model_import.normalize import clean_mesh, compose, is_mirrored, transform_points  # noqa: E402
from services.model_import.stable_ids import block_member_id  # noqa: E402
from utils.model_mesh import encode, mesh_hash  # noqa: E402

OUT = Path(__file__).resolve().parent / "fixtures" / "meshes.json"

CUBE_POSITIONS = [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0],
                  [0, 0, 1000], [1000, 0, 1000], [1000, 1000, 1000], [0, 1000, 1000]]
CUBE_TRIANGLES = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
                  [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]


def rotation_z(degrees: float, tx: float, ty: float, tz: float) -> list[list[float]]:
    a = math.radians(degrees)
    return [[math.cos(a), -math.sin(a), 0, tx], [math.sin(a), math.cos(a), 0, ty], [0, 0, 1, tz], [0, 0, 0, 1]]


def mirror_x(tx: float) -> list[list[float]]:
    return [[-1, 0, 0, tx], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]


CASES = [
    {"name": "cube_mm", "units": "mm", "meshes": [{"positions": CUBE_POSITIONS, "triangles": CUBE_TRIANGLES}]},
    {
        "name": "two_faces_joined_ft_far",
        "units": "ft",
        "meshes": [
            {"positions": [[123456.789, -98765.4321, 10.1], [123457.789, -98765.4321, 10.1], [123456.789, -98764.4321, 10.1]],
             "triangles": [[0, 1, 2]]},
            {"positions": [[123456.789, -98765.4321, 11.3], [123457.789, -98765.4321, 11.3],
                           [123457.789, -98764.4321, 11.3], [123456.789, -98764.4321, 11.3]],
             "triangles": [[0, 1, 2], [2, 3, 0]]},
        ],
    },
    {
        "name": "degenerate_unused_negative_zero_m",
        "units": "m",
        "meshes": [{"positions": [[-0.0, 0.0, 0.0], [1.0, -0.0, 0.0], [0.0, 1.0, -0.0], [2.0, 2.0, 2.0], [0.5, 0.5, 0.0]],
                    "triangles": [[0, 1, 2], [0, 1, 1], [0, 4, 4], [1, 2, 4]]}],
    },
    {
        "name": "nested_block_rotated_cm",
        "units": "cm",
        "transforms": [rotation_z(30.0, 1500.25, -20.5, 3.0), rotation_z(-12.5, 7.125, 0.3, 250.0)],
        "meshes": [{"positions": CUBE_POSITIONS, "triangles": CUBE_TRIANGLES}],
    },
    {
        "name": "mirrored_block_in",
        "units": "in",
        "transforms": [mirror_x(40.0)],
        "meshes": [{"positions": CUBE_POSITIONS, "triangles": CUBE_TRIANGLES}],
    },
]

ID_CASES = [
    ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"],
    ["0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9", "ffffffff-0000-4000-8000-123456789abc", "12345678-9abc-def0-1234-56789abcdef0"],
]


def build(case: dict) -> dict:
    positions, triangles, offset = [], [], 0
    for mesh in case["meshes"]:
        p = np.array(mesh["positions"], dtype=np.float64)
        positions.append(p)
        triangles.append(np.array(mesh["triangles"], dtype=np.int64) + offset)
        offset += len(p)
    positions, triangles = np.concatenate(positions), np.concatenate(triangles)
    transform = None
    for matrix in case.get("transforms", []):
        m = np.array(matrix, dtype=np.float64)
        transform = m if transform is None else compose(transform, m)
    if transform is not None:
        positions = transform_points(transform, positions)
        if is_mirrored(transform):
            triangles = triangles[:, ::-1]
    positions, triangles, _ = clean_mesh(positions, triangles)
    positions = positions * MODEL_UNITS_TO_M[case["units"]] + 0.0
    blob = encode(positions, triangles)
    return {
        **case,
        "transforms": [[float(v) for row in m for v in row] for m in case.get("transforms", [])],
        "expected_hash": mesh_hash(blob),
        "expected_blob": base64.b64encode(blob).decode("ascii"),
        "expected_bbox": [*positions.min(axis=0).tolist(), *positions.max(axis=0).tolist()],
    }


def main() -> None:
    fixtures = {
        "meshes": [build(case) for case in CASES],
        "block_ids": [{"path": path, "expected": block_member_id(path)} for path in ID_CASES],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(fixtures, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {OUT} ({len(fixtures['meshes'])} meshes, {len(fixtures['block_ids'])} ids)")


if __name__ == "__main__":
    main()
