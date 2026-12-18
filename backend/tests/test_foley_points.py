# backend/tests/test_foley_points.py
"""Positioned background sources: a foley bed heard along a wide opening.

The foley agent places every background sound that has an origin at that origin (grille, window,
door, machine). An opening wider than about FOLEY_WIDE_OPENING_M gets 2 to FOLEY_POINTS_MAX
``points`` along it; code (``utils/foley_points.split_foley_points``) turns such an entry into one
positioned entry per point, each carrying an equal share of the energy, so the opening as a whole
keeps the agent's level. Only room tone without an origin stays non-spatial.
"""

import asyncio
import math

from config.constants import FOLEY_POINTS_MAX, FOLEY_WIDE_OPENING_M
from models.schemas import FoleySoundEvent
from services.llm_service import LLMService
from utils.foley_points import split_foley_points

TOTAL = {"min": [0, 0, -0.2], "max": [10, 5, 3]}
POINTS = [[1.0, 0.0, 1.5], [4.0, 0.0, 1.5], [7.0, 0.0, 1.5]]


def _bed(**extra) -> dict:
    return {"id": "traffic_1", "soundName": "street traffic", "description": "distant city traffic",
            "category": "background sound", "spatial": True, "timestamps": ["00:00"],
            "objectsInvolved": [], "position": [4.0, 0.0, 1.5], "copyCount": 1, "recurrence": None,
            "levelDbA": 45.0, **extra}


def test_a_bed_with_three_points_becomes_three_positioned_entries():
    parts = split_foley_points([_bed(points=POINTS)])

    assert [p["id"] for p in parts] == ["traffic_1_p1", "traffic_1_p2", "traffic_1_p3"]
    assert [p["position"] for p in parts] == POINTS
    for k, part in enumerate(parts, start=1):
        # Equal energy shares: N sources at L - 10·log10(N) sum to L.
        assert math.isclose(part["levelDbA"], 45.0 - 10 * math.log10(3), abs_tol=0.05)
        assert part["soundName"] == f"street traffic (part {k})"
        assert part["description"].startswith("distant city traffic")
        assert part["spatial"] is True and part["category"] == "background sound"
        assert "points" not in part
    # Distinct prompts: identical ones would be one identical (correlated) clip per part.
    assert len({p["description"] for p in parts}) == len(parts)
    total = 10 * math.log10(sum(10 ** (p["levelDbA"] / 10) for p in parts))
    assert math.isclose(total, 45.0, abs_tol=0.1)


def test_a_split_entry_is_placed_by_its_points_not_by_a_linked_object():
    (first, *_rest) = split_foley_points([_bed(points=POINTS, objectsInvolved=["window_a"])])
    assert first["objectsInvolved"] == [] and first["position"] == POINTS[0]


def test_one_point_only_moves_the_entry():
    (bed,) = split_foley_points([_bed(points=[[2.0, 0.0, 1.0]])])
    assert bed["id"] == "traffic_1" and bed["position"] == [2.0, 0.0, 1.0]
    assert bed["levelDbA"] == 45.0 and bed["soundName"] == "street traffic"


def test_entries_without_points_and_bad_points_are_kept_as_they_are():
    plain = _bed()
    no_points = _bed(points=[])
    junk = _bed(points=[[1, 2], "x", [1, "a", 3], [float("nan"), 0, 0]])
    out = split_foley_points([plain, no_points, junk, "not a dict"])
    assert [o["id"] for o in out] == ["traffic_1", "traffic_1", "traffic_1"]
    assert all(o["position"] == [4.0, 0.0, 1.5] and o["levelDbA"] == 45.0 for o in out)


def test_points_are_capped():
    many = [[float(i), 0.0, 1.5] for i in range(FOLEY_POINTS_MAX + 3)]
    parts = split_foley_points([_bed(points=many)])
    assert len(parts) == FOLEY_POINTS_MAX
    assert math.isclose(parts[0]["levelDbA"], 45.0 - 10 * math.log10(FOLEY_POINTS_MAX), abs_tol=0.05)


def test_a_part_without_level_keeps_none_for_the_category_default():
    bed = _bed(points=POINTS)
    del bed["levelDbA"]
    assert all("levelDbA" not in p for p in split_foley_points([bed]))


def test_schema_points_default_to_empty():
    assert FoleySoundEvent.model_fields["points"].default == []
    assert "points" not in LLMService._to_json_schema(FoleySoundEvent).get("required", [])


def test_foley_prompt_places_beds_at_their_origin_and_keeps_global_for_room_tone_only():
    _, user = LLMService.__new__(LLMService)._build_foley_prompts("{}", "{}")
    assert '"points"' in user and f"wider than about {FOLEY_WIDE_OPENING_M:g} m" in user
    assert "grille" in user and "room tone" in user


class _FakeLLM:
    def __init__(self, result: dict):
        self.result = result

    async def __call__(self, *_args, **_kwargs):
        return self.result


def test_foley_agent_output_is_split_and_the_points_are_kept_inside_the_room(monkeypatch):
    svc = LLMService.__new__(LLMService)
    outside = [[1.0, -3.0, 1.5], [4.0, 0.0, 1.5], [7.0, 0.0, 1.5]]  # first point outside the room
    sounds = [_bed(points=outside), _bed(id="room_tone_1", spatial=False, soundName="room tone")]
    monkeypatch.setattr(svc, "_call_llm", _FakeLLM({"sounds": sounds, "crowd": {"prompt": "voices"}}))
    scenario = {"scenarios": [{"title": "t", "duration": "1:00", "events": []}]}

    result = asyncio.run(svc.async_foley_artist(scenario, furniture_list={"meta": {"total_bounds": TOTAL}}))

    by_id = {s["id"]: s for s in result["sounds"]}
    assert set(by_id) == {"traffic_1_p1", "traffic_1_p2", "traffic_1_p3", "room_tone_1"}
    assert by_id["traffic_1_p1"]["position"][1] >= TOTAL["min"][1]
    assert by_id["room_tone_1"]["spatial"] is False
