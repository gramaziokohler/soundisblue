"""
Geometry preflight worker — runs in a CPU-worker child process.

Loads the same inputs as the simulation (stored model geometry + materials +
source/receiver pairs + mesh settings), runs the shared
``SimulationMeshService.prepare``, analyses it and writes the preview payload
to ``<payload_dir>/preflight_<id>.json``. Progress/result use the standard
atomic JSON contract (see services/pyroomacoustics_worker.py).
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
from config.constants import GRID_HEATMAP_RECEIVER_KIND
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
    try:
        inputs = load_simulation_geometry(
            space_id, project_id, model_revision, layer_name, object_ids_filter,
            object_materials_dict, object_scattering_dict,
            progress=lambda v, s: _write_progress(progress_file, v, s),
        )

        settings = MeshPrepSettings(**(mesh_settings or {}))
        if engine == ENGINE_PFFDTD:
            # same as the run: PFFDTD voxelises the triangles as-is
            settings = settings.model_copy(update={"merge_coplanar": False})
        seed_meta = seeds_from_pairs(pairs_data)
        grid_receivers = {str(p["receiver_id"]) for p in pairs_data if p.get("receiver_kind") == GRID_HEATMAP_RECEIVER_KIND}
        for s in seed_meta:
            s["grid"] = s["kind"] == "receiver" and s["id"] in grid_receivers

        _write_progress(progress_file, 25, "Welding and orienting the simulation mesh...")
        mesh = SimulationMeshService.prepare(
            inputs.vertices, inputs.faces, inputs.object_face_ranges,
            inputs.face_materials, inputs.face_scattering,
            [s["position"] for s in seed_meta], MeshPrepOptions.from_settings(settings),
        )

        _write_progress(progress_file, 80, "Checking sources, receivers, leaks and obstructions...")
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
        analysis = SimulationPreflightService.analyze(mesh, ctx)
        attach_seed_fixes(mesh, ctx, analysis)

        _write_progress(progress_file, 92, "Writing preview...")
        payload = build_preflight_payload(
            preflight_id, engine, mesh, analysis, ctx, settings.model_dump()
        )
        payload["diffraction_edges"] = _diffraction_edges(mesh, preflight_id)
        os.makedirs(payload_dir, exist_ok=True)
        path = preflight_payload_path(payload_dir, preflight_id)
        tmp = str(path) + ".tmp"
        with open(tmp, "w") as f:
            json.dump(payload, f, separators=(",", ":"))
        os.replace(tmp, path)

        counts = summarize(analysis.issues)
        print(
            f"[preflight {preflight_id[:8]}] {engine}: {len(mesh.faces)} faces, "
            f"{len(mesh.walls)} walls, {counts}"
        )
        _write_result(result_file, {
            "type": "done",
            "result": {
                "preflight_id": preflight_id,
                "engine": engine,
                **counts,
                "payload_file": path.name,
            },
        })
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"Preflight error [{preflight_id}]:\n{tb}")
        _write_result(result_file, {"type": "error", "message": str(exc), "traceback": tb})
