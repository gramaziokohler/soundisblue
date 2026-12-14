# backend/tests/test_model_import_meshes.py
""".obj, .stl, .ply and .glb import rules (docs/plans/2026-12-14-local-models.md §3 and its corrections)."""

import json
import struct
import time

import numpy as np
import pytest
import trimesh

from services.model_import import ImportOptions, ModelImportError, normalize, read_model
from services.model_import.stable_ids import format_id, layer_id
from tests.fixtures.models.builders import glb, obj_text, ply_text, stl_box

SQUARE = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)]


@pytest.fixture
def read(tmp_path):
    def run(extension: str, content, units=None, up_axis=None):
        path = tmp_path / f"a.{extension}"
        path.write_bytes(content.encode() if isinstance(content, str) else content)
        return read_model(str(path), ImportOptions(units, up_axis))
    return run


def described(result) -> list[tuple]:
    paths = {x.id: x.path for x in result.layers}
    return [(paths[o.layer], o.name, len(o.triangles)) for o in result.objects]


# ── units and up axis ────────────────────────────────────────────────────
@pytest.mark.parametrize("extent, units, scale", [(200, "m", 1.0), (201, "mm", 0.001)])
def test_files_without_units_use_the_extent_of_the_whole_model(read, extent, units, scale):
    result = read("obj", obj_text(("g", "a", 0), ("g", "b", extent - 1)))
    assert (result.units, result.scale_to_m, result.up_axis) == (units, scale, "z")
    assert np.isclose(result.objects[1].positions[:, 0].max(), extent * scale)


def test_vertices_no_triangle_uses_do_not_change_the_units(read):
    assert read("obj", "v 9999 0 0\n" + "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 2 3 4\n").units == "m"


def test_forced_units_and_up_axis(read):
    result = read("obj", obj_text(("g", "a", 999)), units="cm", up_axis="y")
    assert (result.units, result.scale_to_m, result.up_axis) == ("cm", 0.01, "y")
    assert np.allclose(result.objects[0].positions.max(axis=0), (10, 0, 0.01))


def test_the_flip_writes_no_negative_zero(read):
    positions = read("obj", obj_text(("g", "a", 0)), up_axis="y").objects[0].positions
    assert not np.signbit(positions[positions == 0]).any()


# ── .obj ─────────────────────────────────────────────────────────────────
def test_obj_keeps_objects_and_groups_apart(read):
    result = read("obj", (
        "o Chair_A\r\ng Wood_oak\r\nv 0 0 0\r\nv 1 0 0\r\nv 1 1 0\r\nv 0 1 0\r\nf 1 2 3 4\r\n"
        "o Chair_B\r\nf 1 2 3\r\ng Metal\r\no Chair_A\r\nf 1 3 4\r\ng\r\nf 1 2 4\r\n"))
    assert described(result) == [
        ("Wood_oak", "Chair_A", 2), ("Wood_oak", "Chair_B", 1), ("Metal", "Chair_A", 1), ("Model", "Chair_A", 1)]
    assert [o.id for o in result.objects] == [None] * 4  # derived later, from the revision it replaces
    assert all(o.source_type == "Mesh" and o.visible for o in result.objects)


def test_obj_names_without_o_or_g_lines(read):
    square = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n"
    assert described(read("obj", square + "f 1 2 3\n")) == [("Model", "Object", 1)]
    assert described(read("obj", square + "g Wände\nf 1 2 3\n")) == [("Wände", "Wände", 1)]  # Rhino writes only g
    assert described(read("obj", square + "o Stuhl\nf 1 2 3\n")) == [("Model", "Stuhl", 1)]


def test_obj_materials_do_not_split_an_object(read):
    text = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\no A\nusemtl red\nf 1 2 3\nusemtl blue\nf 1 3 4\n"
    assert described(read("obj", text)) == [("Model", "A", 2)]


def test_obj_polygons_become_fans(read):
    text = "v 0 0 0\nv 2 0 0\nv 3 1 0\nv 2 2 0\nv 0 2 0\nf 1 2 3 4 5\n"
    (obj,) = read("obj", text).objects
    corners = [[tuple(obj.positions[i][:2]) for i in t] for t in obj.triangles]
    assert corners == [[(0, 0), (2, 0), (3, 1)], [(0, 0), (3, 1), (2, 2)], [(0, 0), (2, 2), (0, 2)]]


def test_obj_relative_indices_count_back_from_their_line(read):
    """trimesh counts them from the end of the file, which puts every object on the last one's vertices."""
    text = "".join(f"o {n}\nv {x} 0 0\nv {x + 1} 0 0\nv {x} 1 0\nvn 0 0 1\nf -3//-1 -2//-1 -1//-1\n"
                   for n, x in (("a", 0), ("b", 10)))
    assert [(o.name, o.positions[:, 0].min()) for o in read("obj", text).objects] == [("a", 0), ("b", 10)]


def test_obj_whitespace_and_comments(read):
    text = ("v\t0 0 0 # corner\n  v 1 0 0\nv  1 1 0\nv 0 1 0 0.5 0.5 0.5\n\to A # 1\n  f 1 2 3 # first\n"
            "o B\nf\t1 3 \\\r\n 4\n")
    assert described(read("obj", text)) == [("Model", "A # 1", 1), ("Model", "B", 1)]


def test_obj_names_in_a_legacy_encoding_stay_apart(read):
    text = "v 0 0 0\nv 1 0 0\nv 0 1 0\ng Wände\nf 1 2 3\ng Wönde\nf 1 2 3\n"
    assert [name for _, name, _ in described(read("obj", text.encode("cp1252")))] == ["Wände", "Wönde"]


@pytest.mark.parametrize("face", ["f 1 2 4", "f 0 1 2", "f -4 -1 -2"])
def test_obj_face_with_a_missing_vertex_is_refused(read, face):
    with pytest.raises(ModelImportError, match="damaged"):
        read("obj", f"v 0 0 0\nv 1 0 0\nv 0 1 0\n{face}\n")


def test_obj_with_many_groups_is_read_in_linear_time(read):
    started = time.perf_counter()
    assert len(read("obj", obj_text(*((f"g{i}", "o", i % 50) for i in range(20_000)))).objects) == 20_000
    assert time.perf_counter() - started < 20  # about 2 s; it took minutes while each group scanned every vertex


# ── .stl and .ply ────────────────────────────────────────────────────────
def test_stl_is_one_object_with_equal_vertices_welded(read):
    result = read("stl", stl_box())
    (box,) = result.objects
    assert described(result) == [("Model", "Model", 12)]
    assert box.id == format_id("stl") and result.layers[0].id == layer_id("Model")
    assert len(box.positions) == 8 and np.isclose(trimesh.Trimesh(box.positions, box.triangles).volume, 1)


def test_weld_merges_only_exactly_equal_vertices():
    points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [-0.0, 0, 0], [1 + 1e-15, 0, 0], [0, 1, 0]], dtype=float)
    positions, triangles = normalize.weld_equal_vertices(points, np.array([[0, 1, 2], [3, 4, 5]]))
    assert positions.tolist() == [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1 + 1e-15, 0, 0]]  # in order of appearance
    assert triangles.tolist() == [[0, 1, 2], [0, 3, 2]]


def test_ascii_stl_solids_form_one_object(read):
    solid = ("solid s\nfacet normal 0 0 1\nouter loop\nvertex {x} 0 0\nvertex {y} 0 0\nvertex {x} 1 0\n"
             "endloop\nendfacet\nendsolid s\n")
    text = solid.format(x=0, y=1).replace("solid s", "solid Vertex part") + solid.format(x=5, y=6)
    assert described(read("stl", text)) == [("Model", "Model", 2)]
    assert described(read("stl", text.removesuffix("endsolid s\n"))) == [("Model", "Model", 2)]


def test_binary_stl_with_bytes_after_the_last_triangle(read):
    assert described(read("stl", stl_box() + b"\n")) == [("Model", "Model", 12)]


def test_ply_is_one_object_and_is_not_welded(read):
    result = read("ply", ply_text([*SQUARE, (0, 0, 0)], [(0, 1, 2, 3), (4, 1, 2)]))
    (obj,) = result.objects
    assert obj.id == format_id("ply") and len(obj.triangles) == 3 and len(obj.positions) == 5


def test_invalid_coordinates_are_left_out_and_listed(read):
    text = ply_text([*SQUARE, ("nan", 0, 0)], [(0, 1, 2), (0, 1, 4)])
    result = read("ply", text)
    assert len(result.objects[0].triangles) == 1 and [w.code for w in result.warnings] == ["invalid_vertices"]
    assert result.n_skipped == 0


# ── .glb ─────────────────────────────────────────────────────────────────
def test_glb_is_turned_z_up_and_top_level_nodes_are_layers(read):
    result = read("glb", glb([
        {"name": "Floor", "children": [1], "translation": [0, 5, 0]},
        {"name": "Table", "mesh": 0},
        {"name": "Alone", "mesh": 0},
    ]))
    assert described(result) == [("Floor", "Table", 1), ("Model", "Alone", 1)]
    assert (result.units, result.up_axis) == ("m", "y")
    # The triangle spans x 0..1 and, upwards in glTF, y 0..2, lifted by 5: that height is our Z.
    assert np.allclose(result.objects[0].positions.min(axis=0), (0, 0, 5))
    assert np.allclose(result.objects[0].positions.max(axis=0), (1, 0, 7))


def test_glb_names_are_those_of_the_file(read):
    """trimesh numbers unnamed nodes and renames duplicates, so its names change with the node order."""
    result = read("glb", glb([
        {"name": "Hall", "children": [1, 2, 3, 4]},
        {"name": "Chair", "mesh": 0}, {"name": "Chair", "mesh": 1}, {"mesh": 2}, {"name": "world", "mesh": 3},
    ], names=["m0", "m1", "Lamp", "m3"]))
    assert described(result) == [("Hall", "Chair", 1), ("Hall", "Chair", 1), ("Hall", "Lamp", 1), ("Hall", "world", 1)]
    assert described(read("glb", glb([{"mesh": 0}]))) == [("Model", "Object", 1)]


def test_glb_mirrored_node_flips_the_winding(read):
    plain, mirrored = read("glb", glb([{"mesh": 0}, {"mesh": 0, "scale": [-1, 1, 1]}]), up_axis="z").objects
    for obj in (plain, mirrored):
        a, b, c = obj.positions[obj.triangles[0]]
        assert np.cross(b - a, c - a)[2] > 0


def test_glb_node_with_a_camera_keeps_its_children(read):
    content = glb([{"name": "View", "camera": 0, "children": [1]}, {"name": "Table", "mesh": 0}],
                  cameras=[{"type": "perspective", "perspective": {"yfov": 1.0, "znear": 0.1}}])
    assert described(read("glb", content)) == [("View", "Table", 1)]


@pytest.mark.parametrize("extension, message", [
    ("KHR_draco_mesh_compression", "Draco"), ("EXT_meshopt_compression", "meshopt"),
    ("EXT_mesh_gpu_instancing", "instancing")])
@pytest.mark.parametrize("field", ["extensionsUsed", "extensionsRequired"])
def test_glb_that_trimesh_would_misread_is_refused(read, extension, message, field):
    with pytest.raises(ModelImportError, match=message):
        read("glb", glb([{"mesh": 0}], **{field: [extension]}))


def test_glb_with_normalized_positions_is_refused(read):
    """trimesh ignores ``normalized`` on positions, so the model would come out 32,767 times too large."""
    content = glb([{"mesh": 0}], accessors=[
        {"bufferView": 0, "componentType": 5122, "normalized": True, "count": 3, "type": "VEC3"}])
    with pytest.raises(ModelImportError, match="quantised"):
        read("glb", content)


@pytest.mark.parametrize("mode", [0, 1, 2, 3])
def test_glb_points_and_curves_are_ignored(read, mode):
    attributes = {"attributes": {"POSITION": 0}}
    meshes = [{"primitives": [{**attributes, "mode": mode}]}, {"primitives": [attributes, {**attributes, "mode": mode}]},
              {"primitives": []}]
    result = read("glb", glb([{"name": "curve", "mesh": 0}, {"name": "both", "mesh": 1}, {"mesh": 2}], meshes=meshes))
    assert described(result) == [("Model", "both", 1)]


def test_glb_with_triangle_fans_is_refused(read):
    with pytest.raises(ModelImportError, match="fans"):
        read("glb", glb([{"mesh": 0}], meshes=[{"primitives": [{"attributes": {"POSITION": 0}, "mode": 6}]}]))


@pytest.mark.parametrize("field", ["POSITION", "indices"])
def test_glb_with_sparse_accessors_is_refused(read, field):
    plain = {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"}
    sparse = {**plain, "sparse": {"count": 1}}
    primitive = {"attributes": {"POSITION": 0}, "indices": 1}
    with pytest.raises(ModelImportError, match="sparse"):
        read("glb", glb([{"mesh": 0}], meshes=[{"primitives": [primitive]}],
                        accessors=[sparse, plain] if field == "POSITION" else [plain, sparse]))


# ── refusals ─────────────────────────────────────────────────────────────
@pytest.mark.parametrize("extension, content, message", [
    ("ply", ply_text([(0, 0, 0)], []), "no faces"),
    ("stl", "garbage", "no faces"),
    ("obj", "v 0 0 x\n", "not a readable"),
    ("glb", b"glTF", "not a readable"),
    ("glb", b"x" * 40, "not a readable"),
    ("glb", struct.pack("<4sIII4s", b"glTF", 2, 24, 4, b"JSON") + b"[1 ]", "not a readable"),
    ("glb", glb([{"name": "empty"}]), "No usable meshes"),
    ("obj", "garbage\n", "No usable meshes"),
    ("obj", "v 0 0 0\nv 1 0 0\nv 2 0 0\nf 1 2 3\n", "No usable meshes"),
    ("ifc", "", "Unsupported model format"),
])
def test_unusable_files_give_a_clear_error(read, extension, content, message):
    with pytest.raises(ModelImportError, match=message):
        read(extension, content)


def test_glb_builder_writes_valid_json():
    data = glb([{"mesh": 0}])
    assert json.loads(data[20:20 + struct.unpack("<I", data[12:16])[0]])["asset"]["version"] == "2.0"


# ── limits ───────────────────────────────────────────────────────────────
@pytest.mark.parametrize("constant, limit, figure", [
    ("MODEL_MAX_TRIANGLES", 1_001, "1,001 triangles"), ("MODEL_MAX_OBJECTS", 1, "1 object")])
def test_limits(read, monkeypatch, constant, limit, figure):
    text = obj_text(("g", "a", 0), ("g", "b", 5)) + "g big\no c\n" + "f 1 2 3\n" * 1_000
    monkeypatch.setattr(normalize, constant, limit)
    with pytest.raises(ModelImportError, match=figure):
        read("obj", text)
    monkeypatch.setattr(normalize, constant, 1_002)
    assert len(read("obj", text).objects) == 3
