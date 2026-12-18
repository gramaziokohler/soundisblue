"""Grid listeners of a compas_acoustics ray-tracing run: one energy map, IRs on demand.

A grid point's pairs (``receiver_kind == GRID_HEATMAP_RECEIVER_KIND``) get no IR with the run. They are
traced with the run's rays, seed, air and ray settings in one ``compas_acoustics.EnergyMap`` per run
(every grid's points share the trace: extra receivers cost almost nothing), which keeps per point and
source what renders its MONO / FOA response later (``responses_sh_order``; CA ``hybrid.stored``): the
SH-moment late field of ``Ambisonics(late_field="moments")`` with the run's ray-traced reference, no
diffraction. The run writes, per grid (services/grid_heatmap_store.py):

* the store the on-demand job renders a point's IRs from (services/grid_point_ir_service.py);
* the heatmap: per source, the point's level, T30, EDT and C50 per band and as single numbers
  (utils/energy_parameters.py), with every source at 0 dB at 1 m, plus the same for all sources
  together ("all");
* the speech transfer: per source and point the noise-free MTF (IEC 60268-16:2020) of the same 4 ms
  energy bins per band (utils/room_acoustics/mtf.mtf_from_binned_energy); with the heatmap's band
  levels, the frontend computes the STI for any speech and noise levels.

The results JSON lists them under ``grid_heatmaps``.
"""

from __future__ import annotations

import dataclasses
import warnings
from typing import Callable, Optional

import numpy as np

from config.constants import (
    CA_DIFFRACTION_OFF,
    CA_RENDER_MARGIN_DB,
    CA_RENDER_MIN_S,
    CA_RENDER_PAD_S,
    CA_TAIL_MOMENTS,
    GRID_HEATMAP_AMBISONIC_ORDERS,
    GRID_HEATMAP_BANDS,
    GRID_HEATMAP_DECIMALS,
    GRID_HEATMAP_DECAY_RANGES_DB,
    GRID_HEATMAP_PARAMETERS,
    GRID_HEATMAP_PROGRESS_PREFIX,
    GRID_HEATMAP_RECEIVER_KIND,
    GRID_HEATMAP_SINGLE_BANDS,
    IR_TRIM_DECAY_DB,
    PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS,
)
from services.grid_heatmap_store import (
    heatmap_path,
    paths_path,
    save_store,
    speech_path,
    store_path,
    write_heatmap,
    write_speech,
)
from utils.energy_parameters import band_parameters, single_numbers
from utils.room_acoustics.mtf import MODULATION_FREQUENCIES_HZ, mtf_from_binned_energy


def is_grid_pair(pair: dict) -> bool:
    return pair.get("receiver_kind") == GRID_HEATMAP_RECEIVER_KIND and pair.get("grid_id") is not None


def split_grid_pairs(pairs: list[dict]) -> tuple[list[int], list[int]]:
    """``(normal pair indices, grid pair indices)``."""
    grid = [i for i, p in enumerate(pairs) if is_grid_pair(p)]
    taken = set(grid)
    return [i for i in range(len(pairs)) if i not in taken], grid


def grid_settings_error(settings) -> Optional[str]:
    """Why a run with grid listeners cannot map them, or None: ray tracing on, MONO / FOA, the SH-moment
    tail for FOA, no diffraction (the card enforces all four)."""
    if not settings.ray_tracing:
        return "Grid listeners need ray tracing."
    if settings.ambisonic_order not in GRID_HEATMAP_AMBISONIC_ORDERS:
        return "Grid listeners render MONO or FOA only; switch the output from SOA / TOA."
    if settings.ambisonic_order == 1 and (settings.tail or "auto") != CA_TAIL_MOMENTS:
        return "Grid listeners in FOA use the SH-moments reverb tail."
    if (settings.diffraction or CA_DIFFRACTION_OFF) != CA_DIFFRACTION_OFF:
        return "Grid listeners run without diffraction."
    return None


def binned_energy(images, rays, bands) -> np.ndarray:
    """A pair's package-scale energy per band of ``bands`` and ray bin (bands, bins): the rays' bins and every
    image source's energy at its arrival."""
    from compas_acoustics.hybrid.bands import BANDS

    ray_index = [int(np.argmin(np.abs(rays.bands - f))) for f in bands]
    image_index = [int(np.argmin(np.abs(BANDS - f))) for f in bands]
    energy = rays.energy.sum(axis=0)[ray_index].astype(np.float64)
    bins = np.minimum((images.delay / rays.bin_size).astype(int), energy.shape[1] - 1)
    for row, b in enumerate(image_index):
        np.add.at(energy[row], bins, images.gain[:, b].astype(np.float64) ** 2)
    return energy


def render_length(energy: np.ndarray, bin_size: float, target_rt: np.ndarray) -> float:
    """How long (s) to render a point: until its broadband energy decay has fallen IR_TRIM_DECAY_DB +
    CA_RENDER_MARGIN_DB (as ``render_duration`` does on a reference), continued at the slowest target decay
    past the bins, plus a pad."""
    broadband = np.asarray(energy, dtype=float).sum(axis=0)
    edc = np.cumsum(broadband[::-1])[::-1]
    depth = IR_TRIM_DECAY_DB + CA_RENDER_MARGIN_DB
    if edc.size == 0 or edc[0] <= 0.0:
        return CA_RENDER_MIN_S
    with np.errstate(divide="ignore"):
        level = 10.0 * np.log10(edc / edc[0])
    below = np.flatnonzero(level <= -depth)
    if below.size:
        end = (below[0] + 1) * bin_size
    else:
        reached = float(level[np.isfinite(level)].min())
        end = edc.size * bin_size + (depth + reached) / 60.0 * float(np.nanmax(target_rt))
    return max(end + CA_RENDER_PAD_S, CA_RENDER_MIN_S)


def _point_parameters(energy: np.ndarray, bin_size: float, t0: float) -> dict:
    bands = band_parameters(energy, bin_size, t0, GRID_HEATMAP_DECAY_RANGES_DB)
    single = single_numbers(bands, GRID_HEATMAP_BANDS, GRID_HEATMAP_SINGLE_BANDS)
    r = GRID_HEATMAP_DECIMALS
    return {
        "bands": {k: [None if v is None else round(float(v), r) for v in rows] for k, rows in bands.items()},
        "single": {k: None if v is None else round(float(v), r) for k, v in single.items()},
    }


def _first_arrival(images, energy: np.ndarray, bin_size: float) -> float:
    if images.delay.size:
        return float(images.delay.min())
    hit = np.flatnonzero(energy.sum(axis=0) > 0.0)
    return float(hit[0] * bin_size) if hit.size else 0.0


def heatmap_document(grid_id: str, responses, rows: list[int], point_index: list[int], source_ids: list[str],
                     model_points: np.ndarray, source_positions: np.ndarray) -> tuple[dict, list[float], np.ndarray]:
    """The grid's heatmap, every point's render length (s, the longest over its sources) and the points' noise-free
    MTF per source, (sources, points, bands, modulation frequencies), NaN outside the room."""
    sources: list[dict] = [{"id": s_id, "position": np.round(pos, GRID_HEATMAP_DECIMALS).tolist(), "points": []}
                           for s_id, pos in zip(source_ids, source_positions)]
    together: list = []
    lengths: list[float] = []
    speech = np.full((len(source_ids), len(rows), len(GRID_HEATMAP_BANDS), MODULATION_FREQUENCIES_HZ.size), np.nan)
    for m, k in enumerate(rows):
        if responses.images[k][0] is None:
            for entry in sources:
                entry["points"].append(None)
            together.append(None)
            lengths.append(0.0)
            continue
        total, t0, longest = None, None, 0.0
        for s, entry in enumerate(sources):
            iss, rays = responses.images[k][s], responses.rays[k][s]
            energy = binned_energy(iss, rays, GRID_HEATMAP_BANDS)
            arrival = _first_arrival(iss, energy, rays.bin_size)
            entry["points"].append(_point_parameters(energy, rays.bin_size, arrival))
            speech[s, m] = mtf_from_binned_energy(energy, rays.bin_size)
            total = energy if total is None else total + energy
            t0 = arrival if t0 is None else min(t0, arrival)
            longest = max(longest, render_length(energy, rays.bin_size, responses.target_rt[k, s]))
        together.append(_point_parameters(total, responses.rays[k][0].bin_size, t0))
        lengths.append(longest)
    document = {
        "grid_id": grid_id,
        "bands": list(GRID_HEATMAP_BANDS),
        "parameters": list(GRID_HEATMAP_PARAMETERS),
        "point_index": list(point_index),
        "points": np.round(model_points, GRID_HEATMAP_DECIMALS).tolist(),
        "inside": [responses.images[k][0] is not None for k in rows],
        "sources": sources,
        "all": together,
    }
    return document, lengths, speech


def heatmap_geometry(mesh, offset: np.ndarray):
    """The prepared room with ``is_inside`` on: the simulation's ``room_geometry`` takes every point as in the
    air, a heatmap leaves points outside the room or inside a closed obstacle out (null)."""
    from services.compas_acoustics_engine import room_geometry

    return dataclasses.replace(room_geometry(mesh, offset), check_inside=True)


def unique_source_pairs(pairs: list[dict]) -> list[dict]:
    """The first pair of every source id, in order."""
    seen, out = set(), []
    for p in pairs:
        s_id = str(p["source_id"])
        if s_id not in seen:
            seen.add(s_id)
            out.append(p)
    return out


def _parallel_options(from_scene, settings) -> dict:
    """The run's processes and per-source seeds for the map's rays, where the pinned compas_acoustics takes them
    (an integration glue commit over the parallel-mono PR)."""
    import inspect

    from config.constants import CA_PER_PAIR_SEEDS

    accepted = inspect.signature(from_scene).parameters
    options = {"n_jobs": int(settings.n_jobs), "per_pair_seeds": bool(CA_PER_PAIR_SEEDS)}
    return {k: v for k, v in options.items() if k in accepted}


def _grid_points(pairs: list[dict], indices: list[int]) -> tuple[dict, dict]:
    """``({grid id: {point index: model position}}, {grid id: {point index: receiver id}})`` of the grid pairs."""
    grids: dict = {}
    receivers: dict = {}
    for i in indices:
        p = pairs[i]
        g, k = str(p["grid_id"]), int(p["point_index"])
        grids.setdefault(g, {})[k] = list(map(float, p["receiver_position"]))
        receivers.setdefault(g, {})[k] = str(p["receiver_id"])
    return grids, receivers


def run_grid_heatmap(mesh, offset: np.ndarray, pairs: list[dict], indices: list[int], settings, simulation_id: str,
                     run_meta: dict, progress: Callable[[float, str, Optional[dict]], None],
                     before_lanes: Optional[list[dict]] = None) -> tuple[list[dict], list[str]]:
    """Map every grid point of the run (pairs ``indices``) and write each grid's store and heatmap;
    ``(results JSON entries, notes)``. ``progress(fraction, text, partial)``: ``partial`` holds the phase's rows
    (``ca_progress.GridProgress``: one per source, the image sources, the heatmaps), after ``before_lanes`` (the
    run's ordinary pairs, already rendered)."""
    import compas_acoustics as ca
    from compas.geometry import Vector

    import contextlib

    from compas_acoustics.progress import reporting

    from services.acoustic_paths_service import paths_from_recorder, recording_available, scene_geometry
    from services.compas_acoustics_engine import (
        LISTENER_FORWARD,
        LISTENER_UP,
        air_conditions,
        build_scene,
        paths_order_of,
    )
    from utils.acoustic_paths import filter_paths_receivers
    from services.ca_progress import GridProgress

    error = grid_settings_error(settings)
    if error:
        raise ValueError(error)
    air, note = air_conditions(settings)
    notes = [note] if note else []
    grid_pairs = [pairs[i] for i in indices]
    source_pairs = unique_source_pairs(grid_pairs)
    # every grid point is the scene's receiver too, so the recorded paths are found by pair
    scene, source_of, receiver_of = build_scene(grid_pairs, list(range(len(grid_pairs))), offset)
    source_ids = list(source_of)
    grids, receiver_ids = _grid_points(pairs, indices)
    order = [(g, i) for g, points in grids.items() for i in sorted(points)]
    model_points = np.asarray([grids[g][i] for g, i in order], dtype=np.float64).reshape(-1, 3)
    rotation = ca.Receiver("r", 0.0, 0.0, 0.0, direction=Vector(*LISTENER_FORWARD), up=Vector(*LISTENER_UP)).rotation

    parallel = _parallel_options(ca.EnergyMap.from_scene, settings)
    # compas_acoustics' own stage reports (rays traced, reflections found): one row per source under the card's ▾
    rows = GridProgress(len(source_ids), len(model_points), int(settings.n_rays), parallel.get("n_jobs", 1),
                        GRID_HEATMAP_PROGRESS_PREFIX, before_lanes)
    progress(0.0, f"{GRID_HEATMAP_PROGRESS_PREFIX}mapping {len(model_points)} points…", rows.partial)

    def report(stage, done, of):
        rows.update(stage, done, of)
        progress(rows.fraction, rows.text, rows.partial)

    geometry = heatmap_geometry(mesh, offset)
    paths_order = paths_order_of(settings)
    recording = recording_available()
    if recording:
        from compas_acoustics.path_recorder import record_paths
    with reporting(report), warnings.catch_warnings(record=True) as caught, scene_geometry(geometry), \
            (record_paths(int(paths_order)) if recording else contextlib.nullcontext()) as recorded:
        warnings.simplefilter("always", UserWarning)
        energy_map = ca.EnergyMap.from_scene(
            scene, model_points - offset,
            n_rays=int(settings.n_rays),
            image_source_order=int(settings.max_order),
            duration=settings.duration,
            air_absorption=bool(settings.air_absorption),
            seed=int(settings.seed),
            ray_spacing=None,
            air=air,
            energy_threshold=10.0 ** (-float(settings.ray_energy_threshold_db) / 10.0),
            receiver_radius=PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS,
            responses_sh_order=int(settings.ambisonic_order),
            receiver_rotation=rotation,
            **parallel,
        )
    for w in caught:
        if issubclass(w.category, UserWarning) and str(w.message) not in notes:
            notes.append(str(w.message))
    responses = energy_map.responses
    paths_doc = None
    if recording:
        try:
            paths_doc = paths_from_recorder(
                recorded, scene, source_of, receiver_of, grid_pairs, list(range(len(grid_pairs))), offset, geometry, air,
                int(paths_order), diffraction=False, speed_of_sound=float(air.speed_of_sound),
            )
        except Exception as exc:  # display only: the map is computed
            notes.append(f"The grid points' sound paths could not be stored: {exc}")

    rows.mapped()
    progress(0.8, f"{GRID_HEATMAP_PROGRESS_PREFIX}writing the heatmaps…", rows.partial)
    from services.pyroomacoustics_directivity import directivity_result_entry

    directivities = {str(p["source_id"]): directivity_result_entry(p["source_directivity_spec"])
                     for p in source_pairs if p.get("source_directivity_spec")}
    meta_common = {
        **run_meta,
        "source_directivity": directivities,
        "source_positions": {s_id: list(map(float, p["source_position"])) for s_id, p in zip(source_ids, source_pairs)},
        "fs": int(responses.fs),
        "sh_order": int(responses.sh_order),
        "image_source_order": int(responses.image_source_order),
        "speed_of_sound": float(responses.speed_of_sound),
        "seed": int(settings.seed),
        "air": air.to_dict(),
        "air_absorption": bool(settings.air_absorption),
        "n_rays": int(energy_map.n_rays),
    }
    entries = []
    for g, grid_id in enumerate(grids):
        point_rows = [k for k, (gid, _) in enumerate(order) if gid == grid_id]
        point_index = [order[k][1] for k in point_rows]
        document, lengths, speech = heatmap_document(
            grid_id, responses, point_rows, point_index, source_ids, model_points[point_rows], responses.sources + offset,
        )
        write_heatmap(heatmap_path(simulation_id, grid_id), document)
        write_speech(speech_path(simulation_id, grid_id), source_ids, speech)
        if paths_doc is not None:
            ids = set(receiver_ids[grid_id].values())
            write_heatmap(paths_path(simulation_id, grid_id), filter_paths_receivers(paths_doc, lambda rid, ids=ids: rid in ids))
        save_store(store_path(simulation_id, grid_id), responses, point_rows, point_index, source_ids, offset,
                   {**meta_common, "render_s": lengths, "receiver_ids": [receiver_ids[grid_id][i] for i in point_index]})
        entries.append({
            "grid_id": grid_id,
            "n_points": len(point_rows),
            "n_inside": int(sum(document["inside"])),
            "source_ids": source_ids,
            "ambisonic_order": int(settings.ambisonic_order),
        })
        rows.written(g + 1, len(grids))
        progress(rows.fraction, rows.text, rows.partial)
    return entries, notes
