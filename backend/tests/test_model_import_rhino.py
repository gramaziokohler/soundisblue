# backend/tests/test_model_import_rhino.py
""".3dm import rules (docs/plans/2026-12-14-local-models.md §3 and its corrections from the parser spike)."""

import uuid

import numpy as np
import pytest
import rhino3dm

from config.constants import MODEL_ID_NAMESPACE, MODEL_IMPORT_REMEDIES
from services.model_import import ImportOptions, ModelImportError, converted, normalize, read_model, rhino3dm_reader
from tests.fixtures.models.builders import (
    MATERIAL_SCENE_EXPECTED,
    RhinoFile,
    box_brep,
    extrusion,
    material_scene,
    plane_surface,
    quad_mesh,
    shift,
    sub_d,
)


@pytest.fixture
def read(tmp_path):
    def run(file: RhinoFile, units=None, up_axis=None):
        return read_model(file.write(tmp_path / "a.3dm"), ImportOptions(units, up_axis))
    return run


def normal(obj) -> np.ndarray:
    a, b, c = obj.positions[obj.triangles[0]]
    return np.cross(b - a, c - a)


def warnings_of(result) -> list[tuple]:
    return [(w.code, w.object_id, w.source_type) for w in result.warnings]


def test_units_come_from_the_file(read):
    file = RhinoFile("Millimeters")
    object_id = file.add(quad_mesh(1000.0), name="wall")
    result = read(file)
    (wall,) = result.objects
    assert (result.units, result.scale_to_m, result.up_axis) == ("mm", 0.001, "z")
    assert (wall.id, wall.name, wall.source_type) == (object_id, "wall", "Mesh")
    assert wall.positions.dtype == np.float64 and wall.triangles.dtype == np.uint32
    assert np.allclose(wall.positions.max(axis=0), (1, 1, 0))


def test_forced_units_and_up_axis_win(read):
    file = RhinoFile("Millimeters")
    file.add(quad_mesh(1000.0))
    result = read(file, units="cm", up_axis="y")
    assert (result.units, result.scale_to_m, result.up_axis) == ("cm", 0.01, "y")
    assert np.allclose(result.objects[0].positions.max(axis=0), (10, 0, 10))


def test_a_unit_system_without_a_length_needs_a_forced_unit(read):
    file = RhinoFile("None")
    file.add(quad_mesh(1.0))
    with pytest.raises(ModelImportError, match="unit"):
        read(file)
    assert read(file, units="ft").scale_to_m == 0.3048


def test_quads_are_split_along_the_first_diagonal_and_flat_triangles_dropped(read):
    mesh = quad_mesh(1.0)
    mesh.Vertices.Add(0.5, 0.0, 0.0)
    mesh.Faces.AddFace(0, 1, 4)  # collinear
    mesh.Faces.AddFace(0, 1, 1)
    file = RhinoFile()
    file.add(mesh)
    (obj,) = read(file).objects
    assert obj.triangles.tolist() == [[0, 1, 2], [2, 3, 0]]
    assert len(obj.positions) == 4  # the vertex only a dropped triangle used is gone


def test_double_precision_vertices_stay_exact(read):
    file = RhinoFile()
    file.add(quad_mesh(1.0, x=2_600_000.123456, double=True))
    assert read(file).objects[0].positions[0, 0] == 2_600_000.123456


def test_layer_table(read):
    file = RhinoFile()
    ids = {
        "Acoustics": file.layer("Acoustics"),
        "Walls": file.layer("Walls", parent="Acoustics"),
        "Off": file.layer("Off", visible=False),
        "Under": file.layer("Under", parent="Off"),
    }
    wall, ghost = file.add(quad_mesh(), layer="Walls"), file.add(quad_mesh(), layer="Under")
    result = read(file)
    assert [(x.id, x.name, x.path, x.parent, x.visible) for x in result.layers] == [
        (ids["Acoustics"], "Acoustics", "Acoustics", None, True),
        (ids["Walls"], "Walls", "Acoustics/Walls", ids["Acoustics"], True),
        (ids["Off"], "Off", "Off", None, False),
        (ids["Under"], "Under", "Off/Under", ids["Off"], False),  # a layer under a hidden parent is hidden
    ]
    # An object on a hidden layer is imported; its layer hides it.
    assert {o.id: (o.layer, o.visible) for o in result.objects} == {
        wall: (ids["Walls"], True), ghost: (ids["Under"], True)}


def test_an_object_with_an_invalid_layer_index_still_gets_a_listed_layer(read):
    file = RhinoFile()
    file.layer("Walls")
    file.layers["nowhere"] = 99
    file.add(quad_mesh(), layer="nowhere")
    result = read(file)
    assert result.objects[0].layer in {x.id for x in result.layers}


def test_objects_in_hidden_mode_and_on_layouts_are_skipped(read):
    file = RhinoFile()
    shown = file.add(quad_mesh())
    file.add(quad_mesh(), hidden=True)
    file.add(quad_mesh(), page=True)
    block = file.block("b", (quad_mesh(), {}))
    file.add(file.instance(block, shift()), hidden=True)
    result = read(file)
    assert [o.id for o in result.objects] == [shown]
    assert not result.warnings and result.n_skipped == 0


def test_cached_meshes_of_breps_and_extrusions(read):
    file = RhinoFile()
    brep, body = file.add(box_brep(6)), file.add(extrusion(True))
    result = read(file)
    assert {o.id: (o.source_type, len(o.triangles)) for o in result.objects} == {
        brep: ("Brep", 12), body: ("Extrusion", 2)}
    assert not result.warnings


def test_objects_without_a_cached_mesh_are_skipped_and_listed(read):
    file = RhinoFile()
    layer = file.layer("Walls")
    kept = file.add(quad_mesh())
    skipped = [
        ("no_render_mesh", file.add(box_brep(0), layer="Walls", name="slab"), "Brep"),
        ("no_render_mesh", file.add(extrusion(False)), "Extrusion"),
        ("not_meshable", file.add(sub_d()), "SubD"),
        ("not_meshable", file.add(plane_surface()), "PlaneSurface"),
    ]
    result = read(file)
    assert [o.id for o in result.objects] == [kept]
    assert warnings_of(result) == skipped and result.n_skipped == 4
    assert (result.warnings[0].name, result.warnings[0].layer) == ("slab", layer)


def test_a_partly_meshed_brep_keeps_its_meshed_faces(read):
    file = RhinoFile()
    object_id = file.add(box_brep(2))
    result = read(file)
    assert [len(o.triangles) for o in result.objects] == [4]
    assert warnings_of(result) == [("partial_render_mesh", object_id, "Brep")]
    assert result.n_skipped == 0


@pytest.mark.parametrize("make, code, other", [
    (lambda: box_brep(0), "no_render_mesh", "not_meshable"), (sub_d, "not_meshable", "no_render_mesh")])
def test_zero_usable_objects_fails_with_the_remedy(read, make, code, other):
    file = RhinoFile()
    file.add(make())
    with pytest.raises(ModelImportError) as error:
        read(file)
    assert MODEL_IMPORT_REMEDIES[code] in str(error.value)
    assert MODEL_IMPORT_REMEDIES[other] not in str(error.value)


def test_a_mesh_without_area_is_listed(read):
    file = RhinoFile()
    file.add(quad_mesh())
    flat = rhino3dm.Mesh()
    for x in range(3):
        flat.Vertices.Add(x, 0, 0)
    flat.Faces.AddFace(0, 1, 2)
    object_id = file.add(flat)
    result = read(file)
    assert warnings_of(result) == [("empty_mesh", object_id, "Mesh")] and result.n_skipped == 1


# ── blocks ───────────────────────────────────────────────────────────────
def test_nested_blocks_are_expanded_with_baked_transforms_and_path_ids(read):
    file = RhinoFile("Millimeters")
    file.layer("Walls")
    inner = file.block("inner", (quad_mesh(1000.0), {"name": "leaf", "layer": "Walls"}))
    outer = file.block("outer", (file.instance(inner, shift(1000.0)), {}), (quad_mesh(1000.0), {"name": "own"}))
    instances = [file.add(file.instance(outer, shift(x))) for x in (10_000.0, 20_000.0)]
    (leaf,), (nested, own) = file.member_ids(inner), file.member_ids(outer)

    result = read(file)

    assert len(result.objects) == 4
    by_id = {o.id: o for o in result.objects}
    for instance, x in zip(instances, (10, 20)):
        path = f"{instance}/{nested}/{leaf}"
        obj = by_id[str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), path))]
        assert obj.name == "leaf" and obj.layer == result.layers[0].id  # the member's own layer
        assert np.allclose(obj.positions.min(axis=0), (x + 1, 0, 0))
        assert np.allclose(by_id[str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), f"{instance}/{own}"))]
                           .positions.min(axis=0), (x, 0, 0))


def test_a_mirrored_instance_flips_the_winding(read):
    file = RhinoFile()
    block = file.block("b", (quad_mesh(1.0), {}))
    file.add(file.instance(block, shift(5.0)))
    file.add(file.instance(block, shift(5.0, mirror_y=True)))
    plain, mirrored = read(file).objects
    assert normal(plain)[2] > 0
    assert mirrored.positions[:, 1].min() == -1
    # The mirror (y -> -y) leaves the normal of a face in the XY plane as it was; without the flip it points down.
    assert normal(mirrored)[2] > 0


def test_an_instance_on_a_hidden_layer_hides_its_objects(read):
    file = RhinoFile()
    file.layer("Shown")
    file.layer("Off", visible=False)
    inner = file.block("inner", (quad_mesh(), {"layer": "Shown"}))
    outer = file.block("outer", (file.instance(inner, shift()), {"layer": "Shown"}))
    file.add(file.instance(inner, shift()), layer="Shown")
    file.add(file.instance(inner, shift()), layer="Off")
    file.add(file.instance(outer, shift()), layer="Off")  # an enclosing instance counts too
    result = read(file)
    shown = next(x.id for x in result.layers if x.name == "Shown")
    assert [(o.layer, o.visible) for o in result.objects] == [(shown, True), (shown, False), (shown, False)]


def test_a_block_that_is_not_in_the_file_is_listed(read):
    file = RhinoFile()
    file.add(quad_mesh())
    missing = rhino3dm.InstanceReferenceGeometry(uuid.uuid4(), shift())
    object_id = file.add(missing, name="lamp")
    result = read(file)
    assert warnings_of(result) == [("missing_block", object_id, "InstanceReferenceGeometry")]
    assert result.n_skipped == 1


def test_nested_blocks_cannot_run_forever(read, monkeypatch):
    monkeypatch.setattr(rhino3dm_reader, "MODEL_MAX_BLOCK_MEMBERS", 100)
    file = RhinoFile()
    block = file.block("b0", (rhino3dm.Mesh(), {}))
    for level in range(1, 8):  # 2^7 members, none of them an object
        block = file.block(f"b{level}", (file.instance(block, shift()), {}), (file.instance(block, shift()), {}))
    file.add(file.instance(block, shift()))
    with pytest.raises(ModelImportError, match="100 block members"):
        read(file)


# ── render materials ─────────────────────────────────────────────────────
def material_names(result) -> list[tuple]:
    names = {m.id: m.name for m in result.materials}
    return [(o.name, names.get(o.material)) for o in result.objects]


def test_every_object_gets_its_render_material(read):
    file, _ = material_scene()
    result = read(file)
    assert material_names(result) == MATERIAL_SCENE_EXPECTED
    assert all(o.material is None or o.material in {m.id for m in result.materials} for o in result.objects)
    assert result.n_skipped == 1  # the slab, whose material is therefore not listed


def test_only_used_materials_are_listed_in_order_of_first_use(read):
    file, indices = material_scene()
    result = read(file)
    assert [m.name for m in result.materials] == ["Plaster", "Oak", "Glass", "Void", "Steel", "Red", "Blue"]
    assert [m.id for m in result.materials] == [
        file.material_id(indices[m.name]) for m in result.materials]


def test_material_values(read):
    file, _ = material_scene()
    by_name = {m.name: m.model_dump(exclude={"id", "name"}) for m in read(file).materials}
    plain = {"opacity": 1.0, "roughness": 1.0, "metalness": 0.0, "emissive": "#000000"}
    assert by_name == {
        # legacy: roughness = 1 - Shine / MaxShine
        "Plaster": {**plain, "color": "#c8beb4", "roughness": 0.5},
        "Oak": {**plain, "color": "#966432", "roughness": 0.0, "emissive": "#0a0000"},
        # legacy: opacity = 1 - Transparency, at least MODEL_MATERIAL_MIN_OPACITY
        "Glass": {**plain, "color": "#aaccdd", "opacity": 0.35},
        "Void": {**plain, "color": "#808080", "opacity": 0.1},
        "Steel": {"color": "#336699", "opacity": 0.5, "roughness": 0.25, "metalness": 0.75, "emissive": "#330000"},
        "Red": {**plain, "color": "#ff0000"},
        "Blue": {**plain, "color": "#0000ff"},
    }


def test_an_index_outside_the_material_table_is_no_material(read):
    file = RhinoFile()
    file.layer("Walls", material=7)
    file.add(quad_mesh(), name="by layer", layer="Walls")
    file.add(quad_mesh(), name="by object", material=9)
    result = read(file)
    assert [o.material for o in result.objects] == [None, None] and result.materials == []


def test_materials_change_no_object_id_or_mesh_hash(tmp_path):
    file, _ = material_scene()

    def objects(name: str) -> tuple[list[tuple], list]:
        result = read_model(file.write(tmp_path / name), ImportOptions())
        model, _ = converted.convert(result, name, ImportOptions())
        return [(o.id, o.mesh, o.name) for o in model.objects], model

    with_materials, model = objects("with.3dm")
    assert len(model.materials) == 7  # convert keeps the table and the references
    assert material_names(model) == MATERIAL_SCENE_EXPECTED
    file.without_materials()
    without, bare = objects("without.3dm")
    assert without == with_materials
    assert bare.materials == [] and all(o.material is None for o in bare.objects)


def test_materials_that_look_the_same_become_one(read):
    file = RhinoFile()
    first = file.material("Paint A", (120, 130, 140))
    twin = file.material("Paint B", (120, 130, 140))
    file.add(quad_mesh(), name="a", material=first)
    file.add(quad_mesh(), name="b", material=twin)
    file.add(quad_mesh(), name="c", material=twin)
    result = read(file)
    assert [m.name for m in result.materials] == ["Paint B"]  # the most used one stands for both
    assert {o.material for o in result.objects} == {file.material_id(twin)}
    assert not result.warnings


def test_similar_materials_merge_past_the_limit_without_a_warning(read, monkeypatch):
    monkeypatch.setattr(normalize, "MODEL_MAX_MATERIALS", 2)
    file = RhinoFile()
    reds = [file.material(f"Red {i}", (200 + i, 0, 0)) for i in range(2)]
    blue = file.material("Blue", (0, 0, 255))
    for i, index in enumerate([*reds, blue]):
        file.add(quad_mesh(), name=f"o{i}", material=index)
    result = read(file)
    assert [m.name for m in result.materials] == ["Red 0", "Blue"]
    assert [o.material for o in result.objects] == [file.material_id(reds[0])] * 2 + [file.material_id(blue)]
    assert not result.warnings


def test_materials_past_the_limit_after_merging_are_left_out_with_a_warning(read, monkeypatch):
    monkeypatch.setattr(normalize, "MODEL_MAX_MATERIALS", 1)
    file, _ = material_scene()
    result = read(file)
    (kept,) = result.materials
    named = [m for _, m in material_names(result)]
    assert named.count(kept.name) >= 3  # the most used look (Oak: door and two legs) stays
    limited = [w for w in result.warnings if w.code == "materials_limited"]
    assert len(limited) == sum(m is not None for _, m in MATERIAL_SCENE_EXPECTED) - named.count(kept.name)
    assert result.n_skipped == 1 and "materials_limited" in MODEL_IMPORT_REMEDIES


def test_a_non_finite_material_value_falls_back(read):
    file = RhinoFile()
    index = file.material("Broken", (10, 20, 30), transparency=float("nan"))
    file.add(quad_mesh(), name="broken", material=index)
    (material,) = read(file).materials
    assert (material.color, material.opacity) == ("#0a141e", 1.0)


def test_other_formats_have_no_materials(tmp_path):
    path = tmp_path / "a.obj"
    path.write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", encoding="utf-8")
    result = read_model(str(path))
    assert result.materials == [] and result.objects[0].material is None


def test_unreadable_file(tmp_path):
    path = tmp_path / "a.3dm"
    path.write_bytes(b"not a model")
    with pytest.raises(ModelImportError, match="not a readable"):
        read_model(str(path))
