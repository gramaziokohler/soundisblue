"""
Unit tests for services/share_filter.py (public share
redaction). No DB / Redis needed.

Run: pytest backend/tests/test_share_filter.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

import json  # noqa: E402

import services.share_service as share_module  # noqa: E402
from models.schemas import SoundscapeData  # noqa: E402
from services.share_filter import filter_results, filter_soundscape, without_private_text  # noqa: E402
from services.share_service import PublicShare, ShareService  # noqa: E402


def _ir(filename):
    return {
        "id": filename, "url": f"/x/{filename}", "filename": filename, "name": filename,
        "format": "mono", "channels": 1, "original_channels": 1, "sample_rate": 48000,
        "duration": 1.0, "file_size": 1,
    }


def source_data() -> dict:
    """Context 0, shared scene 1, private scene 2; two listeners, two sims."""
    return {
        "project_id": "m1",
        "auth_token": "FULL-ACCESS",  # an old scene made on a Speckle model
        "analysis_state": {
            "active_tab": 0,
            "configs": [
                {"type": "model-analysis", "display_name": "Ctx", "analysisResult": {
                    "analysisId": "a", "architecturalObjects": [{"name": "secret"}], "spaceTitle": "Hall"}},
                {"type": "text", "scene_id": "s-pub", "textInput": "public prompt", "parentContextOriginalIndex": 0},
                {"type": "text", "scene_id": "s-priv", "textInput": "private prompt", "parentContextOriginalIndex": 0},
            ],
        },
        "sound_configs": [
            {"index": 0, "config_id": "c0", "prompt": "birds", "parent_usage_original_index": 1,
             "directivity": {"id": "d1"}},
            {"index": 1, "config_id": "c1", "prompt": "secret sound", "parent_usage_original_index": 2},
        ],
        "sound_events": [
            {"id": "e0", "config_id": "c0", "prompt_index": 0, "audio_filename": "a0.wav", "position": [0, 0, 0]},
            {"id": "e1", "config_id": "c1", "prompt_index": 1, "audio_filename": "a1.wav", "position": [0, 0, 0]},
            {"id": "e2", "prompt_index": 10001, "audio_filename": "a2.wav", "position": [0, 0, 0]},
        ],
        "receivers": [
            {"id": "r-pub", "name": "L1", "position": [0, 0, 0]},
            {"id": "r-priv", "name": "L2", "position": [1, 0, 0]},
        ],
        "selected_receiver_id": "r-priv",
        "simulation_configs": [
            {"id": "sim-pub", "display_name": "S1", "type": "pyroomacoustics",
             "current_simulation_id": "run-pub",
             "speckle_material_assignments": {"obj1": "user_used"},
             "source_receiver_ir_mapping": {"p0": {"r-pub": _ir("ir-pub.wav"), "r-priv": _ir("ir-priv.wav")}}},
            {"id": "sim-priv", "display_name": "S2", "type": "pyroomacoustics",
             "current_simulation_id": "run-priv",
             "speckle_material_assignments": {"obj1": "user_private"},
             "source_receiver_ir_mapping": {"p0": {"r-pub": _ir("ir-other.wav")}}},
        ],
        "custom_materials": [
            {"id": "user_used", "name": "Used", "coeffs": [0.1], "absorption": 0.1},
            {"id": "user_private", "name": "Private", "coeffs": [0.2], "absorption": 0.2},
        ],
        "share_config": {
            "sceneIds": ["s-pub"],
            "simulationIds": ["sim-pub"],
            "listenerIds": ["r-pub"],
            "links": [
                {"id": "l1", "sceneId": "s-pub", "simulationId": "sim-pub", "listenerId": "r-pub"},
                {"id": "l2", "sceneId": "s-priv"},
            ],
        },
    }


def test_only_shared_items_and_media_survive():
    out, audio, irs = filter_soundscape(source_data())
    SoundscapeData(**out)  # still a valid payload

    assert [r["id"] for r in out["receivers"]] == ["r-pub"]
    assert out["selected_receiver_id"] is None
    assert [s["id"] for s in out["simulation_configs"]] == ["sim-pub"]
    assert list(out["simulation_configs"][0]["source_receiver_ir_mapping"]["p0"]) == ["r-pub"]
    assert [e["id"] for e in out["sound_events"]] == ["e0"]
    assert audio == {"a0.wav"}
    assert irs == {"ir-pub.wav"}
    assert [link["id"] for link in out["share_config"]["links"]] == ["l1"]


def test_private_content_and_tokens_are_redacted():
    out, _, _ = filter_soundscape(source_data())
    text = repr(out)
    assert "private prompt" not in text
    assert "secret sound" not in text
    assert "secret" not in repr(out["analysis_state"]["configs"][0])
    assert "auth_token" not in out and "FULL-ACCESS" not in text
    assert "directivity" not in out["sound_configs"][0]

    configs = out["analysis_state"]["configs"]
    assert len(configs) == 3  # indices preserved
    assert configs[2]["share_hidden"] is True
    assert configs[1]["textInput"] == "public prompt"
    assert out["sound_configs"][1]["parent_usage_original_index"] == 2


def test_a_shared_sound_keeps_its_level_and_level_profile():
    data = source_data()
    profile = {"a_correction_db": -1.0, "octave_db": [-9.0, -8.0, -7.0, -6.0, -7.0, -8.0, -9.0]}
    data["sound_configs"][0]["level_dba"] = 55.0
    data["sound_events"][0].update(level_dba=55.0, current_level_dba=52.0, level_profile=profile)
    out, _, _ = filter_soundscape(data)
    SoundscapeData(**out)
    assert out["sound_configs"][0]["level_dba"] == 55.0
    shared = out["sound_events"][0]
    assert (shared["level_dba"], shared["current_level_dba"], shared["level_profile"]) == (55.0, 52.0, profile)


def test_impulse_responses_keep_only_their_file_name():
    data = source_data()
    out, _, _ = filter_soundscape(data)
    shared = out["simulation_configs"][0]["source_receiver_ir_mapping"]["p0"]["r-pub"]
    assert (shared["filename"], shared["url"]) == ("ir-pub.wav", "")
    # The owner's data is not mutated.
    assert data["simulation_configs"][0]["source_receiver_ir_mapping"]["p0"]["r-pub"]["url"] == "/x/ir-pub.wav"


def test_a_shared_simulation_names_only_shared_listeners():
    data = source_data()
    sim = data["simulation_configs"][0]
    sim["imported_ir_ids"] = ["ir-pub.wav", "ir-priv.wav"]
    sim["simulation_positions"] = {
        "sources": {"s0": [0, 0, 0]},
        "receivers": {"r-pub": [0, 0, 0], "r-priv": [1, 0, 0]},
        "sound_to_pos_key": {"e0": "s0"},
        "source_directivities": {"s0": {"id": "d1"}},
        "grid_listeners": [{"id": "g-pub", "name": "Stalls"}, {"id": "g-priv", "name": "SECRET GRID"}],
    }
    data["grid_listeners"] = [{"id": "g-pub"}, {"id": "g-priv"}]
    data["share_config"]["listenerIds"].append("g-pub")
    out, _, _ = filter_soundscape(data)
    shared = out["simulation_configs"][0]
    assert shared["imported_ir_ids"] == ["ir-pub.wav"]
    assert shared["simulation_positions"] == {
        "sources": {"s0": [0, 0, 0]},
        "receivers": {"r-pub": [0, 0, 0]},
        "sound_to_pos_key": {"e0": "s0"},
        "grid_listeners": [{"id": "g-pub", "name": "Stalls"}],
    }
    assert "r-priv" not in repr(out) and "g-priv" not in repr(out)
    assert len(sim["simulation_positions"]["receivers"]) == 2  # the owner's data is not mutated


def test_results_name_only_shared_listeners():
    data = {
        "results": [{"receiver_id": "r-priv"}, {"receiver_id": "g-pub-3"}],
        "grid_heatmaps": [{"grid_id": "g-pub"}, {"grid_id": "g-priv"}],
        "free": {"fixed_ids": ["r-priv"]},
    }
    assert filter_results(data, {"r-pub"}, {"g-pub"}) == {
        "results": [{"receiver_id": "g-pub-3"}], "grid_heatmaps": [{"grid_id": "g-pub"}]}


def test_results_keep_the_speech_transfer_for_the_live_listener_metrics():
    """The share view's "At the listeners" block (live STI and SPL) reads each shared pair's speech
    transfer from the public results JSON: it must survive the filter."""
    transfer = {"bands": [125, 250, 500, 1000, 2000, 4000, 8000], "mtf": [[0.9] * 14] * 7, "gain_db": [0.0] * 7}
    data = {"results": [{"receiver_id": "r-pub", "source_id": "s0", "speech_transfer": transfer},
                        {"receiver_id": "r-priv", "source_id": "s0", "speech_transfer": transfer}]}
    out = filter_results(data, {"r-pub"}, set())
    assert out["results"] == [{"receiver_id": "r-pub", "source_id": "s0", "speech_transfer": transfer}]


def test_owner_edit_chat_is_not_shared():
    data = source_data()
    data["analysis_state"]["configs"][1]["editChat"] = [{"role": "user", "content": "owner chat line"}]
    out, _, _ = filter_soundscape(data)
    shared_scene = out["analysis_state"]["configs"][1]
    assert "editChat" not in shared_scene
    assert "owner chat line" not in repr(out)
    assert shared_scene["textInput"] == "public prompt"
    # The owner's data is not mutated.
    assert "editChat" in data["analysis_state"]["configs"][1]


def test_sound_groups_reach_visitors_of_shared_scenes_only():
    data = source_data()
    groups = [
        {"id": "shared", "name": "Shared", "kind": "shared"},
        {"id": "g-zone", "name": "Kitchen", "kind": "zone",
         "zone": {"area": {"polygon": [[0, 0], [1, 0], [1, 1]], "z_min": 0, "z_max": 3},
                  "objectIds": ["obj-a"], "peopleShare": None}},
    ]
    data["analysis_state"]["configs"][1]["sceneGroups"] = groups
    data["analysis_state"]["configs"][2]["sceneGroups"] = [{"id": "g-secret", "name": "SECRET ROOM", "kind": "custom"}]
    data["sound_configs"][0]["scene_group_id"] = "g-zone"
    data["sound_configs"][1]["scene_group_id"] = "g-secret"
    # "s-pub-2" starts like the shared scene's id but is another scene
    data["muted_scene_groups"] = ["s-pub::g-zone", "s-priv::g-secret", "s-pub-2::g-x"]
    data["soloed_scene_groups"] = ["s-priv::g-secret"]
    data["scene_group_volumes_db"] = {"s-pub::shared": -3.0, "s-priv::g-secret": -9.0}

    out, _, _ = filter_soundscape(data)
    SoundscapeData(**out)

    configs = out["analysis_state"]["configs"]
    assert configs[1]["sceneGroups"] == groups
    assert "sceneGroups" not in configs[2]
    assert out["sound_configs"][0]["scene_group_id"] == "g-zone"
    assert "scene_group_id" not in out["sound_configs"][1]
    assert out["muted_scene_groups"] == ["s-pub::g-zone"]
    assert out["soloed_scene_groups"] == []
    assert out["scene_group_volumes_db"] == {"s-pub::shared": -3.0}
    assert "g-secret" not in repr(out) and "SECRET ROOM" not in repr(out)
    assert data["muted_scene_groups"] == ["s-pub::g-zone", "s-priv::g-secret", "s-pub-2::g-x"]  # not mutated


def _zoned(data: dict, index: int, tag: str) -> None:
    """Split scene card ``index`` into one zone run, with results that name ``tag``."""
    data["analysis_state"]["configs"][index].update({
        "zoneRuns": [{
            "groupId": f"g-{tag}", "zoneId": "zone_1",
            "scenarioResult": {"scenarios": [{"title": f"{tag} story"}]}, "scenarioId": f"sc-{tag}",
            "foleyResult": {"foleyId": f"fol-{tag}", "sounds": [{"soundName": f"{tag} kettle"}]},
            "selectedFoleyKeys": [f"{tag} kettle"],
            "speechResult": {"speeches": [{"text": f"{tag} line"}]}, "speechId": f"sp-{tag}",
        }],
        "zonesDecision": "zones",
        "sharedBeds": {"beds": [{"soundName": f"{tag} crowd", "spl": 55}]},
    })


def test_zone_runs_and_shared_beds_follow_the_scene_results():
    """A shared scene keeps its zone runs and Shared beds like its single-scene results; a hidden one keeps none."""
    data = source_data()
    _zoned(data, 1, "PUBLIC")
    _zoned(data, 2, "SECRET")
    out, _, _ = filter_soundscape(data)
    SoundscapeData(**out)

    shared, hidden = out["analysis_state"]["configs"][1], out["analysis_state"]["configs"][2]
    assert shared["zoneRuns"] == data["analysis_state"]["configs"][1]["zoneRuns"]
    assert shared["zonesDecision"] == "zones"
    assert shared["sharedBeds"] == {"beds": [{"soundName": "PUBLIC crowd", "spl": 55}]}
    assert hidden["share_hidden"] is True
    assert not {"zoneRuns", "zonesDecision", "sharedBeds"} & set(hidden)
    assert "SECRET" not in repr(out)


def test_a_zone_run_never_carries_a_private_address():
    data = source_data()
    _zoned(data, 1, "PUBLIC")
    data["analysis_state"]["configs"][1]["zoneRuns"][0]["speechResult"]["audio"] = "/static/sounds/generated/space-9/x.wav"
    shared = without_private_text(filter_soundscape(data)[0], "space-9")["analysis_state"]["configs"][1]
    assert shared["zoneRuns"][0]["speechResult"] == {"speeches": [{"text": "PUBLIC line"}], "audio": ""}


def test_a_scene_without_group_state_stays_without_it():
    out, _, _ = filter_soundscape(source_data())
    assert "muted_scene_groups" not in out and "scene_group_volumes_db" not in out


def test_only_custom_materials_of_shared_simulations_survive():
    out, _, _ = filter_soundscape(source_data())
    assert [m["id"] for m in out["custom_materials"]] == ["user_used"]


def test_simulation_results_are_allowlisted_and_pruned(tmp_path, monkeypatch):
    model_dir = tmp_path / "model"
    model_dir.mkdir()
    (model_dir / "simulation_run-pub_results.json").write_text(json.dumps({"results": [
        {"source_id": "p0", "receiver_id": "r-pub", "acoustic_parameters": {"t30": 1.0}},
        {"source_id": "p0", "receiver_id": "r-priv", "acoustic_parameters": {"t30": 2.0}},
    ]}))
    (model_dir / "simulation_run-priv_results.json").write_text(json.dumps({"results": []}))
    monkeypatch.setattr(share_module, "project_dir", lambda _space, _project: model_dir)
    monkeypatch.setattr(share_module, "TEMP_SIMULATIONS_DIR", str(tmp_path / "temp"))

    payload, _, _ = filter_soundscape(source_data())
    share = PublicShare(
        payload=payload,
        space_id="a" * 32,
        result_runs={"run-pub": "pyroomacoustics"},
        receiver_ids={"r-pub"},
    )
    service = ShareService(metadata=None, projects=None)
    monkeypatch.setattr(service, "get_public_share", lambda _share_id: share)

    data = service.simulation_results("share", "run-pub")
    assert [r["receiver_id"] for r in data["results"]] == ["r-pub"]
    assert service.simulation_results("share", "run-priv") is None
    assert service.simulation_results("share", "unknown") is None


def test_a_grid_listener_names_its_own_points_only():
    """A grid point id is ``<grid id>-<index>``: a grid named like the start of other ids exposes none of them."""
    data = {"results": [{"receiver_id": "receiver-3"}, {"receiver_id": "receiver-x7"}, {"receiver_id": "receiver-3-1"},
                        {"receiver_id": "receiver-12"}]}
    assert filter_results(data, set(), {"receiver"}) == {"results": [{"receiver_id": "receiver-3"},
                                                                     {"receiver_id": "receiver-12"}]}


def test_a_run_in_temp_is_shared_only_when_the_sharing_space_owns_it(tmp_path, monkeypatch):
    """The owner's scene may name any run id: another space's results in temp/ are never served through a share."""
    from services import simulation_owners

    temp = tmp_path / "temp"
    temp.mkdir()
    for run in ("run-mine", "run-theirs"):
        (temp / f"simulation_{run}_results.json").write_text(json.dumps({"results": [{"receiver_id": "r-pub"}]}))
    monkeypatch.setattr(share_module, "project_dir", lambda _space, _project: tmp_path / "model")
    monkeypatch.setattr(share_module, "TEMP_SIMULATIONS_DIR", str(temp))
    monkeypatch.setattr(simulation_owners, "SIMULATION_OWNERS_DIR", str(tmp_path / "owners"))
    monkeypatch.setattr(simulation_owners, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
    space = "a" * 32
    simulation_owners.claim("run-mine", space)
    simulation_owners.claim("run-theirs", "b" * 32)
    share = PublicShare(payload={}, space_id=space,
                        result_runs={"run-mine": "pyroomacoustics", "run-theirs": "pyroomacoustics"},
                        receiver_ids={"r-pub"})
    service = ShareService(metadata=None, projects=None)
    monkeypatch.setattr(service, "get_public_share", lambda _share_id: share)

    assert service.simulation_results("share", "run-mine")["results"] == [{"receiver_id": "r-pub"}]
    assert service.simulation_results("share", "run-theirs") is None
