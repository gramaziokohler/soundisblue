# backend/tests/test_model_import_material_merge.py
"""Merging render materials: identical looks always, similar ones only past the limit."""

from collections import Counter

from models.schemas import ModelMaterial
from services.model_import.material_merge import merge_materials


def material(material_id: str, color: str, **values) -> ModelMaterial:
    return ModelMaterial(**{"id": material_id, "name": material_id.upper(), "color": color, "opacity": 1.0,
                            "roughness": 1.0, "metalness": 0.0, "emissive": "#000000", **values})


def test_identical_looks_become_one_material_whatever_the_limit():
    a, b, c = material("a", "#102030"), material("b", "#102030"), material("c", "#ffffff")
    kept, remap = merge_materials([a, b, c], Counter({"a": 1, "b": 5, "c": 1}), limit=100)
    assert kept == [b, c]  # the most used one of a group stands for it, in the group's place
    assert remap == {"a": "b", "b": "b", "c": "c"}


def test_a_name_alone_does_not_keep_materials_apart():
    a, b = material("a", "#102030"), material("b", "#102030").model_copy(update={"name": "Other"})
    kept, _ = merge_materials([a, b], Counter({"a": 1, "b": 1}), limit=100)
    assert kept == [a]  # a tie keeps the first


def test_similar_looks_stay_apart_under_the_limit():
    a, b = material("a", "#c80000"), material("b", "#c90000")
    kept, remap = merge_materials([a, b], Counter({"a": 1, "b": 1}), limit=2)
    assert kept == [a, b] and remap == {"a": "a", "b": "b"}


def test_similar_looks_merge_past_the_limit():
    reds = [material(f"r{i}", f"#{200 + i:02x}0000") for i in range(2)]
    blue = material("blue", "#0000ff")
    kept, remap = merge_materials([*reds, blue], Counter({"r0": 1, "r1": 3, "blue": 1}), limit=2)
    assert kept == [reds[1], blue]
    assert remap == {"r0": "r1", "r1": "r1", "blue": "blue"}


def test_merging_gets_coarser_only_as_far_as_needed():
    shades = [material(f"g{i}", f"#{v:02x}{v:02x}{v:02x}") for i, v in enumerate((0, 1, 100, 101, 200, 201))]
    kept, remap = merge_materials(shades, Counter({m.id: 1 for m in shades}), limit=3)
    assert [m.id for m in kept] == ["g0", "g2", "g4"]
    assert remap == {"g0": "g0", "g1": "g0", "g2": "g2", "g3": "g2", "g4": "g4", "g5": "g4"}


def test_opacity_keeps_glass_apart_from_an_opaque_twin():
    wall, glass = material("wall", "#aaccdd"), material("glass", "#aaccdd", opacity=0.35)
    kept, _ = merge_materials([wall, glass], Counter({"wall": 1, "glass": 1}), limit=1)
    assert len(kept) == 2  # not similar at any step: the caller applies the limit


def test_nothing_to_merge():
    assert merge_materials([], Counter(), limit=10) == ([], {})
