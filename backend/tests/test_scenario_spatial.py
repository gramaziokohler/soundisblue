# backend/tests/test_scenario_spatial.py
"""Room extents and people handling of the scenario agents (scenarist / foley / speech).

* the room the agents place sounds in follows the precedence model analysis > request bounds >
  room size the scenarist read from the prompt ("a room of 8x10x4") > virtual room;
* LLM-guessed positions are clamped inside the room (horizontal margin, floor to ceiling);
* without a people count the scenarist infers the people, and with the virtual room it may
  replace it by a size the prompt states;
* the foley and speech prompts carry the readable extents and the placement rules;
* a background bed with a location (window, vent…) keeps its `spatial` flag through orchestration.
"""

from models.schemas import FoleyArtistRequest, Scenario, ScenaristStreamRequest
from routers.generation import _load_furniture_list
from services.llm_service import LLMService
from utils.spatial import clamp_position, scenario_room_bounds

MARGIN = 0.2
STATED_ROOM = {"scenarios": [{"roomDimensions": [8, 10, 4]}]}
SPACE = "0" * 32  # no analysis is read: the space only names the folder it would come from


def _service() -> LLMService:
    # Prompt builders need no LLM client.
    return LLMService.__new__(LLMService)


def test_room_from_prompt_replaces_virtual_room():
    meta = _load_furniture_list(SPACE, None, None, STATED_ROOM)["meta"]
    assert meta["room_source"] == "scenario"
    assert meta["total_bounds"]["min"] == [-4, -5, 0]
    assert meta["total_bounds"]["max"] == [4, 5, 4]


def test_room_precedence_and_fallbacks():
    assert _load_furniture_list(SPACE, None, None, None)["meta"]["room_source"] == "default"
    implausible = {"scenarios": [{"roomDimensions": [0.1, 10, 4]}]}
    assert _load_furniture_list(SPACE, None, None, implausible)["meta"]["room_source"] == "default"
    live = {"min": [0, 0, 0], "max": [20, 30, 5]}
    assert _load_furniture_list(SPACE, None, live, STATED_ROOM)["meta"]["room_source"] == "request"
    assert scenario_room_bounds({"scenarios": [{"roomDimensions": []}]}) is None


def test_clamp_position():
    bounds = _load_furniture_list(SPACE, None, None, STATED_ROOM)["meta"]["total_bounds"]
    assert clamp_position([10, -9, 7], bounds, MARGIN) == [3.8, -4.8, 4.0]
    assert clamp_position([1, 2, 0.05], bounds, MARGIN) == [1.0, 2.0, 0.05]
    assert clamp_position(["a", 1, 2], bounds, MARGIN) == []
    assert clamp_position([1, 2, 3], None, MARGIN) == [1.0, 2.0, 3.0]


def test_entry_positions_clamped_and_linked_left_empty():
    furniture = _load_furniture_list(SPACE, None, None, STATED_ROOM)
    entries = [{"position": [99, 0, 1.6]}, {"position": []}]
    LLMService._clamp_entry_positions(entries, furniture)
    assert entries == [{"position": [3.8, 0.0, 1.6]}, {"position": []}]


def test_scenarist_prompt_infers_people_and_room():
    svc = _service()
    fc, has_furniture, extents, is_default = svc._scenarist_furniture_context(
        _load_furniture_list(SPACE, None, None, None)
    )
    assert is_default and extents and not has_furniture
    _, inferred = svc._build_scenarist_prompts(
        "a room of 8x10x4, 2 people and 3 children", fc, 60, None, 9,
        has_furniture=has_furniture, room_bounds=extents, room_is_default=is_default,
    )
    assert "infer it" in inferred and "ASSUMED default room" in inferred
    assert "hasSpeech" in inferred and "roomDimensions" in inferred

    _, fixed = svc._build_scenarist_prompts(None, fc, 60, 4, 9, has_furniture=False, room_bounds=extents)
    assert "People Count: 4" in fixed and "fixed by the 3D model" in fixed
    assert '"roomDimensions": [],' in fixed


def test_scenarist_default_room_is_not_a_hard_limit():
    """With the virtual room, the prompt must not pin positions to its extents (the LLM kept
    6x10x3 m for "a large auditorium") and must always ask for the room it sized."""
    svc = _service()
    fc, _, extents, _ = svc._scenarist_furniture_context(_load_furniture_list(SPACE, None, None, None))
    system, user = svc._build_scenarist_prompts(
        "a conference in a large auditorium", fc, 30, None, 9,
        has_furniture=False, room_bounds=extents, room_is_default=True,
    )
    assert "NOT a limit" in system and "room you size in rule 6" in user
    assert "INSIDE these extents" not in user
    assert "large auditorium ~" in user and "ALWAYS report the room" in user
    assert '"roomDimensions": [<width>, <depth>, <height>]' in user
    assert '"roomDimensions": [],' not in user


def test_foley_and_speech_prompts_carry_room_extents():
    svc = _service()
    extents = svc._room_extents(_load_furniture_list(SPACE, None, None, STATED_ROOM))
    _, foley = svc._build_foley_prompts("{}", "{}", "balanced", room_extents=extents)
    _, speech = svc._build_speech_prompts("{}", "{}", language="French", room_extents=extents)
    for prompt in (foley, speech):
        assert "SPATIAL PLACEMENT" in prompt and "width 8.00 m" in prompt


def test_scenario_and_foley_prompts_carry_the_realism_rules():
    svc = _service()
    _, scenario = svc._build_scenarist_prompts(None, "{}", 60, 3, 9, has_furniture=False, liveliness="lively")
    assert "Nobody Freezes" in scenario and "Behaviour Over Decor" in scenario
    assert "Outside World" in scenario and "Atmosphere: Lively" in scenario
    _, foley = svc._build_foley_prompts("{}", "{}", "balanced", liveliness="calm")
    for rule in ("LISTEN BETWEEN THE LINES", "RECURRING ACTIVITIES", "VENUE SOURCES", '"recurrence"'):
        assert rule in foley
    assert "at most one off-screen venue source" in foley
    # Backgrounds are specific noise sources, never a generic "room tone".
    assert "SPECIFIC, nameable noise sources" in foley and "distant motorcycle" in foley


def test_foley_prompt_generates_crowd_voices():
    """Crowd voices are a Text-to-Audio prompt, never a catalogue recording."""
    svc = _service()
    _, foley = svc._build_foley_prompts("{}", "{}", "balanced")
    assert "CROWD VOICES" in foley and "Text-to-Audio prompt of indistinct voices" in foley
    assert "catalogName" not in foley and "catalogue" not in foley.lower()
    assert "crowd_catalog" not in FoleyArtistRequest.model_fields


def test_foley_schema_forces_a_crowd_choice():
    """An optional `crowd` let Gemini answer null, dropping the catalogue pick."""
    from models.schemas import FoleyOutput

    schema = LLMService._to_json_schema(FoleyOutput)
    assert "crowd" in schema["required"]
    assert "anyOf" not in schema["properties"]["crowd"]  # no null branch
    choice = schema["$defs"]["FoleyCrowdChoice"]
    assert set(choice["required"]) == {"prompt"}


def test_speech_prompt_scales_social_density():
    svc = _service()
    scenarios = [{"duration": "1:00", "peopleCount": 8, "peopleDescription": "8 friends"}]
    _, calm = svc._build_speech_prompts("{}", liveliness="calm", scenarios=scenarios)
    _, lively = svc._build_speech_prompts("{}", liveliness="lively", scenarios=scenarios)
    assert "SOCIAL SCENES" in lively and "The scene has 8 people (8 friends)" in lively
    # 2 vs 5 lines per speaker per 30 s over a 60 s scene.
    assert "about 4 lines per speaker" in calm and "about 10 lines per speaker" in lively


def test_schema_defaults():
    scenario = Scenario(title="t", duration="1:00", peopleCount=5, likeliness=9, events=[])
    assert scenario.hasSpeech and scenario.roomDimensions == [] and scenario.peopleDescription == ""
    assert ScenaristStreamRequest().people_count is None


def test_spatial_background_flag_survives_orchestration():
    svc = _service()
    _, prompt = svc._build_foley_prompts("{}", "{}", "balanced")
    assert '"spatial"' in prompt
    foley = {"sounds": [
        {"id": "traffic_1", "soundName": "traffic", "category": "background sound", "spatial": True,
         "position": [3.8, 0, 1.5], "timestamps": ["00:00"]},
        {"id": "room_tone_1", "soundName": "room tone", "category": "background sound",
         "position": [0, 0, 1.5], "timestamps": ["00:00"]},
    ]}
    llm = {"playlist": [
        {"id": sid, "trigger": {"type": "absolute", "expression": ["00:00"], "delay": [0]},
         "variants": [1], "spl": "50 dB"}
        for sid in ("traffic_1", "room_tone_1")
    ]}
    playlist = svc._merge_orchestrate_playlist(llm, foley, {"speeches": []})["playlist"]
    spatial = {e["id"]: e["spatial"] for e in playlist}
    assert spatial == {"traffic_1": True, "room_tone_1": False}


# ── Scene scope (focus objects, drawn area, photo viewpoint, zone) ────────────

SCOPE_AREA = {"polygon": [[0, 0], [4, 0], [4, 4], [0, 4]], "z_min": 0.0, "z_max": 3.0}
FOCUS_ID = f"{57:032x}"


def _scoped_furniture() -> dict:
    """A 40 x 40 m room whose 100 chairs all sit in the 4 x 4 m area (too many to sample them all)."""
    chairs = {
        f"{i:032x}": {"min_bounds": [i * 0.03, 1, 0], "max_bounds": [i * 0.03 + 0.5, 1.5, 0.9]}
        for i in range(100)
    }
    return {
        "architecturalObjects": [
            {"name": "Chairs", "object_ids": chairs},
            {"name": "Sofa", "object_ids": {"sofa": {"min_bounds": [30, 30, 0], "max_bounds": [31, 31, 1]}}},
        ],
        "meta": {"total_bounds": {"min": [0, 0, 0], "max": [40, 40, 3]}, "room_source": "model"},
    }


def _scope() -> dict:
    return {
        "focus_ids": [FOCUS_ID],
        "area": SCOPE_AREA,
        "viewpoint": {"listener_name": "Bar", "position": [2, -1, 1.6], "forward": [0, 1, 0],
                      "focal_length_mm": None},
        "zone": None,
    }


class _FakeLLM:
    """Stands in for ``LLMService._call_llm``: records the prompts, returns a canned result."""

    def __init__(self, result: dict):
        self.result = result
        self.prompts: list[tuple[str, str]] = []

    async def __call__(self, user_prompt, system_prompt, **_kwargs):
        self.prompts.append((system_prompt, user_prompt))
        return self.result


def _scenario_args() -> tuple:
    return ("a bar", "{}", 60, 4, 9)


def test_scenarist_prompt_without_scope_is_unchanged():
    svc = _service()
    kwargs = {"has_furniture": True, "room_bounds": "x from 0 to 4 m"}
    before = svc._build_scenarist_prompts(*_scenario_args(), **kwargs)
    after = svc._build_scenarist_prompts(
        *_scenario_args(), **kwargs, focus_ids=None, area_extents=None, viewpoint_text=None, zone=None,
    )
    assert before == after
    assert "Use the WHOLE space" in before[0] and "FOCUS" not in before[1]


def test_scenarist_prompt_carries_focus_area_viewpoint_and_zone():
    svc = _service()
    system, user = svc._build_scenarist_prompts(
        *_scenario_args(), has_furniture=True,
        focus_ids=["f1", "f2"], area_extents="x from 0.00 to 4.00 m",
        viewpoint_text="The reference image was taken from listener Bar at [2.00, -1.00, 1.60] (m).",
        zone={"title": "Bar", "index": 0, "count": 2, "people_share": 0.4, "other_titles": ["Dining"]},
    )
    assert "Centre the activity around and near the FOCUS objects (f1, f2)" in user
    assert "other objects of the space may still be used" in user
    assert "Place every action inside the area (x from 0.00 to 4.00 m)" in user
    assert "Use the WHOLE space" not in system  # no contradiction with the area
    assert "taken from listener Bar at [2.00, -1.00, 1.60] (m)" in user
    assert "This scene is zone 1 of 2: Bar." in user and "about 40% of the people" in user
    assert "The other zones (Dining) are covered separately" in user


def test_stream_scenarist_scopes_furniture_and_saves_the_scope(monkeypatch):
    import asyncio

    import services.llm_service as llm_module

    saved: dict = {}
    monkeypatch.setattr(llm_module, "_save_agent_result", lambda *args: saved.update(args[3]))
    svc = _service()
    fake = _FakeLLM({"scenarios": [], "found": False})
    monkeypatch.setattr(svc, "_call_llm", fake)

    async def run():
        return [e async for e in svc.stream_scenarist_agent(
            SPACE, user_context="a bar", furniture_list=_scoped_furniture(),
            screenshots=["data:image/png;base64,AAAA"], scope=_scope(),
        )]

    asyncio.run(run())
    _, user = fake.prompts[0]
    assert FOCUS_ID in user and "FOCUS objects" in user  # sampled even among 100 chairs
    assert "Place every action inside the area" in user
    assert '"sofa"' not in user and '"also": "Sofa"' in user  # dropped, named once
    assert "taken from listener Bar" in user and "Chairs (ids:" in user
    assert saved["scope"] == _scope()


def test_stream_scenarist_skips_the_viewpoint_without_an_image(monkeypatch):
    import asyncio

    import services.llm_service as llm_module

    monkeypatch.setattr(llm_module, "_save_agent_result", lambda *args: None)
    svc = _service()
    fake = _FakeLLM({"scenarios": [], "found": False})
    monkeypatch.setattr(svc, "_call_llm", fake)

    async def run():
        return [e async for e in svc.stream_scenarist_agent(
            SPACE, user_context="a bar", furniture_list=_scoped_furniture(), scope=_scope(),
        )]

    asyncio.run(run())
    assert "taken from listener" not in fake.prompts[0][1]


def test_foley_and_speech_never_see_the_focus_ids(monkeypatch):
    import asyncio

    svc = _service()
    scenario = {"scenarios": [{"title": "t", "duration": "1:00", "events": []}], "scope": _scope()}
    foley = _FakeLLM({"sounds": [
        {"id": "steps_1", "soundName": "steps", "category": "sound event", "position": [9, 2, 0.05],
         "timestamps": ["00:01"], "recurrence": None, "copyCount": 1},
        {"id": "chair_1", "soundName": "chair", "category": "sound event", "position": [],
         "linkedObjects": ["sofa"], "timestamps": ["00:02"], "recurrence": None, "copyCount": 1},
    ], "crowd": None})
    monkeypatch.setattr(svc, "_call_llm", foley)
    result = asyncio.run(svc.async_foley_artist(scenario, furniture_list=_scoped_furniture()))
    _, user = foley.prompts[0]
    assert FOCUS_ID not in user and "FOCUS" not in user
    assert "inside the area" in user and '"sofa"' not in user
    positions = {s["id"]: s["position"] for s in result["sounds"]}
    assert positions == {"steps_1": [4.0, 2.0, 0.05], "chair_1": []}

    speech = _FakeLLM({"speeches": [
        {"id": "Clara_1", "timestamps": ["00:01"], "character": "Clara", "gender": "female",
         "script": "Hi", "position": [2, 9, 1.6], "style": ""},
    ]})
    monkeypatch.setattr(svc, "_call_llm", speech)
    result = asyncio.run(svc.async_speech_agent(scenario, furniture_list=_scoped_furniture()))
    _, user = speech.prompts[0]
    assert FOCUS_ID not in user and "FOCUS" not in user and "inside the area" in user
    assert result["speeches"][0]["position"] == [2.0, 4.0, 1.6]


def test_entry_positions_clamped_into_the_area_and_linked_left_empty():
    furniture = _scoped_furniture()
    entries = [{"position": [9, 2, 0.05]}, {"position": [1, 1, 1]}, {"position": []}]
    LLMService._clamp_entry_positions(entries, furniture, SCOPE_AREA)
    assert entries == [{"position": [4.0, 2.0, 0.05]}, {"position": [1.0, 1.0, 1.0]}, {"position": []}]


def test_scenarist_request_accepts_a_scope():
    request = ScenaristStreamRequest(scope={
        "focus_ids": ["a"], "area": SCOPE_AREA,
        "viewpoint": {"position": [0, 0, 1.6], "forward": [0, 1, 0]},
        "zone": {"title": "Bar", "index": 0, "count": 2},
    })
    assert request.scope.area.z_max == 3.0 and request.scope.viewpoint.listener_name == ""
    assert ScenaristStreamRequest().scope is None
