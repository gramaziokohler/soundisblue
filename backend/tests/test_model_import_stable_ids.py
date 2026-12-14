# backend/tests/test_model_import_stable_ids.py
"""Derived object ids: what keeps its id when a file without ids is exported again."""

import random
import time
import uuid

import pytest

from config.constants import MODEL_ID_NAMESPACE
from services.model_import import stable_ids
from services.model_import.stable_ids import Identity, assign_ids, object_id


def thing(layer, name, mesh, x=0.0) -> Identity:
    return Identity((layer, name), mesh, (x, 0.0, 0.0))


def export(previous: dict, *objects: Identity) -> dict[str, Identity]:
    ids = assign_ids(objects, previous)
    assert len(set(ids)) == len(objects)
    return dict(zip(ids, objects))


def id_of(revision: dict, mesh: str) -> str:
    return next(i for i, o in revision.items() if o.mesh == mesh)


def test_the_namespace_never_changes():
    assert MODEL_ID_NAMESPACE == "8d8e0f05-4be8-54b4-93ff-690841510427"
    assert object_id("Walls", "north") == str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), '["object","Walls","north"]'))
    assert object_id("Wände", "a", 2) == str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), '["object","Wände","a",2]'))
    assert stable_ids.layer_id("Walls") == str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), '["layer","Walls"]'))
    assert stable_ids.format_id("stl") == str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), "stl"))
    assert stable_ids.block_member_id(["AA", "bb"]) == str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), "aa/bb"))
    # The example of docs/reference/model-format.md, which the Rhino plugin is tested against too.
    assert stable_ids.block_member_id(
        ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"]
    ) == "b1a7e4e4-cd51-5c70-a865-5d2bef453646"


def test_names_with_separators_do_not_collide():
    assert object_id("a/b", "c") != object_id("a", "b/c")
    assert object_id('a","b', "c") != object_id("a", 'b","c')


def test_unique_keys_give_the_id_of_the_key():
    first = export({}, thing("g", "a", "m1"), thing("g", "b", "m2"))
    assert id_of(first, "m1") == object_id("g", "a")
    edited = export(first, thing("g", "b", "m2"), thing("g", "a", "m9", x=50))
    assert id_of(edited, "m9") == id_of(first, "m1")


def test_the_same_file_again_keeps_every_id():
    objects = [thing("g", "a", "m1"), *(thing("g", "dup", f"d{i}", x=i) for i in range(5))]
    first = export({}, *objects)
    assert export(first, *random.Random(1).sample(objects, len(objects))) == first


def test_a_renamed_or_moved_object_keeps_its_id_also_later():
    first = export({}, thing("g", "a", "m1"), thing("g", "b", "m2"))
    renamed = export(first, thing("g", "a2", "m1"), thing("h", "b", "m2"))
    assert [id_of(renamed, m) for m in ("m1", "m2")] == [id_of(first, m) for m in ("m1", "m2")]
    # The next export has the same names, and must not fall back to the id of the new name.
    again = export(renamed, thing("g", "a2", "m1-edited"), thing("h", "b", "m2"))
    assert id_of(again, "m1-edited") == id_of(first, "m1")


def test_a_new_object_with_the_old_name_of_another_gets_its_own_id():
    first = export({}, thing("g", "a", "m1"))
    renamed = export(first, thing("g", "b", "m1"))
    both = export(renamed, thing("g", "b", "m1"), thing("g", "a", "m3"))
    assert id_of(both, "m1") == id_of(first, "m1") == object_id("g", "a")
    assert id_of(both, "m3") == object_id("g", "a", 2)


def test_duplicate_names_match_by_mesh_then_by_nearest_centre():
    first = export({}, *(thing("g", "chair", f"m{i}", x=10 * i) for i in range(3)))
    second = export(
        first, thing("g", "chair", "new", x=500), thing("g", "chair", "moved", x=11),
        thing("g", "chair", "m0", x=0), thing("g", "chair", "m2", x=20))
    assert id_of(second, "m0") == id_of(first, "m0") and id_of(second, "m2") == id_of(first, "m2")
    assert id_of(second, "moved") == id_of(first, "m1")
    assert id_of(second, "new") not in first


def test_one_of_two_duplicates_is_deleted():
    first = export({}, thing("g", "chair", "m0"), thing("g", "chair", "m1", x=10))
    assert list(export(first, thing("g", "chair", "m1", x=10))) == [id_of(first, "m1")]


def test_many_objects_with_one_name():
    rng = random.Random(0)
    objects = [thing("g", "Object", f"m{i}", x=rng.random() * 1e3) for i in range(20_000)]
    first = export({}, *objects)
    nudged = export(first, *(Identity(o.key, o.mesh + "'", (o.center[0] + 1e-7, 0.0, 0.0)) for o in objects))
    kept = sum(i in first and o.mesh == f"{first[i].mesh}'" for i, o in nudged.items())
    assert kept > 19_900


@pytest.mark.parametrize("moved_to", [0, 7])
def test_objects_at_one_place_are_all_matched_in_time(moved_to):
    first = export({}, *(thing("g", "o", f"m{i}") for i in range(10_000)))
    started = time.perf_counter()
    assert set(export(first, *(thing("g", "o", f"n{i}", x=moved_to) for i in range(10_000)))) == set(first)
    assert time.perf_counter() - started < 5
