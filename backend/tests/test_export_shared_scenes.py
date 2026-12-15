"""Pure parts of scripts/export_shared_scenes.py: scene id collection, coverage,
mesh statistics and the share-view version decision (no network, no Speckle)."""
import importlib.util
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "export_shared_scenes.py"
_spec = importlib.util.spec_from_file_location("export_shared_scenes", _SCRIPT)
ex = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ex)

WALL = "a" * 32
FLOOR = "b" * 32
FLOOR_MESH = "c" * 32
MISSING = "d" * 32
WALL_GUID = "12345678-1234-1234-1234-123456789abc"
SIM_RUN = "87654321-4321-4321-4321-cba987654321"


def _scene():
    return {
        "project_id": "p1",
        "version_id": "v1",
        "acoustic_region": {"geometry_ids": [WALL, FLOOR_MESH], "node_ids": [f"{WALL}#2"]},
        "grid_listeners": [{"id": "g1", "selectedObjectIds": [FLOOR]}],
        "receivers": [{"id": "r1", "position": [1, 2, 3]}],
        "simulation_configs": [{
            "current_simulation_id": SIM_RUN,
            "speckle_geometry_object_ids": [WALL, FLOOR],
            "speckle_material_assignments": {WALL: "concrete", WALL_GUID: "concrete"},
            "speckle_scattering_assignments": {MISSING: 0.1},
            "saved_object_visibility": {"hidden_ids": [FLOOR], "isolated_ids": [], "excluded_ids": []},
        }],
    }


def _objects():
    return [
        {"id": "root", "role": "container", "applicationId": None},
        {"id": WALL, "role": "mesh", "applicationId": WALL_GUID},
        {"id": FLOOR, "role": "object", "applicationId": None, "display_mesh_ids": [FLOOR_MESH]},
        {"id": FLOOR_MESH, "role": "display_mesh", "applicationId": None, "owner_ids": [FLOOR]},
    ]


def test_collect_known_fields_and_other_id_like_values():
    refs, other = ex.collect_scene_references(_scene())
    assert refs[WALL] == {
        "acoustic_region.geometry_ids[]",
        "simulation_configs[].speckle_geometry_object_ids[]",
        "simulation_configs[].speckle_material_assignments.<key>",
    }
    assert refs[f"{WALL}#2"] == {"acoustic_region.node_ids[]"}
    assert refs[FLOOR] == {
        "grid_listeners[].selectedObjectIds[]",
        "simulation_configs[].speckle_geometry_object_ids[]",
        "simulation_configs[].saved_object_visibility.hidden_ids[]",
    }
    assert WALL_GUID in refs and MISSING in refs
    # A run id is id-shaped but not an object field: reported apart, not as a reference.
    assert SIM_RUN not in refs
    assert other == {"simulation_configs[].current_simulation_id": [SIM_RUN]}


def test_coverage_matches_ids_mesh_ids_guids_and_suffixes():
    refs, other = ex.collect_scene_references(_scene())
    cov = ex.build_coverage(refs, other, _objects())
    ids = cov["ids"]
    assert ids[WALL]["match"] == "speckle_id" and ids[WALL]["application_id"] == WALL_GUID
    assert ids[f"{WALL}#2"]["found"] and ids[f"{WALL}#2"]["object_id"] == WALL
    assert ids[FLOOR_MESH]["match"] == "display_mesh_id" and ids[FLOOR_MESH]["object_id"] == FLOOR
    assert ids[WALL_GUID]["match"] == "application_id" and ids[WALL_GUID]["object_id"] == WALL
    assert not ids[MISSING]["found"]
    # WALL and WALL#2 count once; referenced = WALL, FLOOR, FLOOR_MESH, WALL_GUID, MISSING.
    assert cov["totals"] == {"referenced": 5, "found": 4, "with_guid": 2}
    assert cov["fields"]["simulation_configs[].speckle_scattering_assignments.<key>"] == {
        "referenced": 1, "found": 0, "with_guid": 0}
    assert cov["other_id_like_fields"]["simulation_configs[].current_simulation_id"] == {
        "count": 1, "match_model": 0}


def test_mesh_stats_scales_and_counts_polygons():
    # A unit quad (one 4-gon) plus one legacy-encoded triangle (n = 0), in mm.
    vertices = [0, 0, 0, 1000, 0, 0, 1000, 2000, 0, 0, 2000, 500]
    faces = [4, 0, 1, 2, 3, 0, 0, 1, 2]
    stats = ex.mesh_stats(vertices, faces, 0.001)
    assert stats["vertex_count"] == 4 and stats["face_count"] == 2
    assert stats["bbox_min"] == [0.0, 0.0, 0.0]
    assert stats["bbox_max"] == [1.0, 2.0, 0.5]
    assert stats["centroid"] == pytest.approx([0.5, 1.0, 0.125])


def test_merge_stats_union_box_and_weighted_centroid():
    a = ex.mesh_stats([0, 0, 0, 2, 0, 0], [], 1.0)
    b = ex.mesh_stats([10, 10, 10], [], 1.0)
    merged = ex.merge_stats([a, b])
    assert merged["vertex_count"] == 3
    assert merged["bbox_min"] == [0.0, 0.0, 0.0] and merged["bbox_max"] == [10.0, 10.0, 10.0]
    assert merged["centroid"] == pytest.approx([4.0, 10 / 3, 10 / 3])


def test_viewer_version_is_latest_and_reports_heal_reason():
    versions = [
        {"id": "v3", "referenced_object": "o3", "source_application": "soundisblue", "message": "copy"},
        {"id": "v2", "referenced_object": "bundle.p.m.v2", "source_application": "obj-rhino-converter"},
    ]
    decision = ex.viewer_version(versions, ("soundisblue",), ("obj-rhino-converter",), "[geo]", "[units]")
    assert decision["version"]["id"] == "v3"
    assert decision["original_source_application"] == "obj-rhino-converter"
    assert decision["bundle_version_id"] == "v2"
    assert "displayValue" in decision["ensure_model_ready_would_heal"]

    versions[0]["message"] = "copy [geo] [units]"
    decision = ex.viewer_version(versions, ("soundisblue",), ("obj-rhino-converter",), "[geo]", "[units]")
    assert decision["ensure_model_ready_would_heal"] is None


def test_walk_objects_layers_owners_and_shared_display_meshes():
    from specklepy.objects import Base
    from specklepy.objects.geometry import Mesh

    def mesh(mesh_id):
        m = Mesh(vertices=[0, 0, 0, 1000, 0, 0, 0, 1000, 0], faces=[3, 0, 1, 2], units="mm")
        m.id = mesh_id
        return m

    def base(**members):
        b = Base()
        for key, value in members.items():
            setattr(b, key, value)
        return b

    # Two owners share one mesh id, received as two separate Python objects.
    layer = base(id="layer", name="Acoustics", elements=[
        base(id=WALL, applicationId=WALL_GUID, displayValue=[mesh(FLOOR_MESH)]),
        base(id=FLOOR, displayValue=[mesh(FLOOR_MESH)]),
    ])
    root = base(id="root", name="Model", elements=[layer], units="m")
    lines = {o["id"]: o for o in ex.walk_objects(root, "m")}
    assert lines["layer"]["role"] == "container" and lines["layer"]["layer"] == "Model::Acoustics"
    assert lines[WALL]["parent_id"] == "layer" and lines[WALL]["layer"] == "Model::Acoustics"
    assert lines[WALL]["display_mesh_ids"] == [FLOOR_MESH] and lines[FLOOR]["display_mesh_ids"] == [FLOOR_MESH]
    assert lines[FLOOR_MESH]["role"] == "display_mesh" and lines[FLOOR_MESH]["owner_ids"] == [WALL, FLOOR]
    assert lines[WALL]["bbox_max"] == [1.0, 1.0, 0.0] and lines[WALL]["face_count"] == 1


def test_created_by_is_hashed():
    assert ex.hash_value("someone@example.com") != "someone@example.com"
    assert len(ex.hash_value("x")) == 64 and ex.hash_value(None) is None
