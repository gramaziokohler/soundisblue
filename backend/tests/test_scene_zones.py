# backend/tests/test_scene_zones.py
"""Zones of a space split into several scenes (utils/scene_zones.py) and the agents around them.

* the analysis answer may name zones in ``ZONE:`` lines (before entry 1, never numbered); a ZONE
  line, wherever it lands, never leaks its group keys into an object;
* zone outlines are built in code: the analysis groups are by type, not by place, so a zone is
  seeded by the small groups listed for it only, every other member goes to the nearest seed on its
  storey, and structure (floors, slabs, model-long walls) is ignored;
* fewer than 2 zones is no split; at most SCENE_ZONES_MAX; people shares add up to 1;
* a zone's foley adds no global background bed (the Shared group's beds come from the shared-beds
  agent), only located ones.
"""

import asyncio

import pytest

from config.constants import (
    BACKGROUND_BED_DBFS_MAX,
    BACKGROUND_BED_DBFS_MIN,
    SCENE_SHARED_BEDS_MAX,
    SCENE_ZONE_OUTLINE_MARGIN_M,
    SCENE_ZONE_STOREY_HEIGHT_M,
    SCENE_ZONES_MAX,
)
from models.schemas import SharedBedsRequest
from services.llm_service import LLMService
from utils.scene_zones import build_zones, parse_zone_lines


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
TWO_ROOMS = (
    "ZONE: Kitchen | domestic kitchen | G1, G2, G5 | 0.3\n"
    "ZONE: Dining | dining room | G3, G4 | 0.7\n"
)


# ── parser ────────────────────────────────────────────────────────────────────
def test_parse_a_good_line_a_missing_share_and_junk():
    parsed = parse_zone_lines(
        "TITLE: Flat\nSPACE: a small flat\n"
        "ZONE: Kitchen | domestic kitchen | G1, g2,G5 | 0.3\n"
        "**ZONE:** Dining | dining room | G3, G4\n"
        "ZONE: no pipes at all\n"
        "ZONE: [short area title] | [typology] | | 0.5\n"
        "1. NAME: Chairs\nGROUPS: G4\n"
    )
    assert parsed == [
        {"title": "Kitchen", "typology": "domestic kitchen", "groups": ["G1", "G2", "G5"], "people_share": 0.3},
        {"title": "Dining", "typology": "dining room", "groups": ["G3", "G4"], "people_share": None},
    ]


def test_parse_reads_a_percentage_and_drops_an_impossible_share():
    parsed = parse_zone_lines("ZONE: A | bar | G1 | 40%\nZONE: B | hall | G2 | 7\n")
    assert [z["people_share"] for z in parsed] == [0.4, None]


# ── outlines ──────────────────────────────────────────────────────────────────
def _zones(text: str = TWO_ROOMS, groups=GROUPS, bbox=BBOX, total=TOTAL) -> list[dict]:
    return build_zones(parse_zone_lines(text), groups, bbox, total)


def test_a_group_spanning_two_rooms_is_split_by_the_nearest_seed():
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
    assert _zones("ZONE: Kitchen | kitchen | G1, G2 | 1\n") == []
    assert _zones("") == []


def test_a_zone_without_a_seed_is_dropped():
    # G4 spans both rooms (no seed) and G5 is structure: "Hall" has nothing to grow from.
    text = TWO_ROOMS + "ZONE: Hall | corridor | G4, G5 | 0.2\n"
    assert [z["title"] for z in _zones(text)] == ["Kitchen", "Dining"]
    assert _zones("ZONE: Kitchen | kitchen | G1 | 0.5\nZONE: Hall | corridor | G4 |\n") == []


def test_a_member_goes_to_a_zone_of_its_own_storey():
    bbox = {
        "a1": _box(0, 0, 0, 1, 1, 1), "a2": _box(1, 1, 0, 2, 2, 1),
        "b1": _box(8, 3, 3.0, 9, 4, 4), "b2": _box(9, 4, 3.0, 9.5, 4.5, 4),
        "up": _box(1, 1, 3.0, 2, 2, 3.9),  # right above zone A, on B's storey
    }
    groups = {"G1": ["a1", "a2"], "G2": ["b1", "b2"], "G3": ["up"]}
    total = {"min": [0, 0, 0], "max": [10, 5, 6]}
    ground, upper = _zones("ZONE: A | shop | G1 |\nZONE: B | office | G2 |\n", groups, bbox, total)
    assert "up" in upper["object_ids"] and "up" not in ground["object_ids"]
    assert upper["outline"]["z_min"] == 3.0


def test_at_most_six_zones():
    bbox = {f"m{i}{k}": _box(i * 2, k, 0, i * 2 + 0.5, k + 0.5, 1) for i in range(8) for k in range(2)}
    groups = {f"G{i + 1}": [f"m{i}0", f"m{i}1"] for i in range(8)}
    text = "".join(f"ZONE: Room {i + 1} | room | G{i + 1} |\n" for i in range(8))
    zones = _zones(text, groups, bbox, {"min": [0, 0, 0], "max": [16, 5, 3]})
    assert len(zones) == SCENE_ZONES_MAX
    assert [z["id"] for z in zones] == [f"zone_{i + 1}" for i in range(SCENE_ZONES_MAX)]


def test_people_shares_add_up_to_one():
    bbox = {f"m{i}{k}": _box(i * 3, k, 0, i * 3 + 0.5, k + 0.5, 1) for i in range(3) for k in range(2)}
    groups = {f"G{i + 1}": [f"m{i}0", f"m{i}1"] for i in range(3)}
    total = {"min": [0, 0, 0], "max": [9, 5, 3]}
    lines = "ZONE: A | bar | G1 | 0.6\nZONE: B | hall | G2 |\nZONE: C | patio | G3 |\n"
    assert [z["people_share"] for z in _zones(lines, groups, bbox, total)] == pytest.approx([0.6, 0.2, 0.2])
    both = "ZONE: A | bar | G1 | 0.9\nZONE: B | hall | G2 | 0.9\n"
    assert [z["people_share"] for z in _zones(both, groups, bbox, total)] == pytest.approx([0.5, 0.5])


def test_a_zone_left_with_one_object_is_dropped_and_its_object_reassigned():
    bbox = {
        "a1": _box(0, 0, 0, 1, 1, 1), "a2": _box(1, 0, 0, 2, 1, 1),
        "b1": _box(8, 3, 0, 9, 4, 1), "b2": _box(9, 3, 0, 9.5, 4, 1),
        "c1": _box(4, 4, 0, 4.5, 4.5, 1),
    }
    groups = {"G1": ["a1", "a2"], "G2": ["b1", "b2"], "G3": ["c1"]}
    text = "ZONE: A | bar | G1 |\nZONE: B | hall | G2 |\nZONE: C | nook | G3 |\n"
    zones = _zones(text, groups, bbox, {"min": [0, 0, 0], "max": [10, 5, 3]})
    assert [z["title"] for z in zones] == ["A", "B"]
    assert "c1" in zones[0]["object_ids"] + zones[1]["object_ids"]


# ── analysis prompt and stream ────────────────────────────────────────────────
def test_analysis_prompt_asks_for_unnumbered_zone_lines_before_entry_1():
    _, user = _service()._build_analyze_3dmodel_prompts([], "[G1] x", None, None)
    assert "ZONE:" in user and user.index("ZONE:") < user.index("1. NAME:")
    assert "2 or more distinct functional areas" in user and "otherwise output none" in user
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


def test_shared_beds_prompt_names_the_space_and_the_bed_band():
    system, user = _service()._build_shared_beds_prompts(
        "a busy family flat on a Sunday", "apartment", "lively", 6, "width 10.00 m",
    )
    assert "a busy family flat on a Sunday" in user and "apartment" in user and "6 people" in user
    assert f"1 to {SCENE_SHARED_BEDS_MAX}" in user and f"{BACKGROUND_BED_DBFS_MIN:g}" in user
    assert "width 10.00 m" in user and "background" in system.lower()


def test_shared_beds_are_global_background_entries_in_the_bed_band(monkeypatch):
    svc = _service()
    beds = [
        {"id": "hvac_1", "soundName": "HVAC", "description": "low air handler hum", "duration": "00:20", "spl": "-10 dBFS"},
        {"id": "street_1", "soundName": "street", "description": "distant traffic", "duration": "", "spl": "-70"},
        {"id": "rain_1", "soundName": "rain", "description": "rain on windows", "duration": "00:30", "spl": ""},
        {"id": "x_1", "soundName": "x", "description": "x", "duration": "00:10", "spl": "-40"},
    ]
    fake = _FakeLLM({"beds": beds})
    monkeypatch.setattr(svc, "_call_llm", fake)
    result = asyncio.run(svc.async_shared_beds(
        user_context="flat", space_typology="apartment", liveliness="calm", people_count=None,
        furniture_list={"meta": {"total_bounds": TOTAL}},
    ))
    out = result["beds"]
    assert len(out) == SCENE_SHARED_BEDS_MAX
    assert [b["spl"] for b in out] == [f"{BACKGROUND_BED_DBFS_MAX:g} dBFS", f"{BACKGROUND_BED_DBFS_MIN:g} dBFS",
                                       "-42 dBFS"]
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
