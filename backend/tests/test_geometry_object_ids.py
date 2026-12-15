"""Per-object values reach the faces of the object with exactly that id: the model's object id is the only id."""

from utils.geometry import map_object_values_to_faces

RANGES = {
    "a1b2c3d4-0000-4000-8000-000000000001": [0, 1],
    "3c4d5e6f-0000-4000-8000-000000000002": [2, 4],
}


def test_values_map_to_the_faces_of_their_object():
    faces, matched, skipped = map_object_values_to_faces(
        {"a1b2c3d4-0000-4000-8000-000000000001": "concrete", "3c4d5e6f-0000-4000-8000-000000000002": "glass"},
        RANGES,
    )
    assert faces == {0: "concrete", 1: "concrete", 2: "glass", 3: "glass", 4: "glass"}
    assert (matched, skipped) == (2, 0)


def test_cast_applies_to_each_value():
    faces, _, _ = map_object_values_to_faces({"a1b2c3d4-0000-4000-8000-000000000001": "0.3"}, RANGES, cast=float)
    assert faces == {0: 0.3, 1: 0.3}


def test_an_id_that_is_not_an_object_is_skipped_not_guessed():
    # No viewer suffix and no case folding: an id either is an object's id or it is not.
    faces, matched, skipped = map_object_values_to_faces(
        {
            "a1b2c3d4-0000-4000-8000-000000000001#2": "concrete",
            "A1B2C3D4-0000-4000-8000-000000000001": "glass",
            "gone": "wood",
        },
        RANGES,
    )
    assert faces == {}
    assert (matched, skipped) == (0, 3)
