# backend/tests/test_seed_clearance.py
"""push_to_air: move a too-close source/receiver to the air side of hand-built walls (numpy only)."""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from utils.seed_clearance import push_to_air  # noqa: E402

CLEARANCE = 0.05
TARGET = 0.06


def _walls(*walls):
    """(corners of a quad, outward-from-air normal, two_sided) -> vertices, faces, normals, two_sided."""
    vertices, faces, normals, two_sided = [], [], [], []
    for corners, normal, both in walls:
        base = len(vertices)
        vertices += [list(c) for c in corners]
        faces += [[base, base + 1, base + 2], [base, base + 2, base + 3]]
        normals += [list(normal)] * 2
        two_sided += [both] * 2
    return (np.array(vertices, float), np.array(faces, np.int64), np.array(normals, float),
            np.array(two_sided, bool))


def _wall_x(x, normal_x, both=False):
    return ([(x, 0, 0), (x, 4, 0), (x, 4, 3), (x, 0, 3)], (normal_x, 0, 0), both)


def _wall_y(y, normal_y):
    return ([(0, y, 0), (4, y, 0), (4, y, 3), (0, y, 3)], (0, normal_y, 0), False)


def _push(mesh, point):
    return push_to_air(*mesh, np.array(point, float), CLEARANCE, TARGET)


def test_seed_in_front_of_a_one_sided_wall_moves_to_the_target():
    mesh = _walls(_wall_x(0.0, -1))      # air at x > 0
    res = _push(mesh, [0.02, 2.0, 1.5])
    assert res is not None
    assert abs(res.position[0] - TARGET) < 1e-6
    assert np.allclose(res.position[1:], [2.0, 1.5])
    assert abs(res.moved_m - (TARGET - 0.02)) < 1e-6
    assert res.clearance_m >= CLEARANCE


def test_seed_on_the_diagonal_of_a_quad_is_not_pushed_twice():
    mesh = _walls(_wall_x(0.0, -1))
    # (y, z) = (2, 1.5) is on the shared edge of the two triangles of the quad
    res = _push(mesh, [0.02, 4.0 * 0.5, 3.0 * 0.5])
    assert abs(res.position[0] - TARGET) < 1e-6


def test_seed_in_a_corner_leaves_both_walls():
    mesh = _walls(_wall_x(0.0, -1), _wall_y(0.0, -1))
    res = _push(mesh, [0.02, 0.02, 1.5])
    assert res is not None
    assert res.position[0] >= CLEARANCE and res.position[1] >= CLEARANCE
    assert res.clearance_m >= CLEARANCE


def test_seed_behind_a_one_sided_wall_ends_on_the_air_side():
    mesh = _walls(_wall_x(0.0, -1))
    res = _push(mesh, [-0.02, 2.0, 1.5])
    assert res is not None
    assert abs(res.position[0] - TARGET) < 1e-6
    assert res.clearance_m >= CLEARANCE


def test_gap_too_narrow_for_the_target_gives_no_fix():
    mesh = _walls(_wall_x(0.0, -1), _wall_x(0.06, 1))   # 6 cm of air between two walls
    assert _push(mesh, [0.03, 2.0, 1.5]) is None


def test_two_sided_panel_with_the_seed_on_it_is_pushed_to_one_side():
    mesh = _walls(_wall_x(0.0, 1, both=True))
    res = _push(mesh, [0.0, 2.0, 1.5])
    assert res is not None
    assert abs(abs(res.position[0]) - TARGET) < 1e-6
    assert res.clearance_m >= CLEARANCE


def test_two_sided_panel_off_its_plane_is_pushed_away_from_it():
    mesh = _walls(_wall_x(0.0, 1, both=True))
    res = _push(mesh, [-0.02, 2.0, 1.5])
    assert abs(res.position[0] + TARGET) < 1e-6


def test_two_sided_panel_on_it_picks_the_side_with_more_room():
    mesh = _walls(_wall_x(0.0, 1, both=True), _wall_x(0.2, -1))   # a wall 20 cm on the +x side
    res = _push(mesh, [0.0, 2.0, 1.5])
    assert res is not None and res.position[0] < 0
    assert res.clearance_m >= CLEARANCE


def test_seed_with_room_is_left_where_it_is():
    mesh = _walls(_wall_x(0.0, -1))
    res = _push(mesh, [1.0, 2.0, 1.5])
    assert res is not None and res.moved_m == 0.0
    assert np.allclose(res.position, [1.0, 2.0, 1.5])


def test_push_through_another_wall_gives_no_fix():
    # the seed is 2 cm behind a wall whose air side is a 3 cm slit before a second wall: pushing it
    # to the air side would cross that second wall
    mesh = _walls(_wall_x(0.0, -1), _wall_x(0.03, 1))
    assert _push(mesh, [-0.02, 2.0, 1.5]) is None
