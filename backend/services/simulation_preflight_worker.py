"""
Geometry preflight worker — runs in a CPU-worker child process.

Loads the same inputs as the simulation (stored model geometry + materials +
source/receiver pairs + mesh settings), runs the shared
``SimulationMeshService.prepare``, analyses it and writes the preview payload
to ``<payload_dir>/preflight_<id>.json``. Progress/result use the standard
atomic JSON contract (see services/pyroomacoustics_worker.py).

The wave engine (``pffdtd``) prepares the mesh as its run does and hands it to
services/wave_preflight.py: mesh checks first (written early), then the voxel grid.
"""

from __future__ import annotations

import importlib.util
import json
import os
import traceback
from pathlib import Path
from typing import Optional

from models.schemas import MeshPrepSettings
from services.pyroomacoustics_worker import _write_progress, _write_result
from services.simulation_geometry_loader import load_simulation_geometry
from services.simulation_mesh_service import MeshPrepOptions, SimulationMeshService
from services.simulation_preflight_service import (
    ENGINE_PFFDTD,
    ENGINE_PYROOMACOUSTICS,
    PreflightContext,
    SeedMeta,
    SimulationPreflightService,
    attach_seed_fixes,
    summarize,
    two_sided_supported,
)
from config.constants import (
    GRID_HEATMAP_RECEIVER_KIND,
    WAVE_CHECK_PROGRESS_CHECKS,
    WAVE_CHECK_PROGRESS_GEOMETRY_END,
    WAVE_CHECK_PROGRESS_PREPARE,
)
from utils.geometry import seeds_from_pairs
from utils.preflight_payload import build_preflight_payload


def preflight_payload_path(payload_dir: str, preflight_id: str) -> Path:
    return Path(payload_dir) / f"preflight_{preflight_id}.json"


def _diffraction_edges(mesh, preflight_id: str) -> Optional[list]:
    """The room's diffracting edges for the preview ({segment, kind}), or None when compas_acoustics
    is not installed or cannot build the room: the check itself never depends on them."""
    if importlib.util.find_spec("compas_acoustics") is None or len(mesh.faces) == 0:
        return None
    try:
        from services.acoustic_paths_service import room_diffraction_edges

        return [{"segment": e["segment"], "kind": e["kind"]} for e in room_diffraction_edges(mesh)]
    except Exception as exc:
        print(f"[preflight {preflight_id[:8]}] diffraction edges skipped: {exc}")
        return None


def pffdtd_context_settings(pffdtd_settings: Optional[dict], mesh) -> dict:
    """The ``pffdtd_*`` fields of the PreflightContext. A card without a set IR length ("Length from the
    room's decay": duration None) is checked with the length its run will resolve (pffdtd_job.run_duration)."""
    if not pffdtd_settings:
        return {}
    settings = dict(pffdtd_settings)
    if settings.get("duration") is None:
        import services.pffdtd_job as pffdtd_job
        from config.constants import PFFDTD_DEFAULT_FMAX

        settings["duration"] = pffdtd_job.run_duration(None, mesh, float(settings.get("fmax", PFFDTD_DEFAULT_FMAX)))
    return {f"pffdtd_{k}": float(v) for k, v in settings.items()}


def _write_payload(payload_dir: str, preflight_id: str, payload: dict) -> Path:
    os.makedirs(payload_dir, exist_ok=True)
    path = preflight_payload_path(payload_dir, preflight_id)
    tmp = str(path) + ".tmp"
    with open(tmp, "w") as f:
        json.dump(payload, f, separators=(",", ":"))
    os.replace(tmp, path)
    return path


def run_simulation_preflight(
    preflight_id: str,
    progress_file: str,
    result_file: str,
    engine: str,
    space_id: str,
    project_id: str,
    model_revision: int,
    layer_name: str,
    object_ids_filter,
    object_materials_dict: dict,
    object_scattering_dict: dict,
    pairs_data: list,
    max_order: int,
    ray_tracing: bool,
    mesh_settings: dict,
    payload_dir: str,
    pffdtd_settings: Optional[dict] = None,
    geometric_engine: str = "pyroomacoustics",
    simulation_mode: str = "mono",
    diffraction: str = "off",
) -> None:
    wave = engine == ENGINE_PFFDTD
    try:
        cap = WAVE_CHECK_PROGRESS_GEOMETRY_END if wave else 100
        inputs = load_simulation_geometry(
            space_id, project_id, model_revision, layer_name, object_ids_filter,
            object_materials_dict, object_scattering_dict,
            progress=lambda v, s: _write_progress(progress_file, min(v, cap), s),
        )

        settings = MeshPrepSettings(**(mesh_settings or {}))
        if wave:
            # same as the run (pffdtd_job.prepare_pffdtd_mesh): PFFDTD voxelises the triangles as-is, without
            # scattering, so the voxel cache entry this check makes is the run's
            settings = settings.model_copy(update={"merge_coplanar": False})
        seed_meta = seeds_from_pairs(pairs_data)
        grid_receivers = {str(p["receiver_id"]) for p in pairs_data if p.get("receiver_kind") == GRID_HEATMAP_RECEIVER_KIND}
        for s in seed_meta:
            s["grid"] = s["kind"] == "receiver" and s["id"] in grid_receivers

        _write_progress(progress_file, WAVE_CHECK_PROGRESS_PREPARE if wave else 25,
                        "Welding and orienting the simulation mesh...")
        mesh = SimulationMeshService.prepare(
            inputs.vertices, inputs.faces, inputs.object_face_ranges,
            inputs.face_materials, None if wave else inputs.face_scattering,
            [s["position"] for s in seed_meta], MeshPrepOptions.from_settings(settings),
        )

        _write_progress(progress_file, WAVE_CHECK_PROGRESS_CHECKS if wave else 80,
                        "Checking sources, receivers and materials..." if wave
                        else "Checking sources, receivers, leaks and obstructions...")
        ctx = PreflightContext(
            engine=engine,
            seeds=[SeedMeta(**s) for s in seed_meta],
            pairs=[(str(p["source_id"]), str(p["receiver_id"])) for p in pairs_data],
            max_order=int(max_order),
            ray_tracing=bool(ray_tracing),
            two_sided_supported=(
                (geometric_engine == "compas_acoustics" or two_sided_supported())
                if engine == ENGINE_PYROOMACOUSTICS else True
            ),
            geometric_engine=geometric_engine,
            simulation_mode=simulation_mode,
            diffraction=diffraction,
            **pffdtd_context_settings(pffdtd_settings, mesh),
        )
        if wave:
            extra = _run_wave(preflight_id, progress_file, mesh, ctx, pairs_data, payload_dir, settings,
                              pffdtd_settings)
        else:
            analysis = SimulationPreflightService.analyze(mesh, ctx)
            attach_seed_fixes(mesh, ctx, analysis)
            _write_progress(progress_file, 92, "Writing preview...")
            payload = build_preflight_payload(
                preflight_id, engine, mesh, analysis, ctx, settings.model_dump()
            )
            payload["diffraction_edges"] = _diffraction_edges(mesh, preflight_id)
            _write_payload(payload_dir, preflight_id, payload)
            extra = summarize(analysis.issues)

        path = preflight_payload_path(payload_dir, preflight_id)
        print(
            f"[preflight {preflight_id[:8]}] {engine}: {len(mesh.faces)} faces, "
            f"{len(mesh.walls)} walls, {extra}"
        )
        _write_result(result_file, {
            "type": "done",
            "result": {
                "preflight_id": preflight_id,
                "engine": engine,
                **extra,
                "payload_file": path.name,
            },
        })
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"Preflight error [{preflight_id}]:\n{tb}")
        _write_result(result_file, {"type": "error", "message": str(exc), "traceback": tb})


def _run_wave(preflight_id: str, progress_file: str, mesh, ctx: PreflightContext, pairs_data: list,
              payload_dir: str, settings: MeshPrepSettings, pffdtd_settings: Optional[dict]) -> dict:
    """The wave check (services/wave_preflight.py) on the prepared mesh: the result's counts and voxel_preview_id."""
    from services.wave_preflight import run_wave_preflight

    def build_payload(analysis) -> dict:
        payload = build_preflight_payload(preflight_id, ENGINE_PFFDTD, mesh, analysis, ctx, settings.model_dump())
        payload["diffraction_edges"] = None   # a wave run has no geometric diffraction edges
        return payload

    single = bool((pffdtd_settings or {}).get("single"))
    return run_wave_preflight(
        preflight_id, progress_file, mesh, ctx, pairs_data, payload_dir, build_payload,
        lambda p: _write_payload(payload_dir, preflight_id, p),
        precision="single" if single else "double",
    )
