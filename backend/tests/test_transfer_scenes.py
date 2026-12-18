"""
Unit tests for services/scene_transfer_core.py (scene transfer merge logic) and
the audio planning of services/scene_transfer_service.py. No DB / Redis needed. Sending between projects:
test_project_scene.py.

Run: pytest backend/tests/test_transfer_scenes.py
"""
from __future__ import annotations

import itertools
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from models.schemas import SoundscapeData  # noqa: E402
from services.scene_transfer_core import (  # noqa: E402
    PROMPT_INDEX_BASE,
    apply_audio_renames,
    extract_package,
    list_scenes,
    merge_package,
    package_analysis_files,
    package_audio_files,
    rekey_event_id,
)


def _ids():
    counter = itertools.count()
    return lambda: f"new-{next(counter)}"


def _sound(index, cid, parent, entity=True):
    sc = {"index": index, "config_id": cid, "prompt": f"p{index}", "parent_usage_original_index": parent}
    if entity:
        sc.update(entity_index=7, entity_indices=[7], entity_node_id="obj-a", entity_node_ids=["obj-a"])
    return sc


def _event(eid, cid, pi, audio):
    return {
        "id": eid, "config_id": cid, "prompt_index": pi, "audio_filename": audio,
        "position": [5.0, 6.0, 7.0], "entity_index": 7, "entity_indices": [7],
    }


def source_data() -> dict:
    """Context card 0 with 3 scenes (1 scenario, 2 text, 3 text) and one loose sound."""
    return {
        "project_id": "model-a", "model_name": "Office", "auth_token": "SECRET-A",
        "analysis_state": {
            "active_tab": 0,
            "configs": [
                {"type": "model-analysis", "analysisResult": {"analysisId": "an1", "architecturalObjects": [{"name": "x"}],
                                                     "zones": [{"id": "zone_1", "object_ids": ["obj-a"]}]}},
                {"type": "scenario", "parentContextOriginalIndex": 0, "display_name": "Morning", "scenarioId": "sc1",
                 "sceneScope": {"objectIds": ["obj-a"], "area": {"polygon": [[0, 0], [1, 0], [1, 1]], "z_min": 0, "z_max": 3}},
                 "viewpointListenerId": "rcv-1", "sound_config_indices": [0, 1]},
                {"type": "text", "parentContextOriginalIndex": 0, "textInput": "Rain",
                 "drawnArea": {"points": [[0, 0]]}, "sound_config_indices": [2],
                 "prompts": [{"id": "p", "text": "t", "selected": True, "entities": [{"id": "obj-a"}], "position": [1, 2, 3]}]},
                {"type": "text", "textInput": "Birds", "sound_config_indices": [3]},
            ],
            "card_flow": {"contextAdvanced": [0], "usageAdvanced": [1, 2, 3],
                          "contextToUsageMap": {"0": [1, 2]}, "usageToSoundMap": {"1": [0, 1], "2": [2], "3": [3]}},
        },
        "sound_configs": [
            _sound(0, "cid_a0", 1), _sound(1, "cid-a1", 1), _sound(2, "cid-a2", 2),
            _sound(3, "cid-a3", 3), _sound(4, "cid-a4", None, entity=False),
        ],
        "sound_events": [
            _event("generated_cid-a0_0", "cid_a0", 0, "a0.wav"),
            _event("generated_cid-a0_1", "cid_a0", 0, "a0b.wav"),
            _event("tts_cid-a1_0_Kore", "cid-a1", 1 * PROMPT_INDEX_BASE + 2, "speech.wav"),
            _event("generated_2_0", None, 2, "rain.wav"),  # legacy index-keyed id
            _event("uploaded_cid-a3_0", "cid-a3", 3, "birds.wav"),
            _event("library_cid-a4_0", "cid-a4", 4, "loose.wav"),
        ],
        "iteration_links": {"generated_cid-a0_0-1": {"variantIndex": 1, "entityNodeId": "obj-a", "entityIndex": 7}},
        "iteration_trims": {"generated_2_0-0": {"start": 0.1, "end": 0.9}},
        "excluded_iterations": {"tts_cid-a1_0_Kore": [2]},
        "muted_sounds": ["uploaded_cid-a3_0"],
        "soloed_sounds": ["generated_cid-a0_1"],
    }


def target_data() -> dict:
    """B's project: one text scene with one sound."""
    return {
        "project_id": "model-b", "model_name": "Lobby", "auth_token": "SECRET-B",
        "analysis_state": {"active_tab": 0, "configs": [{"type": "text", "textInput": "Hum", "sound_config_indices": [0]}],
                           "card_flow": {"contextAdvanced": [], "usageAdvanced": [0], "contextToUsageMap": {}, "usageToSoundMap": {"0": [0]}}},
        "sound_configs": [_sound(0, "cid-b0", 0, entity=False)],
        "sound_events": [_event("generated_cid-b0_0", "cid-b0", 0, "a0.wav")],
        "muted_sounds": ["generated_cid-b0_0"],
    }


def test_list_scenes_follows_usage_rule():
    scenes = list_scenes(source_data())
    assert [s["usage_index"] for s in scenes] == [1, 2, 3]
    assert [s["title"] for s in scenes] == ["Morning", "Rain", "Birds"]
    assert [s["sound_count"] for s in scenes] == [2, 1, 1]


def test_subset_merge_reindexes_everything():
    package = extract_package(source_data(), scene_numbers=[1], new_id=_ids())  # "Rain"
    merged = merge_package(target_data(), package)

    configs = merged["analysis_state"]["configs"]
    assert len(configs) == 3  # B's card + Rain + its parent context
    assert configs[1]["type"] == "model-analysis"
    assert configs[2]["textInput"] == "Rain"
    assert configs[2]["parentContextOriginalIndex"] == 1
    assert configs[2]["sound_config_indices"] == [1]

    assert [sc["index"] for sc in merged["sound_configs"]] == [0, 1]
    assert merged["sound_configs"][1]["parent_usage_original_index"] == 2
    new_cid = merged["sound_configs"][1]["config_id"]

    events = merged["sound_events"]
    assert len(events) == 2
    rain = events[1]
    assert rain["config_id"] == new_cid and rain["prompt_index"] == 1
    assert rain["id"] == f"generated_{new_cid}_0"  # legacy index id re-keyed
    assert merged["iteration_trims"] == {f"generated_{new_cid}_0-0": {"start": 0.1, "end": 0.9}}

    flow = merged["analysis_state"]["card_flow"]
    assert flow["contextToUsageMap"] == {"1": [2]}
    assert flow["usageToSoundMap"] == {"0": [0], "2": [1]}
    assert merged["muted_sounds"] == ["generated_cid-b0_0"]  # B's state untouched


def test_full_merge_speech_index_and_maps():
    package = extract_package(source_data(), new_id=_ids())
    merged = merge_package(target_data(), package)

    assert len(merged["analysis_state"]["configs"]) == 5
    assert len(merged["sound_configs"]) == 6
    assert len(merged["sound_events"]) == 7
    speech = next(e for e in merged["sound_events"] if e["id"].startswith("tts_"))
    assert speech["prompt_index"] == 2 * PROMPT_INDEX_BASE + 2  # card 1 -> 2, line kept
    assert speech["id"].endswith("_0_Kore")

    first = merged["sound_configs"][1]["config_id"]
    key = f"generated_{first}_0-1"
    assert merged["iteration_links"][key] == {"variantIndex": 1}  # entity keys stripped
    assert merged["soloed_sounds"] == [f"generated_{first}_1"]
    assert speech["id"] in merged["excluded_iterations"]
    assert len(merged["muted_sounds"]) == 2


def test_ids_are_fresh_and_double_transfer_does_not_collide():
    once = merge_package(target_data(), extract_package(source_data()))
    twice = merge_package(once, extract_package(source_data()))
    ids = [e["id"] for e in twice["sound_events"]]
    cids = [sc["config_id"] for sc in twice["sound_configs"]]
    assert len(ids) == len(set(ids))
    assert len(cids) == len(set(cids))
    src_ids = {e["id"] for e in source_data()["sound_events"]}
    assert not src_ids & set(ids)


def test_strip_spatial_for_other_model():
    merged = merge_package(target_data(), extract_package(source_data(), new_id=_ids()))
    for sc in merged["sound_configs"][1:]:
        assert sc.get("entity_node_ids") is None and sc.get("entity_index") is None
        assert sc.get("position") is None and sc.get("pinned") is False
    for ev in merged["sound_events"][1:]:
        assert ev["position"] == [0.0, 0.0, 0.0] and ev.get("entity_indices") is None
    rain = merged["analysis_state"]["configs"][3]
    assert "drawnArea" not in rain
    assert rain["prompts"][0]["entities"] == [] and "position" not in rain["prompts"][0]
    assert merged["analysis_state"]["configs"][1]["analysisResult"]["architecturalObjects"] == []
    # zones hold object ids and outlines of the source model
    assert "zones" not in merged["analysis_state"]["configs"][1]["analysisResult"]
    # the scene scope and the photo viewpoint hold object ids and positions of the source model
    morning = merged["analysis_state"]["configs"][2]
    assert "sceneScope" not in morning and "viewpointListenerId" not in morning


def test_same_model_keeps_links_and_positions():
    package = extract_package(source_data(), strip_entities=False, reset_positions=False)
    merged = merge_package(target_data(), package)
    ev = merged["sound_events"][1]
    assert ev["position"] == [5.0, 6.0, 7.0] and ev["entity_index"] == 7
    assert merged["sound_configs"][1]["entity_node_ids"] == ["obj-a"]
    morning = merged["analysis_state"]["configs"][2]
    assert morning["sceneScope"]["objectIds"] == ["obj-a"] and morning["viewpointListenerId"] == "rcv-1"


def _grouped_source() -> dict:
    """``source_data`` whose "Morning" scene has a Shared group and a kitchen zone holding its first sound."""
    source = source_data()
    morning = source["analysis_state"]["configs"][1]
    morning["scene_id"] = "scene-morning"
    morning["sceneGroups"] = [
        {"id": "shared", "name": "Shared", "kind": "shared"},
        {"id": "g-kitchen", "name": "Kitchen", "kind": "zone",
         "zone": {"area": {"polygon": [[0, 0], [4, 0], [4, 3]], "z_min": 0, "z_max": 3},
                  "objectIds": ["obj-a", "obj-b"], "peopleShare": 0.4}},
    ]
    source["sound_configs"][0]["scene_group_id"] = "g-kitchen"
    source["muted_scene_groups"] = ["scene-morning::g-kitchen"]
    source["soloed_scene_groups"] = ["scene-morning::shared"]
    source["scene_group_volumes_db"] = {"scene-morning::g-kitchen": -3.0}
    return source


def test_extract_carries_groups_and_the_card_group():
    package = extract_package(_grouped_source(), scene_numbers=[0], strip_entities=False, reset_positions=False)
    morning = dict(package["analysis_configs"])[1]
    assert [g["name"] for g in morning["sceneGroups"]] == ["Shared", "Kitchen"]
    kitchen_id = morning["sceneGroups"][1]["id"]
    cards = dict(package["sound_configs"])
    assert cards[0]["scene_group_id"] == kitchen_id
    assert cards[1].get("scene_group_id") is None  # unset = the Shared group


def test_copied_groups_get_fresh_ids_and_their_cards_follow():
    source = _grouped_source()
    merged = merge_package(target_data(), extract_package(source, scene_numbers=[0], strip_entities=False,
                                                          reset_positions=False, new_id=_ids()))
    morning = next(c for c in merged["analysis_state"]["configs"] if c.get("scene_id") == "scene-morning")
    ids = [g["id"] for g in morning["sceneGroups"]]
    assert len(set(ids)) == 2 and not {"shared", "g-kitchen"} & set(ids)
    kitchen = morning["sceneGroups"][1]
    assert kitchen["kind"] == "zone" and kitchen["zone"]["objectIds"] == ["obj-a", "obj-b"]
    assert kitchen["zone"]["area"]["polygon"] == [[0, 0], [4, 0], [4, 3]]
    copied = merged["sound_configs"][1:]
    assert copied[0]["scene_group_id"] == kitchen["id"]
    assert copied[1].get("scene_group_id") is None
    # the source is untouched
    assert source["analysis_state"]["configs"][1]["sceneGroups"][1]["id"] == "g-kitchen"
    assert source["sound_configs"][0]["scene_group_id"] == "g-kitchen"


def test_another_model_keeps_the_zone_outline_without_its_objects():
    merged = merge_package(target_data(), extract_package(_grouped_source(), scene_numbers=[0],
                                                          strip_entities=True, reset_positions=False))
    kitchen = next(c for c in merged["analysis_state"]["configs"] if c.get("scene_id") == "scene-morning")[
        "sceneGroups"][1]
    assert kitchen["kind"] == "zone" and kitchen["zone"]["objectIds"] == []
    assert kitchen["zone"]["area"]["z_max"] == 3 and kitchen["zone"]["peopleShare"] == 0.4


def test_reset_positions_turn_zone_groups_into_custom_groups():
    merged = merge_package(target_data(), extract_package(_grouped_source(), scene_numbers=[0], new_id=_ids()))
    groups = next(c for c in merged["analysis_state"]["configs"] if c.get("scene_id") == "scene-morning")[
        "sceneGroups"]
    assert [g["kind"] for g in groups] == ["shared", "custom"]
    assert all("zone" not in g for g in groups)
    assert merged["sound_configs"][1]["scene_group_id"] == groups[1]["id"]  # the card stays in its group
    SoundscapeData(**merged)


def _zone_run(group_id: str, zone_id: str, scenario_id: str, foley_id: str | None) -> dict:
    return {
        "groupId": group_id, "zoneId": zone_id,
        "scenarioResult": {"scenarios": [{"title": f"{zone_id} story"}]}, "scenarioId": scenario_id,
        "foleyResult": {"foleyId": foley_id, "sounds": [{"soundName": "Kettle"}]} if foley_id else None,
        "selectedFoleyKeys": ["Kettle"] if foley_id else [],
        "speechResult": {"speeches": [{"text": f"hello from {zone_id}"}]}, "speechId": f"sp-{zone_id}",
    }


def _zoned_source() -> dict:
    """``_grouped_source`` whose "Morning" scene is split into two zones (kitchen, hall), each with its own run."""
    source = _grouped_source()
    morning = source["analysis_state"]["configs"][1]
    morning["sceneGroups"].append(
        {"id": "g-hall", "name": "Hall", "kind": "zone",
         "zone": {"area": {"polygon": [[4, 0], [8, 0], [8, 3]], "z_min": 0, "z_max": 3},
                  "objectIds": ["obj-c"], "peopleShare": 0.6}})
    morning["zoneRuns"] = [
        _zone_run("g-kitchen", "zone_1", "sc-kitchen", "fol-kitchen"),
        _zone_run("g-hall", "zone_2", "sc-hall", None),
    ]
    morning["zonesDecision"] = "zones"
    morning["sharedBeds"] = {"beds": [{"soundName": "Crowd", "spl": 55}]}
    return source


def _morning(merged: dict) -> dict:
    return next(c for c in merged["analysis_state"]["configs"] if c.get("scene_id") == "scene-morning")


def test_every_zone_file_of_a_sent_scene_is_listed():
    package = extract_package(_zoned_source(), scene_numbers=[0])
    assert package_analysis_files(package) == [
        "analysis_an1.json",
        # Foley results live on the card (foleyResult): a foley id names no file to copy.
        "scenarios_sc1.json", "scenarios_sc-kitchen.json", "scenarios_sc-hall.json",
    ]


def test_zone_runs_follow_their_renamed_groups():
    source = _zoned_source()
    package = extract_package(source, scene_numbers=[0], strip_entities=True, reset_positions=False, new_id=_ids())
    morning = _morning(merge_package(target_data(), package))
    groups = {g["name"]: g["id"] for g in morning["sceneGroups"]}
    runs = morning["zoneRuns"]
    assert [r["groupId"] for r in runs] == [groups["Kitchen"], groups["Hall"]]
    # the files keep their ids, as the single-scene scenarioId does: the card and the copied files agree
    assert [r["scenarioId"] for r in runs] == ["sc-kitchen", "sc-hall"]
    assert runs[0]["foleyResult"]["foleyId"] == "fol-kitchen" and runs[1]["foleyResult"] is None
    listed = package_analysis_files(package)
    assert all(f"scenarios_{r['scenarioId']}.json" in listed for r in runs)
    # the results are text: they travel with the card, as do the zones decision and the Shared beds
    assert runs[0]["speechResult"] == {"speeches": [{"text": "hello from zone_1"}]}
    assert runs[0]["selectedFoleyKeys"] == ["Kettle"] and runs[1]["zoneId"] == "zone_2"
    assert morning["zonesDecision"] == "zones"
    assert morning["sharedBeds"] == {"beds": [{"soundName": "Crowd", "spl": 55}]}
    # the source is untouched
    assert [r["groupId"] for r in source["analysis_state"]["configs"][1]["zoneRuns"]] == ["g-kitchen", "g-hall"]


def test_reset_positions_keep_the_zone_runs_on_their_custom_groups():
    merged = merge_package(target_data(), extract_package(_zoned_source(), scene_numbers=[0], new_id=_ids()))
    morning = _morning(merged)
    custom = [g["id"] for g in morning["sceneGroups"] if g["kind"] == "custom"]
    assert len(custom) == 2
    assert [r["groupId"] for r in morning["zoneRuns"]] == custom
    assert [r["scenarioId"] for r in morning["zoneRuns"]] == ["sc-kitchen", "sc-hall"]
    assert morning["zoneRuns"][0]["scenarioResult"] == {"scenarios": [{"title": "zone_1 story"}]}
    SoundscapeData(**merged)


def test_group_mute_solo_and_volume_of_sent_scenes_are_dropped():
    target = target_data()
    target["muted_scene_groups"] = ["scene-b::g-b"]
    target["scene_group_volumes_db"] = {"scene-b::g-b": -12.0}
    merged = merge_package(target, extract_package(_grouped_source(), scene_numbers=[0], new_id=_ids()))
    assert merged["muted_scene_groups"] == ["scene-b::g-b"]
    assert merged.get("soloed_scene_groups") is None
    assert merged["scene_group_volumes_db"] == {"scene-b::g-b": -12.0}


def test_into_empty_home_project():
    home = {"project_id": "home-sketch", "model_name": "Sketch"}
    merged = merge_package(home, extract_package(source_data(), scene_numbers=[0]))
    assert merged["analysis_state"]["configs"][1]["parentContextOriginalIndex"] == 0
    assert [sc["parent_usage_original_index"] for sc in merged["sound_configs"]] == [1, 1]
    SoundscapeData(**merged)


def test_audio_and_analysis_refs_and_renames():
    package = extract_package(source_data(), scene_numbers=[0, 2])
    assert package_audio_files(package) == ["a0.wav", "a0b.wav", "speech.wav", "birds.wav"]
    assert package_analysis_files(package) == ["analysis_an1.json", "scenarios_sc1.json"]

    apply_audio_renames(package, {"a0.wav": "a0_abc123.wav"}, missing={"birds.wav"})
    merged = merge_package(target_data(), package)
    names = [e["audio_filename"] for e in merged["sound_events"]]
    assert names == ["a0.wav", "a0_abc123.wav", "a0b.wav", "speech.wav", ""]


def test_auth_token_never_copied_and_schema_valid():
    merged = merge_package(target_data(), extract_package(source_data()))
    assert merged["auth_token"] == "SECRET-B"
    assert "SECRET-A" not in str(merged)
    SoundscapeData(**merged)


def test_orphan_events_are_not_adopted_by_prompt_index():
    source = source_data()
    # A take of a deleted card: its config_id names no card, but its prompt_index
    # points at the card that now sits at position 0.
    source["sound_events"].append(_event("tts_gone-card_0_Fenrir", "gone-card", 0, "old.wav"))
    source["iteration_links"]["tts_gone-card_0_Fenrir-0"] = {"variantIndex": 0}

    package = extract_package(source, scene_numbers=[0], new_id=_ids())
    ids = [ev["id"] for _, ev in package["events"]]
    assert len(ids) == 3  # card 0's two variants + card 1's speech line
    assert not any("gone-card" in i for i in ids)
    assert "old.wav" not in package_audio_files(package)
    assert not any("gone-card" in k for k in package["maps"]["iteration_links"])

    full = extract_package(source)
    assert full["dropped_events"] == 1


def test_rekey_event_id_shapes():
    assert rekey_event_id("generated_cid-x_2", "cid_x", "n_1", 0) == "generated_n-1_2"
    assert rekey_event_id("sed-cid-x-3", "cid-x", "n1", 0) == "sed-n1-3"
    assert rekey_event_id("generated_4_1", None, "n1", 4) == "generated_n1_1"
    assert rekey_event_id("weird", None, "n1", 0) == "weird-n1"


def test_plan_audio_reuses_identical_and_renames_clash(tmp_path):
    import services.scene_transfer_service as service

    src_dir = tmp_path / "src"
    dst_dir = tmp_path / "dst"
    src_dir.mkdir()
    dst_dir.mkdir()
    (src_dir / "same.wav").write_bytes(b"same")
    (dst_dir / "same.wav").write_bytes(b"same")
    (src_dir / "clash.wav").write_bytes(b"from-a")
    (dst_dir / "clash.wav").write_bytes(b"from-b")
    (src_dir / "new.wav").write_bytes(b"new")
    def find(name):
        return src_dir / name if (src_dir / name).is_file() else None

    copies, renames, missing = service.plan_audio(
        find, dst_dir, ["same.wav", "clash.wav", "new.wav", "gone.wav"]
    )
    assert missing == {"gone.wav"}
    assert "same.wav" not in renames and "same.wav" not in copies
    assert renames["clash.wav"].startswith("clash_") and renames["clash.wav"] in copies
    assert copies["new.wav"] == src_dir / "new.wav"
