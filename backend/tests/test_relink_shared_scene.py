# backend/tests/test_relink_shared_scene.py
"""An old shared scene relinked to a project whose model the user uploaded (``--project``): old ids reach the
uploaded model's objects through their Rhino GUIDs, and the viewer's block copies ``<id>~<n>`` reach every copy of
the definition member they show.

A tiny invented .3dm, export and old scene folder in tmp_path; no network, no Redis.
"""

import json
import sqlite3
from pathlib import Path

import pytest

from config.constants import MODEL_REVISION_NOT_IN_PROJECT, MODEL_TREE_ROOT_ID_PREFIX
from services import paths
from services.metadata_store import user_hash_for_email
from models.schemas import ModelLayer
from services.model_import import ImportOptions, read_model
from services.model_import.converted import convert
from services.model_import.rhino3dm_reader import read_block_members
from services.model_import.stable_ids import block_member_id
from services.project_scene_service import ProjectSceneService
from services.shared_scene_convert import (
    BlockTargets,
    ObjectIds,
    block_targets,
    convert_scene,
    visibility_summary,
)
from services.shared_scene_import import describe, relink_shared_scene
from tests.fixtures.models.builders import RhinoFile, quad_mesh, shift
from tests.test_import_shared_scene import MODEL, SHARE, WS, World, hx
from tests.test_share_routes import Env, Owner

ROOT_NAME = "Received model"
ROOT, WALLS = hx(0x100), hx(0x101)
TOP, MT = hx(0x200), hx(0x201)  # a top-level object and its display mesh
D1, M1, D2, M2, DP1, MP1, DP2, MP2 = (hx(n) for n in range(0x300, 0x308))  # definition objects ("def-geo-…")
OLD2 = hx(0x380)  # the object node of a copy, from an older version: not in the export
CURVE, NOGUID = hx(0x400), hx(0x401)  # no faces: a curve with a GUID, and one without
GCURVE = "0c0c0c0c-0000-4000-8000-000000000001"
UNKNOWN = hx(0x999)
OLD_WALLS = hx(0x998)  # the layer collection of an older version


def model_file() -> tuple[RhinoFile, dict]:
    """A wall, a block of two members placed twice, and two blocks whose only members are equal (one box)."""
    file = RhinoFile()
    file.layer("Walls")
    names = {"top": file.add(quad_mesh(1.0), name="wall", layer="Walls")}
    chair = file.block("chair", (quad_mesh(0.5), {}), (quad_mesh(0.5, x=2.0), {}))
    pair_1 = file.block("pair 1", (quad_mesh(0.25, x=5.0), {}))
    pair_2 = file.block("pair 2", (quad_mesh(0.25, x=5.0), {}))
    names["chairs"] = [file.add(file.instance(chair, shift(x))) for x in (10.0, 20.0)]
    names["pairs"] = [file.add(file.instance(pair_1, shift(30.0))), file.add(file.instance(pair_2, shift(40.0)))]
    names["m1"], names["m2"] = file.member_ids(chair)
    (names["p1"],), (names["p2"],) = file.member_ids(pair_1), file.member_ids(pair_2)
    return file, names


def copies_of(names: dict, member: str, instances: list[str]) -> set[str]:
    return {block_member_id([instance, names[member]]) for instance in instances}


def export_lines(names: dict) -> list[dict]:
    collection = "Speckle.Core.Models.Collections.Collection"

    def obj(sid, app, layer, meshes, box=None, faces=2):
        line = {"id": sid, "applicationId": app, "name": "geometry", "layer": layer, "role": "object",
                "speckle_type": "Objects.Data.DataObject", "parent_id": ROOT, "display_mesh_ids": meshes,
                "face_count": faces}
        if box:
            line.update(bbox_min=list(box[:3]), bbox_max=list(box[3:]))
        return line

    def mesh(mid, owner):
        return {"id": mid, "applicationId": None, "role": "display_mesh", "owner_ids": [owner],
                "speckle_type": "Objects.Geometry.Mesh", "parent_id": owner}

    def proxy(n):
        return {"id": hx(0x500 + n), "applicationId": f"{n:08x}-0000-4000-8000-000000000000", "role": "other",
                "layer": f"{ROOT_NAME}::Walls", "speckle_type": "Speckle.Core.Models.Instances.InstanceProxy",
                "parent_id": WALLS}

    return [
        {"id": ROOT, "applicationId": "artifact-root", "name": ROOT_NAME, "layer": ROOT_NAME, "role": "container",
         "speckle_type": collection, "parent_id": None},
        {"id": WALLS, "applicationId": "coll-1", "name": "Walls", "layer": f"{ROOT_NAME}::Walls", "role": "container",
         "speckle_type": collection, "parent_id": ROOT},
        obj(TOP, names["top"].upper(), f"{ROOT_NAME}::Walls", [MT]), mesh(MT, TOP),
        # Boxes as the export wrote them (metres, the definition's own coordinates), a little off.
        obj(D1, "def-geo-1", ROOT_NAME, [M1], (0.0004, 0, 0, 0.5, 0.5, 0)), mesh(M1, D1),
        obj(D2, "def-geo-2", ROOT_NAME, [M2], (2, 0, 0, 2.5, 0.5, 0)), mesh(M2, D2),
        obj(DP1, "def-geo-3", ROOT_NAME, [MP1], (5, 0, 0, 5.25, 0.25, 0)), mesh(MP1, DP1),
        obj(DP2, "def-geo-4", ROOT_NAME, [MP2], (5, 0, 0, 5.25, 0.25, 0)), mesh(MP2, DP2),
        obj(CURVE, GCURVE, f"{ROOT_NAME}::Walls", [], faces=0),
        {"id": NOGUID, "applicationId": None, "role": "object", "speckle_type": "Objects.Geometry.Curve",
         "layer": f"{ROOT_NAME}::Walls", "parent_id": WALLS, "face_count": 0},
        *(proxy(n) for n in range(4)),
    ]


SIM_1_HIDDEN = [
    TOP,
    f"{D1}~1", f"{M1}~2", f"{D1}~5", f"{M1}~6",  # both copies of the chair's first member, object and mesh nodes
    f"{OLD2}~7", f"{M2}~8",  # one copy of the second member (of two); its object node is not in the export
    CURVE, NOGUID,  # no faces
    f"{DP1}~10",  # one of two equal members, the other not hidden here: which one is unknown
    UNKNOWN,
]


def old_scene(names: dict) -> dict:
    return {
        "version": "1.0", "model_id": MODEL, "model_name": MODEL, "project_id": "b1dcc731a1", "version_id": "v2",
        "acoustic_region": {"node_ids": [WALLS, UNKNOWN], "node_names": ["Walls", "Gone"], "geometry_ids": [TOP],
                            "is_whole_model": False},
        "analysis_state": {"configs": [{"type": "text", "scene_id": "s1", "saved_object_visibility": {
            "hidden_ids": [f"{M1}~2"], "isolated_ids": [], "excluded_ids": []}}]},
        "sound_configs": [{"index": 0, "config_id": "c0", "prompt": "hum", "parent_usage_original_index": 0,
                           "entity_node_id": MT, "entity_node_ids": [MT], "entity_indices": [0],
                           "entity_meta": [{"name": "Wall"}]}],
        "sound_events": [{"id": "e0", "config_id": "c0", "prompt_index": 0, "audio_filename": "a0.wav",
                          "url": f"/soundscapes/{WS}/{MODEL}/audio/a0.wav", "position": [0, 0, 0],
                          "entity_node_id": TOP}],
        "receivers": [{"id": "r1", "name": "L1", "position": [0, 0, 1]}],
        "simulation_configs": [
            {"id": "sim-1", "display_name": "Rays", "type": "pyroomacoustics", "current_simulation_id": "run1",
             "simulated_version_id": "v2",
             "speckle_material_assignments": {TOP: "concrete", GCURVE: "glass", names["top"]: "carpet"},
             "speckle_acoustic_selection": {"node_ids": [OLD_WALLS], "node_names": ["Walls"], "geometry_ids": [MT]},
             "saved_object_visibility": {"hidden_ids": SIM_1_HIDDEN, "isolated_ids": [], "excluded_ids": []}},
            {"id": "sim-2", "display_name": "Old", "type": "pffdtd", "current_simulation_id": "run2",
             "simulated_version_id": "v1",
             "saved_object_visibility": {"hidden_ids": [f"{DP1}~10", f"{DP2}~12"], "isolated_ids": [],
                                         "excluded_ids": []}},
        ],
        "share_config": {"sceneIds": ["s1"], "simulationIds": ["sim-1"], "listenerIds": ["r1"], "links": []},
    }


# ── the reader: copies of each definition member ─────────────────────────
@pytest.fixture
def rhino(tmp_path):
    file, names = model_file()
    return file.write(tmp_path / "hall.3dm"), names


def test_block_members_name_their_copies_as_the_import_does(rhino):
    path, names = rhino
    members = read_block_members(path)
    imported = {o.id for o in read_model(path).objects}
    assert members.copies == {
        names["m1"]: sorted(copies_of(names, "m1", names["chairs"])),
        names["m2"]: sorted(copies_of(names, "m2", names["chairs"])),
        names["p1"]: [block_member_id([names["pairs"][0], names["p1"]])],
        names["p2"]: [block_member_id([names["pairs"][1], names["p2"]])],
    }
    assert {i for ids in members.copies.values() for i in ids} == imported - {names["top"]}
    assert members.boxes[names["m2"]] == pytest.approx((2, 0, 0, 2.5, 0.5, 0))
    assert set(members.boxes) == {names[k] for k in ("m1", "m2", "p1", "p2")}


# ── ids ──────────────────────────────────────────────────────────────────
@pytest.fixture
def targets(rhino) -> tuple[BlockTargets, dict]:
    path, names = rhino
    return block_targets(export_lines(names), read_block_members(path), scale_to_m=1.0), names


def test_definition_objects_match_members_by_their_box(targets):
    blocks, names = targets
    assert blocks.members == {D1: [names["m1"]], D2: [names["m2"]], DP1: sorted([names["p1"], names["p2"]]),
                              DP2: sorted([names["p1"], names["p2"]])}


def relinked_ids(blocks: BlockTargets, names: dict, path: str) -> ObjectIds:
    result = read_model(path)
    return ObjectIds.for_manifest(export_lines(names), {o.id: o.layer for o in result.objects}, result.layers,
                                  blocks=blocks)


def walls_layer(path: str) -> str:
    return next(layer.id for layer in read_model(path).layers if layer.path == "Walls")


def test_old_ids_reach_the_uploaded_objects_and_block_copies(targets, rhino):
    blocks, names = targets
    ids = relinked_ids(blocks, names, rhino[0])

    def resolve(raw):
        found = ids.resolve(raw, "p" * 16)
        return found.kind, set(found.ids)

    top = names["top"]
    assert resolve(TOP) == ("object", {top}) and resolve(MT) == ("display_mesh", {top})
    assert resolve(top.upper()) == ("guid", {top})
    assert resolve(f"{D1}~1") == ("block", copies_of(names, "m1", names["chairs"]))
    assert resolve(f"{M1}~2") == ("block", copies_of(names, "m1", names["chairs"]))
    assert resolve(f"{DP1}~3")[0] == "block_ambiguous"
    assert resolve(CURVE) == ("no_geometry", set()) and resolve(GCURVE) == ("no_geometry", set())
    assert resolve(NOGUID) == ("no_geometry", set())
    assert resolve(f"{OLD2}~7") == ("unknown", set()) and resolve(UNKNOWN) == ("unknown", set())
    assert ids.resolve(WALLS, "p" * 16, nodes=True).ids == [walls_layer(rhino[0])]
    assert ids.resolve(ROOT, "p" * 16, nodes=True).ids == [f"{MODEL_TREE_ROOT_ID_PREFIX}{'p' * 16}"]


def test_without_a_block_table_a_copy_id_names_nothing(targets, rhino):
    _, names = targets
    ids = ObjectIds(export_lines(names), {D1: "x"}, {}, None)
    assert ids.resolve(f"{D1}~1", "p" * 16).kind == "unknown" and ids.resolve(D1, "p" * 16).ids == ["x"]


def test_hidden_block_copies_hide_every_copy_and_partial_ones_are_reported(targets, rhino):
    blocks, names = targets
    scene, report = convert_scene(
        old_scene(names), relinked_ids(blocks, names, rhino[0]), project_id="p" * 16, space_id="a" * 32,
        name="Hall", workspace_id=WS, model_id=MODEL, loaded_version_id="v2", head_revision=3)
    sim_1, sim_2 = scene["simulation_configs"]
    chairs = copies_of(names, "m1", names["chairs"]) | copies_of(names, "m2", names["chairs"])
    assert set(sim_1["saved_object_visibility"]["hidden_ids"]) == {names["top"]} | chairs
    assert set(sim_2["saved_object_visibility"]["hidden_ids"]) == {
        block_member_id([names["pairs"][0], names["p1"]]), block_member_id([names["pairs"][1], names["p2"]])}
    assert scene["analysis_state"]["configs"][0]["saved_object_visibility"]["hidden_ids"] == sorted(
        copies_of(names, "m1", names["chairs"]))
    assert sim_1["speckle_material_assignments"] == {names["top"]: "carpet"}  # the GUID key beats the old id
    assert [s.get("simulated_revision") for s in (sim_1, sim_2)] == [3, MODEL_REVISION_NOT_IN_PROJECT]
    assert scene["model_revision"] == 3

    hidden = "simulation_configs[].saved_object_visibility.hidden_ids[]"
    assert report.rewritten[hidden] == 1 and report.no_geometry[hidden] == 2
    assert report.blocks_exact[hidden] == 6 and report.blocks_partial[hidden] == 2
    assert report.dropped[hidden] == 2 and report.blocks_unmatched[hidden] == 1
    assert report.no_geometry["simulation_configs[].speckle_material_assignments.<key>"] == 1
    assert sorted((p.where, p.members, p.copies_hidden, p.copies) for p in report.partial_hides) == [
        ("analysis_state.configs[0]", 1, 1, 2), ("simulation_configs[0]", 1, 1, 2)]
    assert visibility_summary(report) == (7, 14, 3, 2, 2)


def test_a_layer_name_held_by_several_layers_takes_the_one_with_most_of_the_selection():
    layers = [ModelLayer(id="l-walls", name="Walls", path="Walls"), ModelLayer(id="l-inner", name="Inner", path="Inner"),
              ModelLayer(id="l-inner-walls", name="Walls", path="Inner/Walls", parent="l-inner")]
    o1, o2, o3 = (f"0000000{n}-0000-4000-8000-000000000000" for n in (1, 2, 3))
    objects = {o1: "l-walls", o2: "l-inner-walls", o3: "l-inner-walls"}
    ids = ObjectIds.for_manifest([], objects, layers)
    selection = {"node_ids": [hx(0x701), hx(0x702), hx(0x703)], "node_names": ["Walls", "inner", "Gone"],
                 "geometry_ids": [o1, o2, o3]}
    out, report = convert_scene({"acoustic_region": selection}, ids, project_id="p" * 16, space_id="a" * 32,
                                name="Hall", workspace_id=WS, model_id=MODEL, loaded_version_id=None)
    region = out["acoustic_region"]
    assert region["node_ids"] == ["l-inner-walls", "l-inner"]  # "inner": no exact name, the same name in any case
    assert region["node_names"] == ["Walls", "Inner"]
    assert [(c.name, c.path, c.candidates, c.objects) for c in report.layer_choices] == [("Walls", "Inner/Walls", 2, 2)]
    path = "acoustic_region.node_ids[]"
    assert (report.nodes_by_name[path], report.dropped[path]) == (2, 1)


# ── the whole relink ─────────────────────────────────────────────────────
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


@pytest.fixture
def alice(env):
    return Owner(env, "alice")


@pytest.fixture
def bob(env):
    return Owner(env, "bob")


class Relink:
    """The uploaded model's project, the old link's rows, its scene folder and an export (without geometry)."""

    def __init__(self, env, owner, tmp_path: Path):
        self.env, self.owner, self.data = env, owner, tmp_path
        file, self.names = model_file()
        self.model_path = Path(file.write(tmp_path / "hall.3dm"))
        self.project_id = owner.project()
        self.upload(self.model_path)
        self.export_dir = tmp_path / "share_export"
        folder = self.export_dir / SHARE
        folder.mkdir(parents=True)
        share = {"share": {"share_id": SHARE, "workspace_id": WS, "model_id": MODEL,
                           "created_at": "2026-10-27T17:58:16+00:00"},
                 "model": {"name": "Hall"}, "loaded_version": {"id": "v2"}}
        (folder / "share.json").write_text(json.dumps(share), encoding="utf-8")
        (folder / "objects.jsonl").write_text(
            "".join(json.dumps(line) + "\n" for line in export_lines(self.names)), encoding="utf-8")
        self.scene_dir = tmp_path / "soundscapes" / WS / MODEL
        (self.scene_dir / "audio").mkdir(parents=True)
        (self.scene_dir / "soundscape.json").write_text(json.dumps(old_scene(self.names)), encoding="utf-8")
        (self.scene_dir / "simulation_run1_results.json").write_text("{}", encoding="utf-8")
        with sqlite3.connect(tmp_path / "app.db") as db:
            db.execute("INSERT INTO workspaces (id, owner_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                       (WS, user_hash_for_email("anon+alice@local"), "ws", "t", "t"))
            db.execute("INSERT INTO model_shares (share_id, workspace_id, model_id, created_by, created_at) "
                       "VALUES (?, ?, ?, ?, ?)", (SHARE, WS, MODEL, user_hash_for_email("anon+alice@local"),
                                                  "2026-10-27T17:58:16+00:00"))

    def upload(self, path: Path) -> None:
        model, blobs = convert(read_model(str(path)), path.name, ImportOptions())
        self.env.store.commit(
            self.owner.space, self.project_id, source=model.source, layers=model.layers, objects=model.objects,
            blobs=blobs, warnings=model.warnings, n_skipped=model.n_skipped, source_file=path)

    def run(self, **options):
        options.setdefault("project_id", self.project_id)
        return relink_shared_scene(self.env.metadata, self.env.store, share_id=SHARE, export_dir=self.export_dir,
                                   data_dir=self.data, **options)

    def save_revision(self) -> int:
        return self.env.metadata.get_project(self.owner.space, self.project_id)["save_revision"]


@pytest.fixture
def relink(env, alice, tmp_path):
    return Relink(env, alice, tmp_path)


def test_the_old_link_opens_the_uploaded_project_with_its_scene(env, relink, alice):
    before = relink.save_revision()
    report = relink.run()
    assert report.status == "relinked", report.message
    assert report.project_id == relink.project_id
    assert env.metadata.resolve_share(SHARE)["project_id"] == relink.project_id
    assert relink.save_revision() == before + 1  # an open tab gets a conflict instead of overwriting
    assert report.media_missing == ["audio/a0.wav"]
    assert (report.blocks.matched, report.blocks.ambiguous, report.blocks.unmatched) == (2, 2, 0)

    scene = ProjectSceneService(env.metadata).read(alice.space, relink.project_id)
    manifest = env.store.read_manifest(alice.space, relink.project_id)
    object_ids = {o.id for o in manifest.objects}
    assert scene.model_revision == manifest.revision
    assert [s.simulated_revision for s in scene.simulation_configs] == [manifest.revision,
                                                                         MODEL_REVISION_NOT_IN_PROJECT]
    folder = paths.project_dir(alice.space, relink.project_id)
    saved = json.loads((folder / "soundscape.json").read_text(encoding="utf-8"))
    cards = [*saved["simulation_configs"], *saved["analysis_state"]["configs"]]
    assert sum(len(card["saved_object_visibility"]["hidden_ids"]) for card in cards) == 5 + 2 + 2
    for card in cards:
        assert set(card["saved_object_visibility"]["hidden_ids"]) <= object_ids
    assert (folder / "simulation_run1_results.json").is_file()
    lines = describe(report).splitlines()
    assert "  visibility saves: 7 of 14 references kept exactly, 3 approximated, 2 lost; 2 name objects " \
           "without geometry in the new model" in lines
    assert any(line.startswith("    simulation_configs[0]: hides all 2 copies of 1 member") for line in lines)
    walls = walls_layer(str(relink.model_path))
    assert saved["simulation_configs"][0]["speckle_acoustic_selection"]["node_ids"] == [walls]
    assert saved["acoustic_region"]["node_ids"] == [walls]
    assert "  region layers: node ids resolved by id 1, by name 1, unresolved 1" in lines


def test_dry_run_writes_nothing(env, relink):
    before = relink.save_revision()
    report = relink.run(dry_run=True)
    assert report.status == "dry_run", report.message
    assert relink.save_revision() == before and env.metadata.find_project_share(SHARE) is None
    assert not (paths.project_dir(relink.owner.space, relink.project_id) / "soundscape.json").exists()


def test_refusals(env, relink, alice, bob):
    assert "no model" in relink.run(project_id=alice.project()).message
    assert "not in the space" in relink.run(project_id=bob.project()).message
    alice.save(relink.project_id, {"project_id": relink.project_id,
                                   "receivers": [{"id": "r", "name": "R", "position": [0, 0, 0]}]})
    refused = relink.run()
    assert refused.status == "failed" and "--replace-scene" in refused.message
    assert relink.run(replace_scene=True).status == "relinked"
    again = relink.run(replace_scene=True)
    assert again.status == "failed" and "opens a project already" in again.message


def test_the_source_file_can_be_named_and_must_be_the_models(env, relink, alice, tmp_path):
    kept = env.store.source_file(alice.space, relink.project_id)
    kept.unlink()
    assert "--source" in relink.run().message
    other = RhinoFile()
    other.add(quad_mesh(1.0))
    other_block = other.block("x", (quad_mesh(0.5), {}))
    other.add(other.instance(other_block, shift(3.0)))
    wrong = relink.run(source=Path(other.write(tmp_path / "other.3dm")))
    assert wrong.status == "failed" and "head manifest" in wrong.message
    assert relink.run(source=relink.model_path).status == "relinked"


def test_export_mode_skips_a_model_with_blocks(env, tmp_path, alice):
    world = World(env, tmp_path, "anon+alice@local", user_hash_for_email("anon+alice@local"))
    lines_file = world.export_dir / SHARE / "objects.jsonl"
    proxy = {"id": hx(0x777), "applicationId": "00000001-0000-4000-8000-000000000000", "role": "other",
             "speckle_type": "Speckle.Core.Models.Instances.InstanceProxy", "parent_id": None}
    lines_file.write_text(lines_file.read_text(encoding="utf-8") + json.dumps(proxy) + "\n", encoding="utf-8")
    skipped = world.run()
    assert skipped.status == "skipped" and "--project" in skipped.message and world.projects() == []
    assert world.run(allow_blocks=True).status == "imported"
