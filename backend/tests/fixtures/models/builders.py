"""Small model files for the import tests, built on the fly (a few kB each) instead of kept as binaries."""

import json
import struct
from pathlib import Path
from typing import Optional

import numpy as np
import rhino3dm
import trimesh

TRIANGLE = "v {x} 0 0\nv {x1} 0 0\nv {x} 1 0\n"


# ── .3dm ─────────────────────────────────────────────────────────────────
def quad_mesh(size: float = 1000.0, x: float = 0.0, double: bool = False) -> rhino3dm.Mesh:
    """One quad in the XY plane, wound counter-clockwise (normal +Z)."""
    mesh = rhino3dm.Mesh()
    if double:
        mesh.Vertices.UseDoublePrecisionVertices = True
    for dx, dy in ((0, 0), (size, 0), (size, size), (0, size)):
        mesh.Vertices.Add(x + dx, dy, 0)
    mesh.Faces.AddFace(0, 1, 2, 3)
    return mesh


def box_brep(meshed_faces: int = 6) -> rhino3dm.Brep:
    """A box of which only the first faces carry a cached render mesh."""
    box = rhino3dm.Box(rhino3dm.BoundingBox(rhino3dm.Point3d(0, 0, 0), rhino3dm.Point3d(1, 1, 1)))
    brep = rhino3dm.Brep.CreateFromBox(box)
    for i in range(meshed_faces):
        brep.Faces[i].SetMesh(rhino3dm.MeshType.Render, quad_mesh(1.0, x=float(i)))
    return brep


def extrusion(meshed: bool) -> rhino3dm.Extrusion:
    box = rhino3dm.Box(rhino3dm.BoundingBox(rhino3dm.Point3d(0, 0, 0), rhino3dm.Point3d(1, 1, 1)))
    body = rhino3dm.Extrusion.CreateBoxExtrusion(box, True)
    if meshed:
        body.SetMesh(quad_mesh(1.0), rhino3dm.MeshType.Render)
    return body


def sub_d() -> rhino3dm.SubD:
    circle = rhino3dm.Circle(rhino3dm.Point3d(0, 0, 0), 1.0)
    return rhino3dm.SubD.CreateFromCylinder(
        rhino3dm.Cylinder(circle, 2.0), 4, 1, rhino3dm.SubDEndCapStyle.Quads, rhino3dm.SubDEdgeTag.Crease,
        rhino3dm.SubDComponentLocation.ControlNet)


def plane_surface() -> rhino3dm.PlaneSurface:
    return rhino3dm.PlaneSurface(rhino3dm.Plane.WorldXY, rhino3dm.Interval(0, 1), rhino3dm.Interval(0, 1))


def shift(x: float = 0.0, *, mirror_y: bool = False) -> rhino3dm.Transform:
    transform = rhino3dm.Transform.Translation(x, 0.0, 0.0)
    if mirror_y:
        transform.M11 = -1.0
    return transform


class RhinoFile:
    """Builds a .3dm: layers by name, objects and blocks on them. Every ``add*`` returns the object's id."""

    def __init__(self, units: str = "Meters"):
        self.model = rhino3dm.File3dm()
        self.model.Settings.ModelUnitSystem = getattr(rhino3dm.UnitSystem, units)
        self.layers: dict[str, int] = {}

    def layer(self, name: str, parent: Optional[str] = None, visible: bool = True) -> str:
        layer = rhino3dm.Layer()
        layer.Name, layer.IsVisible = name, visible
        if parent:
            layer.ParentLayerId = self.model.Layers[self.layers[parent]].Id
        self.model.Layers.Add(layer)
        self.layers[name] = len(self.model.Layers) - 1
        return str(self.model.Layers[self.layers[name]].Id)

    def attributes(self, name: str = "", layer: Optional[str] = None, hidden: bool = False, page: bool = False):
        attributes = rhino3dm.ObjectAttributes()
        attributes.Name = name
        if layer:
            attributes.LayerIndex = self.layers[layer]
        if hidden:
            attributes.Mode = rhino3dm.ObjectMode.Hidden
        if page:
            attributes.Space = rhino3dm.ActiveSpace.PageSpace
        return attributes

    def add(self, geometry, **attributes) -> str:
        kind = {"Mesh": "AddMesh", "Brep": "AddBrep", "Extrusion": "AddExtrusion", "SubD": "AddSubD",
                "PlaneSurface": "AddSurface", "InstanceReferenceGeometry": "AddInstanceObject"}[type(geometry).__name__]
        return str(getattr(self.model.Objects, kind)(geometry, self.attributes(**attributes)))

    def block(self, name: str, *members: tuple) -> rhino3dm.InstanceReferenceGeometry:
        """Define a block from ``(geometry, attribute keywords)`` pairs; returns its definition index."""
        return self.model.InstanceDefinitions.Add(
            name, "", "", "", rhino3dm.Point3d(0, 0, 0), [g for g, _ in members],
            [self.attributes(**a) for _, a in members])

    def instance(self, definition: int, transform: rhino3dm.Transform) -> rhino3dm.InstanceReferenceGeometry:
        return rhino3dm.InstanceReferenceGeometry(self.model.InstanceDefinitions[definition].Id, transform)

    def member_ids(self, definition: int) -> list[str]:
        return [str(i) for i in self.model.InstanceDefinitions[definition].GetObjectIds()]

    def write(self, path: Path) -> str:
        assert self.model.Write(str(path), 8)
        return str(path)


# ── .obj ─────────────────────────────────────────────────────────────────
def obj_text(*objects: tuple[str, str, float]) -> str:
    """One triangle per ``(group, object, x)``."""
    parts, first = [], 1
    for group, name, x in objects:
        parts.append(f"g {group}\no {name}\n{TRIANGLE.format(x=x, x1=x + 1)}f {first} {first + 1} {first + 2}\n")
        first += 3
    return "".join(parts)


# ── .glb ─────────────────────────────────────────────────────────────────
def glb(nodes: list[dict], *, names: Optional[list[str]] = None, **header) -> bytes:
    """A .glb whose meshes 0, 1, … are one triangle each, in the XY plane at x = 0, 10, …

    ``nodes`` are glTF nodes as they are; the roots are those no other node lists as a child.
    """
    used = [n["mesh"] for n in nodes if "mesh" in n]
    n_meshes = max(used, default=-1) + 1
    positions = b"".join(
        np.array([[10 * i, 0, 0], [10 * i + 1, 0, 0], [10 * i, 2, 0]], dtype="<f4").tobytes() for i in range(n_meshes))
    children = {c for n in nodes for c in n.get("children", [])}
    tree = {
        "asset": {"version": "2.0"}, "scene": 0,
        "scenes": [{"nodes": [i for i in range(len(nodes)) if i not in children]}],
        "nodes": nodes,
        "meshes": [{**({"name": names[i]} if names else {}), "primitives": [{"attributes": {"POSITION": i}}]}
                   for i in range(n_meshes)],
        "accessors": [{"bufferView": 0, "byteOffset": 36 * i, "componentType": 5126, "count": 3, "type": "VEC3"}
                      for i in range(n_meshes)],
        "bufferViews": [{"buffer": 0, "byteLength": len(positions)}],
        "buffers": [{"byteLength": len(positions)}],
        **header,
    }
    body = json.dumps(tree).encode()
    body += b" " * (-len(body) % 4)
    length = 12 + 8 + len(body) + 8 + len(positions)
    return (struct.pack("<4sII", b"glTF", 2, length) + struct.pack("<I4s", len(body), b"JSON") + body
            + struct.pack("<I4s", len(positions), b"BIN\0") + positions)


# ── .stl / .ply ──────────────────────────────────────────────────────────
def stl_box(size: float = 1.0) -> bytes:
    return trimesh.creation.box((size, size, size)).export(file_type="stl")


def ply_text(vertices: list[tuple], faces: list[tuple]) -> str:
    return "\n".join([
        "ply", "format ascii 1.0", f"element vertex {len(vertices)}", "property float x", "property float y",
        "property float z", *([f"element face {len(faces)}", "property list uchar int vertex_indices"] if faces else []),
        "end_header", *(" ".join(map(str, v)) for v in vertices),
        *(f"{len(f)} " + " ".join(map(str, f)) for f in faces), ""])
