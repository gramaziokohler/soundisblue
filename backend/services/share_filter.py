"""What an anonymous `/share/<id>` visitor receives of a saved scene and of a simulation's results.

The designer's selection lives in ``soundscape.json`` → ``share_config``
(``sceneIds`` / ``simulationIds`` / ``listenerIds`` / ``links``), saved by the
normal autosave, so a share is always *live*. Filtering never mutates the saved
data.

Index-based references (``parent_usage_original_index``,
``sound_config_indices``, ``prompt_index``) are kept valid by *redacting*
non-shared scenes and sound configs into stubs instead of removing them.
"""

import re
from typing import Any, Optional

from config.constants import (
    SCENE_GROUP_KEY_SEPARATOR,
    SHARE_OWNER_ONLY_SCENE_KEYS,
    SHARE_PRIVATE_URL_PREFIXES,
    SHARE_SCENE_CONFIG_TYPES,
)
from services.scene_transfer_core import PROMPT_INDEX_BASE
from utils.acoustic_paths import filter_paths_receivers

# An address under a private mount, or a path on the server's disk.
_PRIVATE_LOCATION = re.compile(
    rf"(https?://[^/]*)?({'|'.join(map(re.escape, SHARE_PRIVATE_URL_PREFIXES))})/|[A-Za-z]:[\\/]")

# Soundscape fields holding sound-group state keyed "<scene_id>::<group_id>".
SCENE_GROUP_LIST_KEYS = ("muted_scene_groups", "soloed_scene_groups")
SCENE_GROUP_MAP_KEYS = ("scene_group_volumes_db",)


def _listener_allowed(receiver_id: str, receiver_ids: set[str], grid_ids: set[str]) -> bool:
    """Receiver keys in IR mappings are single-listener ids or grid point ids
    (``${gridId}-${index}``, the index a whole number). Exact: a grid named like the start of other ids
    exposes none of them."""
    if receiver_id in receiver_ids:
        return True
    grid_id, dash, index = receiver_id.rpartition("-")
    return bool(dash) and index.isdigit() and index.isascii() and grid_id in grid_ids


def _is_scene_config(config: dict) -> bool:
    """Mirrors frontend utils/scene-id.ts isSceneConfig (freeform needs a parent)."""
    if config.get("type") not in SHARE_SCENE_CONFIG_TYPES:
        return False
    return config.get("type") != "freeform" or config.get("parentContextOriginalIndex") is not None


def _stub_analysis_config(config: dict) -> dict:
    """Keep only what keeps indices and card lineage valid; no prompts leak."""
    stub = {
        "type": config.get("type"),
        "share_hidden": True,
    }
    for key in ("scene_id", "parentContextOriginalIndex", "sound_config_indices"):
        if key in config:
            stub[key] = config[key]
    return stub


def _context_config(config: dict) -> dict:
    """Non-scene (context) cards: only their title is useful to a viewer."""
    kept = {
        "type": config.get("type"),
        "display_name": config.get("display_name"),
    }
    for key in ("parentContextOriginalIndex", "sound_config_indices"):
        if key in config:
            kept[key] = config[key]
    title = (config.get("analysisResult") or {}).get("spaceTitle")
    if title:
        kept["analysisResult"] = {"analysisId": "", "architecturalObjects": [], "spaceTitle": title}
    return kept


def _stub_sound_config(config: dict) -> dict:
    return {
        "index": config.get("index"),
        "config_id": config.get("config_id"),
        "type": config.get("type"),
        "duration": config.get("duration", 0),
        "parent_usage_original_index": config.get("parent_usage_original_index"),
    }


def _event_card_index(event: dict) -> Optional[int]:
    idx = event.get("prompt_index")
    if not isinstance(idx, int):
        return None
    return idx // PROMPT_INDEX_BASE if idx >= PROMPT_INDEX_BASE else idx


def without_private_text(value: Any, space_id: str) -> Any:
    """``value`` with every text that names the owner's space or a private location emptied: a net under the filter
    for fields that keep the address a file was loaded from."""
    if isinstance(value, dict):
        return {k: without_private_text(v, space_id) for k, v in value.items()}
    if isinstance(value, list):
        return [without_private_text(v, space_id) for v in value]
    if isinstance(value, str) and (space_id in value or _PRIVATE_LOCATION.match(value)):
        return ""
    return value


def _filter_scene_group_state(out: dict, data: dict, shared_scene_ids: set) -> None:
    """Group mute / solo / volume of shared scenes only: the other keys name groups of scenes the visitor never sees."""
    prefixes = tuple(f"{sid}{SCENE_GROUP_KEY_SEPARATOR}" for sid in shared_scene_ids if sid)

    def shared(key: object) -> bool:
        return isinstance(key, str) and bool(prefixes) and key.startswith(prefixes)

    for name in SCENE_GROUP_LIST_KEYS:
        if data.get(name) is not None:
            out[name] = [key for key in data[name] if shared(key)]
    for name in SCENE_GROUP_MAP_KEYS:
        if data.get(name) is not None:
            out[name] = {key: value for key, value in data[name].items() if shared(key)}


def _shared_positions(positions: dict, receiver_ids: set[str], grid_ids: set[str]) -> dict:
    """Where things were when a simulation ran. The owner's snapshot holds every listener of the page, simulated or not."""
    shared = {k: v for k, v in positions.items() if k != "source_directivities"}
    if shared.get("receivers"):
        shared["receivers"] = {
            rid: p for rid, p in shared["receivers"].items() if _listener_allowed(rid, receiver_ids, grid_ids)}
    if shared.get("grid_listeners"):
        shared["grid_listeners"] = [g for g in shared["grid_listeners"] if g.get("id") in grid_ids]
    return shared


def filter_soundscape(data: dict) -> tuple[dict, set[str], set[str]]:
    """Return ``(filtered_data, allowed_audio_filenames, allowed_ir_filenames)``."""
    cfg = data.get("share_config") or {}
    scene_ids = set(cfg.get("sceneIds") or [])
    sim_ids = set(cfg.get("simulationIds") or [])
    listener_ids = set(cfg.get("listenerIds") or [])

    out = dict(data)

    # ── Scenes (analysis configs) ────────────────────────────────────────
    analysis = dict(data.get("analysis_state") or {})
    shared_scene_indices: set[int] = set()
    configs: list[dict] = []
    for i, config in enumerate(analysis.get("configs") or []):
        if _is_scene_config(config):
            if config.get("scene_id") in scene_ids:
                shared_scene_indices.add(i)
                configs.append({k: v for k, v in config.items() if k not in SHARE_OWNER_ONLY_SCENE_KEYS})
            else:
                configs.append(_stub_analysis_config(config))
        else:
            configs.append(_context_config(config))
    analysis["configs"] = configs
    out["analysis_state"] = analysis

    # ── Sound configs + events of shared scenes ──────────────────────────
    shared_config_ids: set[str] = set()
    shared_config_indices: set[int] = set()
    sound_configs: list[dict] = []
    for config in data.get("sound_configs") or []:
        # Directivity balloons are served by an authenticated route; share
        # viewers hear sources omnidirectionally.
        config = {k: v for k, v in config.items() if k != "directivity"}
        if config.get("parent_usage_original_index") in shared_scene_indices:
            if config.get("config_id"):
                shared_config_ids.add(config["config_id"])
            if config.get("index") is not None:
                shared_config_indices.add(config["index"])
            sound_configs.append(config)
        else:
            sound_configs.append(_stub_sound_config(config))
    out["sound_configs"] = sound_configs

    audio_files: set[str] = set()
    events: list[dict] = []
    for event in data.get("sound_events") or []:
        cid = event.get("config_id")
        shared = cid in shared_config_ids if cid else _event_card_index(event) in shared_config_indices
        if not shared:
            continue
        events.append({k: v for k, v in event.items() if k != "directivity"})
        for key in ("audio_filename", "fx_audio_filename"):
            if event.get(key):
                audio_files.add(event[key])
    out["sound_events"] = events

    # ── Listeners ────────────────────────────────────────────────────────
    receivers = [r for r in data.get("receivers") or [] if r.get("id") in listener_ids]
    grids = [g for g in data.get("grid_listeners") or [] if g.get("id") in listener_ids]
    receiver_ids = {r["id"] for r in receivers}
    grid_ids = {g["id"] for g in grids}
    out["receivers"] = receivers
    out["grid_listeners"] = grids
    if not _listener_allowed(data.get("selected_receiver_id") or "", receiver_ids, grid_ids):
        out["selected_receiver_id"] = None

    # ── Simulations (IRs pruned to shared listeners) ─────────────────────
    ir_files: set[str] = set()
    simulations: list[dict] = []
    for sim in data.get("simulation_configs") or []:
        if sim.get("id") not in sim_ids:
            continue
        sim = dict(sim)
        mapping = sim.get("source_receiver_ir_mapping") or {}
        pruned: dict = {}
        for pos_key, by_receiver in mapping.items():
            # The client builds the address from the file name; ``url`` is where the owner loaded it from.
            kept = {
                rid: {**ir, "url": ""} for rid, ir in (by_receiver or {}).items()
                if _listener_allowed(rid, receiver_ids, grid_ids)
            }
            if kept:
                pruned[pos_key] = kept
                ir_files.update(ir.get("filename") for ir in kept.values() if ir.get("filename"))
        if mapping:
            sim["source_receiver_ir_mapping"] = pruned
        if sim.get("imported_ir_ids"):
            kept_ids = {ir.get("id") for by_receiver in pruned.values() for ir in by_receiver.values()}
            sim["imported_ir_ids"] = [i for i in sim["imported_ir_ids"] if i in kept_ids]
        if sim.get("simulation_positions"):
            sim["simulation_positions"] = _shared_positions(sim["simulation_positions"], receiver_ids, grid_ids)
        if sim.get("receiver_positions"):
            sim["receiver_positions"] = {
                rid: p for rid, p in sim["receiver_positions"].items()
                if _listener_allowed(rid, receiver_ids, grid_ids)
            }
        simulations.append(sim)
    out["simulation_configs"] = simulations
    out["active_simulation_index"] = None
    shared_sim_ids = {s["id"] for s in simulations}

    # ── Never leak owner data / tokens ───────────────────────────────────
    out.pop("auth_token", None)
    # Only the custom materials a shared simulation uses (to color the acoustic view).
    used_materials = {
        material_id
        for sim in simulations
        for material_id in (sim.get("speckle_material_assignments") or {}).values()
    }
    out["custom_materials"] = [m for m in data.get("custom_materials") or [] if m.get("id") in used_materials]
    out["directivities"] = []

    shared_scene_ids = {configs[i].get("scene_id") for i in shared_scene_indices}
    _filter_scene_group_state(out, data, shared_scene_ids)
    all_listener_ids = receiver_ids | grid_ids
    links = [
        link for link in cfg.get("links") or []
        if (not link.get("sceneId") or link["sceneId"] in shared_scene_ids)
        and (not link.get("simulationId") or link["simulationId"] in shared_sim_ids)
        and (not link.get("listenerId") or link["listenerId"] in all_listener_ids)
    ]
    out["share_config"] = {
        "sceneIds": sorted(shared_scene_ids),
        "simulationIds": sorted(shared_sim_ids),
        "listenerIds": sorted(all_listener_ids),
        "links": links,
    }
    return out, audio_files, ir_files


def filter_results(data: dict, receiver_ids: set[str], grid_ids: set[str]) -> dict:
    """Results JSON of a shared run, pruned to the shared listeners."""
    def allowed(receiver_id: str) -> bool:
        return _listener_allowed(receiver_id, receiver_ids, grid_ids)

    # ``free``: what the owner needs to compute responses at other points, which visitors cannot.
    out = {k: v for k, v in data.items() if k != "free"}
    out["results"] = [r for r in data.get("results") or [] if allowed(r.get("receiver_id") or "")]
    if data.get("paths"):
        out["paths"] = filter_paths_receivers(data["paths"], allowed)
    if data.get("grid_heatmaps"):
        out["grid_heatmaps"] = [g for g in data["grid_heatmaps"] if g.get("grid_id") in grid_ids]
    return out
