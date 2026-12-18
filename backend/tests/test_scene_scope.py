# backend/tests/test_scene_scope.py
"""Scene scope helpers (utils/scene_scope.py): the pre-check that cuts the object list to a drawn
area (+ a ring of neighbours, openings, focus objects), the frustum of a photo's viewpoint, and the
post-check that moves a position back inside the area. Coordinates are Speckle Z-up metres."""

import copy

import pytest

from config.constants import SCENE_SCOPE_RING_M, SCENE_VIEW_MAX_IDS
from utils.scene_scope import (
    clamp_to_area,
    member_names,
    objects_in_view,
    point_in_polygon,
    scope_furniture,
    viewpoint_sentence,
)

AREA = {"polygon": [[0, 0], [4, 0], [4, 4], [0, 4]], "z_min": 0.0, "z_max": 3.0}


def _box(x0, y0, x1, y1, z0=0.0, z1=0.8):
    return {"min_bounds": [x0, y0, z0], "max_bounds": [x1, y1, z1]}


def _furniture():
    return {
        "architecturalObjects": [
            {"name": "Table", "object_ids": {
                "t_in": _box(1, 1, 2, 2),
                "t_ring": _box(5, 1, 5.5, 1.5),      # 1 m from the area
                "t_out": _box(10, 10, 11, 11),
            }},
            {"name": "Front door", "object_ids": {"door": _box(20, 0, 21, 0.2, 0, 2.1)}},
            {"name": "Sofa", "object_ids": {"sofa": _box(30, 30, 31, 31)}},
            {"name": "Bed", "object_ids": {"bed": _box(12, 12, 14, 14)}},
        ],
        "meta": {"total_bounds": {"min": [0, 0, 0], "max": [40, 40, 3]}, "room_source": "model"},
    }


def _ids(furniture):
    return {o["name"]: set(o["object_ids"]) for o in furniture["architecturalObjects"]}


def test_point_in_polygon():
    poly = AREA["polygon"]
    assert point_in_polygon([2, 2], poly)
    assert not point_in_polygon([5, 2], poly)
    assert not point_in_polygon([-0.1, 2], poly)


def test_scope_keeps_inside_and_ring_members_and_drops_the_rest():
    furniture = _furniture()
    before = copy.deepcopy(furniture)
    out = scope_furniture(furniture, AREA, [], SCENE_SCOPE_RING_M)
    ids = _ids(out)
    assert ids["Table"] == {"t_in", "t_ring"}
    assert "Sofa" not in ids and "Bed" not in ids
    scope = out["meta"]["scope"]
    assert "Sofa" in scope["also"] and "Bed" in scope["also"] and "Table" not in scope["also"]
    assert "x from 0.00 to 4.00 m" in scope["area_extents"]
    assert out["meta"]["total_bounds"] == furniture["meta"]["total_bounds"]
    assert furniture == before  # never mutated


def test_scope_keeps_far_openings_and_focus_ids():
    out = scope_furniture(_furniture(), AREA, ["sofa"], SCENE_SCOPE_RING_M)
    ids = _ids(out)
    assert ids["Front door"] == {"door"}
    assert ids["Sofa"] == {"sofa"}
    assert "Sofa" not in out["meta"]["scope"]["also"]


def test_scope_drops_members_of_another_storey():
    furniture = {"architecturalObjects": [
        {"name": "Chair", "object_ids": {"low": _box(1, 1, 2, 2), "high": _box(1, 1, 2, 2, 8, 9)}},
    ], "meta": {}}
    assert _ids(scope_furniture(furniture, AREA, [], SCENE_SCOPE_RING_M))["Chair"] == {"low"}


def test_no_area_is_identity():
    furniture = _furniture()
    assert scope_furniture(furniture, None, ["sofa"], SCENE_SCOPE_RING_M) == _furniture()


def test_member_names():
    names = member_names(_furniture())
    assert names["t_ring"] == "Table" and names["door"] == "Front door"
    assert member_names(None) == {}


def test_frustum_hits_ahead_not_behind_nearest_first():
    furniture = {"architecturalObjects": [
        {"name": "A", "object_ids": {
            "far": _box(8, -0.5, 9, 0.5, 1, 2),
            "near": _box(5, -0.5, 6, 0.5, 1, 2),
            "behind": _box(-6, -0.5, -5, 0.5, 1, 2),
        }},
    ], "meta": {}}
    seen = objects_in_view(furniture, [0, 0, 1.5], [1, 0, 0], None)
    assert seen == ["near", "far"]


def test_long_focal_narrows_the_view():
    furniture = {"architecturalObjects": [
        {"name": "A", "object_ids": {"side": _box(5, 2.8, 5.2, 3.2, 1, 2)}},  # ~31° off axis
    ], "meta": {}}
    assert objects_in_view(furniture, [0, 0, 1.5], [1, 0, 0], None) == ["side"]
    assert objects_in_view(furniture, [0, 0, 1.5], [1, 0, 0], 100.0) == []


def test_frustum_is_capped():
    members = {f"m{i}": _box(5 + i, -0.5, 5.5 + i, 0.5, 1, 2) for i in range(SCENE_VIEW_MAX_IDS + 5)}
    furniture = {"architecturalObjects": [{"name": "A", "object_ids": members}], "meta": {}}
    seen = objects_in_view(furniture, [0, 0, 1.5], [1, 0, 0], None)
    assert len(seen) == SCENE_VIEW_MAX_IDS and seen[0] == "m0"


def test_viewpoint_sentence_names_listener_direction_and_visible_objects():
    furniture = {"architecturalObjects": [
        {"name": "Piano", "object_ids": {"p1": _box(0, 4, 1, 5, 0, 1)}},
        {"name": "Desk", "object_ids": {"d1": _box(0, -6, 1, -5, 0, 1)}},
    ], "meta": {}}
    viewpoint = {"listener_name": "Entrance", "position": [0.5, 0, 1.6], "forward": [0, 1, 0]}
    text = viewpoint_sentence(viewpoint, furniture)
    assert text.startswith("The reference image was taken from listener Entrance at [0.50, 0.00, 1.60] (m)")
    assert "toward +y" in text and "Piano (ids: p1)" in text and "Desk" not in text
    assert viewpoint_sentence({"position": [0, 0, 0], "forward": [0, 0, 0]}, furniture) is None


@pytest.mark.parametrize("position, expected", [
    ([6, 2, 1], [4.0, 2.0, 1.0]),     # outside → nearest edge
    ([6, 6, -1], [4.0, 4.0, 0.0]),    # outside a corner, z below the floor
    ([2, 2, 1], [2.0, 2.0, 1.0]),     # inside: unchanged
    ([2, 2, 5], [2.0, 2.0, 3.0]),     # z clamped
])
def test_clamp_to_area(position, expected):
    assert clamp_to_area(position, AREA) == expected
