# backend/tests/test_simulation_geometry_source.py
"""The model store behind its two readers: simulation inputs and the version impact report."""

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from models.schemas import ModelLayer, ModelObject, ModelRevisionImpactResponse, ModelSource  # noqa: E402
from services import model_version_stats, paths, simulation_geometry_loader as loader  # noqa: E402
from services.metadata_store import MetadataStore  # noqa: E402
from services.model_store import ModelStore  # noqa: E402
from services.model_version_impact_service import ModelVersionImpactService, Region, Tolerance  # noqa: E402
from services.model_versions import GeometryDeletedError, ProjectNotFoundError, RevisionNotFoundError  # noqa: E402
from utils.model_mesh import encode, mesh_hash  # noqa: E402

SPACE = "a" * 32
OTHER_SPACE = "b" * 32
TOLERANCE = Tolerance(distance_m=0.05, angle_deg=2.0, area_ratio=0.02)
WHOLE_MODEL = Region(whole_model=True, ids=set(), layers=[])
ACOUSTICS = Region(whole_model=False, ids=set(), layers=["Acoustics"])

LAYERS = [
    ModelLayer(id="l-ac", name="Acoustics", path="Acoustics"),
    ModelLayer(id="l-pan", name="Panels", path="Acoustics/Panels", parent="l-ac"),
    ModelLayer(id="l-fur", name="Furniture", path="Furniture"),
]

BOX_TRIANGLES = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
]


def box(lo, hi) -> tuple[np.ndarray, np.ndarray]:
    (x0, y0, z0), (x1, y1, z1) = lo, hi
    corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    return np.array([[*c, z] for z in (z0, z1) for c in corners], dtype=float), np.array(BOX_TRIANGLES)


# object id -> (name, layer id, mesh)
Scene = dict[str, tuple[str, str, tuple[np.ndarray, np.ndarray]]]


def first_scene() -> Scene:
    return {
        "room": ("Room", "l-ac", box((0, 0, 0), (10, 8, 3))),
        "panel": ("Panel", "l-pan", box((2, 2, 1), (4, 2.2, 2))),
        "bench": ("Bench", "l-fur", box((6, 1, 0), (7, 2, 0.5))),
        "desk": ("Desk", "l-fur", box((6, 4, 0), (7, 5, 0.7))),
        "lamp": ("Lamp", "l-fur", box((8, 6, 0), (8.2, 6.2, 1.5))),
    }


def second_scene() -> Scene:
    """Panel moved 0.5 m, bench removed, door added, desk renamed, lamp moved to the Acoustics layer."""
    scene = first_scene()
    scene["panel"] = ("Panel", "l-pan", box((2.5, 2, 1), (4.5, 2.2, 2)))
    del scene["bench"]
    scene["desk"] = ("Big desk", *scene["desk"][1:])
    scene["lamp"] = ("Lamp", "l-ac", scene["lamp"][2])
    scene["door"] = ("Door", "l-ac", box((9.9, 3, 0), (10, 4, 2)))
    return scene


def geometry_of(scene: Scene) -> dict:
    """The scene in the dict shape of ``ModelStore.read_geometry``."""
    vertices, faces, ranges = [], [], {}
    for object_id, (_, _, (positions, triangles)) in scene.items():
        ranges[object_id] = [len(faces), len(faces) + len(triangles) - 1]
        faces += (triangles + len(vertices)).tolist()
        vertices += positions.tolist()
    return {"vertices": vertices, "faces": faces, "object_ids": list(scene), "object_face_ranges": ranges}


class Env:
    def __init__(self, root: Path):
        self.db_path = str(root / "app.db")
        self.metadata = MetadataStore(db_path=self.db_path)
        self.metadata.init_db()
        self.store = ModelStore(self.metadata)
        self.impact = ModelVersionImpactService(model_store=self.store)
        self.project = self.metadata.create_project(SPACE, "Hall")["project_id"]

    def commit(self, scene: Scene, layers=LAYERS) -> int:
        blobs, objects = {}, []
        for object_id, (name, layer, (positions, triangles)) in scene.items():
            blob = encode(positions, triangles)
            h = mesh_hash(blob)
            blobs[h] = blob
            bbox = [*positions.min(axis=0), *positions.max(axis=0)] if len(positions) else [0.0] * 6
            objects.append(ModelObject(
                id=object_id, name=name, layer=layer, mesh=h, n_vertices=len(positions), n_triangles=len(triangles),
                bbox=bbox, source_type="Mesh"))
        source = ModelSource(kind="upload", file_name="hall.3dm", format="3dm", units="m", scale_to_m=1, up_axis="z")
        return self.store.commit(
            SPACE, self.project, source=source, layers=layers, objects=objects, blobs=blobs).revision

    def delete_geometry(self, revision: int) -> None:
        """What retention does to a version a simulation ran on: the manifest stays."""
        self.store.delete_version(SPACE, self.project, revision)  # one revision per version here
        with pytest.raises(GeometryDeletedError):
            self.store.read_geometry(SPACE, self.project, revision)

    def load(self, revision=1, layer_name=None, object_ids_filter=None, materials=None, scattering=None, **kwargs):
        return loader.load_simulation_geometry(
            SPACE, self.project, revision, layer_name, object_ids_filter, materials or {}, scattering,
            **{"store": self.store, **kwargs})

    def report(self, region=WHOLE_MODEL, points=(), a=1, b=2, service=None, space=SPACE):
        return (service or self.impact).compute_revision_impact(
            space, self.project, a, b, TOLERANCE, region, list(points))


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    e = Env(tmp_path)
    yield e
    e.metadata.close()


@pytest.fixture
def two_revisions(env):
    env.commit(first_scene())
    env.commit(second_scene())
    return env


# ── simulation inputs ────────────────────────────────────────────────────


def test_loader_returns_the_mesh_and_the_face_maps(env):
    env.commit(first_scene())
    materials = {"room": "concrete", "panel": "foam", "gone": "glass"}
    steps = []
    inputs = env.load(1, "Acoustics", list(first_scene()), materials, {"panel": "0.4", "gone": 0.1},
                      progress=lambda v, s: steps.append((v, s)))

    expected = geometry_of(first_scene())
    assert (inputs.vertices, inputs.faces) == (expected["vertices"], expected["faces"])
    assert inputs.object_ids == expected["object_ids"]
    assert inputs.object_face_ranges == expected["object_face_ranges"]
    n = len(BOX_TRIANGLES)
    assert inputs.face_materials == {**dict.fromkeys(range(n), "concrete"), **dict.fromkeys(range(n, 2 * n), "foam")}
    assert inputs.face_scattering == dict.fromkeys(range(n, 2 * n), 0.4)
    assert (inputs.n_material_matched, inputs.n_material_skipped, inputs.units) == (2, 1, "m")
    assert [v for v, _ in steps] == [2, 5, 12] and all(text for _, text in steps)


def test_materials_and_scattering_by_object_id(env):
    env.commit(first_scene())
    inputs = env.load(materials={"panel": "foam"}, scattering={"desk": 0.3})
    start, end = inputs.object_face_ranges["panel"]
    assert inputs.face_materials == {f: "foam" for f in range(start, end + 1)}
    start, end = inputs.object_face_ranges["desk"]
    assert inputs.face_scattering == {f: 0.3 for f in range(start, end + 1)}
    assert env.load(materials={"panel": "foam"}).face_scattering == {}


def test_ids_match_exactly(env):
    """``wall#2`` is an id of its own, not a viewer suffix: when it is gone, ``wall`` does not take its material."""
    env.commit({"wall": ("Wall", "l-ac", box((0, 0, 0), (1, 1, 1)))})
    inputs = env.load(materials={"wall#2": "foam", "WALL": "glass"}, scattering={"wall#2": 0.3})
    assert inputs.face_materials == {} and inputs.face_scattering == {}
    assert (inputs.n_material_matched, inputs.n_material_skipped) == (0, 2)


@pytest.mark.parametrize("layer_name, object_ids_filter, expected", [
    ("acoustics", None, ["room"]),
    ("Acoustics/Panels", None, ["panel"]),
    ("Acoustics", ["desk", "panel", "unknown"], ["panel", "desk"]),
    ("Acoustics", [], list(first_scene())),
])
def test_layer_and_object_filters(env, layer_name, object_ids_filter, expected):
    env.commit(first_scene())
    inputs = env.load(1, layer_name, object_ids_filter, {"room": "concrete"})
    assert inputs.object_ids == list(inputs.object_face_ranges) == expected
    assert len(inputs.faces) == len(expected) * len(BOX_TRIANGLES)
    assert inputs.n_material_matched == ("room" in expected)


def test_nothing_selected_is_an_error(env):
    env.commit(first_scene())
    with pytest.raises(RuntimeError, match="layer 'Ceiling'"):
        env.load(1, "Ceiling")
    with pytest.raises(RuntimeError, match="2 selected objects"):
        env.load(1, "Acoustics", ["x", "y"])


def test_store_refusals_reach_the_caller(two_revisions):
    env = two_revisions
    env.delete_geometry(1)
    with pytest.raises(GeometryDeletedError, match="revision 1"):
        env.load(1)
    with pytest.raises(RevisionNotFoundError):
        env.load(9)
    with pytest.raises(ProjectNotFoundError):
        loader.load_simulation_geometry(OTHER_SPACE, env.project, 2, None, None, {}, store=env.store)


def test_a_worker_builds_and_closes_its_own_store(env, monkeypatch):
    env.commit(first_scene())
    opened = []

    def own_metadata():
        opened.append(MetadataStore(db_path=env.db_path))
        return opened[-1]

    monkeypatch.setattr(loader, "MetadataStore", own_metadata)
    assert env.load(store=None) == env.load()
    with pytest.raises(RevisionNotFoundError):
        env.load(9, store=None)
    assert len(opened) == 2 and all(m._conn is None for m in opened)


# ── impact report ────────────────────────────────────────────────────────


def by_key(report: dict) -> dict[str, dict]:
    return {o["key"]: o for o in report["objects"]}


def test_impact_between_two_revisions(two_revisions):
    env = two_revisions
    report = env.report()
    objects = by_key(report)
    diff = env.store.diff(SPACE, env.project, 1, 2)
    assert set(objects) == {*diff.added, *diff.removed, *diff.changed, *diff.renamed, *diff.relayered}
    assert {k: o["status"] for k, o in objects.items()} == {
        "panel": "changed", "door": "added", "bench": "removed", "desk": "below_tolerance", "lamp": "below_tolerance"}
    assert report["counts"] == {"changed": 1, "added": 1, "removed": 1, "below_tolerance": 2}
    assert (report["from_revision"], report["to_revision"], report["measured"]) == (1, 2, True)

    change = objects["panel"]["change"]
    assert change["kind"] == "moved" and change["moved_m"] == pytest.approx(0.5)
    assert [(o["previous_name"], o["previous_layer"]) for o in map(objects.get, ("panel", "desk", "lamp"))] == [
        (None, None), ("Desk", None), (None, "Furniture")]
    assert objects["desk"]["name"] == "Big desk" and objects["lamp"]["layer"] == "Acoustics"
    assert objects["desk"]["change"] is None  # same mesh: nothing to measure
    assert objects["panel"]["key"] == "panel"
    assert not {"application_id", "raw_ids"} & objects["panel"].keys()  # one id: the object key


OUTSIDE = {"id": "out", "status": "outside"}
IN_PANEL = {"id": "solid", "status": "inside_object", "object_name": "Panel", "object_key": "panel"}


@pytest.mark.parametrize("region, before, after, in_region, placements", [
    (WHOLE_MODEL, (5, 283.28, 240), (5, 283.88, 240), {"panel", "door", "bench"}, [OUTSIDE, IN_PANEL]),
    (ACOUSTICS, (2, 273.2, 240), (4, 279.08, 240), {"panel", "door"}, [OUTSIDE, IN_PANEL]),
    (Region(whole_model=False, ids={"panel", "bench"}, layers=[]), (2, 9.2, 12), (1, 5.2, 0.4), {"panel", "bench"},
     [{"id": "in", "status": "outside"}, OUTSIDE, IN_PANEL]),
])
def test_region_totals_changes_and_placements(two_revisions, region, before, after, in_region, placements):
    """The values are those the report over Speckle versions gave for the same two scenes."""
    points = [{"id": "in", "position": [5, 5, 1.5]}, {"id": "out", "position": [50, 5, 1.5]},
              {"id": "solid", "position": [3, 2.1, 1.5]}]
    report = two_revisions.report(region, points)
    for totals, (count, area, volume) in ((report["region"]["before"], before), (report["region"]["after"], after)):
        assert totals == {"object_count": count, "area_m2": pytest.approx(area),
                          "bounding_volume_m3": pytest.approx(volume)}
    assert report["placements"] == placements
    objects = {k: by_key(report)[k] for k in ("panel", "door", "bench")}
    assert {k: o["status"] for k, o in objects.items()} == {"panel": "changed", "door": "added", "bench": "removed"}
    assert {k for k, o in objects.items() if o["in_region"]} == in_region
    assert objects["panel"]["change"] == {
        "over_tolerance": True, "kind": "moved", "moved_m": pytest.approx(0.5), "extent_change_m": pytest.approx(0),
        "area_change_ratio": pytest.approx(0), "scale": pytest.approx(1), "rotation_deg": pytest.approx(0)}
    assert objects["door"]["change"] is None and objects["bench"]["change"] is None
    ModelRevisionImpactResponse(**report)


def test_object_that_enters_or_leaves_the_region_is_a_change(two_revisions):
    """Its mesh is the same, but the simulated geometry is not."""
    for a, b in ((1, 2), (2, 1)):
        report = two_revisions.report(ACOUSTICS, a=a, b=b)
        lamp = by_key(report)["lamp"]
        assert (lamp["status"], lamp["in_region"], lamp["change"]) == ("changed", True, None)
        assert report["region_counts"]["changed"] == 2  # panel, lamp


def test_renamed_layer_is_reported_for_its_objects(env):
    env.commit(first_scene())
    env.commit(first_scene(), layers=[LAYERS[0], LAYERS[1], ModelLayer(id="l-fur", name="Loose", path="Loose")])
    report = env.report()
    assert {k: o["previous_layer"] for k, o in by_key(report).items()} == {
        "bench": "Furniture", "desk": "Furniture", "lamp": "Furniture"}


def test_region_ids_match_exactly_and_layers_include_sublayers(env):
    scene = {"wall": first_scene()["panel"], "wall#2": first_scene()["desk"]}
    env.commit(scene)
    env.commit({k: (n, layer, (p + 1, t)) for k, (n, layer, (p, t)) in scene.items()})
    in_region = lambda **r: {k for k, o in by_key(env.report(Region(**{  # noqa: E731
        "whole_model": False, "ids": set(), "layers": [], **r}))).items() if o["in_region"]}
    assert in_region(ids={"wall"}) == {"wall"}
    assert in_region(layers=["Acoustics"]) == in_region(layers=["Panels"]) == {"wall"}
    assert in_region(layers=["Acoustics/Panels"]) == {"wall"}


def test_object_without_triangles_counts_as_absent(env):
    empty = (np.zeros((0, 3)), np.zeros((0, 3), dtype=int))
    env.commit({**first_scene(), "note": ("Note", "l-ac", empty)})
    env.commit({**first_scene(), "desk": ("Desk", "l-fur", empty)})
    assert {k: o["status"] for k, o in by_key(env.report()).items()} == {"desk": "removed"}


def test_degraded_report_when_the_older_geometry_was_deleted(two_revisions):
    env = two_revisions
    full = env.report(ACOUSTICS)
    env.delete_geometry(1)
    service = ModelVersionImpactService(model_store=env.store)  # nothing cached
    point = {"id": "r", "position": [50, 5, 1]}
    report = env.report(ACOUSTICS, [point], service=service)
    assert report["measured"] is False
    assert {k: (o["status"], o["in_region"], o["previous_name"], o["previous_layer"])
            for k, o in by_key(report).items()} == {
        k: (o["status"], o["in_region"], o["previous_name"], o["previous_layer"]) for k, o in by_key(full).items()}
    assert all(o["change"] is None for o in report["objects"])
    before, after = report["region"]["before"], report["region"]["after"]
    assert before == {**full["region"]["before"], "area_m2": None}  # count and bounds come from the manifest
    assert after == full["region"]["after"]
    assert report["placements"] == [{"id": "r", "status": "outside"}]  # checked against the newer geometry


def test_geometry_deleted_while_it_is_read_degrades_the_report(two_revisions, monkeypatch):
    env = two_revisions
    read = env.store.read_blobs

    def delete_then_read(space_id, project_id, hashes):
        monkeypatch.setattr(env.store, "read_blobs", read)
        env.store.delete_version(SPACE, env.project, 1)
        return read(space_id, project_id, hashes)

    monkeypatch.setattr(env.store, "read_blobs", delete_then_read)
    report = env.report()
    assert report["measured"] is False and by_key(report)["panel"]["status"] == "changed"


def test_report_towards_a_deleted_geometry_checks_no_placement(two_revisions):
    env = two_revisions
    env.delete_geometry(1)
    report = env.report(a=2, b=1, points=[{"id": "r", "position": [50, 5, 1]}])
    assert report["measured"] is False and report["placements"] is None


def test_impact_refuses_a_foreign_space_also_when_cached(two_revisions):
    env = two_revisions
    env.report()
    with pytest.raises(ProjectNotFoundError):
        env.report(space=OTHER_SPACE)
    with pytest.raises(RevisionNotFoundError):
        env.report(b=9)


def test_statistics_are_read_once_per_revision(two_revisions, monkeypatch):
    env, reads = two_revisions, []
    read = env.store.read_geometry
    monkeypatch.setattr(env.store, "read_geometry", lambda *a, **k: reads.append(a[2]) or read(*a, **k))
    env.report()
    env.report(ACOUSTICS)
    assert reads == [1, 2]


def test_a_mesh_is_measured_once_for_all_revisions(two_revisions, monkeypatch):
    env, measured = two_revisions, []
    measure = model_version_stats._measure
    monkeypatch.setattr(model_version_stats, "_measure", lambda obj, *a: measured.append(obj.key) or measure(obj, *a))
    report = env.report()
    assert sorted(measured) == sorted([*first_scene(), "panel", "door"])  # only those with a new mesh again
    assert report["region"]["after"]["area_m2"] == env.report(a=2, b=2)["region"]["before"]["area_m2"]
    fresh = ModelVersionImpactService(model_store=env.store)
    assert env.report(a=2, b=1, service=fresh)["region"]["before"] == report["region"]["after"]
