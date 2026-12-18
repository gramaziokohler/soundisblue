# backend/services/llm_service.py
# LLM Service for text generation and prompts

"""LLM service that builds prompts and runs the model-analysis, scenarist, foley, speech and orchestration agents."""

import asyncio
import base64
import json
import logging
import math
import re
import time

logger = logging.getLogger(__name__)
try:
    import google.genai as genai
    from google.genai.errors import ClientError
    GOOGLE_GENAI_AVAILABLE = True
except ImportError:
    genai = None
    ClientError = None
    GOOGLE_GENAI_AVAILABLE = False

try:
    import openai as _openai_module
    OPENAI_AVAILABLE = True
except ImportError:
    _openai_module = None
    OPENAI_AVAILABLE = False

try:
    import anthropic as _anthropic_module
    ANTHROPIC_AVAILABLE = True
except ImportError:
    _anthropic_module = None
    ANTHROPIC_AVAILABLE = False

from config.constants import (
    SCENE_EDIT_INSTRUCTION_MAX_CHARS,
    LLM_MODEL_OPENAI,
    LLM_MODEL_ANTHROPIC,
    DEFAULT_LLM_MODEL,
    LLM_MODEL_VERSIONS,
    DEFAULT_FOLEY_SOUND_DETAIL,
    AUDIO_MODEL_ELEVENLABS,
    FOLEY_SOUND_DETAIL_LEVELS,
    FOLEY_POINTS_MAX,
    FOLEY_WIDE_OPENING_M,
    LLM_SUGGESTED_INTERVAL_SECONDS,
    DEFAULT_DURATION_SECONDS,
    LEVEL_DBA_CLAMP,
    LEVEL_DBA_DEFAULTS,
    LEVEL_REFERENCE_LADDER_DBA,
    OPENING_REDUCTION_DB,
    INTERVAL_MIN,
    INTERVAL_MAX,
    DURATION_MIN,
    DURATION_MAX,
    LLM_MAX_RETRIES,
    LLM_INITIAL_RETRY_DELAY,
    LLM_MAX_RETRY_DELAY,
    LLM_BACKOFF_MULTIPLIER,
    LLM_PROGRESS_THROTTLE_S,
    LLM_STATUS_TEXT_MAX_CHARS,
    LLM_PROVIDER_GOOGLE,
    LLM_PROVIDER_OPENAI,
    LLM_PROVIDER_ANTHROPIC,
    TTS_INLINE_VOCAL_TAGS,
    MODEL_ANALYSIS_MAX_INPUT_TOKENS,
    MODEL_ANALYSIS_CHARS_PER_TOKEN,
    MODEL_ANALYSIS_SIZE_ROUND_M,
    MODEL_ANALYSIS_PROMPT_SAMPLE_IDS,
    ROOM_SOURCE_DEFAULT,
    SOUND_POSITION_WALL_MARGIN_M,
    SCENE_LIVELINESS_LEVELS,
    DEFAULT_SCENE_LIVELINESS,
    SCENARIO_DEFAULT_DURATION_S,
    SPEECH_EFFORT_NORMAL_DBA,
    SCENE_SCOPE_RING_M,
    SCENE_SHARED_BED_DURATION,
    SCENE_SHARED_BEDS_MAX,
    SCENE_ZONES_MAX,
)
from utils.spatial import clamp_position, room_extents_text
from utils.foley_points import split_foley_points
from utils.scene_scope import clamp_to_area, member_names, scope_furniture, viewpoint_sentence
from utils.scene_zones import areas_prompt_text, build_zones, parse_zone_lines, spatial_areas, strip_zone_lines
from utils.speech_characters import characters_by_gender, normalize_speech_characters
from utils.speech_style import clean_style, proposed_speech_level, speech_effort
from utils.recurrence import (
    expand_recurrence,
    parse_mmss,
    recurrence_trigger,
    reference_entry_id,
    rotating_variants,
)
from utils.entity_grouping import EntityRecord, group_entities, compact_furniture_for_prompt
from services.paths import analysis_dir


def _save_agent_result(space_id: str, prefix: str, file_id: str, data: dict, label: str) -> None:
    """Write an agent's result to the caller's analysis folder, ``<prefix>_<file_id>.json``; a failure is logged."""
    try:
        folder = analysis_dir(space_id)
        folder.mkdir(parents=True, exist_ok=True)
        out_file = folder / f"{prefix}_{file_id}.json"
        tmp_file = out_file.with_suffix(".tmp")
        with open(tmp_file, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        tmp_file.replace(out_file)
    except Exception as save_err:
        print(f"[{label}] failed to save result: {save_err}")


def _furniture_prompt_json(furniture_list: dict | None, keep_ids: set[str] | None = None) -> str:
    """Serialize a 3D-analysis result for agent prompts with a few sample IDs per object.

    The stored result keeps every Speckle ID (the viewer colours whole groups);
    prompts only need representative IDs, plus id_count/extent for the group.
    ``keep_ids`` (the scene's focus objects) are always among the samples.
    """
    if not furniture_list:
        return "{}"
    compact = compact_furniture_for_prompt(furniture_list, MODEL_ANALYSIS_PROMPT_SAMPLE_IDS, keep_ids)
    return json.dumps(compact, indent=2)


def _scope_area(scope: dict | None) -> dict | None:
    """The drawn area of a saved / requested scene scope, or None."""
    area = (scope or {}).get("area")
    return area if isinstance(area, dict) else None


def _area_extents(furniture_list: dict | None) -> str | None:
    """Readable extents of the drawn area a scoped furniture list carries (``meta.scope``), or None."""
    return (((furniture_list or {}).get("meta") or {}).get("scope") or {}).get("area_extents")


class LLMCancelled(Exception):
    """Raised from ``on_progress`` when the owning IO job has been cancelled."""


_SENTENCE_END = re.compile(r"[.!?…](?:\s|$)|\n")


def _last_status_sentence(text: str, max_chars: int = LLM_STATUS_TEXT_MAX_CHARS) -> str:
    """Condense a rolling thought summary to one Card-bar line."""
    cleaned = re.sub(r"\s+", " ", (text or "")).strip()
    if not cleaned:
        return "Thinking…"
    parts = re.split(r"(?<=[.!?…])\s+", cleaned)
    snippet = parts[-1] if parts else cleaned
    if len(snippet) > max_chars:
        snippet = snippet[-max_chars:].lstrip()
        sp = snippet.find(" ")
        if 0 < sp < 40:
            snippet = snippet[sp + 1 :]
        snippet = "…" + snippet
    return snippet


_BACKGROUND_CATEGORIES = {"background", "background_sound"}
_ORCHESTRATE_OP_RE = re.compile(
    r"^(afterAll|overlapAll|beforeAll|after|alignEnd|overlap)\((.+)\)$"
)
_ORCHESTRATE_ABS_RE = re.compile(r"^\d+:\d+(?:\.\d+)?$")


def _normalized_category(category) -> str:
    return re.sub(r"[\s_-]+", "_", str(category or "").strip().lower())


def _is_background_entry(entry: dict) -> bool:
    """True for continuous background beds (never scheduled, never referenced)."""
    return _normalized_category(entry.get("category")) in _BACKGROUND_CATEGORIES


def _level_key(category) -> str:
    """LEVEL_DBA_CLAMP / LEVEL_DBA_DEFAULTS key of a category: speech, background or sound_event."""
    norm = _normalized_category(category)
    if norm == "speech":
        return "speech"
    return "background" if norm in _BACKGROUND_CATEGORIES else "sound_event"


def _finite_level(value) -> float | None:
    """A level an agent or the frontend sent, as a finite float, else None."""
    if isinstance(value, bool):
        return None
    try:
        level = float(value)
    except (TypeError, ValueError):
        return None
    return level if math.isfinite(level) else None


def _clamped_level_dba(level: float | None, category) -> float:
    """A level in dB(A) at 1 m clamped to its category band (the category default when missing)."""
    key = _level_key(category)
    lo, hi = LEVEL_DBA_CLAMP[key]
    return max(lo, min(hi, LEVEL_DBA_DEFAULTS[key] if level is None else level))


def _entry_level_dba(entry: dict, category, style: str = "") -> float:
    """Level of an orchestrated entry, dB(A) at 1 m from its source, inside its category band.

    Speech: the vocal effort of its delivery style (ISO 9921, utils/speech_style.py; normal
    talk without one). Foley: the agent's ``levelDbA`` (the card's level on a re-run); a foley
    result saved before levels existed has none and gets the category default.
    """
    if _level_key(category) == "speech":
        return _clamped_level_dba(proposed_speech_level(style) or SPEECH_EFFORT_NORMAL_DBA, category)
    return _clamped_level_dba(_finite_level(entry.get("levelDbA")), category)


def _level_text(level_dba: float) -> str:
    """``OrchestrateEntry.spl`` of a level: "62 dB(A)" (parsed by the frontend's parseLevelDbA)."""
    return f"{level_dba:g} dB(A)"


def _level_ladder_rules() -> str:
    """Prompt text of the level scale, dB(A) at 1 m: one place, quoted by every level-estimating
    prompt (foley, shared beds, sound list). The ladder anchors sources, never places."""
    ladder = ", ".join(f"{name} {lo}-{hi}" for name, lo, hi in LEVEL_REFERENCE_LADDER_DBA)
    openings = ", ".join(f"{name} about -{db} dB" for name, db in OPENING_REDUCTION_DB)
    bg_lo, bg_hi = LEVEL_DBA_CLAMP["background"]
    ev_lo, ev_hi = LEVEL_DBA_CLAMP["sound_event"]
    return (
        "the A-weighted sound level in dB(A) at 1 m from the source, not at the listener: the source's own "
        "loudness while it sounds (code adds the distance to each listener). REFERENCE LADDER of sources at "
        f"1 m, dB(A): {ladder}. Place any other source on this ladder by comparison with the closest anchor. "
        "An outdoor sound heard through an opening (traffic, rain, a terrace) sits at the opening with its "
        f"outdoor level minus the opening's reduction: {openings}. A diffuse bed heard equally everywhere "
        f"gives its level in the room. Background sounds stay within {bg_lo:g}-{bg_hi:g}, sound events within "
        f"{ev_lo:g}-{ev_hi:g}"
    )


def _liveliness_level(liveliness: str | None) -> dict:
    """The SCENE_LIVELINESS_LEVELS row for a key (unknown keys use the default)."""
    return SCENE_LIVELINESS_LEVELS.get(liveliness or "", SCENE_LIVELINESS_LEVELS[DEFAULT_SCENE_LIVELINESS])


def _scene_seconds(scenarios: list) -> float:
    """Length of the (first) scenario in seconds, from its `duration` ("M:SS")."""
    for scenario in scenarios or []:
        if isinstance(scenario, dict):
            seconds = parse_mmss(scenario.get("duration"))
            if seconds:
                return seconds
    return float(SCENARIO_DEFAULT_DURATION_S)


def _usable_recurrence(sound: dict) -> dict | None:
    """A foley entry's expanded recurrence (has `gaps`), or None for a one-off sound.

    Beds never recur. A recurrence that was never expanded (no `gaps`) is ignored
    so the entry is orchestrated like any other sound.
    """
    rec = sound.get("recurrence")
    if _is_background_entry(sound) or not isinstance(rec, dict) or not isinstance(rec.get("gaps"), list):
        return None
    return rec


def _expand_foley_recurrences(sounds: list[dict], scenarios: list, seed_key: str, liveliness: str | None) -> list[dict]:
    """Clamp copy counts and spread every recurring foley entry over its window."""
    seconds = _scene_seconds(scenarios)
    multiplier = _liveliness_level(liveliness)["rate_multiplier"]
    out = []
    for sound in sounds:
        if not isinstance(sound, dict):
            continue
        if _is_background_entry(sound):
            sound = {**sound, "recurrence": None, "copyCount": 1}
            out.append(sound)
            continue
        out.append(expand_recurrence(sound, seconds, seed_key, multiplier))
    return out


def _reference_base_id(arg: str) -> str:
    """`entry_1#2` -> `entry_1`; also strips a legacy trailing `_<n>` iteration."""
    base = arg.strip().split("#")[0].strip()
    return re.sub(r"_\d+$", "", base)


def _forced_background_trigger(base: dict) -> dict:
    """Backgrounds are fixed beds anchored at 00:00 for every authored timestamp."""
    n = max(1, len(base.get("timestamps") or []))
    return {"type": "absolute", "expression": ["00:00"] * n, "delay": [0.0] * n}


def _is_valid_trigger_expression(expr) -> bool:
    """True for a parseable `MM:SS`/seconds value or a well-formed op(...) formula."""
    if not isinstance(expr, str):
        return False
    s = expr.strip()
    if not s:
        return False
    if _ORCHESTRATE_ABS_RE.match(s):
        return True
    try:
        float(s)
        return True
    except ValueError:
        pass
    return bool(_ORCHESTRATE_OP_RE.match(s))


def _normalize_trigger_expressions(trigger: dict, fallback_timestamps: list) -> dict:
    """Replace malformed expression slots (e.g. the literal ``"absolute"`` the LLM
    sometimes emits instead of a timestamp) with the entry's authored timestamp.

    A malformed slot must never reach the client: the frontend treats a non-empty
    unknown string as neither an absolute time nor a formula, so it would either be
    silently dropped or resolved from a stale manual timestamp — producing
    unpredictable placement with no broken-link warning.
    """
    if not isinstance(trigger, dict):
        return trigger
    exprs = trigger.get("expression")
    if not isinstance(exprs, list):
        return trigger
    delays = trigger.get("delay") if isinstance(trigger.get("delay"), list) else []
    new_exprs: list = []
    new_delays: list = []
    changed = False
    for i, expr in enumerate(exprs):
        delay = delays[i] if i < len(delays) else 0.0
        if _is_valid_trigger_expression(expr):
            new_exprs.append(expr)
            new_delays.append(delay)
            continue
        ts = fallback_timestamps[i] if i < len(fallback_timestamps) else None
        replacement = str(ts) if ts else "00:00"
        print(f"[orchestrate] normalizing malformed expression {expr!r} -> {replacement!r}")
        new_exprs.append(replacement)
        new_delays.append(0.0)
        changed = True
    if not changed:
        return trigger
    return {
        "type": trigger.get("type", "param"),
        "expression": new_exprs,
        "delay": new_delays,
    }


def _sanitize_trigger_refs(trigger: dict, background_ids: set[str], fallback_timestamps: list) -> dict:
    """Remove any reference to a background bed from a trigger expression.

    The orchestrate LLM must never schedule or anchor against a background bed.
    If stripping leaves a formula with no references, the slot falls back to its
    authored timestamp so the entry still has a usable anchor.
    """
    if not isinstance(trigger, dict):
        return trigger
    exprs = trigger.get("expression")
    if not isinstance(exprs, list):
        return trigger
    delays = trigger.get("delay") if isinstance(trigger.get("delay"), list) else []
    new_exprs: list = []
    new_delays: list = []
    changed = False
    for i, expr in enumerate(exprs):
        delay = delays[i] if i < len(delays) else 0.0
        if not isinstance(expr, str) or not expr:
            new_exprs.append(expr)
            new_delays.append(delay)
            continue
        m = _ORCHESTRATE_OP_RE.match(expr)
        if not m:
            new_exprs.append(expr)
            new_delays.append(delay)
            continue
        op, args = m.group(1), m.group(2)
        raw_args = [a.strip() for a in args.split(",") if a.strip()]
        # Match the exact id ("bed_1" in "bed_1#2") as well as a legacy base id —
        # comparing only the base ("bed") never matched the stored "bed_1".
        kept = [
            a for a in raw_args
            if reference_entry_id(a) not in background_ids and _reference_base_id(a) not in background_ids
        ]
        if len(kept) == len(raw_args):
            new_exprs.append(expr)
            new_delays.append(delay)
            continue
        changed = True
        if kept:
            new_exprs.append(f"{op}({', '.join(kept)})")
            new_delays.append(delay)
        else:
            ts = fallback_timestamps[i] if i < len(fallback_timestamps) else None
            new_exprs.append(str(ts) if ts else "00:00")
            new_delays.append(0.0)
    if not changed:
        return trigger
    return {
        "type": trigger.get("type", "param"),
        "expression": new_exprs,
        "delay": new_delays,
    }


def _measured_entry_durations(foley_result: dict, speech_result: dict) -> dict[str, list[float]]:
    """Measured clip length per copy (seconds) for each orchestrate input id.

    Foley sounds carry ``copyDurations``; speech entries carry ``lines`` with a
    ``durationSec`` per copy (= per iteration). Missing data gives an empty list.
    """
    out: dict[str, list[float]] = {}
    for sound in (foley_result or {}).get("sounds", []) or []:
        if isinstance(sound, dict) and sound.get("id"):
            out[sound["id"]] = [float(d) for d in (sound.get("copyDurations") or []) if isinstance(d, (int, float))]
    for speech in (speech_result or {}).get("speeches", []) or []:
        if isinstance(speech, dict) and speech.get("id"):
            lines = speech.get("lines") or []
            out[speech["id"]] = [
                float(ln.get("durationSec") or 0.0) for ln in lines if isinstance(ln, dict)
            ]
    return out


def _reference_duration(ref: str, durations: dict[str, list[float]]) -> float:
    """Length of the referenced iteration: speech line k for ``id#k``, else the mean copy length."""
    entry_id = reference_entry_id(ref)
    lengths = durations.get(entry_id) or []
    if not lengths:
        return 0.0
    if "#" in ref:
        try:
            k = int(ref.split("#", 1)[1].strip())
        except ValueError:
            k = 0
        if 1 <= k <= len(lengths) and lengths[k - 1] > 0:
            return lengths[k - 1]
    return sum(lengths) / len(lengths)


def _enforce_overlap_policy(
    entry_id: str,
    trigger: dict,
    passthrough: dict[str, dict],
    durations: dict[str, list[float]],
) -> dict:
    """Turn the overlaps the orchestrate rules forbid into ``after`` anchors.

    ``overlap`` (start-to-start) is only realistic against a sustained or recurring
    sound (a walk, typing, cooking). It is rewritten to ``after(ref)`` when:
      - a reference is an impact one-shot (door, knock): what follows it happens
        once it is over, not part-way through it;
      - the entry is speech and a reference is not speech: a line reacting to an
        event starts after it (two speech entries may still overlap).
    The start is kept where the LLM meant it when that was past the reference's
    end (delay − ref length); otherwise the entry starts right at the end.
    """
    if not isinstance(trigger, dict) or not isinstance(trigger.get("expression"), list):
        return trigger
    is_speech = _normalized_category((passthrough.get(entry_id) or {}).get("category")) == "speech"
    exprs = list(trigger["expression"])
    delays = list(trigger.get("delay") or [])
    changed = False
    for i, expr in enumerate(exprs):
        m = _ORCHESTRATE_OP_RE.match(expr) if isinstance(expr, str) else None
        if not m or m.group(1) not in ("overlap", "overlapAll"):
            continue
        refs = [a.strip() for a in m.group(2).split(",") if a.strip()]
        bases = [passthrough.get(reference_entry_id(r)) or {} for r in refs]
        impact_ref = any(b.get("oneShot") for b in bases)
        speech_on_sound = is_speech and any(
            _normalized_category(b.get("category")) != "speech" for b in bases
        )
        if not (impact_ref or speech_on_sound):
            continue
        delay = float(delays[i]) if i < len(delays) and isinstance(delays[i], (int, float)) else 0.0
        ref_len = max((_reference_duration(r, durations) for r in refs), default=0.0)
        exprs[i] = f"after({', '.join(refs)})"
        while len(delays) <= i:
            delays.append(0.0)
        delays[i] = round(max(0.0, delay - ref_len), 3)
        changed = True
        logger.info(
            "[orchestrate] %s #%d: %s -> %s (delay %.2f) — %s",
            entry_id, i + 1, expr, exprs[i], delays[i],
            "impact reference" if impact_ref else "speech after a sound",
        )
    if not changed:
        return trigger
    return {"type": trigger.get("type", "param"), "expression": exprs, "delay": delays}


def _iter_response_parts(chunk) -> list[tuple[bool, str]]:
    """Return ``[(is_thought, text), ...]`` for a generate_content(_stream) chunk.

    Never use ``chunk.text`` once thought parts are enabled — it can mix
    thoughts into the JSON answer payload.
    """
    out: list[tuple[bool, str]] = []
    candidates = getattr(chunk, "candidates", None) or []
    if not candidates:
        return out
    content = getattr(candidates[0], "content", None)
    parts = getattr(content, "parts", None) if content is not None else None
    if not parts:
        return out
    for part in parts:
        text = getattr(part, "text", None)
        if not text:
            continue
        out.append((bool(getattr(part, "thought", False)), text))
    return out


def _answer_text_from_gemini(response) -> str:
    parts = _iter_response_parts(response)
    if parts:
        return "".join(text for is_thought, text in parts if not is_thought)
    return getattr(response, "text", None) or ""


def _gemini_thinking_config(llm_model: str):
    """Thought summaries on.

    Every supported Gemini model is a Gemini 3 model (which configures thoughts
    via ``thinking_level``); the legacy Gemini 2.5 ``thinking_budget`` branch was
    removed together with the 2.5 models.
    """
    from google.genai import types as _gtypes

    return _gtypes.ThinkingConfig(include_thoughts=True)


class _ProgressEmitter:
    """Throttle thought/answer deltas into ``on_progress`` dicts."""

    def __init__(self, on_progress, interval_s: float = LLM_PROGRESS_THROTTLE_S):
        self._on_progress = on_progress
        self._interval = interval_s
        self._last_emit = 0.0
        self.thought = ""
        self.phase = "thinking"

    async def push(self, phase: str, delta: str) -> None:
        if phase == "thinking":
            self.thought += delta
        self.phase = phase
        now = time.monotonic()
        sentence = bool(_SENTENCE_END.search(delta or ""))
        if sentence or (now - self._last_emit) >= self._interval:
            await self.flush()

    async def flush(self) -> None:
        if self._on_progress is None:
            return
        self._last_emit = time.monotonic()
        text = (
            _last_status_sentence(self.thought)
            if self.phase == "thinking"
            else "Writing JSON…"
        )
        await self._on_progress({
            "phase": self.phase,
            "text": text,
            "thought": self.thought,
        })


async def _accumulate_gemini_stream(response_stream, on_progress, *, print_chunks: bool) -> str:
    emitter = _ProgressEmitter(on_progress)
    accumulated = ""
    async for chunk in response_stream:
        parts = _iter_response_parts(chunk)
        if not parts:
            continue
        for is_thought, text in parts:
            if print_chunks:
                print(text, end="", flush=True)
            if is_thought:
                await emitter.push("thinking", text)
            else:
                accumulated += text
                await emitter.push("writing", text)
    await emitter.flush()
    if print_chunks:
        print(flush=True)
    return accumulated


class LLMService:
    """Service for interacting with Google Gemini, OpenAI ChatGPT, and Anthropic Claude LLMs"""

    @staticmethod
    def get_service_version_info(llm_model: str = DEFAULT_LLM_MODEL) -> dict:
        import importlib.metadata

        def _pkg_version(pkg_name: str) -> str:
            try:
                return importlib.metadata.version(pkg_name)
            except importlib.metadata.PackageNotFoundError:
                return "unknown"

        return {
            LLM_PROVIDER_GOOGLE: {
                "name": "google-genai",
                "version": _pkg_version("google-genai") if GOOGLE_GENAI_AVAILABLE else None,
                "installed": GOOGLE_GENAI_AVAILABLE,
            },
            LLM_PROVIDER_OPENAI: {
                "name": "openai",
                "version": _pkg_version("openai") if OPENAI_AVAILABLE else None,
                "installed": OPENAI_AVAILABLE,
            },
            LLM_PROVIDER_ANTHROPIC: {
                "name": "anthropic",
                "version": _pkg_version("anthropic") if ANTHROPIC_AVAILABLE else None,
                "installed": ANTHROPIC_AVAILABLE,
            },
        }

    def __init__(self, client=None):
        self.gemini_client = client

    @staticmethod
    def _to_json_schema(response_schema) -> dict:
        """Convert a Pydantic model class to a plain JSON schema dict.

        Adds ``additionalProperties: false`` recursively at all object levels
        (required for OpenAI strict mode).
        """
        schema = response_schema.model_json_schema()

        def _add_no_additional(s: dict) -> None:
            if isinstance(s, dict):
                if s.get("type") == "object":
                    s["additionalProperties"] = False
                    for prop in s.get("properties", {}).values():
                        _add_no_additional(prop)
                elif s.get("type") == "array":
                    items = s.get("items")
                    if isinstance(items, dict):
                        _add_no_additional(items)
                for defn in s.get("$defs", {}).values():
                    _add_no_additional(defn)

        _add_no_additional(schema)
        return schema

    async def _call_llm(
        self,
        user_prompt: str,
        system_prompt: str = "",
        *,
        response_schema=None,
        screenshots: list[str] | None = None,
        streaming: bool = True,
        operation_name: str = "LLM request",
        llm_model: str = DEFAULT_LLM_MODEL,
        temperature: float | None = None,
        on_progress=None,
    ) -> str | dict:
        """Unified async LLM caller with retry, schema enforcement, and optional streaming.

        Args:
            user_prompt:     The user-facing prompt text.
            system_prompt:   Optional system/role instructions.
            response_schema: Pydantic model class for structured JSON output, or None for plain text.
            screenshots:     Optional list of base64 PNG data URIs (max 3).
            streaming:       When True, print chunks live to stdout (same return type).
            operation_name:  Human-readable label for retry/progress messages.
            llm_model:       Provider key (gemini / openai / anthropic).
            temperature:     Sampling temperature for OpenAI / Anthropic; Gemini keeps its default.
            on_progress:     Optional async callable({phase, text, thought}) for live status.

        Returns:
            str if response_schema is None, else dict parsed from JSON output.
        """
        import os as _os

        # Normalize screenshots
        clean_b64: list[str] = []
        raw_data_uris: list[str] = []
        if screenshots:
            for s in screenshots[:3]:
                if isinstance(s, str) and s.strip():
                    raw_data_uris.append(s)
                    clean_b64.append(s.split(",", 1)[1] if "," in s else s)

        # Compute schema dict once before retry loop
        schema_dict: dict | None = None
        if response_schema is not None:
            schema_dict = self._to_json_schema(response_schema)

        delay = LLM_INITIAL_RETRY_DELAY

        for attempt in range(1, LLM_MAX_RETRIES + 1):
            try:
                if on_progress and llm_model in (LLM_MODEL_OPENAI, LLM_MODEL_ANTHROPIC):
                    await on_progress({"phase": "thinking", "text": "Thinking…", "thought": ""})

                # ── OpenAI ────────────────────────────────────────────────────
                if llm_model == LLM_MODEL_OPENAI:
                    if not OPENAI_AVAILABLE:
                        raise ImportError("openai package not installed. Run: pip install openai")
                    async_client = _openai_module.AsyncOpenAI(api_key=_os.environ.get("OPENAI_API_KEY"))
                    user_content: list = [{"type": "text", "text": user_prompt}]
                    for data_uri in raw_data_uris:
                        user_content.append({"type": "image_url", "image_url": {"url": data_uri}})
                    messages: list = []
                    if system_prompt:
                        messages.append({"role": "system", "content": system_prompt})
                    messages.append({"role": "user", "content": user_content})

                    if schema_dict is not None:
                        rf = {
                            "type": "json_schema",
                            "json_schema": {"name": "output", "strict": True, "schema": schema_dict},
                        }
                        openai_kwargs = {"model": LLM_MODEL_VERSIONS[LLM_MODEL_OPENAI], "messages": messages, "response_format": rf}
                        if temperature is not None:
                            openai_kwargs["temperature"] = temperature
                        if streaming:
                            accumulated = ""
                            async with async_client.chat.completions.stream(**openai_kwargs) as stream:
                                async for event in stream:
                                    if event.type == "content.delta":
                                        print(event.delta, end="", flush=True)
                                        accumulated += event.delta
                            print(flush=True)
                            return json.loads(accumulated)
                        else:
                            resp = await async_client.chat.completions.create(**openai_kwargs)
                            return json.loads(resp.choices[0].message.content)
                    else:
                        openai_kwargs = {"model": LLM_MODEL_VERSIONS[LLM_MODEL_OPENAI], "messages": messages}
                        if temperature is not None:
                            openai_kwargs["temperature"] = temperature
                        if streaming:
                            accumulated = ""
                            stream = await async_client.chat.completions.create(**openai_kwargs, stream=True)
                            async for chunk in stream:
                                delta = chunk.choices[0].delta.content
                                if delta:
                                    print(delta, end="", flush=True)
                                    accumulated += delta
                            print(flush=True)
                            return accumulated
                        else:
                            resp = await async_client.chat.completions.create(**openai_kwargs)
                            return resp.choices[0].message.content

                # ── Anthropic ─────────────────────────────────────────────────
                elif llm_model == LLM_MODEL_ANTHROPIC:
                    if not ANTHROPIC_AVAILABLE:
                        raise ImportError("anthropic package not installed. Run: pip install anthropic")
                    async_client = _anthropic_module.AsyncAnthropic(api_key=_os.environ.get("ANTHROPIC_API_KEY"))
                    content_blocks: list = []
                    for b64_data in clean_b64:
                        content_blocks.append({
                            "type": "image",
                            "source": {"type": "base64", "media_type": "image/png", "data": b64_data},
                        })
                    content_blocks.append({"type": "text", "text": user_prompt})

                    if schema_dict is not None:
                        tool = {
                            "name": "output",
                            "description": "Output the structured result.",
                            "input_schema": schema_dict,
                        }
                        anthropic_kwargs = {
                            "model": LLM_MODEL_VERSIONS[LLM_MODEL_ANTHROPIC],
                            "max_tokens": 4096,
                            "system": system_prompt,
                            "tools": [tool],
                            "tool_choice": {"type": "tool", "name": "output"},
                            "messages": [{"role": "user", "content": content_blocks}],
                        }
                        if temperature is not None:
                            anthropic_kwargs["temperature"] = temperature
                        if streaming:
                            async with async_client.messages.stream(**anthropic_kwargs) as stream:
                                async for event in stream:
                                    if (
                                        event.type == "content_block_delta"
                                        and hasattr(event.delta, "partial_json")
                                    ):
                                        print(event.delta.partial_json, end="", flush=True)
                                final_msg = await stream.get_final_message()
                            print(flush=True)
                            for block in final_msg.content:
                                if block.type == "tool_use" and block.name == "output":
                                    return block.input
                            raise ValueError("Anthropic response did not contain expected tool_use block")
                        else:
                            resp = await async_client.messages.create(**anthropic_kwargs)
                            for block in resp.content:
                                if block.type == "tool_use" and block.name == "output":
                                    return block.input
                            raise ValueError("Anthropic response did not contain expected tool_use block")
                    else:
                        anthropic_kwargs = {
                            "model": LLM_MODEL_VERSIONS[LLM_MODEL_ANTHROPIC],
                            "max_tokens": 4096,
                            "system": system_prompt,
                            "messages": [{"role": "user", "content": content_blocks}],
                        }
                        if temperature is not None:
                            anthropic_kwargs["temperature"] = temperature
                        if streaming:
                            accumulated = ""
                            async with async_client.messages.stream(**anthropic_kwargs) as stream:
                                async for text in stream.text_stream:
                                    print(text, end="", flush=True)
                                    accumulated += text
                            print(flush=True)
                            return accumulated
                        else:
                            resp = await async_client.messages.create(**anthropic_kwargs)
                            return "".join(
                                block.text for block in resp.content if hasattr(block, "text")
                            )

                # ── Google Gemini (default) ────────────────────────────────────
                else:
                    if not GOOGLE_GENAI_AVAILABLE:
                        raise ImportError("google-genai package not installed. Run: pip install google-genai")
                    if not self.gemini_client:
                        self.gemini_client = genai.Client()
                    from google.genai import types as _gtypes
                    model_to_use = LLM_MODEL_VERSIONS.get(
                        llm_model, LLM_MODEL_VERSIONS[DEFAULT_LLM_MODEL]
                    )
                    parts = [_gtypes.Part.from_text(text=user_prompt)]
                    for b64_data in clean_b64:
                        image_bytes = base64.b64decode(b64_data)
                        parts.append(_gtypes.Part.from_bytes(data=image_bytes, mime_type="image/png"))

                    thinking_cfg = _gemini_thinking_config(llm_model)
                    # ``temperature`` is never sent to Gemini: Gemini 3 models loop below
                    # their default 1.0 (Google's Gemini 3 guide). The scene edit agent at 0.2
                    # repeated words inside a JSON string until the output limit.
                    if schema_dict is not None:
                        gemini_config = _gtypes.GenerateContentConfig(
                            response_mime_type="application/json",
                            response_json_schema=schema_dict,
                            system_instruction=system_prompt,
                            thinking_config=thinking_cfg,
                        )
                        gemini_contents = [_gtypes.Content(role="user", parts=parts)]
                        if streaming:
                            response_stream = await self.gemini_client.aio.models.generate_content_stream(
                                model=model_to_use,
                                contents=gemini_contents,
                                config=gemini_config,
                            )
                            accumulated = await _accumulate_gemini_stream(
                                response_stream, on_progress, print_chunks=True
                            )
                            return json.loads(accumulated)
                        else:
                            response = await self.gemini_client.aio.models.generate_content(
                                model=model_to_use,
                                contents=gemini_contents,
                                config=gemini_config,
                            )
                            return json.loads(_answer_text_from_gemini(response) or "{}")
                    else:
                        gemini_config = _gtypes.GenerateContentConfig(
                            thinking_config=thinking_cfg,
                        )
                        if system_prompt:
                            gemini_config.system_instruction = system_prompt
                        contents: list = (  # type: ignore[assignment]
                            [_gtypes.Content(role="user", parts=parts)]
                            if clean_b64
                            else user_prompt  # type: ignore[list-item]
                        )
                        if streaming:
                            response_stream = await self.gemini_client.aio.models.generate_content_stream(
                                model=model_to_use,
                                contents=contents,
                                config=gemini_config,
                            )
                            return await _accumulate_gemini_stream(
                                response_stream, on_progress, print_chunks=True
                            )
                        else:
                            response = await self.gemini_client.aio.models.generate_content(
                                model=model_to_use,
                                contents=contents,
                                config=gemini_config,
                            )
                            return _answer_text_from_gemini(response)

            except Exception as e:
                if isinstance(e, LLMCancelled):
                    raise
                error_str = str(e)
                is_quota = (
                    "429" in error_str
                    or "RESOURCE_EXHAUSTED" in error_str
                    or "quota" in error_str.lower()
                    or (
                        ClientError is not None
                        and isinstance(e, ClientError)
                        and getattr(e, "status_code", None) == 429
                    )
                )
                if is_quota:
                    raise

                is_retryable = (
                    "503" in error_str
                    or "overloaded" in error_str.lower()
                    or "UNAVAILABLE" in error_str
                    or "ServerError" in type(e).__name__
                    # Mid-stream network drops (aiohttp / OS level)
                    or "ClientPayloadError" in type(e).__name__
                    or "TransferEncodingError" in type(e).__name__
                    or "ConnectionResetError" in type(e).__name__
                    or "Response payload is not completed" in error_str
                    or "Not enough data to satisfy" in error_str
                )
                if not is_retryable:
                    raise

                if attempt >= LLM_MAX_RETRIES:
                    print(f"[FAIL] {operation_name} failed after {LLM_MAX_RETRIES} attempts")
                    raise

                wait_time = min(delay, LLM_MAX_RETRY_DELAY)
                print(f"\n[RETRY] {operation_name} failed (attempt {attempt}/{LLM_MAX_RETRIES}): {type(e).__name__}: {error_str}")
                print(f"   Retrying in {wait_time:.1f} seconds...")
                await asyncio.sleep(wait_time)
                delay *= LLM_BACKOFF_MULTIPLIER

        raise RuntimeError(f"{operation_name} failed after {LLM_MAX_RETRIES} attempts")

    async def _stream_llm_chunks(
        self,
        user_prompt: str,
        system_prompt: str = "",
        *,
        screenshots: list[str] | None = None,
        operation_name: str = "LLM stream",
        llm_model: str = DEFAULT_LLM_MODEL,
        on_progress=None,
    ):
        """Async generator yielding raw answer-text chunks from the LLM as they arrive.

        Thought parts (Gemini) are forwarded via ``on_progress`` and never yielded
        as answer text. Used by streaming generation methods.
        """
        import os as _os

        # Normalize screenshots
        clean_b64: list[str] = []
        raw_data_uris: list[str] = []
        if screenshots:
            for s in screenshots[:3]:
                if isinstance(s, str) and s.strip():
                    raw_data_uris.append(s)
                    clean_b64.append(s.split(",", 1)[1] if "," in s else s)

        if on_progress and llm_model in (LLM_MODEL_OPENAI, LLM_MODEL_ANTHROPIC):
            await on_progress({"phase": "thinking", "text": "Thinking…", "thought": ""})

        if llm_model == LLM_MODEL_OPENAI:
            if not OPENAI_AVAILABLE:
                raise ImportError("openai package not installed. Run: pip install openai")
            async_client = _openai_module.AsyncOpenAI(api_key=_os.environ.get("OPENAI_API_KEY"))
            user_content: list = [{"type": "text", "text": user_prompt}]
            for data_uri in raw_data_uris:
                user_content.append({"type": "image_url", "image_url": {"url": data_uri}})
            messages: list = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({"role": "user", "content": user_content if raw_data_uris else user_prompt})
            stream = await async_client.chat.completions.create(
                model=LLM_MODEL_VERSIONS[LLM_MODEL_OPENAI],
                messages=messages,
                stream=True,
            )
            async for chunk in stream:
                delta = chunk.choices[0].delta.content
                if delta:
                    yield delta

        elif llm_model == LLM_MODEL_ANTHROPIC:
            if not ANTHROPIC_AVAILABLE:
                raise ImportError("anthropic package not installed. Run: pip install anthropic")
            async_client = _anthropic_module.AsyncAnthropic(api_key=_os.environ.get("ANTHROPIC_API_KEY"))
            anthropic_content: list = []
            for b64_data in clean_b64:
                anthropic_content.append({
                    "type": "image",
                    "source": {"type": "base64", "media_type": "image/png", "data": b64_data},
                })
            anthropic_content.append({"type": "text", "text": user_prompt})
            async with async_client.messages.stream(
                model=LLM_MODEL_VERSIONS[LLM_MODEL_ANTHROPIC],
                max_tokens=4096,
                system=system_prompt,
                messages=[{"role": "user", "content": anthropic_content}],
            ) as stream:
                async for text in stream.text_stream:
                    yield text

        else:  # Google Gemini (default)
            if not GOOGLE_GENAI_AVAILABLE:
                raise ImportError("google-genai package not installed. Run: pip install google-genai")
            if not self.gemini_client:
                self.gemini_client = genai.Client()
            from google.genai import types as _gtypes
            model_to_use = LLM_MODEL_VERSIONS.get(
                llm_model, LLM_MODEL_VERSIONS[DEFAULT_LLM_MODEL]
            )
            config = _gtypes.GenerateContentConfig(
                thinking_config=_gemini_thinking_config(llm_model),
            )
            if system_prompt:
                config.system_instruction = system_prompt
            if clean_b64:
                gemini_parts = [_gtypes.Part.from_text(text=user_prompt)]
                for b64_data in clean_b64:
                    image_bytes = base64.b64decode(b64_data)
                    gemini_parts.append(_gtypes.Part.from_bytes(data=image_bytes, mime_type="image/png"))
                gemini_contents = [_gtypes.Content(role="user", parts=gemini_parts)]
            else:
                gemini_contents = user_prompt
            response_stream = await self.gemini_client.aio.models.generate_content_stream(
                model=model_to_use,
                contents=gemini_contents,
                config=config,
            )
            emitter = _ProgressEmitter(on_progress)
            async for chunk in response_stream:
                parts = _iter_response_parts(chunk)
                if not parts:
                    continue
                for is_thought, text in parts:
                    if is_thought:
                        await emitter.push("thinking", text)
                    else:
                        await emitter.push("writing", text)
                        yield text
            await emitter.flush()

    def _parse_prompt_and_name(self, text: str) -> dict:
        """Parse structured PROMPT: ... NAME: ... SPL: ... INTERVAL: ... DURATION: ... ENTITY: ... format into dict

        Args:
            text: Raw text that may contain PROMPT:, NAME:, SPL:, INTERVAL:, DURATION:, and ENTITY: markers

        Returns:
            dict: {"prompt": str, "display_name": str, "level_dba": float, "interval_seconds": float, "duration_seconds": float, "entity_indices": list[int]} or None if parsing fails
            (``level_dba``: dB(A) at 1 m from the source, clamped to the sound's category band)
        """
        # Try to parse PROMPT: ... NAME: ... SPL: ... INTERVAL: ... DURATION: ... ENTITY: ... format
        _SOUND_FIELD = r'(?:PROMPT|NAME|SPL|INTERVAL|DURATION|ENTITY)'
        prompt_match = re.search(rf'PROMPT:\s*(.*?)(?=\s*{_SOUND_FIELD}:|$)', text, re.DOTALL)
        name_match = re.search(rf'NAME:\s*(.*?)(?=\s*{_SOUND_FIELD}:|$)', text, re.DOTALL | re.MULTILINE)
        spl_match = re.search(r'SPL:\s*(-?\d+(?:\.\d+)?)', text, re.IGNORECASE)
        interval_match = re.search(r'INTERVAL:\s*(\d+(?:\.\d+)?)', text, re.IGNORECASE)
        duration_match = re.search(r'DURATION:\s*(\d+(?:\.\d+)?)', text, re.IGNORECASE)
        entity_match = re.search(r'ENTITY:\s*([\d,\s]+|NONE|none|None)', text, re.IGNORECASE)

        if prompt_match and name_match:
            sound_prompt = prompt_match.group(1).strip()
            display_name = name_match.group(1).strip()

            # Clean up formatting
            sound_prompt = re.sub(r'^\d+[\.\)]\s*', '', sound_prompt)
            sound_prompt = re.sub(r'^[-\*]\s*', '', sound_prompt)
            display_name = re.sub(r'^[-\*"\'\[\]]\s*', '', display_name)
            display_name = re.sub(r'\s*[-"\'\[\]]$', '', display_name)

            # Extract interval value
            interval_seconds = LLM_SUGGESTED_INTERVAL_SECONDS
            if interval_match:
                try:
                    interval_seconds = float(interval_match.group(1))
                    # Clamp to reasonable range
                    interval_seconds = max(INTERVAL_MIN, min(INTERVAL_MAX, interval_seconds))
                except ValueError:
                    pass

            # Continuous context sounds (INTERVAL 0, no entity) are background beds: their level
            # stays in the background band. Checked on the raw LLM value: the clamp above lifts 0
            # to INTERVAL_MIN.
            is_continuous = bool(interval_match) and float(interval_match.group(1)) == 0
            is_bed = is_continuous and not (entity_match and entity_match.group(1).strip().lower() != 'none')
            level_dba = _clamped_level_dba(
                _finite_level(spl_match.group(1)) if spl_match else None,
                "background" if is_bed else "sound event",
            )

            # Extract duration value
            duration_seconds = DEFAULT_DURATION_SECONDS
            if duration_match:
                try:
                    duration_seconds = float(duration_match.group(1))
                    # Clamp to reasonable range
                    duration_seconds = max(DURATION_MIN, min(DURATION_MAX, duration_seconds))
                    # Round to 0.1 precision
                    duration_seconds = round(duration_seconds, 1)
                except ValueError:
                    pass

            # Extract entity indices (1-based from LLM, convert to 0-based)
            entity_indices = []
            if entity_match:
                entity_str = entity_match.group(1).strip()
                if entity_str.lower() != 'none':
                    for part in re.split(r'[,\s]+', entity_str):
                        part = part.strip()
                        if part:
                            try:
                                # LLM returns 1-based index, convert to 0-based
                                entity_indices.append(int(part) - 1)
                            except ValueError:
                                pass

            return {
                "prompt": sound_prompt,
                "display_name": display_name,
                "level_dba": level_dba,
                "interval_seconds": interval_seconds,
                "duration_seconds": duration_seconds,
                "entity_indices": entity_indices
            }

        return None

    async def select_diverse_entities(self, entities: list, max_sounds: int, entity_type: str = "objects", llm_model: str = DEFAULT_LLM_MODEL) -> list:
        """Select most diverse entities using LLM
        
        Supports both traditional entities and Speckle objects.
        Speckle objects use 'speckle_type' instead of 'type'.
        """
        if len(entities) <= max_sounds:
            return entities

        print(f"Selecting {max_sounds} most diverse {entity_type} from {len(entities)} total...")

        entity_summaries = []
        for i, entity in enumerate(entities):
            # Support both traditional 'type' and Speckle 'speckle_type'
            entity_type_name = entity.get('speckle_type') or entity.get('type', 'Unknown')
            summary = f"{i}. {entity_type_name}"
            if entity.get('name'):
                summary += f" ('{entity['name']}')"
            if entity.get('layer'):
                summary += f" [Layer: {entity['layer']}]"
            if entity.get('material'):
                summary += f" [Material: {entity['material']}]"
            entity_summaries.append(summary)

        entities_list = "\n".join(entity_summaries)
        
        diversity_prompt = f"""You are selecting the most semantically diverse {entity_type} from a 3D model to create a varied soundscape.

Here are {len(entities)} {entity_type}:
{entities_list}

Select exactly {max_sounds} {entity_type} that would produce the MOST DIFFERENT and DIVERSE sounds. Consider:
- Different object names (doors, windows, furniture, appliances, etc.)
- Different materials (wood, metal, glass, concrete, etc.)
- Different layers (which may indicate function or location)

Prioritize : Name, then position, then Material, then type.

Return ONLY a JSON array of the selected indices (numbers), like: [0, 5, 12, 18, ...]
No explanation, just the JSON array."""

        try:
            response_text = str(await self._call_llm(diversity_prompt, operation_name="Entity selection", llm_model=llm_model)).strip()

            json_match = re.search(r'\[[\d,\s]+\]', response_text)
            if json_match:
                selected_indices = json.loads(json_match.group())
                valid_indices = [i for i in selected_indices if 0 <= i < len(entities)]
                if len(valid_indices) >= max_sounds:
                    return [entities[i] for i in valid_indices[:max_sounds]]

            return entities[:max_sounds]
        except Exception as e:
            print(f"Error in diversity selection: {e}")
            # Re-raise the exception to let the endpoint handle it
            # Don't silently fallback to first entities when LLM fails
            raise

    def _create_base_sound_prompt(self, context: str, num_sounds: int, entities: list[dict] = None) -> str:
        """Create unified base prompt for sound generation (entity-based or text-based)

        Args:
            context: Context description (e.g., "an office space")
            num_sounds: Number of sounds to generate
            entities: Optional list of entities from 3D model

        Returns:
            str: Complete LLM prompt
        """
        if entities and len(entities) > 0:
            # Mixed entity-based and context-based generation

            # Build entity descriptions
            # Support both traditional 'type' and Speckle 'speckle_type'
            entity_descriptions = []
            for i, entity in enumerate(entities):
                entity_type_name = entity.get('speckle_type') or entity.get('type', 'object')
                desc = f"{i+1}. {entity_type_name}"
                if entity.get('name'):
                    desc += f" named '{entity['name']}'"
                if entity.get('layer'):
                    desc += f" on layer '{entity['layer']}'"
                if entity.get('material'):
                    desc += f" with material '{entity['material']}'"
                if entity.get('description'):
                    desc += f" — {entity['description']}"
                entity_descriptions.append(desc)

            entities_text = "\n".join(entity_descriptions)
            if context and context.strip():
                context_intro = f"""IMPORTANT CONTEXT: {context.upper()}


You are designing a soundscape specifically for: "{context}"

The architectural scene contains these {len(entities)} objects:
{entities_text}

Generate EXACTLY {num_sounds} sounds total for this soundscape.

Your sounds can be a MIX of:
1. ENTITY-LINKED SOUNDS: Sounds directly related to the objects listed above (e.g., door closing, chair scraping, fridge humming)
2. NON-ENTITY CONTEXT SOUNDS: Sounds that would occur in "{context}" but aren't linked to the specific objects (e.g., people talking, footsteps, background music, ambient noise, human activities)

IMPORTANT GUIDELINES:
- Generate EXACTLY {num_sounds} sounds total
- ENTITY-LINKED REQUIREMENT: You MUST generate at least {min(num_sounds, len(entities))} entity-linked sounds
  - If {num_sounds} >= {len(entities)}: ALL {len(entities)} entities MUST have a linked sound, plus {max(0, num_sounds - len(entities))} additional context sounds
  - If {num_sounds} < {len(entities)}: Choose the {num_sounds} MOST RELEVANT entities for the context "{context}" and link sounds to them
- All sounds must make sense in the context of "{context}"
- Think about what would create the most immersive, realistic soundscape for this context

Examples for "busy restaurant at lunch time" with 3 entities and 5 sounds requested:
- Entity-linked to object #1 (door): kitchen swing door pushed by waitstaff
- Entity-linked to object #2 (chair): chair scraping as guest sits down
- Entity-linked to object #3 (table): plates being set down on wooden table
- Non-entity: background conversation chatter
- Non-entity: coffee machine hissing

When generating entity-linked sounds, you MUST prioritize linking to the entities.
Each entity should have exactly 1 sound linked to it (when num_sounds >= num_entities).

Generate exactly {num_sounds} sounds total"""
            else:
                # No context provided, still allow mix
                context_intro = f"""In an architectural scene made of the following {len(entities)} objects:
{entities_text}

Generate EXACTLY {num_sounds} sounds total for this soundscape.

Your sounds can be a MIX of:
1. ENTITY-LINKED SOUNDS: Sounds directly related to the objects listed above
2. AMBIENT/CONTEXT SOUNDS: Generic ambient sounds that would occur in such a space (e.g., footsteps, HVAC, distant traffic)

ENTITY-LINKED REQUIREMENT: You MUST generate at least {min(num_sounds, len(entities))} entity-linked sounds.
- If {num_sounds} >= {len(entities)}: ALL {len(entities)} entities MUST have a linked sound
- If {num_sounds} < {len(entities)}: Choose the {num_sounds} most sonically interesting entities

Generate exactly {num_sounds} sounds total"""
        else:
            context_intro = f"In the architectural context of {context}, imagine {num_sounds}"

        return f"""{context_intro} possible sounds that could happen.

For each sound, provide a 2 to 10 words sound prompt, a short 2-3 word display name, estimate its level in dB(A) at 1 m from its source, estimate how often this sound would typically occur (in seconds), estimate the typical duration of the sound event (in seconds with 0.1 precision), AND indicate if it's linked to an entity.

First, give a short 2 to 3 word title for the whole soundscape, in title case. Then output the numbered list.

Format your response EXACTLY like this, without any extra text:
TITLE: [your 2-3 word soundscape title here]
1. PROMPT: [your sound prompt here]
NAME: [your 2-3 word display name here]
SPL: [estimated level in dB(A) at 1 m, e.g., 62]
INTERVAL: [estimated interval in seconds, e.g., 120]
DURATION: [estimated duration in seconds with 0.1 precision, e.g., 3.5]
ENTITY: [comma-separated entity numbers (e.g., 1 or 1,3) if this sound is linked to those entities, or NONE if it's a non-entity context sound]
2.
...and so on

For the sound prompts:
    *   CRITICALLY IMPORTANT: The sound MUST make sense in the context of: {context}
    *   Write a clear, concise description of the sound source and the action or material that produces it, in 2 to 10 words (e.g., "Glass shattering on concrete", "Heavy wooden door creaking open", "Thunder rumbling in the distance").
    *   For sounds made of several parts, describe the sequence in order using "then" (e.g., "Footsteps on gravel, then a metallic door opens").
    *   You may use standard sound-design vocabulary where it improves clarity (e.g., impact, whoosh, drone, ambience).
    *   For continuous/background sounds, describe a single seamless texture suitable for looping (e.g., "Soft rain ambience", "Low HVAC drone, seamless loop") and set INTERVAL to 0.
    *   Think about how this object would be used or what sounds would occur in this specific scenario
    *   Use adjectives for description (e.g., "clear", "gentle", "heavy").
    *   Be context-specific (e.g., for "{context}", describe how the interaction would occur in that setting)
    *   Consider the material properties if mentioned.
    *   Use general terms (e.g., "office chair", not a brand name).
    *   DO NOT INCLUDE: titles, categorization, conditions, architectural acoustics features (e.g., "in a large reverberant room"), distances or perspective/perception info in the prompt itself (e.g., "distant sound").
    *   Only impact sounds should potentially include textural/architectural info (e.g., "on wooden floor").

For the display names:
    *   Extract 2-3 most important words that identify the sound source
    *   Use title case (e.g., "Sliding Door", "Metal Lid", "HVAC System")

For the level estimation (SPL):
    *   SPL is {_level_ladder_rules()}.
    *   Sounds with INTERVAL 0 and no entity are background sounds.
    *   Provide a single number: how loud this source is in: {context}

For the interval estimation (in seconds):
    *   CRITICALLY IMPORTANT: How often would this sound occur SPECIFICALLY IN: {context}
    *   Think about the activity level and usage patterns in this context
    *   Examples: door closing (120 seconds), keyboard typing (10 seconds), HVAC hum (continuous, use 0 seconds), footsteps (20 seconds), phone ringing (180 seconds)
    *   Return 0 seconds for continuous sounds or background sounds
    *   Provide a single number between 0-300 seconds representing frequency in: {context}
    
For the duration estimation (in seconds with 0.1 precision):
    *   How long does this specific sound event last IN THE CONTEXT OF: {context}
    *   Consider the nature of the sound: impact sounds are brief, continuous sounds are longer
    *   Consider how the sound would be used/occur in this specific scenario
    *   Examples: door slam (0.8 seconds), keyboard click (0.1 seconds), phone ring cycle (2.5 seconds), HVAC hum (15.0 seconds), drawer closing (1.2 seconds)
    *   Provide a single number between 0.0-30.0 seconds with 0.1 precision (e.g., 2.3, 0.7, 5.0)
    *   Brief impacts: 0.1-1.0 seconds | Short events: 1.0-5.0 seconds | Medium events: 5.0-15.0 seconds | Long/continuous: 15.0-30.0 seconds    
    
    """

    @staticmethod
    def _extract_title(text: str) -> str:
        """Extract a leading `TITLE: ...` line (2-3 word soundscape title)."""
        match = re.search(r'TITLE\s*:\s*(.+?)(?:\n|$)', text, re.IGNORECASE)
        if not match:
            return ""
        return re.sub(r'^[`"\'*\[\]\s]+|[`"\'*\[\]\s]+$', '', match.group(1).strip())

    @staticmethod
    def _finalize_sound(parsed: dict, title: str, groups: list[dict] | None = None) -> dict:
        """Attach the soundscape title and resolve ENTITY numbers to whole groups."""
        parsed["soundscape_title"] = title
        if groups:
            indices = parsed.get("entity_indices", [])
            parsed["entities"] = [groups[i] for i in indices if 0 <= i < len(groups)]
        return parsed

    async def _stream_sound_entries(
        self,
        llm_prompt: str,
        *,
        operation_name: str,
        llm_model: str,
        groups: list[dict] | None = None,
    ):
        """Stream parsed sound dicts from a `_create_base_sound_prompt` response.
        Shared by the text / entity / analysis strategies (single parse path)."""
        _ENTRY_START = re.compile(r'\n\s*\d+[\.\)]\s+')
        buffer = ""
        title = ""
        async for chunk in self._stream_llm_chunks(
            llm_prompt, operation_name=operation_name, llm_model=llm_model
        ):
            buffer += chunk
            while True:
                match = _ENTRY_START.search(buffer, 1)
                if not match:
                    break
                header = buffer[:match.start()]
                if not title:
                    title = self._extract_title(header)
                buffer = buffer[match.start():]
                entry_clean = re.sub(r'^\s*\d+[\.\)]\s*', '', header.strip())
                if entry_clean:
                    parsed = self._parse_prompt_and_name(entry_clean)
                    if parsed:
                        yield self._finalize_sound(parsed, title, groups)
        if buffer.strip():
            if not title:
                title = self._extract_title(buffer)
            entry_clean = re.sub(r'^\s*\d+[\.\)]\s*', '', buffer.strip())
            if entry_clean:
                parsed = self._parse_prompt_and_name(entry_clean)
                if parsed:
                    yield self._finalize_sound(parsed, title, groups)

    def _analysis_context_text(
        self,
        groups: list[dict],
        space_description: str,
        user_context: str | None,
        num_sounds: int,
    ) -> str:
        """Fold the analysis result into the text context of the shared base prompt."""
        parts: list[str] = []
        if space_description and space_description.strip():
            parts.append(space_description.strip())
        if user_context and user_context.strip():
            parts.append(user_context.strip())
        if groups:
            lines = ["The space contains these objects:"]
            for i, g in enumerate(groups):
                line = f"{i + 1}. {g.get('name') or f'Object {i + 1}'}"
                if g.get("material"):
                    line += f" (material: {g['material']})"
                if g.get("description"):
                    line += f" — {g['description']}"
                lines.append(line)
            # The core strategy is a MIX: entity-linked sounds AND ambient/context
            # sounds that aren't tied to a specific object. Without this explicit
            # instruction the model tends to link every sound to an object.
            max_linked = min(len(groups), max(1, num_sounds - 2))
            lines.append(
                f"Generate exactly {num_sounds} sounds as a MIX of two kinds:\n"
                f"- ENTITY-LINKED sounds produced by the objects above — set ENTITY to the "
                f"object's number (comma-separate multiple). Use at most {max_linked} of these.\n"
                f"- NON-ENTITY ambient/context sounds that fit the space but are not tied to any "
                f"specific object — set ENTITY: NONE. Include at least "
                f"{max(1, num_sounds - max_linked)} of these (e.g. footsteps, chatter, HVAC, "
                f"distant traffic, background activity).\n"
                f"Do NOT link every sound to an object."
            )
            parts.append("\n".join(lines))
        return "\n\n".join(parts)

    async def stream_generate_text_based_prompts(
        self, context: str, num_sounds: int, llm_model: str = DEFAULT_LLM_MODEL
    ):
        """Stream sound dicts from a text description."""
        enhanced_prompt = self._create_base_sound_prompt(context, num_sounds, entities=None)
        async for sound in self._stream_sound_entries(
            enhanced_prompt, operation_name="Text-based prompt streaming", llm_model=llm_model
        ):
            yield sound

    async def stream_generate_analysis_prompts(
        self,
        groups: list[dict],
        space_description: str,
        user_context: str | None,
        num_sounds: int,
        llm_model: str = DEFAULT_LLM_MODEL,
    ):
        """Stream sound dicts from a 3D model analysis result (shared text strategy)."""
        context = self._analysis_context_text(groups, space_description, user_context, num_sounds)
        llm_prompt = self._create_base_sound_prompt(context, num_sounds, entities=None)
        async for sound in self._stream_sound_entries(
            llm_prompt,
            operation_name="Analysis prompt streaming",
            llm_model=llm_model,
            groups=groups,
        ):
            yield sound

    async def stream_generate_prompts_for_entities(
        self, entities: list[dict], num_sounds: int, context: str | None = None, llm_model: str = DEFAULT_LLM_MODEL
    ):
        """Stream sound dicts linked to model entities."""
        llm_prompt = self._create_base_sound_prompt(context or "", num_sounds, entities)
        async for sound in self._stream_sound_entries(
            llm_prompt, operation_name="Entity prompt streaming", llm_model=llm_model, groups=entities
        ):
            yield sound

    def _parse_architecture_object(self, text: str) -> dict | None:
        """Parse a NAME:/DESCRIPTION:/MATERIAL:/QUANTITY:/GROUPS: (or legacy IDS:) block.

        Returns:
            dict with keys name, description, material, quantity, object_ids
            (raw tokens: group keys like 'G12', hex IDs or bracket indices)
            or None if NAME: is missing or echoes the format template.
        """
        _FIELD = r'(?:NAME|DESCRIPTION|MATERIAL|QUANTITY|GROUPS|IDS)'
        name_match = re.search(rf'NAME:\s*(.*?)(?=\s*{_FIELD}:|$)', text, re.DOTALL | re.IGNORECASE)
        if not name_match:
            return None

        desc_match = re.search(rf'DESCRIPTION:\s*(.*?)(?=\s*{_FIELD}:|$)', text, re.DOTALL | re.IGNORECASE)
        mat_match = re.search(rf'MATERIAL:\s*(.*?)(?=\s*{_FIELD}:|$)', text, re.DOTALL | re.IGNORECASE)
        qty_match = re.search(r'QUANTITY:\s*(\d+)', text, re.IGNORECASE)
        ids_match = re.search(r'(?:GROUPS|IDS):\s*(.+?)$', text, re.DOTALL | re.IGNORECASE)

        name = name_match.group(1).strip()
        if self._is_template_echo(name):
            return None
        description = desc_match.group(1).strip() if desc_match else ''
        material = mat_match.group(1).strip() if mat_match else ''
        if re.search(rf'{_FIELD}:', material, re.IGNORECASE):
            material = ''

        quantity = 1
        if qty_match:
            try:
                quantity = int(qty_match.group(1))
            except ValueError:
                pass

        object_ids: list[str] = []
        if ids_match:
            raw = ids_match.group(1).strip()
            # Strip outer backtick/bracket code-span wrapping from the whole value
            raw = re.sub(r'^[`\[]+|[`\]]+$', '', raw).strip()
            tokens: list[str] = []
            for tok in re.split(r'[,;\s]+', raw):
                # Strip all formatting chars from each token boundary
                tok = re.sub(r'^[`\'"*\[\]\s]+|[`\'"*\[\]\s]+$', '', tok)
                if not tok:
                    continue
                # Strip any id: / ids: prefix the LLM may have hallucinated
                tok = re.sub(r'^(?:ids?:)?\s*(?:id:)?\s*', '', tok, count=1)
                # Keep group keys (G12), Speckle IDs (hex ≥20 chars) or plain/bracket
                # integers (all resolved later by _resolve_and_build_object_ids)
                if re.fullmatch(r'[Gg]\d+', tok):
                    tokens.append(tok.upper())
                elif re.fullmatch(r'[0-9a-fA-F]{20,}', tok) or re.fullmatch(r'\d+', tok):
                    tokens.append(tok)
            object_ids = tokens

        return {
            'name': name,
            'description': description,
            'material': material,
            'quantity': quantity,
            'object_ids': object_ids,
        }

    def _resolve_object_ids(self, object_ids: list[str], entities: list[dict]) -> list[str]:
        """Replace simple numeric IDs with actual Speckle IDs from the entities list.

        The LLM sometimes outputs bracket indices (e.g. '1', '[3]') instead of
        the actual Speckle ID string. This fallback maps those back using the
        1-based index that _prepare_entities embeds in the prompt ("[i+1] SPECKLE_ID=...").
        """
        if not entities:
            return object_ids

        # Build 1-indexed lookup: 1-based position → actual speckle id
        index_to_id: dict[int, str] = {}
        for i, entity in enumerate(entities):
            entity_id = entity.get("id") or entity.get("nodeId") or f"obj-{i}"
            index_to_id[i + 1] = str(entity_id)

        resolved: list[str] = []
        for oid in object_ids:
            # Strip surrounding brackets if present: [42] → 42
            stripped = oid.strip().lstrip('[').rstrip(']').strip()
            if stripped.isdigit():
                idx = int(stripped)
                resolved.append(index_to_id.get(idx, oid))
            else:
                resolved.append(oid)
        return resolved

    @staticmethod
    def _build_entity_bbox_map(entities: list[dict]) -> dict[str, dict]:
        """Build speckle_id → {"min_bounds": [x,y,z], "max_bounds": [x,y,z]} from entity bbox data."""
        result: dict[str, dict] = {}
        for e in entities:
            eid = str(e.get("id") or e.get("nodeId") or "")
            if not eid:
                continue
            bbox = e.get("bbox") or {}
            mn = bbox.get("min") or {}
            mx = bbox.get("max") or {}
            if not mn or not mx:
                continue
            result[eid] = {
                "min_bounds": [
                    round(float(mn.get("x") or mn.get("X") or 0), 3),
                    round(float(mn.get("y") or mn.get("Y") or 0), 3),
                    round(float(mn.get("z") or mn.get("Z") or 0), 3),
                ],
                "max_bounds": [
                    round(float(mx.get("x") or mx.get("X") or 0), 3),
                    round(float(mx.get("y") or mx.get("Y") or 0), 3),
                    round(float(mx.get("z") or mx.get("Z") or 0), 3),
                ],
            }
        return result

    @staticmethod
    def _is_template_echo(name: str) -> bool:
        """True when an analysis entry NAME is the prompt's placeholder, not a real object."""
        stripped = name.strip().strip('*`"\'').strip()
        if not stripped or stripped in ("...", "…"):
            return True
        if stripped.startswith("[") and stripped.endswith("]"):
            return True
        return "standardized object name" in stripped.lower()

    def _resolve_and_build_object_ids(
        self,
        raw_ids: list[str],
        entities: list[dict],
        bbox_map: dict[str, dict],
        group_map: dict[str, list[str]] | None = None,
    ) -> dict[str, dict]:
        """Resolve raw LLM tokens → dict with per-ID bounds.

        Group keys ('G12') expand to every member Speckle ID via ``group_map``;
        bracket indices and raw hex IDs are kept as legacy fallbacks.

        Returns:
            object_ids_dict = {hex_id: {"min_bounds": [x,y,z], "max_bounds": [x,y,z]}}
        """
        expanded: list[str] = []
        legacy: list[str] = []
        for tok in raw_ids:
            members = (group_map or {}).get(tok.strip().upper())
            if members is not None:
                expanded.extend(members)
            elif not re.fullmatch(r'[Gg]\d+', tok.strip()):
                legacy.append(tok)
        expanded.extend(self._resolve_object_ids(legacy, entities))

        object_ids_dict: dict[str, dict] = {}
        for oid in expanded:
            bounds = bbox_map.get(oid)
            object_ids_dict[oid] = bounds if bounds else {}

        return object_ids_dict

    @staticmethod
    def _normalize_object_refs(text: str) -> str:
        """Normalize object ID references in parentheses to the (id:hexid) format.

        Handles:
        - ``(e03387f2...)``                         → ``(id:e03387f2...)``
        - ``(id:aaa... to bbb...)``                 → ``(id:aaa...) to (id:bbb...)``
        - ``(aaa... to bbb...)``                    → ``(id:aaa...) to (id:bbb...)``
        - ``(aaa..., bbb..., ccc...)``              → ``(id:aaa..., id:bbb..., id:ccc...)``
        """
        HEX = r'[0-9a-f]{24,64}'
        # Normalize dot-separated object refs: ObjectName.hexid → ObjectName (id:hexid)
        text = re.sub(
            r'\b([A-Z][A-Za-z0-9]+(?:\s+[A-Z][A-Za-z0-9]+)*)\.(' + HEX + r')\b',
            r'\1 (id:\2)',
            text,
        )
        # Expand range with id: prefix on the first ID: (id:HEX to HEX)
        text = re.sub(
            rf'\(id:({HEX})\s+to\s+({HEX})\)',
            r'(id:\1) to (id:\2)',
            text,
        )
        # Expand bare hex range: (HEX to HEX)
        text = re.sub(
            rf'\(({HEX})\s+to\s+({HEX})\)',
            r'(id:\1) to (id:\2)',
            text,
        )
        # Normalise all hex IDs inside parentheses to id:hexid format.
        # Handles singles, comma-separated lists, mixed (id:HEX, HEX, HEX),
        # and doubled prefixes the LLM sometimes produces (ids:id:HEX).
        def _prefix_bare_ids(m: re.Match) -> str:
            inner = m.group(1)
            # Skip parenthesized groups that contain no hex IDs
            # (e.g. descriptive qualifiers like "Chair (EmbruHassenpflug Style)")
            if not re.search(HEX, inner):
                return '(' + inner + ')'
            # Strip any arbitrary word prefix and normalize to id:HEX.
            # Handles: ids:HEX, ids:id:HEX, human_figures:HEX, human_figures:id:HEX, etc.
            inner = re.sub(r'\b\w+:\s*(?:id:\s*)?(' + HEX + ')', r'id:\1', inner)
            # Normalise any remaining bare hex to id:HEX.
            inner = re.sub(r'(?:id:\s*)?(' + HEX + ')', r'id:\1', inner)
            return '(' + inner + ')'
        text = re.sub(r'\(([^)]+)\)', _prefix_bare_ids, text)
        return text

    # ── Private prompt/entity helpers (source of truth) ──────────────────────

    def _prepare_entities(
        self, entities: list[dict], overhead_chars: int = 0
    ) -> tuple[list[dict], str, dict[str, list[str]], dict]:
        """Filter internal collections and build the grouped entity text block.

        This is the single source of truth for entity filtering and formatting.
        Both analyze_3dmodel and stream_analyze_3dmodel delegate here. Identical
        entities are collapsed into ``G<n>`` groups (utils/entity_grouping.py) so
        the text fits MODEL_ANALYSIS_MAX_INPUT_TOKENS minus ``overhead_chars``
        (the rest of the prompt).

        Returns:
            (filtered_entities, groups_text, group_map, stats)
        """
        # Note: hidden layers are already filtered out client-side (the Object
        # Explorer's hidden IDs are removed before entities reach the backend),
        # so no layer-name based auto-discarding is done here. In particular the
        # "Acoustics" layer is intentionally kept and analyzed.

        # Keep all real geometry (Mesh, Brep, Extrusion, Surface, etc.) and drop
        # only the structural/relational nodes (Collections, Proxies, DataChunks,
        # RenderMaterial). Filtering on "Mesh" alone wrongly discarded sibling
        # sub-layers whose objects are Breps/Extrusions/etc. rather than native meshes.
        _NON_GEOMETRY = ("Collection", "Proxy", "DataChunk", "RenderMaterial")

        def _is_geometry(e: dict) -> bool:
            type_str = e.get("speckle_type") or e.get("type") or ""
            if not type_str:
                return False
            return not any(token in type_str for token in _NON_GEOMETRY)

        filtered = [e for e in entities if _is_geometry(e)]

        def _vec(pt: dict) -> tuple[float, float, float]:
            return (
                float(pt.get("x") or pt.get("X") or 0),
                float(pt.get("y") or pt.get("Y") or 0),
                float(pt.get("z") or pt.get("Z") or 0),
            )

        def _bbox(entity: dict):
            # Prefer the entity-level bbox passed from the viewer's renderView.aabb
            # (raw.bbox is always null — Speckle stores it as an unresolved reference)
            bbox = entity.get("bbox") or {}
            if not isinstance(bbox, dict):
                return None
            mn = bbox.get("min") or {}
            mx = bbox.get("max") or {}
            if not isinstance(mn, dict) or not isinstance(mx, dict) or not mn or not mx:
                return None
            return (_vec(mn), _vec(mx))

        records: list[EntityRecord] = []
        for i, entity in enumerate(filtered):
            raw = entity.get("raw") or {}
            layer = entity.get("layer") or raw.get("layer") or ""
            material = entity.get("material") or ""
            records.append(EntityRecord(
                id=str(entity.get("id") or entity.get("nodeId") or f"obj-{i}"),
                layer=layer,
                name=entity.get("name", ""),
                material=material,
                bbox=_bbox(entity),
            ))

        budget_chars = (
            MODEL_ANALYSIS_MAX_INPUT_TOKENS * MODEL_ANALYSIS_CHARS_PER_TOKEN - overhead_chars
        )
        groups_text, group_map, stats = group_entities(
            records, max(budget_chars, 0), MODEL_ANALYSIS_SIZE_ROUND_M
        )
        return filtered, groups_text, group_map, stats

    def _build_analyze_3dmodel_prompts(
        self,
        entities: list[dict],
        entities_text: str,
        screenshots: list[str] | None,
        user_context: str | None,
        areas_text: str = "",
    ) -> tuple[str, str]:
        """Canonical system + user prompts for 3D model analysis.

        ``areas_text`` lists the spatial areas ``A<n>`` of the model (utils/scene_zones.py
        ``areas_prompt_text``): the ZONE lines are asked for only with it, and name zones by
        those areas (the groups ``G<n>`` are by type, not by place).
        """
        context_note = f'\nContext: "{user_context}"' if user_context else ""
        screenshot_note = (
            "A preview image of the model is also provided — use it alongside the metadata. "
            "The preview image contains a position grid in metres. Correlate it with the objects' "
            "bounding boxes to improve identification when needed.\n"
            if screenshots
            else "No visual screenshots available; rely on metadata only.\n"
        )
        zone_format = zone_rules = areas_block = ""
        if areas_text:
            zone_format = (
                f"Then, only when the space clearly has 2 or more distinct functional areas (rooms, or parts of an "
                f"open plan used differently), one line per functional area (at most {SCENE_ZONES_MAX}), NOT "
                f"numbered; otherwise output none:\n"
                f"ZONE: [short area title, 1 to 3 words] | [area typology, 2 to 5 words] | [keys of the spatial "
                f"areas A<n> it covers, comma-separated] | [share of the space's people in that area, 0 to 1]\n\n"
            )
            zone_rules = (
                "- ZONE lines always come before entry 1. A ZONE is made of SPATIAL AREAS (the [A<n>] lines after "
                "the groups: parts of a storey that never overlap, each with its extent and the groups standing "
                "in it), never of group keys. Give every spatial area to exactly one ZONE; neighbouring areas "
                "with the same use form one ZONE; a ZONE holds areas of ONE storey only.\n"
                "- Title each ZONE after what stands in ITS areas (an area full of desks and task chairs is a "
                "workspace, whatever stands elsewhere). The people shares add up to 1 and follow the seats and "
                "workplaces of each ZONE: the largest work or seating area holds the most people.\n"
            )
            areas_block = f"\n\nSpatial areas (each lists '<count> x <group key>' of the objects in it):\n{areas_text}"
        system_prompt = (
            "You are an expert 3D model analyzer specializing in architecture and interior design. "
            "Identify and group objects/furniture from entity metadata and optional screenshots. "
            "Understand the architectural layout of the space. "
            "Never include 3D modelling primitives (e.g.: Brep, Mesh, Line, Curve, ...); "
            "focus on real-world object description."
        )
        user_prompt = (
            f"Analyze this 3D architectural model and group objects by type/function.\n"
            f"{screenshot_note}{context_note}\n"
            f"The input is pre-grouped. Each line starts with a group key [G<n>]:\n"
            f"- A single object line gives its SPECKLE_ID and 'Position=[min] to [max]' (bounding box in metres).\n"
            f"- A multi-object line gives Count (number of near-identical objects), Size (typical w x d x h of one "
            f"object in metres) and Extent (bounding box enclosing all of them), optionally followed by one "
            f"'Example:' member.\n"
            f"Use positions, sizes and extents to understand the spatial layout of the room (which objects are "
            f"near each other, their height, footprint, etc.).\n\n"
            f"First, output at the beginning of the response:\n"
            f"TITLE: [short 1 to 3 word title for the analyzed space, e.g. Open Plan Lounge]\n"
            f"SPACE: [description of the architectural typology and general layout of the space "
            f"(10 to 20 words)]\n"
            f"{zone_format}"
            f"Then, for EACH identified group, output ONE numbered entry using EXACTLY this format:\n\n"
            f"1. NAME: [standardized object name]\n"
            f"DESCRIPTION: [brief functional description]\n"
            f"MATERIAL: [finishing material, e.g. polished wood, plaster, rough concrete — focus on material, not color]\n"
            f"QUANTITY: [integer count]\n"
            f"GROUPS: [group keys only, comma-separated — e.g. G3, G7, G12]\n\n"
            f"Rules:\n"
            f"- Group similar objects together depending on their function (e.g. desk chair and conference chair → Chairs). "
            f"One entry may combine several input groups.\n"
            f"- GROUPS must contain ONLY input group keys (G<n>) — never hex IDs, no backticks, quotes, brackets or extra text. "
            f"Use each group key in at most one entry.\n"
            f"- QUANTITY should reflect the summed Count of the listed groups (count a single-object line as 1).\n"
            f"- Never copy the placeholder text of the format above (e.g. '[standardized object name]') — every entry must "
            f"describe a real object from the input.\n"
            f"- Do NOT put any section headers, labels, or comments inside a GROUPS field.\n"
            f"{zone_rules}"
            f"- Output ONLY the TITLE: line, the SPACE: line, the optional ZONE: lines, followed by the numbered "
            f"list.\n\n"
            f"Model contains {len(entities)} objects in these groups:\n{entities_text}"
            f"{areas_block}"
        )
        return system_prompt, user_prompt

    def _prepare_analysis_prompts(
        self,
        entities: list[dict],
        screenshots: list[str] | None,
        user_context: str | None,
        tag: str,
    ) -> tuple[list[dict], str, str, dict[str, list[str]]]:
        """Filter + group entities and build the analysis prompts within the token cap.

        Returns:
            (filtered_entities, system_prompt, user_prompt, group_map)
        """
        # Size the prompt scaffolding first so the group text gets the remaining budget.
        base_sys, base_user = self._build_analyze_3dmodel_prompts(
            entities, "", screenshots, user_context
        )
        overhead = len(base_sys) + len(base_user)
        filtered, groups_text, group_map, stats = self._prepare_entities(entities, overhead)
        # The same areas build_zones cuts after the answer (same group_map and bounds, no total bounds).
        areas = spatial_areas(group_map, self._build_entity_bbox_map(filtered), None)
        system_prompt, user_prompt = self._build_analyze_3dmodel_prompts(
            filtered, groups_text, screenshots, user_context, areas_prompt_text(areas, group_map)
        )
        est_tokens = (len(system_prompt) + len(user_prompt)) // MODEL_ANALYSIS_CHARS_PER_TOKEN
        biggest = sorted(group_map.items(), key=lambda kv: -len(kv[1]))[:10]
        print(
            f"[{tag}] entities={stats['entities']} groups={stats['groups']} "
            f"est_tokens={est_tokens} coarsen_level={stats['level']} "
            f"truncated={stats['truncated']} | largest: "
            + ", ".join(f"{k}={len(v)}" for k, v in biggest),
            flush=True,
        )
        if stats["truncated"]:
            logger.warning(
                "[%s] group text exceeded %d-token budget even at the coarsest level; "
                "remaining groups merged into one", tag, MODEL_ANALYSIS_MAX_INPUT_TOKENS,
            )
        return filtered, system_prompt, user_prompt, group_map

    def _build_scenarist_prompts(
        self,
        user_context: str | None,
        furniture_context: str,
        duration: int,
        people_count: int | None,
        likeliness: int,
        has_furniture: bool = True,
        room_bounds: str | None = None,
        room_is_default: bool = False,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        focus_ids: list[str] | None = None,
        area_extents: str | None = None,
        viewpoint_text: str | None = None,
        zone: dict | None = None,
    ) -> tuple[str, str]:
        """Build system and user prompts for the scenarist agent.

        Always generates exactly 1 scenario.
        Single source of truth used by both scenarist_agent and stream_scenarist_agent.

        When ``has_furniture`` is False the LLM must NOT hallucinate linked entity IDs;
        instead it anchors actions to fixed positions. ``room_bounds`` is the readable
        room extents (see ``utils.spatial.room_extents_text``); when
        ``room_is_default`` they are only the assumed virtual room, and a size the
        user states or implies replaces them (reported in ``roomDimensions``).
        ``people_count`` None lets the agent infer the people from the context.
        ``liveliness`` (a SCENE_LIVELINESS_LEVELS key) sets how busy the scene is.

        Scene scope (all optional; without them the prompts are unchanged): ``focus_ids``
        guide the activity without limiting it, ``area_extents`` (readable text) bound every
        action, ``viewpoint_text`` says where the reference image was taken from, ``zone``
        (a SceneZoneContext dict) places this scene among the zones of a split space.
        """
        duration_mmss = f"{duration // 60}:{duration % 60:02d}"
        atmosphere = _liveliness_level(liveliness)["activity"]
        context_note = (
            f'\n- Additional Context: "{user_context}"'
            if user_context
            else ""
        )

        if has_furniture:
            spatial_grounding = (
                "You must anchor every human movement, gesture, and pathing decision strictly within the "
                "physical layout provided by the object bounding boxes."
            )
            constraint_1 = (
                "1. Object Referencing: When an object is interacted with, you MUST reference it exactly "
                "as `object.name (ids: HEX_KEY_1, HEX_KEY_2)`. Use multiple hex keys if associated with "
                "multiple objects."
            )
            spatial_analysis_step = (
                "1. Spatial Analysis: Identify the primary paths, seating capacities, and dead zones "
                "based on the bounding boxes."
            )
            example_description = (
                'Detailed behavioral description referencing objects as '
                'object.name (ids: hex1, hex2).'
            )
        elif room_bounds and room_is_default:
            # Virtual-room fallback: the extents are only an assumption. Stating
            # them as hard limits here made the LLM keep 6x10x3 m even for "a
            # large auditorium" (rule 6 lost to "strictly within" / "INSIDE").
            spatial_grounding = (
                "You must anchor every human movement, gesture, and pathing decision strictly within the "
                "room you size in rule 6. No 3D model is loaded: the default extents "
                f"({room_bounds}) are only a placeholder for a medium room, NOT a limit. No object list is "
                "available — do NOT invent object references, IDs, or linked entities; describe each action "
                "at an explicit fixed [x, y, z] position."
            )
            constraint_1 = (
                "1. Spatial Positioning (no object list available): The space has NO resolvable object IDs. "
                "Place every action at a fixed [x, y, z] position INSIDE the room you size in rule 6 "
                "(x across the width and y across the depth, both centred on 0; z from the floor at 0). "
                "Do NOT invent object references, IDs, or linked entities — describe positions explicitly "
                "(e.g. 'at [3.2, 1.0, 1.5] near the east wall')."
            )
            spatial_analysis_step = (
                "1. Spatial Analysis: FIRST decide the room size (rule 6): a size the context states, else "
                "a typical size for this kind of space. Then lay out plausible zones (entrance, walls, "
                "corners, windows, stage, seating, work or play areas) over the WHOLE floor area of that room."
            )
            example_description = (
                'Detailed behavioral description with an explicit fixed [x, y, z] position '
                'inside the room (no object IDs).'
            )
        elif room_bounds:
            spatial_grounding = (
                "You must anchor every human movement, gesture, and pathing decision strictly within the "
                f"room extents ({room_bounds}). No object list is available — do NOT invent object references, "
                "IDs, or linked entities; describe each action at an explicit fixed [x, y, z] position."
            )
            constraint_1 = (
                "1. Spatial Positioning (no object list available): The space has NO resolvable object IDs. "
                f"The room extents are: {room_bounds}. Place every action at a fixed [x, y, z] position "
                "INSIDE these extents. Do NOT invent object references, IDs, or linked entities — describe "
                "positions explicitly (e.g. 'at [3.2, 1.0, 1.5] near the east wall')."
            )
            spatial_analysis_step = (
                "1. Spatial Analysis: Work strictly within the room extents. Lay out plausible zones "
                "(entrance, walls, corners, windows, work or play areas) over the WHOLE floor area."
            )
            example_description = (
                'Detailed behavioral description with an explicit fixed [x, y, z] position '
                'inside the room extents (no object IDs).'
            )
        else:
            spatial_grounding = (
                "You must anchor every human movement, gesture, and pathing decision within a plausible "
                "room layout. No object list or room extents are available — do NOT invent object references, "
                "IDs, or linked entities; describe each action at an explicit fixed [x, y, z] position."
            )
            constraint_1 = (
                "1. Spatial Positioning (no object list, no room extents): Do NOT invent object references "
                "or linked entity IDs. Describe each action at a fixed, self-consistent [x, y, z] position "
                "within a plausible room layout."
            )
            spatial_analysis_step = (
                "1. Spatial Analysis: Assume a plausible room layout and anchor actions to fixed positions."
            )
            example_description = (
                'Detailed behavioral description with an explicit fixed [x, y, z] position '
                '(no object IDs).'
            )

        if room_is_default:
            room_size_rule = (
                "Room Size (decide this FIRST — it overrides the default extents): No 3D model is loaded, so "
                "the extents given above are only an ASSUMED default room. Size the room from the Additional "
                "Context and the reference image: (a) a stated size wins ('a room of 8x10x4', 'a 12 m long "
                "hall'; 'AxBxC' means width A, depth B, height C; with only two values choose a plausible "
                "height); (b) otherwise a size word or a kind of space sets a typical real-world size (e.g. "
                "a small bathroom ~2x3x2.5, a classroom ~8x10x3, a large open-plan office ~25x30x3.5, "
                "a church nave ~15x40x12, a large auditorium ~25x35x10, a sports hall ~30x45x10); "
                "(c) only when nothing hints at the size keep the default extents. ALWAYS report the room "
                "you used in `roomDimensions` as [width, depth, height] in metres (width along x and depth "
                "along y, both centred on 0, floor at z = 0, ceiling at z = height) and place every "
                "position inside it."
            )
            room_dims_example = "[<width>, <depth>, <height>]"
        else:
            room_size_rule = "Room Size: The room size is fixed by the 3D model — return `roomDimensions: []`."
            room_dims_example = "[]"

        if people_count is None:
            people_line = "- People Count: not given — infer it (see rule 3)"
            people_rule = (
                "3. People: Infer the people from the Additional Context and the reference image. If they "
                "state counts or a breakdown (e.g. '2 people and 3 children', 'a teacher with 20 pupils', "
                "'empty', 'nobody'), follow them EXACTLY. Otherwise choose a plausible number for this kind "
                "of space, time of day and activity."
            )
        else:
            people_line = f"- People Count: {people_count}"
            people_rule = (
                f"3. People: Use {people_count} people, unless the Additional Context states other counts "
                "or a breakdown (e.g. '2 people and 3 children') — then the context wins, exactly."
            )
        people_rule += (
            " Report the total in `peopleCount` and who they are in `peopleDescription` "
            "(e.g. '2 adults, 3 children'; '' when nobody is present)."
        )

        if area_extents:
            spread_rule = (
                "Use the WHOLE area this scene is about: spread people and activities over it (its edges, "
                "corners and the openings near it), give each person or activity its own zone, and do not "
                "gather everything around its centre unless the scenario requires it."
            )
        else:
            spread_rule = (
                "Use the WHOLE space: spread people and activities over its "
                "full width and depth (walls, corners, entrance, windows), give each person or activity its "
                "own zone, and do not gather everything around the centre unless the scenario requires it."
            )
        scope_rules = self._scenarist_scope_rules(focus_ids, area_extents, zone)
        viewpoint_note = f"\n- Reference Image Viewpoint: {viewpoint_text}" if viewpoint_text else ""

        system_prompt = (
            "You are an expert architectural scenarist and spatial behavioral psychologist. "
            "Your job is to simulate hyper-realistic human interactions within a 3D architectural space.\n\n"
            f"{spatial_grounding}\n\n"
            "### Core Operational Directives\n"
            "1. Spatial Grounding: Do not allow humans to walk through objects. Account for proximity, "
            "clearance, sightlines, comfort, and group effects (e.g., people crowding around a table "
            f"or leaving walking lanes open). {spread_rule}\n"
            "2. The Likeliness Spectrum:\n"
            "   - High Likeliness (7–10): Simulate mundane, high-probability routines. Focus on "
            "micro-behaviors (fidgeting, checking phones, shifting weight).\n"
            "   - Low Likeliness (1–6): Introduce unexpected but physically possible human drama, "
            "emergencies, or alternative spatial uses (e.g., a flash mob, an intense argument, "
            "seeking cover from a storm, searching for a lost contact lens).\n"
            "3. Chain-of-Thought (CoT): Before generating the final output, think step-by-step about "
            "the spatial affordances, traffic flow, and emotional friction of the scenario."
        )
        user_prompt = (
            f"### Task\n"
            f"Generate exactly 1 detailed usage scenario based on the provided architectural space, "
            f"furniture list, and scenario parameters. The scenario must last approximately "
            f"{duration_mmss} ({duration} seconds).\n\n"
            f"### Input Parameters\n"
            f"{people_line}\n"
            f"- Likeliness (1–10): {likeliness}\n"
            f"- Atmosphere: {atmosphere}\n"
            f"- Space Typology & Bounds: {furniture_context}"
            f"{context_note}{viewpoint_note}\n\n"
            f"### Constraints & Rules\n"
            f"{constraint_1}\n"
            f"2. Timeline Continuity: The `events` array must be sequential. Timestamps cannot overlap, "
            f"and there must be no gaps between events. Each event block must span between 5 to 30 seconds.\n"
            f"{people_rule}\n"
            f"4. Scale to People Count:\n"
            f"   - 0 People: Focus on environmental changes (a robotic vacuum, wind or rain on a window, "
            f"building systems cycling, distant activity outside).\n"
            f"   - 1–2 People: Focus on intimate, detailed micro-interactions and psychological "
            f"tension/comfort.\n"
            f"   - Large Groups: Focus on spatial crowding, bottlenecks, and split-group dynamics.\n"
            f"5. Speech: Set `hasSpeech` to false when the Additional Context asks for no voices, no speech, "
            f"no talking or silence, or when nobody present would speak (e.g. 0 people). Then never describe "
            f"anyone speaking, talking, greeting, singing or on the phone. Otherwise set it to true.\n"
            f"6. {room_size_rule}\n"
            f"7. Nobody Freezes: In EVERY event block, say what each person present is doing, not only "
            f"the person the block focuses on. An activity started earlier continues until the text says it "
            f"stops (e.g. 'the researcher keeps reading, turning a page now and then', 'the two at the bar "
            f"are still chatting'). A person only falls still or silent when the text says so.\n"
            f"8. Behaviour Over Decor: Keep the narrative natural and believable, but spend its words on "
            f"what people do — actions, the objects and materials they handle, where it happens, how often "
            f"and how long — rather than on light, colours, clothing or views. Name the handling that eating, "
            f"drinking or working implies (cutting a tart on a plate, setting a cup back on its saucer, "
            f"typing, flipping notebook pages).\n"
            f"9. Outside World: When weather or the outside is present (rain, traffic, a courtyard, a "
            f"corridor), say where it comes in (e.g. 'rain on the west windows', 'traffic through the open "
            f"door').\n\n"
            f"{scope_rules}"
            f"### Step-by-Step Generation Process\n"
            f"Follow these steps inside your thinking process:\n"
            f"{spatial_analysis_step}\n"
            f"2. Affordance Mapping: Which objects invite specific actions based on the likeliness score?\n"
            f"3. Narrative Arc: Draft a realistic sequence of human behaviors matching the required duration.\n\n"
            f"### Expected Output Format\n"
            f"Respond ONLY in the following JSON format structure "
            f"(do not include markdown wrapper text other than the json block):\n\n"
            f"[{{\n"
            f'  "title": "Descriptive and evocative scenario name",\n'
            f'  "duration": "{duration_mmss}",\n'
            f'  "peopleCount": <total number of people>,\n'
            f'  "peopleDescription": "who they are, e.g. 2 adults, 3 children",\n'
            f'  "hasSpeech": true,\n'
            f'  "roomDimensions": {room_dims_example},\n'
            f'  "likeliness": {likeliness},\n'
            f'  "events": [\n'
            f'    {{\n'
            f'      "timestamp": "MM:SS-MM:SS",\n'
            f'      "description": "{example_description}"\n'
            f'    }}\n'
            f'  ]\n'
            f"}}]"
        )
        return system_prompt, user_prompt

    @staticmethod
    def _scenarist_scope_rules(
        focus_ids: list[str] | None, area_extents: str | None, zone: dict | None,
    ) -> str:
        """The "Scene Scope" block of the scenarist prompt ("" without a scope): focus objects
        guide the activity, a drawn area bounds it, a zone is one part of a split space."""
        lines: list[str] = []
        if focus_ids:
            lines.append(
                f"- FOCUS: Centre the activity around and near the FOCUS objects ({', '.join(focus_ids)}); "
                "other objects of the space may still be used."
            )
        if area_extents:
            lines.append(
                f"- AREA: Place every action inside the area ({area_extents}). Objects just outside it "
                "(neighbours, doors, windows) may be heard or used from inside, never walked to."
            )
        if zone:
            text = f"- ZONE: This scene is zone {int(zone.get('index', 0)) + 1} of {zone.get('count')}: {zone.get('title')}."
            share = zone.get("people_share")
            if isinstance(share, (int, float)):
                text += f" It holds about {round(share * 100)}% of the people of the whole space."
            others = [str(t) for t in zone.get("other_titles") or [] if str(t).strip()]
            if others:
                text += (
                    f" The other zones ({', '.join(others)}) are covered separately: do not stage their "
                    "activities here."
                )
            lines.append(text)
        return "### Scene Scope\n" + "\n".join(lines) + "\n\n" if lines else ""

    @staticmethod
    def _scenarist_furniture_context(
        furniture_list: dict | None, keep_ids: set[str] | None = None,
    ) -> tuple[str, bool, str | None, bool]:
        """Derive the scenarist context inputs from the (optional) analysis result.

        Returns:
            (furniture_context, has_furniture, room_bounds, room_is_default)
            - furniture_context: JSON string of the furniture_list with sampled
                                object IDs per group (or "{}").
            - has_furniture:    True when architectural objects are present.
            - room_bounds:      Readable per-axis extents of meta.total_bounds
                                (available even with no furniture), or None.
            - room_is_default:  True when those extents are only the virtual-room
                                fallback (no model), so a size stated in the
                                prompt may replace them.
        """
        furniture_context = _furniture_prompt_json(furniture_list, keep_ids)
        meta = (furniture_list or {}).get("meta") or {}
        has_furniture = bool(
            (furniture_list or {}).get("architecturalObjects")
            or (furniture_list or {}).get("objects")
        )
        room_bounds = room_extents_text(meta.get("total_bounds"))
        room_is_default = meta.get("room_source") == ROOM_SOURCE_DEFAULT
        return furniture_context, has_furniture, room_bounds, room_is_default

    @staticmethod
    def _room_extents(furniture_list: dict | None) -> str | None:
        """Readable room extents (meta.total_bounds) for the foley / speech prompts."""
        return room_extents_text(((furniture_list or {}).get("meta") or {}).get("total_bounds"))

    @staticmethod
    def _spatial_placement_rules(room_extents: str | None, area_extents: str | None = None) -> str:
        """SPATIAL PLACEMENT block shared by the foley and speech prompts; ``area_extents`` (a
        drawn area of the scene) narrows the room to that area."""
        room_line = (
            f"- The room is: {room_extents}. Every position MUST be inside it.\n"
            if room_extents
            else "- Keep every position inside a plausible, self-consistent room.\n"
        )
        if area_extents:
            room_line += (
                f"- This scene happens inside the area: {area_extents}. Every position MUST be inside "
                "this area; a sound of an object just outside it (a door, a window, a neighbour) goes on "
                "the area's edge nearest to that object.\n"
            )
        whole = "the WHOLE area" if area_extents else "the WHOLE room"
        return (
            "SPATIAL PLACEMENT (MANDATORY):\n"
            f"{room_line}"
            f"- Use {whole}. Put each source where its action happens in the scenario, and keep "
            "different sources and different people apart. Do NOT cluster sources around the room centre: "
            "only diffuse background beds go at the centre.\n"
            "- Doors, windows and wall-mounted devices sit on a wall plane (x or y at its min or max extent). "
            "Outdoor sounds (traffic, rain on glass, birds) sit at a window / facade wall.\n"
            "- Heights (z above the floor): footsteps and floor impacts ~0.05 m; chairs ~0.45 m; table, desk "
            "or counter actions ~0.75-0.9 m; seated speech ~1.25 m; standing speech ~1.6 m; children's voices "
            "~1.0-1.2 m; HVAC, ceiling fans and lights just below the ceiling.\n"
            "- Keep each person's or activity's position consistent with where the scenario places them.\n\n"
        )

    @staticmethod
    def _clamp_entry_positions(
        entries: list | None, furniture_list: dict | None, area: dict | None = None,
    ) -> None:
        """Clamp the LLM-guessed ``position`` of foley / speech entries inside the room, then
        inside the scene's drawn ``area`` (in place). Empty positions (sounds linked to objects)
        stay empty: linked objects come from the pre-checked list, whose ring of neighbours and
        openings may sit outside the area on purpose."""
        bounds = ((furniture_list or {}).get("meta") or {}).get("total_bounds")
        for entry in entries or []:
            if isinstance(entry, dict) and entry.get("position"):
                entry["position"] = clamp_position(entry["position"], bounds, SOUND_POSITION_WALL_MARGIN_M)
                if area and entry["position"]:
                    entry["position"] = clamp_to_area(entry["position"], area)

    @staticmethod
    def _foley_detail_rules(sound_detail: str) -> str:
        """LEVEL OF DETAIL block for the foley prompt (see FOLEY_SOUND_DETAIL_LEVELS).

        The level sets merge granularity plus an indicative ceiling on discrete
        sound events; the scenario's own activity still decides the final count.
        """
        name = sound_detail if sound_detail in FOLEY_SOUND_DETAIL_LEVELS else DEFAULT_FOLEY_SOUND_DETAIL
        level = FOLEY_SOUND_DETAIL_LEVELS[name]
        return (
            f"LEVEL OF DETAIL ({name}):\n"
            f"- {level['granularity']}\n"
            f"- For a busy scenario this means at most about {level['max_events']} \"sound event\" entries. "
            "This is a ceiling, not a quota: the scenario's actual activity decides the count. If little "
            "happens, return only a few sound events. NEVER invent actions, objects or sounds that are not "
            "in the scenario to get closer to the ceiling.\n"
            "- Background/ambient beds and speech are NOT counted in this number.\n\n"
        )

    @staticmethod
    def _foley_inference_rules(liveliness: str | None) -> str:
        """Rules 12-14 of the foley prompt: read the sounds between the lines of the
        scenario, give ongoing activities a rhythm, add the venue's off-screen sources.
        The scenario stays a natural narrative; translating it into sound is this agent's job."""
        level = _liveliness_level(liveliness)
        return (
            "12. LISTEN BETWEEN THE LINES: The scenario is a natural narrative, not a sound list. Infer "
            "every sound its actions imply, even when only mentioned in passing: reading means page "
            "turns; taking notes means pen or pencil on paper; eating a tart means a fork on a plate; "
            "'sips' means a cup or glass set back down; 'sits down to work' means a chair, then typing. "
            "A person described once as doing an ongoing activity keeps doing it until the text says "
            "they stop.\n"
            '13. RECURRING ACTIVITIES: For an ongoing activity (reading, writing, typing, eating, '
            'drinking, stirring, shuffling papers, pacing), set "recurrence" instead of listing every '
            'time: {"perMinute": typical occurrences per minute, "regularity": "steady" for an even rhythm '
            '(walking) or "irregular" (page turns, sips), "start": "MM:SS" or, when the activity only '
            'begins after another sound, that sound as "after(<id>#<k>)" or "overlap(<id>#<k>)" using '
            'its exact id and 1-based occurrence (e.g. typing "start": "after(chair_sit_1#1)"), "end": '
            '"MM:SS" when it stops (or "" for the end of the scene)}. Give "timestamps" with just the '
            "first occurrence. Code spreads the occurrences irregularly and makes their copies. Typical "
            "rates per person (real people pause, get distracted and drift — stay at the low end): page "
            "turns 0.5-1/min, pen writing bursts 3-5/min, typing bursts 4-8/min, cup or glass set down "
            "0.5-1.5/min, fork on plate 3-6/min while eating, a pacing person's walk every 20-40 s. Sum "
            "several people doing the same thing into one entry with the combined rate. "
            'One-off actions (a door, sitting down once) keep "recurrence": null and their timestamps.\n'
            f"14. VENUE SOURCES: Infer the type of place and add its typical sounds from out of view as "
            f"background beds or recurring events — {level['venue_sources']} — e.g. counter and espresso "
            "machine in a café, kitchen pass in a restaurant, printer or phone in an office, a distant "
            "door or trolley in a library, plus the outside world heard through the openings the scenario "
            "names (rain on a window, traffic through a door). These count toward the event ceiling below.\n"
            f"SCENE ATMOSPHERE: {level['activity']} Give typical rates in 'perMinute'; code scales them "
            "to this atmosphere.\n\n"
        )

    @staticmethod
    def _foley_crowd_rules() -> str:
        """Rule 15 of the foley prompt: the crowd-voices prompt for this scene.

        The frontend adds it as a generated background card only when more people are
        present than speak (utils/crowdBed.ts).
        """
        return (
            "15. CROWD VOICES: Never add people talking, chatter, murmur or walla as a sound entry. Instead "
            "fill \"crowd\" with the indistinct voices of the people present who are not part of a "
            "conversation; code adds it only when such people exist. Write \"prompt\" as a 4 to 12 word "
            "Text-to-Audio prompt of indistinct voices with no clear words that fits this space and its "
            "people (e.g. \"distant hushed voices in a library reading room\").\n"
        )

    @staticmethod
    def _foley_level_rules() -> str:
        """Rule 16 of the foley prompt: each sound's level, dB(A) at 1 m on the reference ladder.
        Code clamps it to the category band (``_entry_level_dba``) and writes it as the entry's spl."""
        return f'16. LEVEL: give every entry a "levelDbA", {_level_ladder_rules()}.\n'

    @staticmethod
    def _foley_description_rules(audio_model: str | None) -> tuple[str, str]:
        """Rule 5 of the foley prompt and the matching "description" output hint.

        ElevenLabs SFX v3 follows long, layered prompts (its own examples read like
        "Refrigerator door closing shut, magnetic rubber seal suction thud, ... close
        up isolated SFX"); the diffusion models want a short 2-10 word caption.
        """
        if audio_model == AUDIO_MODEL_ELEVENLABS:
            rule = (
                '5. The "description" is the Text-to-Audio prompt (ElevenLabs Sound Effects) for a SINGLE '
                "generic instance of that acoustic profile. Write it as comma-separated sound layers, 8 to 25 "
                "words, under 300 characters: first the source and action with its material (\"heavy wooden "
                "door closing shut\"), then 2 to 4 audible details in the order they happen (\"magnetic latch "
                "click, solid thud\"). For multi-part sounds, keep the order with \"then\". A \"sound event\" "
                'ends with "close up, isolated SFX"; a background bed instead names its 2 to 4 layers and ends '
                'with "seamless ambience". Use positive words only: write what is heard, never "no ..." / '
                '"without ..." (the model keys on the words, so "no hum" adds hum). Never name the room '
                "acoustics (reverb, echo, hall). Never write \"Multiple chairs\" — describe one instance. Never "
                "put a length in it (code adds it).\n"
            )
            hint = (
                "ElevenLabs prompt: comma-separated layers, source + action + material first, then 2-4 audible "
                'details; sound events end with \\"close up, isolated SFX\\". No character names.'
            )
        else:
            rule = (
                '5. The "description" is the Text-to-Audio prompt for a SINGLE generic instance of that acoustic '
                "profile. Write a clear, concise 2 to 10 word description naming the sound source and the action or "
                'material producing it (e.g., "office chair wheels rolling on parquet"). For multi-part sounds, '
                'describe the sequence in order with "then" (e.g., "footsteps on gravel, then a metallic door opens"). '
                'Never write "Multiple chairs" — describe one instance.\n'
            )
            hint = (
                "clear 2 to 10 word Text-to-Audio prompt naming the sound source and "
                "action/material; use then for multi-part sequences. Do NOT include scenario character names."
            )
        return rule, hint

    def _build_foley_prompts(
        self,
        scenarios_json: str,
        furniture_json: str,
        sound_detail: str = DEFAULT_FOLEY_SOUND_DETAIL,
        room_extents: str | None = None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        audio_model: str | None = None,
        area_extents: str | None = None,
        include_background: bool = True,
    ) -> tuple[str, str]:
        """Build system and user prompts for the foley artist agent.

        Single source of truth used by both foley_artist and async_foley_artist.
        Outputs a flat, globally-deduplicated list of sound types — no scenario grouping.
        Each entry carries either linked object IDs or a guessed spatial position.
        ``sound_detail`` (a FOLEY_SOUND_DETAIL_LEVELS key) sets how finely actions
        are split into separate sound types. ``audio_model`` sets the description
        style (layered ElevenLabs prompts when it is AUDIO_MODEL_ELEVENLABS).
        ``include_background`` False (a zone of a split space): no global beds, the
        scene's Shared group has them (``async_shared_beds``); located beds stay.
        """
        description_rule, description_hint = self._foley_description_rules(audio_model)
        background_rule = (
            "8. Always add at least one background sound that matches the space. A background is built from "
            "SPECIFIC, nameable noise sources, never a generic mood: NOT \"cafe room tone\", \"office "
            "ambience\" or \"quiet room atmosphere\", but e.g. \"low HVAC air handler hum\", \"fridge "
            "compressor hum\", \"rain on a window pane\", \"distant city traffic through a closed window\", "
            "\"a distant motorcycle accelerating through traffic\" (as a recurring event), \"fluorescent "
            "light buzz\". Split a rich background into its separate sources (one entry each, placed at its "
            "source) rather than one vague bed. People talking or murmuring are NEVER a foley entry (see "
            "rule 15).\n"
            if include_background
            else "8. Do not add global background beds (room tone, HVAC, general ambience) nor the outside "
            "world heard through the facade (traffic, rain, wind): the scene's Shared "
            "group provides them. A LOCATED bed tied to an object of this zone (a fridge hum, a vent) is "
            "allowed: link it to that object or mark it \"spatial\": true at its source. People talking or "
            "murmuring are NEVER a foley entry (see rule 15).\n"
        )
        system_prompt = (
            "You are an expert foley artist specializing in architectural soundscapes. "
            "Create comprehensive, realistic sound event lists for interior spaces, and "
            "orchestrate them on a timeline in a realistic way to match the scenario as closely as possible. "
            "Consider material properties (wood, metal, fabric) and human actions (walking, sitting, "
            "handling objects), ambient sounds (HVAC, outside noise). "
            "Be specific about sound characteristics. "
            "DO NOT include room acoustics characteristics (reverberant, echo, ...). "
            "DO NOT include speech or conversations (handled by another agent). "
            "Use the object bounding boxes from the architectural space information to derive accurate "
            "spatial positions for sounds linked to objects, and as spatial reference when estimating "
            "positions for unlinked sounds (footsteps, ambient, etc.). "
            "If no object list is provided, use the room extents (meta.total_bounds) as the sole spatial "
            "reference for positions."
        )
        user_prompt = (
            "Your task is to extract all physical, material, and ambient actions that can produce a sound "
            "from the narrative scenario and group them into similar sound types.\n\n"
            "1. Example sonic actions to extract: footsteps, object placements, mechanical chair adjustments, "
            "door movements, glass handlings, ambient background tones, HVAC sound.\n"
            "2. AUDIBILITY FILTER (MANDATORY): Only include sounds that are clearly audible and meaningful in the "
            "mix. STRICTLY EXCLUDE near-silent micro-sounds such as clothes/fabric rustling, cloth movement, "
            "breathing, hair or skin contact, subtle fidgeting of fabric, or any sound a listener would struggle "
            "to hear over room ambience. When a narrative action would only produce such an inaudible sound, "
            "skip it entirely rather than fabricating a barely-audible entry.\n"
            "3. GLOBAL DEDUPLICATION: Every repeat of the same sound type is ONE entry, however many times "
            'it happens in the script (list each occurrence in "timestamps", or give a "recurrence" for an '
            "ongoing activity, rule 13). "
            'E.g.: "John walks past the door", "Mary walks to the window" → 1 sound: "footsteps". '
            "How finely DIFFERENT actions are split into separate entries is set by the LEVEL OF DETAIL "
            "section below.\n"
            '4. It is STRICTLY FORBIDDEN to append personal names, character roles, or scene numbers to the '
            '"soundName" or "id" fields (e.g., "laptop_placement_sarah" or "footsteps_michael" are WRONG).\n'
            f"{description_rule}"
            '6. The "objectsInvolved" array must collect ALL the target object hex IDs from the spatial context '
            "that execute this specific sound type across the entire story timeline. "
            "Order them chronologically as they appear in the text.\n"
            "7. Spatial positioning — for EVERY entry, populate exactly ONE of these two fields:\n"
            '   - "objectsInvolved": non-empty hex ID list → set "position" to an empty list []. '
            "The position will be derived from the linked objects by the audio engine.\n"
            '   - "position": when objectsInvolved is empty (e.g. footsteps, ambient hum, HVAC), '
            "provide the [x, y, z] where the sound happens, following the SPATIAL PLACEMENT rules below and "
            "using the room extents and nearby object bounds as reference. Only a room tone with no origin "
            "goes at the room centroid; every other background sound (rule 9) and discrete events go where "
            "their source is, NOT at the centre.\n"
            f"{background_rule}"
            '9. Classify each entry with a "category": use "background" for continuous/ambient '
            'beds (HVAC, a fridge hum, distant traffic) and "sound event" for discrete, punctual actions '
            "(footsteps, door, object placement). Describe background beds as a single seamless looping "
            "texture suitable for repeat playback.\n"
            '   Set "spatial" for every background bed: true for every background sound with an origin, placed '
            "at it: HVAC at its grille or vent, an outdoor sound (traffic, rain, a fountain, construction) at "
            "the window or door it comes through, with its outdoor level minus that opening's reduction "
            "(rule 16), a machine (fridge, coffee machine) at the machine, music through a wall at that wall. "
            "Only a room tone with no identifiable origin gets false. An opening wider than about "
            f'{FOLEY_WIDE_OPENING_M:g} m (a long window, a glass front): give 2 to {FOLEY_POINTS_MAX} "points" '
            '([x, y, z] each) spread along it instead of one "position", "objectsInvolved" empty, and the '
            'level of the whole opening (code splits it into one source per point). Discrete sound events '
            'always get "spatial": false and no "points".\n'
            '10. Estimate a realistic "duration" (MM:SS) for a SINGLE occurrence of the sound: short for '
            "impacts (e.g. 00:02), longer for continuous beds (e.g. 00:20).\n"
            '   Set "oneShot": true for a short, discrete, self-contained sound whose natural length the '
            "sound generator should decide: impacts, knocks, a door slam or click, a book set down, a page "
            "turn, a single footstep, a cup placed on a saucer, a switch, a cough. Set false for any SERIES "
            "of repeated actions (footsteps walking or crossing a room, typing, writing, chopping: their "
            "length is the \"duration\" you estimate), for anything "
            "sustained or evolving over a set time (a kettle boiling, a printer run, a vacuum pass, rain, "
            'machinery) and ALWAYS false for background beds.\n'
            '11. Estimate "copyCount" (integer 1 to 5): how many DISTINCT audio variants are worth '
            "generating for this sound type so repeated occurrences do not sound like the exact same clip "
            "retriggered. Base it on the number of times the sound recurs in the scenario (the length of "
            "'timestamps'): a one-off sound or an always-identical texture gets 1; a sound that repeats a "
            "few times gets 2 to 3; a very frequent action (e.g. many footsteps, several door closings) "
            "gets 4 to 5. Background beds always get 1. Never exceed 5. (For an entry with a "
            '"recurrence" the copy count is recomputed by code.)\n'
            f"{self._foley_inference_rules(liveliness)}"
            f"{self._foley_crowd_rules()}"
            f"{self._foley_level_rules()}"
            f"{self._foley_detail_rules(sound_detail)}"
            f"{self._spatial_placement_rules(room_extents, area_extents)}"
            'Output Format — respond ONLY with a JSON object {"sounds": [...], "crowd": {...}}, where each '
            "sound is:\n"
            "[\n"
            "  {\n"
            '    "id": "string — snake_case ROOT describing the sound itself plus a numeric '
            'suffix, e.g. footsteps_1, door_close_1, chair_scrape_2. Derive the root from the sound '
            "category; NEVER use generic \\\"sound_NN\\\" ids and NEVER append personal/character names.\",\n"
            '    "soundName": "string (brief generic descriptive name of the sound profile)",\n'
            f'    "description": "{description_hint}",\n'
            '    "category": "\\"background sound\\" | \\"sound event\\"",\n'
            '    "spatial": false,\n'
            '    "oneShot": false,\n'
            '    "duration": "MM:SS duration of a single sound occurrence",\n'
            '    "timestamps": ["MM:SS", ...],\n'
            '    "copyCount": 1,\n'
            '    "levelDbA": 55,\n'
            '    "recurrence": null | {"perMinute": 2, "regularity": "irregular", "start": "00:00 or '
            'after(<id>#<k>)", "end": "MM:SS"},\n'
            '    "objectsInvolved": ["hex IDs chronologically, or empty list []"],\n'
            '    "position": [x, y, z or empty list []],\n'
            '    "points": [] (rule 9: 2-4 [x, y, z] along a wide opening)\n'
            "  }\n"
            "]\n"
            'and "crowd" is {"prompt": "Text-to-Audio prompt of the indistinct voices"} (rule 15).\n\n'
            f"Scenarios:\n{scenarios_json}\n\n"
            f"Architectural space information:\n{furniture_json}"
        )
        return system_prompt, user_prompt

    async def stream_analyze_3dmodel(
        self,
        entities: list[dict],
        screenshots: list[str] | None = None,
        user_context: str | None = None,
        llm_model: str = DEFAULT_LLM_MODEL,
        on_progress=None,
    ):
        """Async generator yielding architectural object dicts one by one as the LLM streams.

        Yields:
            {"type": "space_title", "text": str}      — once, at the start (1-3 word space title)
            {"type": "space_description", "text": str}  — once, at the start
            {"type": "object", **ArchitecturalObject}    — one per identified group
            {"type": "zones", "zones": [zone, ...]}      — once, at the end, only for 2+ zones
                                                           (utils/scene_zones.py build_zones)

        Each object dict matches ArchitecturalObject shape:
            name, description, material, confidence, quantity, object_ids
        """
        entities, system_prompt, user_prompt, group_map = self._prepare_analysis_prompts(
            entities, screenshots, user_context, tag="stream_analyze_3dmodel"
        )
        if not entities:
            return

        bbox_map = self._build_entity_bbox_map(entities)

        def _finish(entry_clean: str) -> dict | None:
            # A ZONE line is never part of an entry (GROUPS: reads to the end of the text).
            parsed = self._parse_architecture_object(strip_zone_lines(entry_clean))
            if not parsed:
                return None
            parsed['object_ids'] = self._resolve_and_build_object_ids(
                parsed['object_ids'], entities, bbox_map, group_map
            )
            return parsed if parsed['object_ids'] else None

        t_start = time.monotonic()
        t_first: float | None = None
        n_objects = 0

        _ENTRY_START = re.compile(r'\n\s*\d+[\.\)]\s+')
        _TITLE_LINE = re.compile(r'\bTITLE\s*:\s*(.+?)(?:\n|$)', re.IGNORECASE)
        _SPACE_LINE = re.compile(r'\bSPACE\s*:\s*(.+?)(?:\n|$)', re.IGNORECASE)
        buffer = ""
        answer = ""
        title_yielded = False
        space_yielded = False
        async for chunk in self._stream_llm_chunks(
            user_prompt, system_prompt,
            screenshots=screenshots,
            operation_name="Model analysis streaming",
            llm_model=llm_model,
            on_progress=on_progress,
        ):
            if t_first is None:
                t_first = time.monotonic() - t_start
            buffer += chunk
            answer += chunk
            if not title_yielded:
                title_match = _TITLE_LINE.search(buffer)
                if title_match:
                    title_text = title_match.group(1).strip()
                    if title_text:
                        yield {"type": "space_title", "text": title_text}
                    title_yielded = True
            if not space_yielded:
                space_match = _SPACE_LINE.search(buffer)
                if space_match:
                    space_text = space_match.group(1).strip()
                    if space_text:
                        yield {"type": "space_description", "text": space_text}
                    space_yielded = True
            while True:
                match = _ENTRY_START.search(buffer, 1)
                if not match:
                    break
                completed = buffer[: match.start()]
                buffer = buffer[match.start():]
                entry_clean = re.sub(r'^\s*\d+[\.\)]\s*', '', completed.strip())
                if entry_clean:
                    parsed = _finish(entry_clean)
                    if parsed:
                        n_objects += 1
                        yield {"type": "object", **parsed}
        # Yield trailing entry
        if buffer.strip():
            entry_clean = re.sub(r'^\s*\d+[\.\)]\s*', '', buffer.strip())
            if entry_clean:
                parsed = _finish(entry_clean)
                if parsed:
                    n_objects += 1
                    yield {"type": "object", **parsed}
        zones = build_zones(parse_zone_lines(answer), group_map, bbox_map, None)
        if zones:
            yield {"type": "zones", "zones": zones}
        print(
            f"[stream_analyze_3dmodel] done: objects={n_objects} zones={len(zones)} "
            f"first_chunk={t_first if t_first is None else round(t_first, 1)}s "
            f"total={time.monotonic() - t_start:.1f}s",
            flush=True,
        )

    # ── 3D Model Analysis ─────────────────────────────────────────────────────

    # ── Scenario Generation ───────────────────────────────────────────────────

    async def stream_scenarist_agent(
        self,
        space_id: str,
        user_context: str | None = None,
        llm_model: str = DEFAULT_LLM_MODEL,
        furniture_list: dict | None = None,
        duration: int = 150,
        people_count: int | None = None,
        likeliness: int = 9,
        screenshots: list[str] | None = None,
        on_progress=None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        scope: dict | None = None,
    ):
        """Async generator yielding formatted scenario events one by one.

        Replaces raw text chunk streaming with direct structured output.
        ``scope`` (a SceneScopeRequest dict) cuts the object list to its drawn area, guides the
        scenario around its focus objects, places the reference image at its viewpoint and the
        scene among its zones; it is saved with the scenario for the foley and speech agents.

        Yields:
            {"type": "scenario", "scenario_index": int, "title": str, "duration": str,
             "peopleCount": int, "likeliness": int}  — one per scenario header
            {"type": "event", "scenario_index": int, "event": {"timestamp": str, "description": str}}
            {"type": "error", "message": str}         — on LLM failure
            {"type": "done", "result": dict, "scenario_id": str}
        """
        from models.schemas import ScenarioResponse as _ScenarioResponse

        scope = scope or {}
        furniture_list = scope_furniture(
            furniture_list, _scope_area(scope), scope.get("focus_ids"), SCENE_SCOPE_RING_M,
        )
        # Focus ids the object list knows (an unknown id would only be noise in the prompt).
        known = member_names(furniture_list)
        focus_ids = [i for i in dict.fromkeys(scope.get("focus_ids") or []) if i in known]
        viewpoint_text = (
            viewpoint_sentence(scope.get("viewpoint"), furniture_list)
            if screenshots and scope.get("viewpoint") else None
        )
        furniture_context, has_furniture, room_bounds, room_is_default = (
            self._scenarist_furniture_context(furniture_list, set(focus_ids))
        )
        system_prompt, user_prompt = self._build_scenarist_prompts(
            user_context, furniture_context, duration, people_count, likeliness,
            has_furniture=has_furniture, room_bounds=room_bounds, room_is_default=room_is_default,
            liveliness=liveliness,
            focus_ids=focus_ids, area_extents=_area_extents(furniture_list),
            viewpoint_text=viewpoint_text, zone=scope.get("zone"),
        )
        image_note = (
            " Describe the life the picture implies — what each person is doing and keeps doing, what "
            "they handle — rather than describing the picture itself (light, colours, clothing)."
        )
        if screenshots and not (user_context or "").strip():
            user_prompt += (
                "\n\nA reference image of the space is attached and it is the ONLY brief (no text was "
                "given). Infer everything from it: the type of place, its approximate size, its materials, "
                "who is there and how many, what they are doing, and the time of day." + image_note
            )
        elif screenshots:
            user_prompt += (
                "\n\nA reference image of the space is attached. Ground the scenario in what it "
                "shows: the type of place, its size, its materials, its occupants and activities." + image_note
            )

        import uuid as _uuid
        scenario_id = str(_uuid.uuid4())

        # ── Single structured LLM call ────────────────────────────────────────
        try:
            result = await self._call_llm(
                user_prompt, system_prompt,
                response_schema=_ScenarioResponse,
                screenshots=screenshots,
                operation_name="Scenarist",
                llm_model=llm_model,
                on_progress=on_progress,
            )
            if not isinstance(result, dict):
                result = result.model_dump() if hasattr(result, "model_dump") else dict(result)
            # Normalise bare hex IDs in event descriptions
            for _sc in result.get("scenarios") or []:
                for _ev in _sc.get("events") or []:
                    if isinstance(_ev.get("description"), str):
                        _ev["description"] = self._normalize_object_refs(_ev["description"])
        except LLMCancelled:
            raise
        except Exception as e:
            print(f"[stream_scenarist_agent] LLM call failed: {e}")
            yield {"type": "error", "message": str(e)}
            result = {"scenarios": [], "found": False}

        # ── Save to disk (the caller's analysis folder) ──────────────────────
        saved = {"scenario_id": scenario_id, **result, **({"scope": scope} if scope else {})}
        _save_agent_result(space_id, "scenarios", scenario_id, saved, "stream_scenarist_agent")

        # ── Stream structured results one by one ──────────────────────────────
        for i, scenario in enumerate(result.get("scenarios", [])):
            await asyncio.sleep(0)  # allow SSE to flush
            yield {
                "type": "scenario",
                "scenario_index": i,
                "title": scenario.get("title", ""),
                "duration": scenario.get("duration", ""),
                "peopleCount": scenario.get("peopleCount", 0),
                "peopleDescription": scenario.get("peopleDescription", ""),
                "hasSpeech": scenario.get("hasSpeech", True),
                "roomDimensions": scenario.get("roomDimensions", []),
                "likeliness": scenario.get("likeliness", 0),
            }
            for event in scenario.get("events", []):
                await asyncio.sleep(0)
                yield {"type": "event", "scenario_index": i, "event": event}

        yield {"type": "done", "result": result, "scenario_id": scenario_id}

    # ── Foley Artist ──────────────────────────────────────────────────────────

    def _finalize_foley_result(
        self,
        result: dict,
        scenarios: list,
        seed_key: str,
        furniture_list: dict | None,
        liveliness: str | None,
        area: dict | None = None,
        include_background: bool = True,
    ) -> dict:
        """Shared foley post-processing: positions inside the room (and the scene's drawn
        area), copy counts in range, recurring activities spread over their window (seeded
        by the scenario text so a re-run of the same scenario gives the same rhythm), a bed along a
        wide opening split into one entry per point (``utils.foley_points``), clamped like the rest.
        ``include_background`` False (a zone): a global bed the agent added anyway is dropped,
        a located one (linked to an object, or ``spatial``) is kept."""
        if not include_background:
            result["sounds"] = [
                s for s in result.get("sounds") or []
                if not (isinstance(s, dict) and _is_background_entry(s))
                or s.get("objectsInvolved") or s.get("spatial")
            ]
        result["sounds"] = _expand_foley_recurrences(result.get("sounds") or [], scenarios, seed_key, liveliness)
        result["sounds"] = split_foley_points(result["sounds"])
        self._clamp_entry_positions(result["sounds"], furniture_list, area)
        return result

    async def async_foley_artist(
        self,
        scenarist_agent_result: dict,
        furniture_list: dict | None = None,
        sound_detail: str = DEFAULT_FOLEY_SOUND_DETAIL,
        llm_model: str = DEFAULT_LLM_MODEL,
        on_progress=None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        audio_model: str | None = None,
    ) -> dict:
        """Async version of foley_artist — awaits _call_llm directly.

        Identical logic to foley_artist but avoids asyncio.run() so it can be
        called safely from within an async FastAPI endpoint.
        """
        from models.schemas import FoleyOutput as _FoleyOutput

        all_scenarios = scenarist_agent_result.get("scenarios", [])
        if not all_scenarios:
            return {"sounds": [], "crowd": None}

        scenarios_json = json.dumps({"scenarios": all_scenarios}, indent=2)
        # The scenario's drawn area bounds the foley too; its focus ids are the scenarist's only.
        scope = scenarist_agent_result.get("scope") or {}
        area = _scope_area(scope)
        # A zone of a split space leaves the global beds to the scene's Shared group (async_shared_beds).
        include_background = not scope.get("zone")
        furniture_list = scope_furniture(furniture_list, area, [], SCENE_SCOPE_RING_M)
        furniture_json = _furniture_prompt_json(furniture_list)
        system_prompt, user_prompt = self._build_foley_prompts(
            scenarios_json, furniture_json, sound_detail,
            room_extents=self._room_extents(furniture_list),
            liveliness=liveliness,
            audio_model=audio_model,
            area_extents=_area_extents(furniture_list),
            include_background=include_background,
        )

        result = await self._call_llm(
            user_prompt, system_prompt,
            response_schema=_FoleyOutput,
            operation_name="Foley artist (async)",
            llm_model=llm_model,
            on_progress=on_progress,
        )
        if not isinstance(result, dict):
            result = result.model_dump() if hasattr(result, "model_dump") else dict(result)
        return self._finalize_foley_result(
            result, all_scenarios, scenarios_json, furniture_list, liveliness, area, include_background,
        )

    async def stream_foley_artist(
        self,
        space_id: str,
        scenarist_agent_result: dict,
        furniture_list: dict | None = None,
        sound_detail: str = DEFAULT_FOLEY_SOUND_DETAIL,
        llm_model: str = DEFAULT_LLM_MODEL,
        on_progress=None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        audio_model: str | None = None,
    ):
        """Async generator yielding foley sound events one by one.

        Makes the full structured LLM call, saves the result, then yields sounds
        progressively so the frontend can display them as they arrive.

        Yields:
            {"type": "sound", "scenario_title": str, "scenario_index": int, "sound": dict}
            {"type": "error", "message": str}
            {"type": "done", "result": dict, "foley_id": str}
        """
        try:
            result = await self.async_foley_artist(
                scenarist_agent_result=scenarist_agent_result,
                furniture_list=furniture_list,
                sound_detail=sound_detail,
                llm_model=llm_model,
                on_progress=on_progress,
                liveliness=liveliness,
                audio_model=audio_model,
            )
        except LLMCancelled:
            raise
        except Exception as e:
            yield {"type": "error", "message": str(e)}
            return

        # ── Save to disk ──────────────────────────────────────────────────────
        import uuid as _uuid
        foley_id = str(_uuid.uuid4())
        _save_agent_result(space_id, "foley", foley_id, {"foley_id": foley_id, **result}, "stream_foley_artist")

        # ── Stream sounds one by one ──────────────────────────────────────────
        for sound in result.get("sounds", []):
            await asyncio.sleep(0)  # allow SSE to flush
            yield {"type": "sound", "sound": sound}

        yield {"type": "done", "result": result, "foley_id": foley_id}

    # ── Shared beds (the Shared group of a scene split into zones) ────────────

    @staticmethod
    def _build_shared_beds_prompts(
        user_context: str | None,
        space_typology: str | None,
        liveliness: str | None,
        people_count: int | None,
        room_extents: str | None,
    ) -> tuple[str, str]:
        """System and user prompts of the shared-beds agent: the continuous beds heard in the whole
        space, while each zone's foley adds only the beds tied to its own objects."""
        system_prompt = (
            "You are an expert sound designer for architectural soundscapes. You choose the continuous "
            "background beds heard everywhere in a space: its air handling, the outside world through its "
            "openings, its general hum. You never write room acoustics (reverb, echo) into a sound."
        )
        people = (
            f"{people_count} people" if people_count is not None
            else "not given: infer the number of people from the brief"
        )
        user_prompt = (
            f"Brief: \"{(user_context or '').strip() or 'none, infer it from the space typology'}\"\n"
            f"Space typology: {(space_typology or '').strip() or 'not given'}\n"
            f"Atmosphere: {_liveliness_level(liveliness)['activity']}\n"
            f"People in the whole space: {people}\n"
            f"Room extents: {room_extents or 'not given'}\n\n"
            "The space is split into zones; each zone's own sounds, and the beds tied to one of its objects "
            "(a fridge hum, a vent), come from another agent. List the global beds only:\n"
            f"1. 1 to {SCENE_SHARED_BEDS_MAX} continuous background beds heard in the whole space.\n"
            "2. Each bed is a SPECIFIC, nameable noise source, never a generic mood: NOT \"room tone\" or "
            "\"office ambience\", but e.g. \"low HVAC air handler hum\", \"distant city traffic through closed "
            "windows\", \"rain on the windows\".\n"
            "3. Never people talking, chatter or murmur (crowd voices are added separately), never a discrete "
            "event, never a sound tied to one place or object.\n"
            '4. "description" is the Text-to-Audio prompt of ONE seamless looping texture, 2 to 12 words '
            '(e.g. "low HVAC air handler hum, seamless loop").\n'
            '5. "duration" is one loop as MM:SS (e.g. 00:20).\n'
            f'6. "levelDbA" is {_level_ladder_rules()}.\n\n'
            'Output Format — respond ONLY with a JSON object {"beds": [...]}, each bed being:\n'
            '{"id": "snake_case root plus a number, e.g. hvac_hum_1", "soundName": "2-3 word name", '
            '"description": "Text-to-Audio prompt", "duration": "MM:SS", "levelDbA": 40}'
        )
        return system_prompt, user_prompt

    async def async_shared_beds(
        self,
        user_context: str | None = None,
        space_typology: str | None = None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        people_count: int | None = None,
        furniture_list: dict | None = None,
        llm_model: str = DEFAULT_LLM_MODEL,
        on_progress=None,
    ) -> dict:
        """The Shared group's beds of a scene split into zones (a ``SharedBedsResult`` dict).

        Each bed has the shape of a foley background entry (the frontend makes it a card the
        same way) with its ``levelDbA`` clamped to the background band: no orchestration runs on
        them, a bed's timing is forced by code. Diffuse and global: centred in the room, never linked."""
        from models.schemas import SharedBedsOutput as _SharedBedsOutput, SharedBedsResult as _SharedBedsResult

        system_prompt, user_prompt = self._build_shared_beds_prompts(
            user_context, space_typology, liveliness, people_count, self._room_extents(furniture_list),
        )
        result = await self._call_llm(
            user_prompt, system_prompt,
            response_schema=_SharedBedsOutput,
            operation_name="Shared beds",
            llm_model=llm_model,
            on_progress=on_progress,
        )
        if not isinstance(result, dict):
            result = result.model_dump() if hasattr(result, "model_dump") else dict(result)

        bounds = ((furniture_list or {}).get("meta") or {}).get("total_bounds") or {}
        lo, hi = bounds.get("min") or [], bounds.get("max") or []
        centre = [round((a + b) / 2, 3) for a, b in zip(lo, hi)] if len(lo) >= 3 and len(hi) >= 3 else []
        beds: list[dict] = []
        seen: set[str] = set()
        for proposal in (result.get("beds") or [])[:SCENE_SHARED_BEDS_MAX]:
            if not isinstance(proposal, dict):
                continue
            bed_id = str(proposal.get("id") or "").strip() or f"shared_bed_{len(beds) + 1}"
            while bed_id in seen:
                bed_id = f"{bed_id}_{len(beds) + 1}"
            seen.add(bed_id)
            duration = str(proposal.get("duration") or "").strip()
            beds.append({
                "id": bed_id,
                "soundName": str(proposal.get("soundName") or bed_id),
                "description": str(proposal.get("description") or ""),
                "category": "background sound",
                "spatial": False,
                "oneShot": False,
                "duration": duration if parse_mmss(duration) else SCENE_SHARED_BED_DURATION,
                "timestamps": ["00:00"],
                "objectsInvolved": [],
                "position": list(centre),
                "copyCount": 1,
                "recurrence": None,
                "levelDbA": _clamped_level_dba(_finite_level(proposal.get("levelDbA")), "background"),
            })
        return _SharedBedsResult(beds=beds).model_dump()

    # ── Speech Agent ──────────────────────────────────────────────────────────

    def _build_speech_prompts(
        self,
        scenarios_json: str,
        furniture_json: str = "{}",
        language: str | None = None,
        room_extents: str | None = None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
        scenarios: list | None = None,
        area_extents: str | None = None,
        zone: dict | None = None,
    ) -> tuple[str, str]:
        """Build system and user prompts for the speech scripting agent.

        ``zone`` (a SceneZoneContext dict) is the zone of a split space this scene covers: its
        people take their names from that zone's share of the voice list, so two zones (written by
        separate runs) never give two people the same name and voice.

        Single source of truth used by async_speech_agent and stream_speech_agent.
        Each speech entry includes a guessed [x,y,z] mouth-height position using
        the room bounding box and nearby furniture bounds.
        Character names are constrained to the allowed TTS voice labels.
        ``scenarios`` (the parsed list) supplies the people count and scene length
        for the SOCIAL SCENES density targets; ``liveliness`` scales them.
        """
        allowed_characters = characters_by_gender()
        zone_names_rule = ""
        if zone and int(zone.get("count") or 0) > 1:
            zone_names_rule = (
                " This scene is one zone of a larger space whose other zones are written separately: take "
                f"the names from this zone's part of the list first ({characters_by_gender(int(zone.get('index') or 0), int(zone['count']))}) "
                "and use another name of the full list only when these run out."
            )
        social_rules = self._speech_social_rules(scenarios or [], liveliness)
        system_prompt = (
            "You are an expert dialogue writer and narrative director. "
            "Your task is to analyze an architectural/spatial narrative scenario and extract "
            "or generate high-quality, creative, and contextually accurate spoken dialogue "
            "scripts for the characters involved. "
            "You also have access to the architectural space information to estimate where "
            "each character is speaking from within the room. "
            "The scripts are read aloud VERBATIM by a text-to-speech model, so anything you write is "
            "spoken. Only when relevant, add English inline vocal tags in angle brackets for brief, "
            "momentary human vocal sounds or pauses, chosen exclusively from: "
            f"{', '.join(TTS_INLINE_VOCAL_TAGS)}. Any other tag is read aloud. Never invent tags for "
            "a sustained delivery style or emotion (e.g. <whispering>, <whispers>, <angry>, <softly>) — "
            "put that in the entry's 'style' field instead — never place two tags next to each other "
            "(separate them with words or punctuation), and never use square-bracket tags, stage "
            "directions or emotion words like (excitedly)."
        )
        # Gemini 3.8 TTS speaks the language/dialect of the TEXT (speech_config.language only
        # biases accent), so a dialect must be written as spoken, not in its standard form.
        language_instruction = (
            f"CRITICAL: Write ALL dialogue scripts in {language}. Never output scripts in any other language. "
            f"If {language} is a dialect or regional variety, write it exactly as it is spoken, with its own "
            "spelling, vocabulary and grammar — never the standard written language.\n\n"
            if language
            else ""
        )
        user_prompt = (
            f"{language_instruction}"
            "1. Identify all moments where a character speaks, greets, or when the narrative implies "
            "active conversation (e.g., 'the brainstorming intensifies', 'explaining an idea').\n"
            f"2. Write full, natural, realistic dialogue lines{' in ' + language if language else ''} for these moments. Do not summarize speech.\n"
            "3. Group all spoken lines belonging to a specific character into a single narrative block.\n"
            "4. Separate chronologically distinct spoken lines or speech events for that same character "
            "using a semicolon (;).\n"
            '5. Format the script text strictly as: "First dialogue line text; Second dialogue line text" '
            "(no character name prefix in the script field — the character field carries the name).\n"
            "6. Do not include any physical action descriptions, timing parameters, or formatting "
            "outside the requested JSON structure.\n"
            "7. Do not add spoken lines when not directly implied by the scenario script — except in a "
            "social scene (rule 11), where people who are together and talking keep talking.\n"
            "8. Character names MUST be chosen EXCLUSIVELY from this allowed voice list, even when the "
            "scenario gives the person another name; each name sets the voice, so a woman gets a name from "
            "the female voices and a man one from the male voices (one distinct name per distinct person, "
            f"and the same name for the same person throughout): {allowed_characters}.{zone_names_rule} Set 'gender' to the "
            "person's gender, \"female\" or \"male\".\n"
            "9. Spatial position: for each character, estimate a plausible [x, y, z] position "
            "where the character is standing or sitting when they speak, following the SPATIAL PLACEMENT "
            "rules below. Use the object bounding boxes and room extents as reference. Use one position per "
            "character, near the object(s) or zone they mostly interact with, and keep different characters "
            "apart unless the scenario puts them together.\n"
            "10. If the scenario has \"hasSpeech\": false, return an empty JSON array [].\n"
            f"{social_rules}"
            "12. 'timestamps' holds one MM:SS start per line of 'script', in the same order.\n"
            "13. 'style' is the sustained delivery of the whole block, a short English direction the "
            "text-to-speech voice follows (e.g. \"whispering\", \"shouting across the room\", \"excited and "
            "fast\", \"tired, slow and soft\"). Set it only when the scenario implies it (a library, a "
            "sleeping baby, a call across a hall, an argument); leave it \"\" for ordinary talk. When the "
            "same person changes delivery (whispers, then speaks normally), split their lines into separate "
            "entries (Clara_1, Clara_2), each with its own style.\n\n"
            f"{self._spatial_placement_rules(room_extents, area_extents)}"
            "Output Format — respond ONLY with a JSON array:\n"
            "[\n"
            "  {\n"
            '    "id": "string — the chosen character name plus a numeric suffix for identification, '
            'e.g. Clara_1, Marcus_1 (one entry per character speech block)",\n'
            '    "timestamps": ["MM:SS", ...],\n'
            '    "character": "string — one of the allowed voice names listed above",\n'
            '    "gender": "female | male — the person\'s gender, matching the voice of the chosen name",\n'
            '    "script": "string (dialogue lines separated chronologically by semicolons)",\n'
            '    "position": [x, y, z],\n'
            '    "style": "string — delivery style of the block, or \\"\\" for ordinary talk"\n'
            "  }\n"
            "]\n\n"
            "Example input scenario:\n"
            '"Clara walks into the conference room and says hello to Marcus near the entrance door. '
            'Later, she stands at the projector screen and walks him through the third quarter drops."\n\n'
            "Example output:\n"
            "[\n"
            "  {\n"
            '    "id": "Clara_1",\n'
            '    "timestamps": ["00:21", "00:45", "00:54"],\n'
            '    "character": "Clara",\n'
            '    "gender": "female",\n'
            '    "script": "Morning Marcus, <cough> good to see you!; If you look closely at July, '
            'that is exactly where our third quarter drops began to manifest.; <laugh> Ok bye then!",\n'
            '    "position": [1.2, 0.8, 1.55],\n'
            '    "style": ""\n'
            "  }\n"
            "]\n\n"
            f"Architectural space information:\n{furniture_json}\n\n"
            f"Scenario:\n{scenarios_json}"
        )
        return system_prompt, user_prompt

    @staticmethod
    def _speech_social_rules(scenarios: list, liveliness: str | None) -> str:
        """Rule 11 of the speech prompt: dialogue density for social scenes, from the
        scenario's people count and length and the scene atmosphere."""
        level = _liveliness_level(liveliness)
        seconds = _scene_seconds(scenarios)
        lines_per_speaker = max(1, round(level["speech_lines_per_speaker_per_30s"] * seconds / 30.0))
        first = next((s for s in scenarios if isinstance(s, dict)), {})
        people = first.get("peopleCount")
        who = first.get("peopleDescription") or ""
        people_line = (
            f"The scene has {people} people{f' ({who})' if who else ''}. " if isinstance(people, int) else ""
        )
        return (
            "11. SOCIAL SCENES: In a place where people gather and talk (café, restaurant, bar, open-plan "
            f"office, party, waiting room…), conversation is continuous, not occasional. {people_line}"
            "Every group the scenario shows talking talks throughout the whole scene: each member of the "
            f"group speaks, about {lines_per_speaker} lines per speaker over the scene, and a group is never "
            f"silent for more than about {level['speech_max_group_gap_s']} s. Write short reactions as their "
            "own lines (laughs, 'mm', 'ah ouais', 'yeah, totally'), and let separate groups talk at the "
            "same time (overlapping timestamps across groups, never within one group). People the scenario "
            "shows alone or busy (reading, working on a laptop) stay silent. "
            f"Atmosphere: {level['activity']}\n"
        )

    async def async_speech_agent(
        self,
        scenarist_agent_result: dict,
        furniture_list: dict | None = None,
        llm_model: str = DEFAULT_LLM_MODEL,
        language: str | None = None,
        on_progress=None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
    ) -> dict:
        """Extract and generate spoken dialogue from scenario events.

        Args:
            scenarist_agent_result: Output from scenarist_agent / stream_scenarist_agent
                                    containing a "scenarios" list.
            furniture_list:         3D model analysis result used for spatial position
                                    guessing (optional but recommended).
            llm_model:              Provider key ("gemini", "openai", "anthropic").
            language:               Language for the generated dialogue scripts.

        Returns:
            dict with a "speeches" key — list of speech entry dicts, each containing:
            id, timestamps, character, script, position.
        """
        from models.schemas import SpeechOutput as _SpeechOutput

        all_scenarios = scenarist_agent_result.get("scenarios", [])
        if not all_scenarios:
            return _SpeechOutput(speeches=[]).model_dump()

        scenarios_json = json.dumps({"scenarios": all_scenarios}, indent=2)
        # Same scope as the foley: the drawn area, never the scenarist's focus ids.
        scope = scenarist_agent_result.get("scope") or {}
        area = _scope_area(scope)
        furniture_list = scope_furniture(furniture_list, area, [], SCENE_SCOPE_RING_M)
        furniture_json = _furniture_prompt_json(furniture_list)
        system_prompt, user_prompt = self._build_speech_prompts(
            scenarios_json, furniture_json, language=language,
            room_extents=self._room_extents(furniture_list),
            liveliness=liveliness, scenarios=all_scenarios,
            area_extents=_area_extents(furniture_list),
            zone=scope.get("zone") if isinstance(scope.get("zone"), dict) else None,
        )

        result = await self._call_llm(
            user_prompt, system_prompt,
            response_schema=_SpeechOutput,
            operation_name="Speech agent",
            llm_model=llm_model,
            on_progress=on_progress,
        )
        if not isinstance(result, dict):
            result = result.model_dump() if hasattr(result, "model_dump") else dict(result)
        self._clamp_entry_positions(result.get("speeches"), furniture_list, area)
        normalize_speech_characters(result.get("speeches"))
        for entry in result.get("speeches") or []:
            if isinstance(entry, dict):
                entry["style"] = clean_style(entry.get("style"))
        return result

    async def stream_speech_agent(
        self,
        space_id: str,
        scenarist_agent_result: dict,
        furniture_list: dict | None = None,
        llm_model: str = DEFAULT_LLM_MODEL,
        language: str | None = None,
        on_progress=None,
        liveliness: str = DEFAULT_SCENE_LIVELINESS,
    ):
        """Async generator yielding speech entries one by one.

        Yields:
            {"type": "speech", "speech": dict}
            {"type": "error", "message": str}
            {"type": "done", "result": dict, "speech_id": str}
        """
        try:
            result = await self.async_speech_agent(
                scenarist_agent_result=scenarist_agent_result,
                furniture_list=furniture_list,
                llm_model=llm_model,
                language=language,
                on_progress=on_progress,
                liveliness=liveliness,
            )
        except LLMCancelled:
            raise
        except Exception as e:
            yield {"type": "error", "message": str(e)}
            return

        # ── Save to disk ──────────────────────────────────────────────────────
        import uuid as _uuid
        speech_id = str(_uuid.uuid4())
        _save_agent_result(space_id, "speech", speech_id, {"speech_id": speech_id, **result}, "stream_speech_agent")

        # ── Stream entries one by one ─────────────────────────────────────────
        for entry in result.get("speeches", []):
            await asyncio.sleep(0)
            yield {"type": "speech", "speech": entry}

        yield {"type": "done", "result": result, "speech_id": speech_id}

    # ── Orchestrate Agent ─────────────────────────────────────────────────────

    def _build_orchestrate_prompts(
            self,
            scenarios_json: str,
            foley_json: str,
            speech_json: str,
            mode: str = "initial",
            backgrounds_json: str = "{\"backgrounds\": []}",
            edit_instruction: str | None = None,
            recurring_json: str = "{\"recurring\": []}",
        ) -> tuple[str, str]:
            """Build system and user prompts for the orchestrate agent.

            Single source of truth used by async_orchestrate_agent and stream_orchestrate_agent.
            Positions are already resolved by foley_agent and speech_agent — this agent only
            assembles timing, triggers, and variants; it copies positions from the input data.
            """
            system_prompt = (
                "You are a precision audio systems assembler and compiler. "
                "You take the scripts from the Speech Agent, the asset lists from the Foley Agent, "
                "and the original timeline narrative to compile the timeline dynamics of the final "
                "parametric playlist for a Web Audio engine. "
                "Every descriptive attribute of a sound (soundName, description, category, duration, "
                "objectsInvolved, position) and its level are already finalized by the upstream agents and "
                "will be merged in by code — you MUST NOT output them. "
                "Your sole responsibility is the trigger: orchestrate the soundtrack dynamics in a parametric "
                "way, deciding how each sound is anchored in time and how many variants it needs to sound "
                "realistic.\n"
                "Background beds (continuous HVAC/ambience) are FIXED and listed SEPARATELY: never schedule "
                "them, never anchor anything to them, and never reference them from any trigger. Their timing "
                "is forced by code.\n"
                "You must globally reflect on the soundtrack to ensure a cohesive audio experience."
            )
            reorchestrate_block = ""
            if mode == "reorchestrate":
                reorchestrate_block = (
                    "\nRE-ORCHESTRATION (re-run on a user-edited scene)\n"
                    "This is a RE-RUN. Each input entry may carry 'currentTrigger', 'currentTimestamps' and "
                    "'currentVariants' describing the schedule currently in place. The user's current edits are "
                    "AUTHORITATIVE:\n"
                    "- Only schedule the entries present in the input. Deleted sounds are gone: never re-emit them "
                    "and never reference them.\n"
                    "- Respect each entry's current iteration count (speech line count / copy count). Never add or "
                    "drop iterations.\n"
                    "- Keep the existing anchors and structure where they are valid; change them only to fix a rule "
                    "violation (background reference, self-overlap, acyclic order) or to reflect removed/edited "
                    "sounds. Do not re-time the whole scene unnecessarily.\n"
                    "- When an edit removed a sound another entry previously referenced, re-anchor that entry to a "
                    "sensible remaining sound instead of leaving a dangling reference.\n\n"
                )
            if edit_instruction and edit_instruction.strip():
                reorchestrate_block += self._edit_instruction_block(edit_instruction)
            user_prompt = (
                "Each foley 'sound' and speech 'speech' input entry carries a base 'id', its 'timestamps', and "
                "the MEASURED DURATIONS of its generated copies.\n"
                "- 'copyDurations': exact length in seconds of each generated audio copy (index 0 = first copy).\n"
                "- 'oneShot': true marks a short impact (door, knock, object set down), see the OVERLAP RULE.\n"
                "- speech 'lines': the spoken text and its measured duration per copy.\n"
                "For every input entry, output exactly one object keyed by that same 'id'. Do NOT invent, drop, "
                "split or rename ids. Use the real durations and the scenario script to order the sounds — the "
                "authored 'timestamps' are only a narrative hint, NOT the schedule.\n\n"
                "TRIGGER (timeline dynamics)\n"
                "1. Anchor every entry to another sound. Only the scene opener and continuous background beds may "
                "use absolute MM:SS timestamps.\n"
                "2. 'expression' is ALWAYS an array with exactly one string per timestamp in that entry's "
                "'timestamps' input. 'delay' is ALWAYS an array of floats, index-aligned with 'expression'. "
                "Allowed formula strings (references use the entry's exact id, optionally with a 1-based "
                "'#<iterationIndex>'):\n"
                "   - after(id [, id2, ...])   → starts after the reference's END:  start = max(ref.end) + delay. "
                "Use for sequential events.\n"
                "   - alignEnd(id)             → ends `delay` seconds BEFORE the reference starts: "
                "end = ref.start − delay. Use for a pre-action leading into another sound.\n"
                "   - overlap(id [, id2, ...]) → starts at the reference's START + delay (start-to-start). Use "
                "for PARALLEL / concurrent activity (e.g. one person typing while another takes notes) and for "
                "continuous activity that spans an interval.\n"
                "   OVERLAP RULE: overlap() may only reference a SUSTAINED or RECURRING sound (footsteps walking, "
                "typing, writing, cooking), e.g. a chair pulled out 3 s into the footsteps. NEVER overlap an "
                "impact one-shot ('oneShot': true — a door closing, a knock, an object set down): whatever follows "
                "it in the story uses after(). Cause and effect (a door closes, THEN footsteps; someone sits, THEN "
                "puts a laptop down) is always after(). Speech never uses overlap() on a foley sound: a line "
                "reacting to an event is after() that event (code rewrites a forbidden overlap into after()).\n"
                "   - afterAll(...) and overlapAll(...) are the explicit multi-reference (join) forms; a "
                "comma-separated reference list behaves identically.\n"
                "3. DELAY SEMANTICS: 'delay' is the end-to-start gap (or start-to-start offset for overlap) in "
                "SECONDS that YOU choose from the measured durations. NEVER encode the authored MM:SS spacing "
                "into 'delay'. Consecutive dialogue turns should use 0 (or a very small value); use larger "
                "values only when the scenario clearly implies a pause.\n"
                "4. SINGLE INSTANCES ONLY WITH ITERATION ARRAYS: Do NOT split an asset into separate IDs per "
                "occurrence (NO sound_01_01, sound_01_02). Keep a single base entry (e.g., sound_01).\n"
                "5. References use the EXACT input id (including its trailing '_<number>'), optionally followed "
                "by '#<iterationIndex>' (1-based) for multi-occurrence entries. Examples: 'after(Marcus_1)', "
                "'after(Anna_1#2)', 'alignEnd(Lucas_1)', 'overlap(scene_1)'. A reference never appears inside an "
                "absolute MM:SS string.\n"
                "6. ACYCLIC DEPENDENCIES: the graph formed by the triggers MUST be acyclic. If A is after B, B "
                "must not be (directly or transitively) after A. Order a conversation linearly (each line after "
                "the previous). Groups that do not talk to each other (two tables, two desks) are SEPARATE "
                "chains anchored independently, so their conversations run at the same time — never interleave "
                "them into one chain.\n"
                "7. STRICT SEQUENCING: 'after' means start at the reference's exact end + delay; 'overlap' means "
                "start at the reference's start + delay. Use 'overlap' whenever the scenario has two DIFFERENT "
                "sounds happening at the same time.\n"
                "8. NEVER OVERLAP AN ENTRY WITH ITSELF: two iterations of the SAME entry must never overlap. A "
                "sound cannot play twice simultaneously. Chain consecutive iterations of one entry linearly: "
                "iteration #k+1 must be `after(<sameEntry>#k)` with a non-negative delay (or anchored to a "
                "different entry that itself starts after #k). Example — a 3-line speaker: "
                "[\\\"00:00\\\", \\\"after(Speaker_1#1)\\\", \\\"after(Speaker_1#2)\\\"]. Do NOT anchor several "
                "iterations of one entry to the same reference. Do NOT reference an entry's later iteration before "
                "an earlier one.\n"
                "9. BACKGROUND BEDS ARE NOT SCHEDULED OR REFERENCEABLE: the fixed beds are listed separately under "
                "'Backgrounds'. Never reference them from any trigger (no `overlap(bed_1)`, no `after(bed_1)`) and "
                "never anchor any sound to them. They need no entry (their trigger is forced to 00:00 by code).\n"
                "9b. RECURRING SOUNDS ARE SCHEDULED BY CODE: ongoing activities (page turns, typing, sips…) are "
                "listed separately under 'Recurring' with their occurrence times. Code chains their occurrences "
                "from their rhythm: do NOT output a trigger for them. You MAY anchor other sounds to one of their "
                "occurrences (e.g. 'overlap(typing_1#2)'); they need no entry.\n"
                "10. Strict Array Alignment: 'trigger.expression', 'trigger.delay' and 'variants' MUST ALWAYS be "
                "arrays whose length exactly equals the number of timestamps for that entry.\n\n"
                "VARIANTS\n"
                "11. The number of distinct audio copies per entry is ALREADY FIXED by the input "
                "'copyCount' — do NOT estimate or change it. Your job is only to decide, for each "
                "timestamp, which copy to play: output a 'variants' array whose length equals that entry's "
                "number of timestamps, whose values are 1-based copy indices in the range 1..copyCount, and "
                "whose maximum value equals copyCount (use every available copy at least once). Rotate so "
                "consecutive occurrences do not always reuse the same copy (e.g. [1,2,1,2]). For speech use "
                "an arithmetic series [1,2,3,4,...].\n\n"
                "Output Format — respond ONLY with a JSON array (timeline dynamics only):\n"
                "[\n"
                "  {\n"
                '    "id": "input base id (e.g., sound_01, speech_01)",\n'
                '    "trigger": { "type": "\\"absolute\\" | \\"param\\" | \\"mixed\\"", "expression": ["array of '
                "strings, one per input timestamp — MM:SS timestamps for 'absolute', after/alignEnd/overlap "
                'formulas for \'param\', a free per-element mix of both for \'mixed\'"], "delay": ["array of '
                'floats, one per input timestamp, same length as expression"] },\n'
                '    "variants": [1,2,1]\n'
                "  }\n"
                "]\n\n"
                f"Scenarios:\n{scenarios_json}\n\n"
                f"Foley sounds:\n{foley_json}\n\n"
                f"Speech:\n{speech_json}\n\n"
                f"Backgrounds (fixed beds — no entry, never a trigger reference):\n{backgrounds_json}\n\n"
                f"Recurring (scheduled by code — no entry; others may reference their occurrences):\n"
                f"{recurring_json}\n\n"
                f"{reorchestrate_block}"
                "Before outputting the final JSON, verify silently against this checklist and fix any violation "
                "you find — only then output the JSON:\n\n"
                "- [ ] Every input id appears as exactly one object, and no extra ids are invented.\n"
                "- [ ] trigger.expression is always an array (never a bare string).\n"
                "- [ ] trigger.delay is always an array of floats (never a bare float).\n"
                "- [ ] len(trigger.expression) == len(trigger.delay) == len(variants) == number of timestamps.\n"
                "- [ ] every 'variants' value is within 1..copyCount and max(variants) == copyCount.\n"
                "- [ ] type \"absolute\" entries contain ONLY MM:SS timestamp strings — no after(/alignEnd(/overlap(.\n"
                "- [ ] any parametric entry contains ONLY after( / alignEnd( / overlap( formulas — no raw MM:SS.\n"
                "- [ ] every reference uses the EXACT input id (including its trailing '_<number>'), optionally "
                "followed by '#<iterationIndex>'.\n"
                "- [ ] no reference points to a background bed; beds get no schedule.\n"
                "- [ ] no two iterations of the SAME entry overlap; same-entry chains go #1 -> #2 -> #3 linearly.\n"
                "- [ ] overlap() is used ONLY to run DIFFERENT sounds concurrently, never an entry with itself.\n"
                "- [ ] no overlap() references a 'oneShot' impact, and no speech entry overlaps a foley sound.\n"
                "- [ ] the dependency graph is acyclic (no entry transitively depends on itself).\n"
                "- [ ] delays are end-to-start gaps derived from the MEASURED durations, not the authored MM:SS.\n"
                "If any item fails, fix it and re-check before responding."
            )
            return system_prompt, user_prompt

    @staticmethod
    def _edit_instruction_block(edit_instruction: str) -> str:
        """Re-orchestration guidance for a scene-edit chat turn (routers/scene_edit.py)."""
        text = edit_instruction.strip()[:SCENE_EDIT_INSTRUCTION_MAX_CHARS]
        return (
            "LATEST USER EDIT REQUEST (scene edit chat)\n"
            f"The user just asked: \"{text}\"\n"
            "The requested changes were already applied to the entries above. Re-time the scene so it "
            "honours this request (e.g. an interruption overlaps or cuts in where asked, added sounds fit "
            "the action) while keeping everything else as it is. Entries whose 'currentTrigger' uses "
            "absolute MM:SS timestamps were placed there by the user: keep those times exactly.\n\n"
        )

    @staticmethod
    def _build_orchestrate_passthrough(foley_result: dict, speech_result: dict) -> dict[str, dict]:
        """Index foley + speech entries by id with the fields orchestrate passes through.

        These descriptive fields (soundName, description, category, duration,
        objectsInvolved, position) are resolved by the upstream agents and merged
        into the final playlist by code — the orchestrate LLM never produces them.
        So is each level (``spl``, dB(A) at 1 m, ``_entry_level_dba``) and, for speech,
        the vocal effort of its style (``effort``, read by the frontend's Lombard raise).
        """
        passthrough: dict[str, dict] = {}
        for sound in (foley_result or {}).get("sounds", []):
            if not isinstance(sound, dict):
                continue
            sid = sound.get("id")
            if not sid:
                continue
            category = sound.get("category", "sound event")
            passthrough[sid] = {
                "soundName": sound.get("soundName", ""),
                "description": sound.get("description", ""),
                "category": category,
                "spatial": bool(sound.get("spatial", False)),
                "oneShot": bool(sound.get("oneShot", False)),
                "duration": sound.get("duration", ""),
                "timestamps": sound.get("timestamps", []) or [],
                "character": "",
                "objectsInvolved": sound.get("objectsInvolved", []) or [],
                "position": sound.get("position", []) or [],
                "copyCount": sound.get("copyCount", 1),
                "recurrence": _usable_recurrence(sound),
                "spl": _level_text(_entry_level_dba(sound, category)),
                "effort": "",
            }
        for speech in (speech_result or {}).get("speeches", []):
            if not isinstance(speech, dict):
                continue
            sid = speech.get("id")
            if not sid:
                continue
            character = speech.get("character", "") or "Speech"
            style = clean_style(speech.get("style"))
            passthrough[sid] = {
                "soundName": character,
                "description": speech.get("script", ""),
                "category": "speech",
                "spatial": False,
                "duration": "",
                "timestamps": speech.get("timestamps", []) or [],
                "character": character,
                "style": style,
                "objectsInvolved": [],
                "position": speech.get("position", []) or [],
                "copyCount": max(1, len(speech.get("timestamps", []) or [])),
                "recurrence": None,
                "spl": _level_text(_entry_level_dba(speech, "speech", style)),
                "effort": speech_effort(style),
            }
        return passthrough

    def _merge_orchestrate_playlist(
        self,
        llm_result: dict,
        foley_result: dict,
        speech_result: dict,
    ) -> dict:
        """Combine the LLM dynamics output (id, trigger, variants) with the passthrough
        descriptive fields and levels from the foley/speech inputs.

        Returns a dict matching OrchestrateOutput ("playlist": list of full entries).
        """
        passthrough = self._build_orchestrate_passthrough(foley_result, speech_result)
        durations = _measured_entry_durations(foley_result, speech_result)
        background_ids ={sid for sid, base in passthrough.items() if _is_background_entry(base)}
        recurring_ids = {
            sid for sid, base in passthrough.items()
            if sid not in background_ids and base.get("recurrence")
        }
        known_ids = set(passthrough)
        playlist: list[dict] = []
        seen_ids: set[str] = set()

        def _append(entry_id: str, base: dict, trigger: dict, variants: list) -> None:
            seen_ids.add(entry_id)
            item = {
                "id": entry_id,
                "soundName": base["soundName"],
                "description": base["description"],
                "category": base["category"],
                "spatial": base.get("spatial", False),
                "oneShot": base.get("oneShot", False),
                "duration": base["duration"],
                "trigger": trigger,
                "timestamps": base["timestamps"],
                "character": base["character"],
                "style": base.get("style", ""),
                "objectsInvolved": base["objectsInvolved"],
                "position": base["position"],
                "variants": variants,
                "spl": base["spl"],
                "effort": base["effort"],
            }
            if base.get("recurrence"):
                item["recurrence"] = base["recurrence"]
            playlist.append(item)

        def _append_fixed(entry_id: str, base: dict) -> None:
            """Beds and recurring activities: schedule built by code, never by the LLM."""
            if entry_id in background_ids:
                _append(
                    entry_id, base, _forced_background_trigger(base),
                    [1] * max(1, len(base["timestamps"])),
                )
                return
            trigger, warning = recurrence_trigger(
                entry_id, base["recurrence"], base["timestamps"], known_ids, background_ids,
            )
            if warning:
                logger.warning("[orchestrate] %s", warning)
            n = len(trigger["expression"])
            _append(
                entry_id, base, trigger,
                rotating_variants(n, base.get("copyCount", 1)),
            )

        for entry in (llm_result or {}).get("playlist", []):
            if not isinstance(entry, dict):
                continue
            entry_id = entry.get("id")
            base = passthrough.get(entry_id)
            if base is None:
                print(f"[orchestrate] skipping unknown id from LLM (no matching foley/speech input): {entry_id!r}")
                continue
            if entry_id in seen_ids:
                logger.warning("[orchestrate] duplicate id from LLM ignored: %r", entry_id)
                continue
            # Backgrounds are fixed beds (absolute 00:00) and recurring activities
            # are chained from their rhythm — whatever the LLM wrote for them is ignored.
            if entry_id in background_ids or entry_id in recurring_ids:
                _append_fixed(entry_id, base)
                continue
            trigger = entry.get("trigger") or {"type": "absolute", "expression": [], "delay": [0.0]}
            trigger = _normalize_trigger_expressions(trigger, base["timestamps"])
            trigger = _sanitize_trigger_refs(trigger, background_ids, base["timestamps"])
            trigger = _enforce_overlap_policy(entry_id, trigger, passthrough, durations)
            _append(
                entry_id, base, trigger,
                entry.get("variants", []) or [],
            )

        # Entries the LLM did not return. Beds and recurring activities are fixed
        # by code anyway; any other omitted sound is kept at its written times
        # (absolute trigger) with a warning, instead of silently disappearing.
        for sid, base in passthrough.items():
            if sid in seen_ids:
                continue
            if sid in background_ids or sid in recurring_ids:
                _append_fixed(sid, base)
                continue
            written = [str(t) for t in base["timestamps"]] or ["00:00"]
            logger.warning(
                "[orchestrate] LLM omitted %r — kept at its written time(s) %s", sid, ", ".join(written),
            )
            variants = (
                list(range(1, len(written) + 1)) if _normalized_category(base["category"]) == "speech"
                else rotating_variants(len(written), base.get("copyCount", 1))
            )
            _append(
                sid, base,
                {"type": "absolute", "expression": written, "delay": [0.0] * len(written)},
                variants,
            )

        return {"playlist": playlist}

    async def async_orchestrate_agent(
        self,
        scenarist_agent_result: dict,
        foley_result: dict,
        speech_result: dict,
        llm_model: str = DEFAULT_LLM_MODEL,
        temperature: float = 0.1,
        on_progress=None,
        mode: str = "initial",
        edit_instruction: str | None = None,
    ) -> dict:
        """Compile the final parametric audio playlist from foley + speech + scenario.

        The descriptive fields (id, soundName, description, category, duration,
        objectsInvolved, position) are passed through in code from the foley and
        speech results. The LLM only reasons about the timeline dynamics
        (trigger, variants); those are merged with the passthrough fields and levels
        to build the final playlist.

        Args:
            scenarist_agent_result: Output from scenarist_agent containing "scenarios".
            foley_result:           Output from async_foley_artist containing "sounds".
            speech_result:          Output from async_speech_agent containing "speeches".
            llm_model:              Provider key ("gemini", "openai", "anthropic").
            temperature:            LLM sampling temperature (near 0 for deterministic output).

        Returns:
            dict with a "playlist" key — list of orchestrated sound entries each containing:
            id, soundName, description, category, duration, trigger, timestamps, character,
            objectsInvolved, position, variants, spl ("NN dB(A)"), effort (speech).
        """
        from models.schemas import (
            OrchestrateOutput as _OrchestrateOutput,
            OrchestrateLLMOutput as _OrchestrateLLMOutput,
        )

        all_scenarios = scenarist_agent_result.get("scenarios", [])
        if not all_scenarios:
            return _OrchestrateOutput(playlist=[]).model_dump()

        scenarios_json = json.dumps({"scenarios": all_scenarios}, indent=2)
        # Background beds are fixed: the LLM must never schedule, anchor, or
        # reference them. They are separated so
        # they cannot be picked as a trigger target, and their trigger is forced
        # to an absolute 00:00 by code after the merge.
        all_foley = [s for s in (foley_result or {}).get("sounds", []) if isinstance(s, dict)]
        # Recurring activities are chained from their rhythm by code: the LLM sees
        # them read-only (to anchor other sounds), never re-times them.
        prompt_foley = {
            "sounds": [s for s in all_foley if not _is_background_entry(s) and not _usable_recurrence(s)]
        }
        prompt_recurring = {
            "recurring": [
                {
                    "id": s.get("id"),
                    "soundName": s.get("soundName", ""),
                    "description": s.get("description", ""),
                    "timestamps": s.get("timestamps", []) or [],
                }
                for s in all_foley if _usable_recurrence(s)
            ]
        }
        prompt_backgrounds = {
            "backgrounds": [
                {
                    "id": s.get("id"),
                    "soundName": s.get("soundName", ""),
                    "description": s.get("description", ""),
                    "category": s.get("category", "background sound"),
                }
                for s in all_foley if _is_background_entry(s)
            ]
        }
        foley_json = json.dumps(prompt_foley, indent=2)
        backgrounds_json = json.dumps(prompt_backgrounds, indent=2)
        speech_json = json.dumps(speech_result, indent=2)

        system_prompt, user_prompt = self._build_orchestrate_prompts(
            scenarios_json, foley_json, speech_json, mode=mode, backgrounds_json=backgrounds_json,
            edit_instruction=edit_instruction,
            recurring_json=json.dumps(prompt_recurring, indent=2),
        )

        llm_result = await self._call_llm(
            user_prompt, system_prompt,
            response_schema=_OrchestrateLLMOutput,
            operation_name="Orchestrate agent",
            llm_model=llm_model,
            temperature=temperature,
            on_progress=on_progress,
        )
        if not isinstance(llm_result, dict):
            llm_result = llm_result.model_dump() if hasattr(llm_result, "model_dump") else dict(llm_result)

        merged = self._merge_orchestrate_playlist(llm_result, foley_result, speech_result)
        # Validate/normalise against the final schema before returning.
        return _OrchestrateOutput(**merged).model_dump()

    async def stream_orchestrate_agent(
        self,
        space_id: str,
        scenarist_agent_result: dict,
        foley_result: dict,
        speech_result: dict,
        llm_model: str = DEFAULT_LLM_MODEL,
        temperature: float = 0.1,
        on_progress=None,
        mode: str = "initial",
        edit_instruction: str | None = None,
    ):
        """Async generator yielding orchestrated playlist entries one by one.

        Yields:
            {"type": "entry", "entry": dict}
            {"type": "error", "message": str}
            {"type": "done", "result": dict, "orchestrate_id": str}
        """
        try:
            result = await self.async_orchestrate_agent(
                scenarist_agent_result=scenarist_agent_result,
                foley_result=foley_result,
                speech_result=speech_result,
                llm_model=llm_model,
                temperature=temperature,
                on_progress=on_progress,
                mode=mode,
                edit_instruction=edit_instruction,
            )
        except LLMCancelled:
            raise
        except Exception as e:
            yield {"type": "error", "message": str(e)}
            return

        # ── Save to disk ──────────────────────────────────────────────────────
        import uuid as _uuid
        orchestrate_id = str(_uuid.uuid4())
        _save_agent_result(space_id, "orchestrate", orchestrate_id, {"orchestrate_id": orchestrate_id, **result}, "stream_orchestrate_agent")

        # ── Stream entries one by one ─────────────────────────────────────────
        for entry in result.get("playlist", []):
            await asyncio.sleep(0)
            yield {"type": "entry", "entry": entry}

        yield {"type": "done", "result": result, "orchestrate_id": orchestrate_id}
