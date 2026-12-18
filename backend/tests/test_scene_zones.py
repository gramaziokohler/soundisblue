# backend/tests/test_scene_zones.py
"""Zones of a space split into several scenes (utils/scene_zones.py) and the agents around them.

* the analysis groups are by type, not by place, so code first cuts the model into spatial areas
  ``A<n>`` (by storey, then k-means on the objects' centres; structure ignored) and lists them in
  the analysis prompt;
* the analysis answer may name zones in ``ZONE:`` lines made of area keys (before entry 1, never
  numbered); a ZONE line, wherever it lands, never leaks its keys into an object;
* a zone is the areas listed for it (one storey, an area in one zone only) plus the unlisted areas
  nearest to them; two zones of a storey never share floor, and a zone stops under the next storey;
* fewer than 2 zones is no split; at most SCENE_ZONES_MAX; people shares add up to 1;
* a zone's foley adds no global background bed (the Shared group's beds come from the shared-beds
  agent), only located ones; a zone's speech draws its names from its own part of the voice list.
"""

import asyncio

import pytest

from config.constants import (
    LEVEL_DBA_CLAMP,
    LEVEL_DBA_DEFAULTS,
    SCENE_SHARED_BEDS_MAX,
    SCENE_ZONE_OUTLINE_MARGIN_M,
    SCENE_ZONE_STOREY_BELOW_M,
    SCENE_ZONE_STOREY_HEIGHT_M,
    SCENE_ZONES_MAX,
)
from models.schemas import SharedBedsRequest
from services.llm_service import LLMService
from utils.scene_scope import point_in_polygon
from utils.scene_zones import areas_prompt_text, build_zones, parse_zone_lines, spatial_areas


def _service() -> LLMService:
    return LLMService.__new__(LLMService)  # prompt builders need no LLM client


def _box(x0, y0, z0, x1, y1, z1) -> dict:
    return {"min_bounds": [x0, y0, z0], "max_bounds": [x1, y1, z1]}


# A 10 x 5 m flat: kitchen x 0-5, dining x 5-10, 3 m high.
TOTAL = {"min": [0, 0, -0.2], "max": [10, 5, 3]}
BBOX = {
    "fridge": _box(0.2, 0.2, 0, 0.9, 0.9, 1.8),
    "counter": _box(0.2, 3.0, 0, 2.5, 3.6, 0.9),
    "table": _box(7, 2, 0, 8.5, 3, 0.75),
    "chair_k": _box(1, 0.5, 0, 1.5, 1.0, 0.9),     # the kitchen's chair…
    "chair_d1": _box(6.5, 2, 0, 7, 2.5, 0.9),      # …in the same type group as the dining chairs
    "chair_d2": _box(8.6, 4, 0, 9.1, 4.5, 0.9),
    "slab": _box(0, 0, -0.2, 10, 5, 0),
    "lamp_k": _box(1, 1, 2.6, 1.3, 1.3, 2.8),
    "lamp_d": _box(7.5, 2.5, 2.6, 7.8, 2.8, 2.8),
}
GROUPS = {
    "G1": ["fridge"], "G2": ["counter"], "G3": ["table"],
    "G4": ["chair_k", "chair_d1", "chair_d2"], "G5": ["slab"], "G6": ["lamp_k", "lamp_d"],
}
# The areas code cuts: A1 = kitchen (fridge, counter, its chair and lamp), A2 = dining.
TWO_ROOMS = (
    "ZONE: Kitchen | domestic kitchen | A1 | 0.3\n"
    "ZONE: Dining | dining room | A2 | 0.7\n"
)


def _rooms(count: int) -> tuple[dict, dict, dict]:
    """``count`` rooms 8 m apart, two objects each (4 m apart): one area per room, A1… by x."""
    bbox = {f"m{i}{k}": _box(i * 8, k * 4, 0, i * 8 + 0.5, k * 4 + 0.5, 1) for i in range(count) for k in range(2)}
    groups = {f"G{i + 1}": [f"m{i}0", f"m{i}1"] for i in range(count)}
    return groups, bbox, {"min": [0, 0, 0], "max": [count * 8, 5, 3]}


# ── parser ────────────────────────────────────────────────────────────────────
def test_parse_a_good_line_a_missing_share_and_junk():
    parsed = parse_zone_lines(
        "TITLE: Flat\nSPACE: a small flat\n"
        "ZONE: Kitchen | domestic kitchen | A1, a2,A5 | 0.3\n"
        "**ZONE:** Dining | dining room | [A3], A4\n"
        "ZONE: no pipes at all\n"
        "ZONE: [short area title] | [typology] | | 0.5\n"
        "ZONE: By type | groups are not places | G3, G4 | 0.5\n"
        "1. NAME: Chairs\nGROUPS: G4\n"
    )
    assert parsed == [
        {"title": "Kitchen", "typology": "domestic kitchen", "areas": ["A1", "A2", "A5"], "people_share": 0.3},
        {"title": "Dining", "typology": "dining room", "areas": ["A3", "A4"], "people_share": None},
    ]


def test_parse_reads_a_percentage_and_drops_an_impossible_share():
    parsed = parse_zone_lines("ZONE: A | bar | A1 | 40%\nZONE: B | hall | A2 | 7\n")
    assert [z["people_share"] for z in parsed] == [0.4, None]


# ── spatial areas ─────────────────────────────────────────────────────────────
def test_areas_are_cut_by_place_not_by_type():
    # G4 (chairs) and G6 (lamps) stand in both rooms: each member goes to the area it stands in.
    kitchen, dining = spatial_areas(GROUPS, BBOX, TOTAL)
    assert (kitchen["key"], dining["key"]) == ("A1", "A2")
    assert set(kitchen["members"]) == {"fridge", "counter", "chair_k", "lamp_k"}
    assert set(dining["members"]) == {"table", "chair_d1", "chair_d2", "lamp_d"}
    assert kitchen["storey"] == dining["storey"] == 0  # a lamp under the ceiling is not a storey


def test_the_prompt_lists_each_area_with_its_extent_and_groups():
    text = areas_prompt_text(spatial_areas(GROUPS, BBOX, TOTAL), GROUPS)
    first, second = text.splitlines()
    assert first.startswith("[A1] storey 1 (floor z 0.0 m), x ") and second.startswith("[A2] storey 1")
    assert "1 x G1" in first and "1 x G4" in first and "2 x G4" in second and "G5" not in text  # no slab
    assert areas_prompt_text(spatial_areas({"G1": ["fridge"]}, BBOX, TOTAL), GROUPS) == ""  # one area: no split


def test_a_large_open_plan_gets_several_areas_all_over_it():
    # 60 desks of ONE type group over a 40 x 20 m floor: areas cover the centre, not only the ends.
    bbox = {f"d{i}_{j}": _box(i * 4, j * 4, 0, i * 4 + 1.6, j * 4 + 0.8, 0.75) for i in range(10) for j in range(6)}
    areas = spatial_areas({"G1": list(bbox)}, bbox, None)
    assert len(areas) >= 4 and sum(len(a["members"]) for a in areas) == 60
    assert any(14 < a["centre"][0] < 24 for a in areas)


# ── zones ─────────────────────────────────────────────────────────────────────
def _zones(text: str = TWO_ROOMS, groups=GROUPS, bbox=BBOX, total=TOTAL) -> list[dict]:
    return build_zones(parse_zone_lines(text), groups, bbox, total)


def test_a_zone_is_made_of_the_objects_standing_in_its_areas():
    kitchen, dining = _zones()
    assert kitchen["id"] == "zone_1" and dining["id"] == "zone_2"
    assert kitchen["title"] == "Kitchen" and dining["typology"] == "dining room"
    assert set(kitchen["object_ids"]) == {"fridge", "counter", "chair_k", "lamp_k"}
    assert set(dining["object_ids"]) == {"table", "chair_d1", "chair_d2", "lamp_d"}


def test_a_floor_slab_is_ignored_and_the_outline_hulls_the_members_with_room_to_walk():
    # The outline is a hard boundary for guessed positions (people talking, walking): it is the hull
    # of the members grown by SCENE_ZONE_OUTLINE_MARGIN_M (clipped to the model), a full storey high.
    kitchen, dining = _zones()
    assert "slab" not in kitchen["object_ids"] + dining["object_ids"]
    outline = kitchen["outline"]
    xs = [p[0] for p in outline["polygon"]]
    ys = [p[1] for p in outline["polygon"]]
    m = SCENE_ZONE_OUTLINE_MARGIN_M
    assert (min(xs), max(xs), min(ys), max(ys)) == (max(0, 0.2 - m), 2.5 + m, max(0, 0.2 - m), 3.6 + m)
    assert (outline["z_min"], outline["z_max"]) == (0, max(2.8, SCENE_ZONE_STOREY_HEIGHT_M))
    assert max(p[0] for p in dining["outline"]["polygon"]) == min(10, 9.1 + m)


def test_a_standing_speaker_next_to_a_low_table_is_not_pulled_onto_it():
    from utils.scene_scope import clamp_to_area

    _, dining = _zones()
    # 1.6 m high, 0.5 m off the table's edge (y = 2, the dining members' lowest y): inside the zone, so it
    # stays where it is. The bare hull would have pulled it onto the edge.
    assert clamp_to_area([7.75, 1.5, 1.6], dining["outline"]) == [7.75, 1.5, 1.6]


def test_one_zone_is_no_split():
    assert _zones("ZONE: Kitchen | kitchen | A1, A2 | 1\n") == []
    assert _zones("") == []


def test_a_zone_without_an_area_of_its_own_is_dropped():
    # A9 does not exist; A1 already belongs to the Kitchen.
    assert [z["title"] for z in _zones(TWO_ROOMS + "ZONE: Hall | corridor | A9 | 0.2\n")] == ["Kitchen", "Dining"]
    assert _zones("ZONE: Kitchen | kitchen | A1 | 0.5\nZONE: Hall | corridor | A1 |\n") == []


def test_an_unlisted_area_joins_the_nearest_zone_so_no_part_of_the_floor_is_left_out():
    groups, bbox, total = _rooms(4)
    west, east = _zones("ZONE: West | bar | A1 |\nZONE: East | hall | A4 |\n", groups, bbox, total)
    assert set(west["object_ids"]) == {"m00", "m01", "m10", "m11"}
    assert set(east["object_ids"]) == {"m20", "m21", "m30", "m31"}


def test_two_zones_of_a_storey_never_share_floor():
    groups, bbox, total = _rooms(4)
    text = "ZONE: A | a | A1, A2 |\nZONE: B | b | A3 |\nZONE: C | c | A4 |\n"
    zones = _zones(text, groups, bbox, total)
    assert len(zones) == 3
    for x in range(0, 320):
        for y in range(0, 50, 5):
            inside = [z["id"] for z in zones if point_in_polygon((x / 10 + 0.01, y / 10 + 0.01), z["outline"]["polygon"])]
            assert len(inside) <= 1, (x, y, inside)
    for zone in zones:  # and every object still stands inside its own zone
        for member in zone["object_ids"]:
            lo, hi = bbox[member]["min_bounds"], bbox[member]["max_bounds"]
            assert point_in_polygon(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2), zone["outline"]["polygon"])


def test_storeys_are_separate_areas_and_a_zone_stops_under_the_next_storey():
    bbox = {
        "a1": _box(0, 0, 0, 1, 1, 1), "a2": _box(1, 1, 0, 2, 2, 1),
        "b1": _box(8, 3, 3.0, 9, 4, 4), "b2": _box(9, 4, 3.0, 9.5, 4.5, 4),
        "up": _box(1, 1, 3.0, 2, 2, 3.9),  # right above zone A, on B's storey
    }
    groups = {"G1": ["a1", "a2"], "G2": ["b1", "b2"], "G3": ["up"]}
    total = {"min": [0, 0, 0], "max": [10, 5, 6]}
    assert [(a["key"], a["storey"]) for a in spatial_areas(groups, bbox, total)] == [("A1", 0), ("A2", 1)]
    # A zone holds one storey: A2, listed for A too, stays with B.
    ground, upper = _zones("ZONE: A | shop | A1, A2 |\nZONE: B | office | A2 |\n", groups, bbox, total)
    assert set(ground["object_ids"]) == {"a1", "a2"} and "up" in upper["object_ids"]
    assert upper["outline"]["z_min"] == 3.0
    assert ground["outline"]["z_max"] == 3.0 - SCENE_ZONE_STOREY_BELOW_M


def test_at_most_six_zones():
    groups, bbox, total = _rooms(8)
    text = "".join(f"ZONE: Room {i + 1} | room | A{i + 1} |\n" for i in range(8))
    zones = _zones(text, groups, bbox, total)
    assert len(zones) == SCENE_ZONES_MAX
    assert [z["id"] for z in zones] == [f"zone_{i + 1}" for i in range(SCENE_ZONES_MAX)]
    assert sum(len(z["object_ids"]) for z in zones) == 16  # the two rooms left join their neighbours


def test_people_shares_add_up_to_one():
    groups, bbox, total = _rooms(3)
    lines = "ZONE: A | bar | A1 | 0.6\nZONE: B | hall | A2 |\nZONE: C | patio | A3 |\n"
    assert [z["people_share"] for z in _zones(lines, groups, bbox, total)] == pytest.approx([0.6, 0.2, 0.2])
    both = "ZONE: A | bar | A1 | 0.9\nZONE: B | hall | A2 | 0.9\n"
    assert [z["people_share"] for z in _zones(both, groups, bbox, total)] == pytest.approx([0.5, 0.5])


def test_a_zone_left_with_one_object_is_dropped_and_its_object_reassigned():
    bbox = {
        "a1": _box(0, 0, 0, 1, 1, 1), "a2": _box(1, 0, 0, 2, 1, 1), "a3": _box(0, 1, 0, 1, 2, 1),
        "b1": _box(20, 0, 0, 21, 1, 1), "b2": _box(20, 1, 0, 21, 2, 1),
        "c1": _box(10, 8, 0, 10.5, 8.5, 1),
    }
    groups = {"G1": ["a1", "a2", "a3"], "G2": ["b1", "b2"], "G3": ["c1"]}
    total = {"min": [0, 0, 0], "max": [21, 9, 3]}
    assert [a["members"] for a in spatial_areas(groups, bbox, total)] == [["a1", "a2", "a3"], ["c1"], ["b1", "b2"]]
    zones = _zones("ZONE: A | bar | A1 |\nZONE: C | nook | A2 |\nZONE: B | hall | A3 |\n", groups, bbox, total)
    assert [z["title"] for z in zones] == ["A", "B"]
    assert "c1" in zones[0]["object_ids"] + zones[1]["object_ids"]


# ── analysis prompt and stream ────────────────────────────────────────────────
def test_analysis_prompt_asks_for_unnumbered_zone_lines_before_entry_1():
    _, user = _service()._build_analyze_3dmodel_prompts([], "[G1] x", None, None, "[A1] storey 1\n[A2] storey 1")
    assert "ZONE:" in user and user.index("ZONE:") < user.index("1. NAME:")
    assert "2 or more distinct functional areas" in user and "otherwise output none" in user
    assert "keys of the spatial areas A<n>" in user and "never of group keys" in user
    assert user.rstrip().endswith("[A1] storey 1\n[A2] storey 1")
    # A model with a single area cannot be split: no ZONE line is asked for.
    _, single = _service()._build_analyze_3dmodel_prompts([], "[G1] x", None, None)
    assert "ZONE: [" not in single and "Spatial areas" not in single
    zone_lines = [line for line in user.splitlines() if "ZONE:" in line]
    assert all(not line.lstrip()[:1].isdigit() for line in zone_lines)


def _entities() -> list[dict]:
    def entity(eid: str) -> dict:
        b = BBOX[eid]
        lo, hi = b["min_bounds"], b["max_bounds"]
        return {"id": eid, "speckle_type": "Mesh",
                "bbox": {"min": dict(zip("xyz", lo)), "max": dict(zip("xyz", hi))}}
    return [entity(eid) for eid in BBOX]


def _stream(svc: LLMService, monkeypatch, answer: str) -> list[dict]:
    entities = _entities()
    monkeypatch.setattr(svc, "_prepare_analysis_prompts", lambda *_a, **_k: (entities, "s", "u", GROUPS))

    async def chunks(*_args, **_kwargs):
        for i in range(0, len(answer), 17):  # odd chunks: lines arrive cut in pieces
            yield answer[i:i + 17]

    monkeypatch.setattr(svc, "_stream_llm_chunks", chunks)

    async def run():
        return [e async for e in svc.stream_analyze_3dmodel(entities)]

    return asyncio.run(run())


ANALYSIS = (
    "TITLE: Flat\nSPACE: a small flat with a kitchen and a dining room\n"
    f"{TWO_ROOMS}\n"
    "1. NAME: Fridge\nDESCRIPTION: cold\nMATERIAL: steel\nQUANTITY: 1\nGROUPS: G1\n\n"
    "2. NAME: Chairs\nDESCRIPTION: seats\nMATERIAL: wood\nQUANTITY: 3\nGROUPS: G4\n"
)


def test_the_stream_yields_the_zones_once_after_the_objects(monkeypatch):
    events = _stream(_service(), monkeypatch, ANALYSIS)
    assert [e["type"] for e in events] == ["space_title", "space_description", "object", "object", "zones"]
    zones = events[-1]["zones"]
    assert [z["title"] for z in zones] == ["Kitchen", "Dining"]
    assert set(zones[0]["object_ids"]) == {"fridge", "counter", "chair_k", "lamp_k"}


def test_a_zone_line_after_the_list_does_not_leak_into_the_last_object(monkeypatch):
    late = ANALYSIS.replace(TWO_ROOMS, "") + "\n" + TWO_ROOMS
    events = _stream(_service(), monkeypatch, late)
    chairs = [e for e in events if e["type"] == "object"][-1]
    assert set(chairs["object_ids"]) == {"chair_k", "chair_d1", "chair_d2"}
    assert events[-1]["type"] == "zones" and len(events[-1]["zones"]) == 2


def test_no_zones_event_without_a_split(monkeypatch):
    events = _stream(_service(), monkeypatch, ANALYSIS.replace(TWO_ROOMS, ""))
    assert "zones" not in [e["type"] for e in events]


# ── zone foley and shared beds ────────────────────────────────────────────────
def test_a_zone_foley_prompt_adds_no_global_bed():
    svc = _service()
    _, whole = svc._build_foley_prompts("{}", "{}", "balanced")
    _, zone = svc._build_foley_prompts("{}", "{}", "balanced", include_background=False)
    assert "Always add at least one background" in whole
    assert "Always add at least one background" not in zone
    assert "Do not add global background beds" in zone and "Shared group provides them" in zone
    assert "A LOCATED bed tied to an object of this zone" in zone
    assert "outside world heard through the facade" in zone  # the Shared group has the street too


def test_a_zone_speech_prompt_draws_names_from_its_own_part_of_the_voice_list():
    from utils.speech_characters import characters_by_gender

    svc = _service()
    zone = {"title": "Kitchen", "index": 1, "count": 3, "people_share": 0.3, "other_titles": ["Dining", "Hall"]}
    _, whole = svc._build_speech_prompts("{}")
    _, zoned = svc._build_speech_prompts("{}", zone=zone)
    assert "this zone's part of the list" not in whole
    assert "this zone's part of the list" in zoned and characters_by_gender(1, 3) in zoned
    parts = [set(characters_by_gender(i, 3).replace("female voices: ", "").replace("male voices: ", "")
                 .replace(";", ",").split(", ")) for i in range(3)]
    assert not (parts[0] & parts[1]) and not (parts[1] & parts[2]) and not (parts[0] & parts[2])


class _FakeLLM:
    def __init__(self, result: dict):
        self.result = result
        self.prompts: list[tuple[str, str]] = []

    async def __call__(self, user_prompt, system_prompt, **_kwargs):
        self.prompts.append((system_prompt, user_prompt))
        return self.result


FOLEY_SOUNDS = [
    {"id": "room_tone_1", "soundName": "room tone", "category": "background sound", "spatial": False,
     "position": [5, 2.5, 1.5], "objectsInvolved": [], "timestamps": ["00:00"], "recurrence": None, "copyCount": 1},
    {"id": "fridge_hum_1", "soundName": "fridge hum", "category": "background sound", "spatial": False,
     "position": [], "objectsInvolved": ["fridge"], "timestamps": ["00:00"], "recurrence": None, "copyCount": 1},
    {"id": "vent_1", "soundName": "vent", "category": "background", "spatial": True,
     "position": [1, 1, 2.7], "objectsInvolved": [], "timestamps": ["00:00"], "recurrence": None, "copyCount": 1},
    {"id": "steps_1", "soundName": "steps", "category": "sound event", "spatial": False,
     "position": [1, 2, 0.05], "objectsInvolved": [], "timestamps": ["00:03"], "recurrence": None, "copyCount": 1},
]


def _foley_ids(monkeypatch, zone: dict | None) -> tuple[list[str], str]:
    svc = _service()
    fake = _FakeLLM({"sounds": [dict(s) for s in FOLEY_SOUNDS], "crowd": {"prompt": "voices"}})
    monkeypatch.setattr(svc, "_call_llm", fake)
    scenario = {"scenarios": [{"title": "t", "duration": "1:00", "events": []}],
                "scope": {"focus_ids": [], "area": None, "viewpoint": None, "zone": zone}}
    result = asyncio.run(svc.async_foley_artist(scenario, furniture_list={"meta": {"total_bounds": TOTAL}}))
    return [s["id"] for s in result["sounds"]], fake.prompts[0][1]


def test_a_zone_foley_keeps_located_beds_only(monkeypatch):
    zone = {"title": "Kitchen", "index": 0, "count": 2, "people_share": 0.3, "other_titles": ["Dining"]}
    ids, prompt = _foley_ids(monkeypatch, zone)
    assert ids == ["fridge_hum_1", "vent_1", "steps_1"]
    assert "Do not add global background beds" in prompt


def test_a_scene_without_zone_keeps_its_global_beds(monkeypatch):
    ids, prompt = _foley_ids(monkeypatch, None)
    assert ids == ["room_tone_1", "fridge_hum_1", "vent_1", "steps_1"]
    assert "Always add at least one background" in prompt


def test_shared_beds_prompt_names_the_space_and_the_level_scale():
    system, user = _service()._build_shared_beds_prompts(
        "a busy family flat on a Sunday", "apartment", "lively", 6, "width 10.00 m",
    )
    assert "a busy family flat on a Sunday" in user and "apartment" in user and "6 people" in user
    assert f"1 to {SCENE_SHARED_BEDS_MAX}" in user and "dB(A) at 1 m" in user
    assert "width 10.00 m" in user and "background" in system.lower()


def test_shared_beds_are_global_background_entries_in_the_background_band(monkeypatch):
    svc = _service()
    beds = [
        {"id": "hvac_1", "soundName": "HVAC", "description": "low air handler hum", "duration": "00:20", "levelDbA": 95},
        {"id": "street_1", "soundName": "street", "description": "distant traffic", "duration": "", "levelDbA": 5},
        {"id": "rain_1", "soundName": "rain", "description": "rain on windows", "duration": "00:30"},
        {"id": "x_1", "soundName": "x", "description": "x", "duration": "00:10", "levelDbA": 40},
    ]
    fake = _FakeLLM({"beds": beds})
    monkeypatch.setattr(svc, "_call_llm", fake)
    result = asyncio.run(svc.async_shared_beds(
        user_context="flat", space_typology="apartment", liveliness="calm", people_count=None,
        furniture_list={"meta": {"total_bounds": TOTAL}},
    ))
    out = result["beds"]
    assert len(out) == SCENE_SHARED_BEDS_MAX
    lo, hi = LEVEL_DBA_CLAMP["background"]
    assert [b["levelDbA"] for b in out] == [hi, lo, LEVEL_DBA_DEFAULTS["background"]]
    for bed in out:
        assert bed["category"] == "background sound" and bed["oneShot"] is False and bed["copyCount"] == 1
        assert bed["spatial"] is False and bed["objectsInvolved"] == [] and bed["timestamps"] == ["00:00"]
        assert bed["recurrence"] is None and bed["position"] == [5.0, 2.5, 1.4]
        assert bed["duration"]
    assert "infer the number of people" in fake.prompts[0][1]  # no people count given


def test_shared_beds_request_defaults():
    request = SharedBedsRequest()
    assert request.user_context == "" and request.space_typology == "" and request.people_count is None
    assert request.analysis_id is None
