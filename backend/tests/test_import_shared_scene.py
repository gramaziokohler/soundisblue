# backend/tests/test_import_shared_scene.py
"""Old shared scenes (Speckle model, workspace) become projects that their old link opens.

A tiny invented share export and old scene folder in tmp_path; no network, no Redis.
"""

import hashlib
import json
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from config.constants import MODEL_DEFAULT_LAYER, MODEL_REVISION_NOT_IN_PROJECT, MODEL_TREE_ROOT_ID_PREFIX
from models.schemas import SoundscapeData
from services import paths
from services.metadata_store import MetadataStore, user_hash_for_email
from services.model_import.stable_ids import layer_id
from services.project_scene_service import ProjectSceneService
from services.share_filter import filter_soundscape
from services.shared_scene_convert import (
    ObjectIds,
    ShareExport,
    build_model,
    convert_scene,
    derived_object_id,
    dropped_fields,
)
from services.shared_scene_import import describe, import_shared_scene
from tests.test_share_routes import Env, Owner


def hx(n: int) -> str:
    return f"{n:032x}"


WS = "fef22205-2971-4dc6-b9c6-de5b1e0a2836"
MODEL = "d6aae1de14"
SHARE = "OldShare_0123456789abc"
ROOT, ACOUSTICS, WALLS, PAINT, PROXY = hx(0x100), hx(0x101), hx(0x102), hx(0x103), hx(0x104)
A, B, C, E, F = hx(0xA1), hx(0xB1), hx(0xC1), hx(0xE1), hx(0xF1)  # F: an object without geometry
MA, MS, ME = hx(0xD1), hx(0xD5), hx(0xDE)  # display meshes; MS is shown by B and C
GA, GB, GC = (f"{n:08x}-0000-4000-8000-00000000000{n}" for n in (1, 2, 3))
UNKNOWN = hx(0x999)
ROOT_NAME = "Received model"
BOX_A, BOX_MA, BOX_S, BOX_C = ({"min_bounds": [n, 0, 0], "max_bounds": [n + 1, 1, 1]} for n in (0, 1, 2, 3))
ANALYSIS_ID = "3f2b1c4d-0000-4000-8000-000000000abc"


def lines() -> list[dict]:
    def obj(sid, app, layer, meshes):
        return {"id": sid, "applicationId": app, "name": "Brep", "layer": layer, "role": "object",
                "speckle_type": "Objects.Data.DataObject", "parent_id": ACOUSTICS, "display_mesh_ids": meshes}

    def mesh(mid, owners):
        return {"id": mid, "applicationId": None, "role": "display_mesh", "owner_ids": owners,
                "speckle_type": "Objects.Geometry.Mesh"}

    collection = "Speckle.Core.Models.Collections.Collection"
    return [
        {"id": ROOT, "applicationId": "artifact-root", "name": ROOT_NAME, "layer": ROOT_NAME, "role": "container",
         "speckle_type": collection, "parent_id": None},
        {"id": ACOUSTICS, "applicationId": "coll-0", "name": "Acoustics", "layer": f"{ROOT_NAME}::Acoustics",
         "role": "container", "speckle_type": collection, "parent_id": ROOT},
        {"id": WALLS, "applicationId": "coll-1", "name": "Walls", "layer": f"{ROOT_NAME}::Acoustics::Walls",
         "role": "container", "speckle_type": collection, "parent_id": ACOUSTICS},
        {"id": PROXY, "applicationId": "mat-1", "name": None, "layer": ROOT_NAME, "role": "other",
         "speckle_type": "Objects.Other.RenderMaterialProxy", "parent_id": ROOT},
        {"id": PAINT, "applicationId": "mat-1", "name": "Paint", "layer": f"{ROOT_NAME}::Paint", "role": "container",
         "speckle_type": "Objects.Other.RenderMaterial", "parent_id": PROXY},
        obj(A, GA, f"{ROOT_NAME}::Acoustics::Walls", [MA]),
        obj(B, GB.upper(), f"{ROOT_NAME}::Acoustics", [MS]),
        obj(C, GC, f"{ROOT_NAME}::Acoustics", [MS]),
        obj(E, None, ROOT_NAME, [ME]),
        obj(F, None, f"{ROOT_NAME}::Acoustics", []),
        mesh(MA, [A]), mesh(MS, [B, C]), mesh(ME, [E]),
    ]


def geometry() -> dict:
    triangle = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float64)
    vertices = np.concatenate([triangle, triangle + 2, triangle + 2, triangle + 5])  # B and C coincide
    return {
        "vertices": vertices,
        "faces": np.arange(12, dtype=np.int64).reshape(4, 3),
        "object_ids": np.array([A, B, C, E]),
        "object_names": np.array(["Wall", "Seat", "Seat copy", "Floor"]),
        "object_application_ids": np.array([GA, GB.upper(), GC, ""]),
        "object_layers": np.array([f"{ROOT_NAME}::Acoustics::Walls", f"{ROOT_NAME}::Acoustics",
                                   f"{ROOT_NAME}::Acoustics", ROOT_NAME]),
        "object_face_ranges": np.array([[0, 0], [1, 1], [2, 2], [3, 3]], dtype=np.int64),
        "units": np.asarray("m"),
    }


def share_json() -> dict:
    return {
        "share": {"share_id": SHARE, "workspace_id": WS, "model_id": MODEL, "created_at": "2026-10-27T17:58:16+00:00"},
        "scene": {"version_id": "v2"},
        "model": {"name": "Sample_model_1"},
        "loaded_version": {"id": "v2"},
    }


def export() -> ShareExport:
    return ShareExport(share=share_json(), lines=lines(), geometry=geometry())


def ir(name: str) -> dict:
    return {"id": name, "url": f"/soundscapes/{WS}/{MODEL}/ir_files/{name}", "filename": name, "name": name,
            "format": "mono", "channels": 1, "original_channels": 1, "sample_rate": 48000, "duration": 1.0,
            "file_size": 10}


def old_scene() -> dict:
    return {
        "version": "1.0", "model_id": MODEL, "model_name": MODEL, "project_id": "b1dcc731a1", "version_id": "v2",
        "auth_token": "SPECKLE-TOKEN", "created_at": "2026-12-06T20:50:19.963Z",
        "acoustic_region": {"node_ids": [ACOUSTICS, UNKNOWN], "node_names": ["Acoustics", "Gone"],
                            "geometry_ids": [MA, B, GC.upper(), UNKNOWN], "is_whole_model": False},
        "analysis_state": {"configs": [{
            "type": "text", "scene_id": "s1", "textInput": "a hall",
            "imageUrl": f"/soundscapes/{WS}/{MODEL}/audio/img.png", "debug": f"saved by {WS}", "pickedObject": A,
            # Each list: a Speckle object id, a display mesh id, a GUID, a node (layer) id and an unknown id.
            "foleyResult": {"scenarios": [{"sound_events": [
                {"soundName": "steps", "objectsInvolved": [E, ME, GB.upper(), WALLS, UNKNOWN]}]}]},
            # As the old analyses wrote them: an object's own key without bounds, its display mesh's with.
            "analysisResult": {"architecturalObjects": [
                {"name": "Seats", "object_ids": {
                    A: {}, MA: BOX_MA, MS: BOX_S, f"{MS}#1": BOX_C, GC.upper(): {}, ACOUSTICS: BOX_S, UNKNOWN: BOX_S}},
                {"name": "Seat", "object_ids": {B: BOX_A, MS: BOX_S}},
            ]},
        }]},
        "sound_configs": [{
            "index": 0, "config_id": "c0", "prompt": "hum", "parent_usage_original_index": 0, "entity_node_id": GA,
            "entity_node_ids": [GA, UNKNOWN, f"{MS}#1"], "entity_indices": [0, 1, 2],
            "entity_meta": [{"name": "Wall"}, {"name": "Gone"}, {"name": "Seat copy"}],
            "scenario_source": {"scenarioId": "sc1", "objectsInvolved": [B, f"{MS}#1", GA.upper(), ACOUSTICS, UNKNOWN,
                                                                         MA]},
        }],
        "sound_events": [{"id": "e0", "config_id": "c0", "prompt_index": 0, "audio_filename": "a0.wav",
                          "position": [0, 0, 0], "entity_node_id": MA}],
        # Keyed "<sound id>-<iteration>"; entityIndex is the position in the card's linked entities.
        "iteration_links": {
            "e0-0": {"variantIndex": 1, "entityNodeId": A, "entityPosition": [1, 2, 3], "entityIndex": 0,
                     "objectRef": MA},
            "e0-1": {"entityNodeId": f"{MS}#1", "entityPosition": [4, 5, 6], "entityIndex": 2, "objectRef": B},
            "e0-2": {"entityNodeId": GA.upper(), "entityIndex": 0},
            "e0-3": {"variantIndex": 2, "entityNodeId": ACOUSTICS, "entityPosition": [0, 0, 0], "entityIndex": 1},
            "e0-4": {"entityNodeId": UNKNOWN, "entityPosition": [0, 0, 0], "entityIndex": 1},
            "e0-5": {"variantIndex": 0, "entityIndex": 2, "entityPosition": [4, 5, 6]},
            "e0-6": {"variantIndex": 1},
            "e0-7": {"entityIndex": 1, "entityPosition": [0, 0, 0]},  # the card's entity 1 is unknown: dropped
        },
        "receivers": [{"id": "r1", "name": "L1", "position": [0, 0, 1]}],
        "grid_listeners": [{"id": "g1", "name": "G", "xSpacing": 1, "ySpacing": 1, "zOffset": 1,
                            "selectedObjectIds": [MA]}],
        "simulation_configs": [
            {"id": "sim-1", "display_name": "Rays", "type": "pyroomacoustics", "current_simulation_id": "run1",
             "simulated_version_id": "v2",
             "speckle_material_assignments": {
                 MS: "plywood", f"{MS}#1": "marble", GB: "plywood", GC: "marble", A: "concrete", MA: "glass",
                 E: "carpet", UNKNOWN: "x"},
             "speckle_scattering_assignments": {MA: 0.3},
             "speckle_geometry_object_ids": [MS, f"{MS}#1", MA, ME],
             "speckle_acoustic_selection": {"node_ids": [ROOT], "node_names": [ROOT_NAME], "geometry_ids": [A]},
             "saved_object_visibility": {"hidden_ids": [MA], "isolated_ids": [], "excluded_ids": [ACOUSTICS]},
             "source_receiver_ir_mapping": {"p0": {"r1": ir("ir1.wav")}},
             "simulation_positions": {"grid_listeners": [{"id": "g1", "selectedObjectIds": [f"{MS}#1"]}]}},
            {"id": "sim-2", "display_name": "Wave", "type": "pffdtd", "current_simulation_id": "run2",
             "simulated_version_id": "v1"},
            {"id": "sim-3", "display_name": "Room", "type": "resonance"},
        ],
        "share_config": {"sceneIds": ["s1"], "simulationIds": ["sim-1"], "listenerIds": ["r1", "g1"], "links": []},
    }


# ── ids ──────────────────────────────────────────────────────────────────
@pytest.fixture
def built():
    return build_model(export(), "Sample_model_1")


def test_objects_keep_their_guid_and_an_object_without_one_gets_a_derived_id(built):
    objects = {o.id: o for o in built.model.objects}
    assert set(objects) == {GA, GB, GC, derived_object_id(E)}
    assert built.report.n_without_guid == 1
    assert objects[GA].name == "Wall" and objects[GA].layer == layer_id("Acoustics/Walls")
    assert objects[derived_object_id(E)].layer == layer_id(MODEL_DEFAULT_LAYER)
    assert objects[GB].mesh == objects[GC].mesh  # the shared display mesh is stored once
    layers = {layer.path: layer for layer in built.model.layers}
    assert set(layers) == {"Acoustics", "Acoustics/Walls", MODEL_DEFAULT_LAYER}  # no root, no render material
    assert layers["Acoustics/Walls"].parent == layer_id("Acoustics")
    assert built.model.source.kind == "import" and built.model.source.format == "speckle"
    assert built.model.source.file_name == "Sample_model_1" and built.model.source.up_axis == "z"


def test_old_ids_resolve_to_manifest_ids(built):
    ids: ObjectIds = built.ids
    project_id = "0123456789abcdef"

    def resolve(raw, nodes=False):
        return ids.resolve(raw, project_id, nodes=nodes).ids

    assert resolve(A) == [GA] and resolve(f"{A}#3") == [GA]
    assert resolve(GB) == [GB] and resolve(GC.upper()) == [GC]
    assert resolve(MA) == [GA]
    # The viewer names the first owner's node by the bare mesh id and the second one's "<mesh>#<n>".
    assert resolve(MS) == [GB] and resolve(f"{MS}#7") == [GC]
    assert resolve(ME) == [derived_object_id(E)]
    assert resolve(F) == [] and resolve(UNKNOWN) == [] and resolve("not an id") == []
    assert resolve(ACOUSTICS) == [] and resolve(ACOUSTICS, nodes=True) == [layer_id("Acoustics")]
    assert resolve(ROOT, nodes=True) == [f"{MODEL_TREE_ROOT_ID_PREFIX}{project_id}"]
    assert resolve(PAINT, nodes=True) == []


# ── scene ────────────────────────────────────────────────────────────────
NEW_SPACE, NEW_PROJECT = "a" * 32, "0123456789abcdef"


def converted(built):
    return convert_scene(old_scene(), built.ids, project_id=NEW_PROJECT, space_id=NEW_SPACE, name="Sample_model_1",
                         workspace_id=WS, model_id=MODEL, loaded_version_id="v2")


def test_scene_ids_are_rewritten_and_unknown_ones_dropped(built):
    scene, report = converted(built)
    sim = scene["simulation_configs"][0]
    # Own ids win over display mesh ids: A is concrete although its mesh MA was glass.
    assert sim["speckle_material_assignments"] == {
        GB: "plywood", GC: "marble", GA: "concrete", derived_object_id(E): "carpet"}
    assert sim["speckle_scattering_assignments"] == {GA: 0.3}
    assert sim["speckle_geometry_object_ids"] == [GB, GC, GA, derived_object_id(E)]
    assert sim["speckle_acoustic_selection"]["node_ids"] == [f"{MODEL_TREE_ROOT_ID_PREFIX}{NEW_PROJECT}"]
    assert sim["saved_object_visibility"] == {"hidden_ids": [GA], "isolated_ids": [], "excluded_ids": []}
    assert sim["simulation_positions"]["grid_listeners"][0]["selectedObjectIds"] == [GC]
    region = scene["acoustic_region"]
    assert region["node_ids"] == [layer_id("Acoustics")] and region["node_names"] == ["Acoustics"]
    assert region["geometry_ids"] == [GA, GB, GC]
    assert scene["grid_listeners"][0]["selectedObjectIds"] == [GA]
    card = scene["sound_configs"][0]
    assert card["entity_node_ids"] == [GA, GC] and card["entity_indices"] == [0, 2]
    assert [m["name"] for m in card["entity_meta"]] == ["Wall", "Seat copy"]
    assert card["entity_node_id"] == GA and scene["sound_events"][0]["entity_node_id"] == GA

    assert report.dropped == {
        "acoustic_region.node_ids[]": 1, "acoustic_region.geometry_ids[]": 1,
        "sound_configs[].entity_node_ids[]": 1,
        "simulation_configs[].speckle_material_assignments.<key>": 1,
        "simulation_configs[].saved_object_visibility.excluded_ids[]": 1,
        **NEW_FIELDS_DROPPED,
    }
    assert report.kept_old_ids == NEW_FIELDS_KEPT
    assert report.conflicts == {"simulation_configs[].speckle_material_assignments.<key>": 1}
    assert report.rewritten["simulation_configs[].speckle_material_assignments.<key>"] == 7
    assert report.not_converted == {"analysis_state.configs[].pickedObject": 1, "iteration_links.*.objectRef": 2}


OBJECT_IDS_PATH = "analysis_state.configs[].analysisResult.architecturalObjects[].object_ids.<key>"
# One node (layer) id and one unknown id in each list or dict; the link to a layer is no link to an object.
NEW_FIELDS_DROPPED = {"iteration_links.*.entityNodeId": 2, "iteration_links.*.entityIndex": 1}
# The objects a scenario or an analysis group names keep what does not resolve: a group's box is a coordinate, and
# an entry the model does not have is what the app meets for a deleted object.
NEW_FIELDS_KEPT = {
    "sound_configs[].scenario_source.objectsInvolved[]": 2,
    "analysis_state.configs[].foleyResult.scenarios[].sound_events[].objectsInvolved[]": 2,
    OBJECT_IDS_PATH: 2,
}


def test_sound_links_and_analysis_object_ids_are_rewritten(built):
    scene, _ = converted(built)
    card = scene["sound_configs"][0]
    assert card["entity_node_ids"] == [GA, GC]
    # Speckle object id, display mesh id, GUID; the layer and the unknown id stay as they were, the repeat goes.
    assert card["scenario_source"]["objectsInvolved"] == [GB, GC, GA, ACOUSTICS, UNKNOWN]
    assert card["scenario_source"]["scenarioId"] == "sc1"
    analysis = scene["analysis_state"]["configs"][0]
    events = analysis["foleyResult"]["scenarios"][0]["sound_events"]
    assert events[0]["objectsInvolved"] == [derived_object_id(E), GB, WALLS, UNKNOWN]
    assert events[0]["soundName"] == "steps"
    # Two keys on one object: the box of both (the app and the generation take the union box of a group), so an
    # object's key without bounds takes its display mesh's. A key that names nothing of the model keeps its box.
    groups = analysis["analysisResult"]["architecturalObjects"]
    assert groups[0]["object_ids"] == {GA: BOX_MA, GB: BOX_S, GC: BOX_C, ACOUSTICS: BOX_S, UNKNOWN: BOX_S}
    assert groups[1]["object_ids"] == {GB: {"min_bounds": [0, 0, 0], "max_bounds": [3, 1, 1]}}

    # A link names the object and its position in the card's entities ([GA, GC] now); one that names nothing of
    # the model is no link any more (its variant stays), and one left with nothing goes.
    assert scene["iteration_links"] == {
        "e0-0": {"variantIndex": 1, "entityNodeId": GA, "entityPosition": [1, 2, 3], "entityIndex": 0,
                 "objectRef": MA},
        "e0-1": {"entityNodeId": GC, "entityPosition": [4, 5, 6], "entityIndex": 1, "objectRef": B},
        "e0-2": {"entityNodeId": GA, "entityIndex": 0},
        "e0-3": {"variantIndex": 2},
        "e0-5": {"variantIndex": 0, "entityIndex": 1, "entityPosition": [4, 5, 6]},
        "e0-6": {"variantIndex": 1},
    }
    SoundscapeData.model_validate(scene)


def test_scene_is_a_current_scene_of_revision_one(built):
    scene, report = converted(built)
    data = SoundscapeData.model_validate(scene)
    assert data.project_id == NEW_PROJECT and data.model_name == "Sample_model_1" and data.model_revision == 1
    assert [s.simulated_revision for s in data.simulation_configs] == [1, MODEL_REVISION_NOT_IN_PROJECT, None]
    for key in ("auth_token", "version_id", "model_id"):
        assert key not in scene
    assert "simulated_version_id" not in scene["simulation_configs"][0]
    ir_url = scene["simulation_configs"][0]["source_receiver_ir_mapping"]["p0"]["r1"]["url"]
    assert ir_url == f"/project-files/{NEW_SPACE}/{NEW_PROJECT}/ir_files/ir1.wav"
    card = scene["analysis_state"]["configs"][0]
    assert card["imageUrl"] == f"/project-files/{NEW_SPACE}/{NEW_PROJECT}/audio/img.png" and card["debug"] == ""
    assert report.urls_rewritten == 2 and report.texts_emptied == 1
    assert (report.simulations_on_loaded, report.simulations_outdated, report.simulations_unknown) == (1, 1, 1)
    assert set(report.removed_fields) == {"auth_token", "version_id", "model_id",
                                          "simulation_configs[].simulated_version_id"}
    filter_soundscape(data.model_dump())  # the share view can serve it


def test_a_node_id_of_another_version_finds_its_layer_by_name(built):
    old = hx(0x777)  # a layer collection of an older version: not in the export
    scene = {"acoustic_region": {"node_ids": [old, old, UNKNOWN, hx(0x778)],
                                 "node_names": ["Walls", "Acoustics::Walls", "Gone", ROOT_NAME],
                                 "geometry_ids": [A], "is_whole_model": False}}
    out, report = convert_scene(scene, built.ids, project_id=NEW_PROJECT, space_id=NEW_SPACE, name="Sample_model_1",
                                workspace_id=WS, model_id=MODEL, loaded_version_id="v2")
    region = out["acoustic_region"]
    # By name, by full path (the same layer: kept once), nothing, the old root's name.
    assert region["node_ids"] == [layer_id("Acoustics/Walls"), f"{MODEL_TREE_ROOT_ID_PREFIX}{NEW_PROJECT}"]
    assert region["node_names"] == ["Walls", ROOT_NAME]
    path = "acoustic_region.node_ids[]"
    assert (report.nodes_by_id[path], report.nodes_by_name[path], report.dropped[path]) == (0, 3, 1)


def test_dropped_fields_lists_what_the_schema_does_not_keep():
    before = {"a": 1, "gone": 2, "items": [{"keep": 1, "extra": 2}], "nested": {"x": 1, "y": 2}}
    after = {"a": 1, "items": [{"keep": 1}], "nested": {"x": 1}, "added": 3}
    assert dropped_fields(before, after) == ["gone", "items[].extra", "nested.y"]


# ── the whole import ─────────────────────────────────────────────────────
class World:
    """An old app.db with its share, an old scene folder and the share's export, all in tmp_path."""

    def __init__(self, env: Env, tmp_path: Path, owner_email: str, created_by: str):
        self.env, self.data = env, tmp_path
        self.export_dir = tmp_path / "share_export"
        folder = self.export_dir / SHARE
        (folder / "geometry").mkdir(parents=True)
        (folder / "share.json").write_text(json.dumps(share_json()), encoding="utf-8")
        (folder / "objects.jsonl").write_text("".join(json.dumps(line) + "\n" for line in lines()), encoding="utf-8")
        np.savez_compressed(folder / "geometry" / "model.npz", **geometry())

        self.scene_dir = tmp_path / "soundscapes" / WS / MODEL
        files = {
            "soundscape.json": json.dumps(old_scene()), "audio/a0.wav": "RIFF-a0", "audio/img.png": "PNG",
            "ir_files/ir1.wav": "RIFF-ir1",
            f"analysis/analysis_{ANALYSIS_ID}.json": json.dumps({"origin": f"/x/{WS}/y", "objects": [
                {"name": "Seats", "object_ids": {MS: BOX_S, f"{MS}#1": BOX_C, UNKNOWN: BOX_A}}]}),
            "simulation_run1_results.json": json.dumps({
                "results": [{"receiver_id": "r1", "t30": 1.2, "scattering_per_object": {A: 0.1, MA: 0.1}}],
                "geometry_diagnostics": {"stats": {"dropped_unassigned_objects": [E]}}}),
            # Copied as they are: an id field that the scene's conversion knows is counted here all the same.
            "pffdtd_run2_results.json": json.dumps({"results": [], "dropped": [MA, UNKNOWN],
                                                    "geometry_diagnostics": {"issues": [{"object_ids": [A]}]}}),
            "analysis/analysis_bad.json": "{",
            "grid_heatmaps/run1/grid_g1_heatmap.json": "{}", "notes.txt": "not part of a scene",
        }
        for name, text in files.items():
            (self.scene_dir / name).parent.mkdir(parents=True, exist_ok=True)
            (self.scene_dir / name).write_text(text, encoding="utf-8")

        self.owner_hash = user_hash_for_email(owner_email)
        with sqlite3.connect(tmp_path / "app.db") as db:
            db.execute("INSERT INTO workspaces (id, owner_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                       (WS, self.owner_hash, "ws", "t", "t"))
            db.execute("INSERT INTO model_shares (share_id, workspace_id, model_id, created_by, created_at) "
                       "VALUES (?, ?, ?, ?, ?)", (SHARE, WS, MODEL, created_by, "2026-10-27T17:58:16+00:00"))

    def run(self, **options):
        return import_shared_scene(
            self.env.metadata, self.env.store, share_id=SHARE, export_dir=self.export_dir, data_dir=self.data,
            **options)

    def archive_digest(self) -> str:
        digest = hashlib.sha256()
        for path in sorted(self.scene_dir.rglob("*")):
            digest.update(path.relative_to(self.scene_dir).as_posix().encode())
            if path.is_file():
                digest.update(path.read_bytes())
                digest.update(str(path.stat().st_mtime_ns).encode())
        return digest.hexdigest()

    def projects(self) -> list:
        with sqlite3.connect(self.data / "app.db") as db:
            return db.execute("SELECT project_id, space_id FROM projects").fetchall()


@pytest.fixture
def world(env, alice, tmp_path):
    return World(env, tmp_path, "anon+alice@local", user_hash_for_email("anon+alice@local"))


@pytest.fixture
def alice(env):
    return Owner(env, "alice")


@pytest.fixture
def bob(env):
    return Owner(env, "bob")


@pytest.fixture
def env(tmp_path, monkeypatch):
    import middleware.session as session
    from services import share_service as share_module

    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(share_module, "TEMP_SIMULATIONS_DIR", str(tmp_path / "simulations"))
    monkeypatch.setattr(session, "cf_configured", lambda: False)
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
    env = Env(tmp_path)
    monkeypatch.setattr(session, "metadata_store", env.metadata)
    yield env
    env.metadata.close()


def test_the_old_link_opens_the_new_project(env, world, alice, bob):
    before = world.archive_digest()
    report = world.run()
    assert report.status == "imported", report.message
    project_id = report.project_id
    assert report.urls == (f"/share/{SHARE}", f"/app?project={project_id}")
    assert (report.n_objects, report.n_without_guid) == (4, 1)
    assert report.files_copied == 8 and report.files_skipped == ["notes.txt"] and report.bytes_copied > 0
    assert report.ids_left_in_files == {
        "pffdtd_run2_results.json: dropped[]": 1,
        "pffdtd_run2_results.json: geometry_diagnostics.issues[].object_ids[]": 1,
        "simulation_run1_results.json: results[].scattering_per_object.<key>": 2,
        "simulation_run1_results.json: geometry_diagnostics.stats.dropped_unassigned_objects[]": 1,
    }
    assert report.files_unreadable == ["analysis/analysis_bad.json"]
    assert report.conversion.dropped["analysis/analysis_*.json: objects[].object_ids.<key>"] == 0
    assert report.conversion.kept_old_ids["analysis/analysis_*.json: objects[].object_ids.<key>"] == 1
    assert report.conversion.rewritten["analysis/analysis_*.json: objects[].object_ids.<key>"] == 2
    lines = describe(report).splitlines()
    assert "    dropped    2  iteration_links.*.entityNodeId" in lines
    assert ("    left as is  2  iteration_links.*.objectRef (model ids in a field this script does not know)"
            in lines)
    assert not any("e0-" in line for line in lines)

    assert [p["project_id"] for p in env.metadata.list_projects(alice.space)] == [project_id]
    alice.call("GET", project_id)
    bob.call("GET", project_id, status=404)
    assert env.metadata.list_projects(bob.space) == []

    payload = env.get(SHARE).json()
    assert payload["project"] == {"project_id": project_id, "name": "Sample_model_1", "model_revision": 1}
    manifest = env.get(SHARE, "/model").json()
    manifest_ids = {o["id"] for o in manifest["objects"]} | {layer["id"] for layer in manifest["layers"]}
    assert len(manifest["objects"]) == 4
    env.meshes(SHARE, sorted({o["mesh"] for o in manifest["objects"]}))
    assert env.get(SHARE, "/audio/a0.wav").content == b"RIFF-a0"
    assert env.get(SHARE, "/ir/ir1.wav").content == b"RIFF-ir1"
    assert env.get(SHARE, "/results/run1").json()["results"][0]["t30"] == 1.2
    env.get(SHARE, "/results/run2", 404)  # not shared

    scene = ProjectSceneService(env.metadata).read(alice.space, project_id)
    assert scene is not None and scene.model_revision == 1
    assert set(scene.simulation_configs[0].speckle_material_assignments) <= manifest_ids
    folder = paths.project_dir(alice.space, project_id)
    assert (folder / "grid_heatmaps" / "run1" / "grid_g1_heatmap.json").is_file()
    analysis = json.loads((folder / "analysis" / f"analysis_{ANALYSIS_ID}.json").read_text(encoding="utf-8"))
    assert analysis["origin"] == ""
    assert analysis["objects"][0]["object_ids"] == {GB: BOX_S, GC: BOX_C, UNKNOWN: BOX_A}
    assert not (folder / "notes.txt").exists()
    assert world.archive_digest() == before


def test_a_second_run_changes_nothing(world):
    first = world.run()
    second = world.run()
    assert second.status == "skipped" and second.project_id is None
    assert world.projects() == [(first.project_id, world.env.metadata.get_user(world.owner_hash)["space_id"])]


def test_dry_run_writes_nothing(world):
    report = world.run(dry_run=True)
    assert report.status == "dry_run" and report.n_objects == 4
    assert world.projects() == [] and not Path(paths.PROJECTS_DATA_DIR).exists()


def test_a_failure_halfway_leaves_no_project(world, monkeypatch):
    def fail(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(MetadataStore, "add_project_share", fail)
    report = world.run()
    assert report.status == "failed" and "disk full" in report.message
    assert world.projects() == [] and world.env.metadata.find_project_share(SHARE) is None
    root = Path(paths.PROJECTS_DATA_DIR)
    assert not root.exists() or not any(root.rglob("*.*"))
    assert not any((root.parent / "share_import.partial").glob("*"))
    monkeypatch.undo()
    assert world.run().status == "imported"


def test_owner_from_the_workspace_when_the_link_names_no_user(env, tmp_path, bob):
    world = World(env, tmp_path, "anon+bob@local", WS)  # an old link made without a user hash
    report = world.run()
    assert report.status == "imported", report.message
    assert [p["project_id"] for p in env.metadata.list_projects(bob.space)] == [report.project_id]


def test_an_owner_that_cannot_be_found_stops_that_share(env, tmp_path, bob):
    world = World(env, tmp_path, "gone@example.com", "f" * 64)
    report = world.run()
    assert report.status == "failed" and "--space" in report.message and world.projects() == []
    assert world.run(space_id=bob.space).status == "imported"
    assert world.run(space_id="b" * 32).status == "skipped"  # the link moved already
