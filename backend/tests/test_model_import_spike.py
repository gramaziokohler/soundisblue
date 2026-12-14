"""Library behaviour the model readers rely on (plan step S0.3). Files are built in tmp_path."""

import json
import multiprocessing
import struct

import numpy as np
import pytest
import rhino3dm
import trimesh

from services.model_import import ModelImportError, read_model


def _quad(size=1000.0):
    mesh = rhino3dm.Mesh()
    for x, y in ((0, 0), (size, 0), (size, size), (0, size)):
        mesh.Vertices.Add(x, y, 0)
    mesh.Faces.AddFace(0, 1, 2, 3)
    return mesh


def _rhino_file(path):
    """Millimetres, a nested layer, a mesh, a hidden mesh, a mesh-less Brep and a mirrored block instance."""
    model = rhino3dm.File3dm()
    model.Settings.ModelUnitSystem = rhino3dm.UnitSystem.Millimeters
    for name in ("Acoustics", "Walls"):
        layer = rhino3dm.Layer()
        layer.Name = name
        if name == "Walls":
            layer.ParentLayerId = model.Layers[0].Id
        model.Layers.Add(layer)
    attributes = rhino3dm.ObjectAttributes()
    attributes.LayerIndex = 1
    attributes.Name = "wall"
    plain = str(model.Objects.AddMesh(_quad(), attributes))
    hidden = rhino3dm.ObjectAttributes()
    hidden.Mode = rhino3dm.ObjectMode.Hidden
    model.Objects.AddMesh(_quad(), hidden)
    model.Objects.AddBrep(rhino3dm.Brep.CreateFromMesh(_quad(), False), None)
    index = model.InstanceDefinitions.Add("block", "", "", "", rhino3dm.Point3d(0, 0, 0), [_quad()], [attributes])
    mirror = rhino3dm.Transform.Translation(5000.0, 0.0, 0.0)
    mirror.M22 = -1.0
    reference = rhino3dm.InstanceReferenceGeometry(model.InstanceDefinitions[index].Id, mirror)
    model.Objects.AddInstanceObject(reference, None)
    # A visible layer under a hidden one: its object is imported, and the layer is reported hidden.
    for name, visible in (("Off", False), ("Under", True)):
        layer = rhino3dm.Layer()
        layer.Name, layer.IsVisible = name, visible
        if name == "Under":
            layer.ParentLayerId = model.Layers[2].Id
        model.Layers.Add(layer)
    off = rhino3dm.ObjectAttributes()
    off.LayerIndex, off.Name = 3, "ghost"
    model.Objects.AddMesh(_quad(), off)
    assert model.Write(str(path), 8)
    return plain


def test_3dm_units_layers_blocks_and_missing_meshes(tmp_path):
    plain = _rhino_file(tmp_path / "a.3dm")
    result = read_model(str(tmp_path / "a.3dm"))

    assert result.units == "Millimeters" and result.scale_to_m == 0.001
    by_id = {o.id: o for o in result.objects}
    assert len(by_id) == 3  # the hidden-mode mesh and the mesh-less Brep are not objects
    ghost = next(o for o in result.objects if o.name == "ghost")
    assert ghost.layer_path == "Off/Under" and by_id.pop(ghost.id)
    assert {layer.path: layer.visible for layer in result.layers} == {
        "Acoustics": True, "Acoustics/Walls": True, "Off": False, "Off/Under": False,
    }
    wall = by_id.pop(plain)
    assert (wall.name, wall.layer_path) == ("wall", "Acoustics/Walls")
    assert wall.positions.dtype == np.float64 and wall.triangles.dtype == np.uint32
    assert len(wall.triangles) == 2 and np.allclose(wall.positions.max(axis=0), (1, 1, 0))
    (member,) = by_id.values()
    assert member.layer_path == "Acoustics/Walls"
    assert np.allclose(member.positions.min(axis=0), (5, 0, 0))
    a, b, c = (member.positions[member.triangles[0][i]] for i in range(3))
    assert np.cross(b - a, c - a)[2] < 0  # mirrored: the winding follows the flipped normal
    assert [w.code for w in result.warnings] == ["no_render_mesh"]
    # Ids are stable between reads of the same file.
    assert [o.id for o in read_model(str(tmp_path / "a.3dm")).objects] == [o.id for o in result.objects]


def test_obj_keeps_objects_and_groups_apart(tmp_path):
    path = tmp_path / "a.obj"
    path.write_text(
        "o Chair_A\ng Wood_oak\nv 0 0 0\nv 1000 0 0\nv 1000 1000 0\nv 0 1000 0\nf 1 2 3 4\n"
        "o Chair_B\nf 1 2 3\ng Metal\no Chair_A\nf 1 3 4\n",
        encoding="utf-8",
    )
    result = read_model(str(path))

    objects = {(o.name, o.layer_path): o for o in result.objects}
    assert {key: len(o.triangles) for key, o in objects.items()} == {
        ("Chair_A", "Wood_oak"): 2,
        ("Chair_B", "Wood_oak"): 1,
        ("Chair_A", "Metal"): 1,
    }
    assert result.units == "mm" and np.allclose(objects["Chair_A", "Wood_oak"].positions.max(axis=0), (1, 1, 0))


def test_glb_is_z_up_and_layers_are_top_level_nodes(tmp_path):
    scene = trimesh.Scene()
    scene.graph.update(frame_from="world", frame_to="Floor", matrix=np.eye(4))
    box = trimesh.creation.box((1, 2, 3))
    scene.add_geometry(box, node_name="Table", geom_name="table", parent_node_name="Floor",
                       transform=trimesh.transformations.translation_matrix((0, 5, 0)))
    path = tmp_path / "a.glb"
    path.write_bytes(scene.export(file_type="glb"))

    (table,) = read_model(str(path)).objects
    assert (table.name, table.layer_path) == ("Table", "Floor")
    assert np.allclose(np.ptp(table.positions, axis=0), (1, 3, 2))
    assert np.isclose(table.positions[:, 2].mean(), 5)  # glTF height (Y) is our Z


def _draco_glb(data: bytes) -> bytes:
    length = struct.unpack("<I", data[12:16])[0]
    tree = json.loads(data[20:20 + length])
    tree["extensionsRequired"] = ["KHR_draco_mesh_compression"]
    body = json.dumps(tree).encode()
    body += b" " * (-len(body) % 4)
    rest = data[20 + length:]
    return data[:8] + struct.pack("<II", 20 + len(body) + len(rest), len(body)) + b"JSON" + body + rest


@pytest.mark.parametrize(
    "file_name, content, message",
    [
        ("a.glb", _draco_glb(trimesh.Scene(trimesh.creation.box()).export(file_type="glb")), "Draco"),
        ("a.ply", b"ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\n"
                  b"property float z\nend_header\n0 0 0\n", "no faces"),
        ("a.3dm", b"not a model", "not a readable"),
        ("a.obj", b"garbage\n", "No usable meshes"),
    ],
)
def test_unreadable_files_give_a_clear_error(tmp_path, file_name, content, message):
    path = tmp_path / file_name
    path.write_bytes(content)
    with pytest.raises(ModelImportError, match=message):
        read_model(str(path))


def _count_in_child(path, queue):
    queue.put(len(read_model(path).objects))


def test_readers_work_in_a_spawned_process(tmp_path):
    """The CPU worker runs each job in a multiprocessing child (workers/_subprocess_common.py)."""
    _rhino_file(tmp_path / "a.3dm")
    context = multiprocessing.get_context("spawn")
    queue = context.Queue()
    process = context.Process(target=_count_in_child, args=(str(tmp_path / "a.3dm"), queue))
    process.start()
    try:
        assert queue.get(timeout=60) == 3
    finally:
        process.join(timeout=10)
