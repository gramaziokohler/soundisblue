# backend/services/wave_preflight.py
"""The wave-based card's geometry check (engine ``pffdtd``): the mesh checks, then the voxel grid, in one job.

The caller (simulation_preflight_worker) prepares the mesh once. This module:

1. runs the mesh checks a wave run needs (``SimulationPreflightService.analyze`` drops the others) and their
   seed fixes, writes them into the payload and announces them with the progress partial
   ``{"stage": WAVE_CHECK_STAGE_MESH_CHECKED}``, so the card shows them while the grid is built;
2. voxelises the same mesh (``pffdtd_preview_job.voxelise_prepared_mesh``, through the run's voxel cache),
   unless a mesh error makes the grid pointless or the solver is not set up;
3. merges: what the grid measured (leaks, seed clearance) replaces the mesh estimates of the same thing, and
   the list is rewritten, sorted by severity.
"""
from __future__ import annotations

from typing import Callable, Optional

from config.constants import (
    PFFDTD_GRID_SEED_CODES,
    PFFDTD_SEED_CLEARANCE_CELLS,
    PREFLIGHT_WAVE_BLOCKING_CODES,
    PREFLIGHT_WAVE_LEAK_CODES,
    PREFLIGHT_WAVE_SEED_CODES,
    WAVE_CHECK_PROGRESS_MESH_CHECKED,
    WAVE_CHECK_PROGRESS_VOXEL_END,
    WAVE_CHECK_STAGE_MESH_CHECKED,
)
from models.schemas import PreflightIssue, PreflightSeedFix
from services.pffdtd_job import pffdtd_available
from services.pyroomacoustics_worker import _write_progress
from services.simulation_preflight_service import (
    NO_FIX_DETAIL,
    PreflightAnalysis,
    PreflightContext,
    SimulationPreflightService,
    attach_seed_fixes,
    seed_fix,
    summarize,
)

_SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}
GRID_SKIPPED_CODE = "pffdtd_grid_skipped"
SeedKey = tuple[str, str]   # (kind, id)


def run_wave_preflight(
    preflight_id: str,
    progress_file: str,
    mesh,
    ctx: PreflightContext,
    pairs_data: list,
    payload_dir: str,
    build_payload: Callable[[PreflightAnalysis], dict],
    write_payload: Callable[[dict], None],
    precision: Optional[str] = None,
) -> dict:
    """Check ``mesh`` for a wave run. The payload (``build_payload`` of the mesh analysis) is written twice: with
    the mesh issues, then with the merged list.

    Returns the result fields: ``voxel_preview_id`` (this id when the grid was built, else None) and the
    merged ``n_errors`` / ``n_warnings`` / ``n_infos``.
    """
    analysis = SimulationPreflightService.analyze(mesh, ctx)
    attach_seed_fixes(mesh, ctx, analysis)
    payload = build_payload(analysis)
    write_payload(payload)
    mesh_stage = {"stage": WAVE_CHECK_STAGE_MESH_CHECKED, "preflight_id": preflight_id, **summarize(analysis.issues)}
    _write_progress(progress_file, WAVE_CHECK_PROGRESS_MESH_CHECKED, "Voxelising the grid...", mesh_stage)

    preview, skipped = None, _skip_reason(analysis.issues)
    if skipped is None:
        from services import pffdtd_preview_job   # the voxeliser: only a wave check needs it

        try:
            preview = pffdtd_preview_job.voxelise_prepared_mesh(
                preflight_id, mesh, pairs_data, ctx.pffdtd_fmax, ctx.pffdtd_ppw, payload_dir, progress_file,
                precision=precision,
                progress_range=(WAVE_CHECK_PROGRESS_MESH_CHECKED, WAVE_CHECK_PROGRESS_VOXEL_END),
                partial_extra=mesh_stage,
            )
        except Exception as exc:  # noqa: BLE001 - the mesh issues stand; the card says the grid was not checked
            print(f"[preflight {preflight_id[:8]}] grid check failed: {exc}")
            skipped = ("warning", f"The grid check failed: {exc}")

    fixes = _grid_seed_fixes(mesh, ctx, preview) if preview else {}
    issues = merge_grid_problems(analysis.issues, preview, fixes)
    if skipped is not None:
        issues.append(PreflightIssue(id=GRID_SKIPPED_CODE, severity=skipped[0], code=GRID_SKIPPED_CODE,
                                     title="Grid not checked", detail=skipped[1]))
    payload["issues"] = [i.model_dump() for i in issues]
    write_payload(payload)
    return {"voxel_preview_id": preflight_id if preview else None, **summarize(issues)}


def _skip_reason(issues: list[PreflightIssue]) -> Optional[tuple[str, str]]:
    """(severity, detail) when the grid is not built, else None."""
    blocking = [i for i in issues if i.severity == "error" and i.code in PREFLIGHT_WAVE_BLOCKING_CODES]
    if blocking:
        return ("info", "Fix the errors above, then check again: the grid checks (leaks, clearance, thin "
                        "materials) run once the grid can be built.")
    reason = pffdtd_available()
    return ("info", reason) if reason else None


def _grid_seed_fixes(mesh, ctx: PreflightContext, preview: dict) -> dict[SeedKey, Optional[PreflightSeedFix]]:
    """A move for each source or listener the grid finds too close: one cell past the grid's clearance, since a
    boundary node can sit up to a cell nearer than the surface. Grid listeners never move."""
    h = float(preview["grid"]["h"])
    by_key = {(s.kind, s.id): s for s in ctx.seeds}
    fixes: dict[SeedKey, Optional[PreflightSeedFix]] = {}
    for p in preview["problems"]:
        seed = p.get("seed") or {}
        key = (seed.get("kind"), seed.get("id"))
        meta = by_key.get(key)
        if p["code"] in PFFDTD_GRID_SEED_CODES and meta is not None and not meta.grid and key not in fixes:
            fixes[key] = seed_fix(mesh, meta, (PFFDTD_SEED_CLEARANCE_CELLS + 1) * h)
    return fixes


def merge_grid_problems(
    issues: list[PreflightIssue],
    preview: Optional[dict],
    fixes: dict[SeedKey, Optional[PreflightSeedFix]],
) -> list[PreflightIssue]:
    """The mesh issues and the grid's problems as one list, one answer per fact, sorted by severity.

    Without a grid (``preview`` None) the mesh issues stand. With one, its seed clearance replaces the triangle
    distances, and its flood fill replaces the ray-walk leaks when it ran (``leak_check.done``); when it did not,
    the ray-walk leaks stay and say so.
    """
    if preview is None:
        return _by_severity(list(issues))
    leak_check = preview.get("leak_check") or {}
    replaced = set(PREFLIGHT_WAVE_SEED_CODES)
    if leak_check.get("done"):
        replaced |= set(PREFLIGHT_WAVE_LEAK_CODES)
    merged = [i for i in issues if i.code not in replaced]
    if not leak_check.get("done"):
        note = leak_check.get("note") or ""
        for i in merged:
            if i.code in PREFLIGHT_WAVE_LEAK_CODES:
                i.detail = f"{i.detail} The grid did not check leaks. {note}".rstrip()
    for p in preview["problems"]:
        merged.append(_grid_issue(p, fixes))
    return _by_severity(merged)


def _grid_issue(p: dict, fixes: dict[SeedKey, Optional[PreflightSeedFix]]) -> PreflightIssue:
    positions = [list(map(float, x)) for x in p.get("positions") or []]
    issue = PreflightIssue(
        id=f"grid-{p['id']}", severity=p["severity"], code=p["code"], title=p["title"], detail=p["detail"],
        position=positions[0] if positions else None, positions=positions, radius_m=p.get("radius_m"),
    )
    seed = p.get("seed") or {}
    key = (seed.get("kind"), seed.get("id"))
    if p["code"] in PFFDTD_GRID_SEED_CODES and key in fixes:
        if fixes[key] is None:
            issue.detail += NO_FIX_DETAIL
        else:
            issue.fix = fixes[key]
    return issue


def _by_severity(issues: list[PreflightIssue]) -> list[PreflightIssue]:
    return sorted(issues, key=lambda i: _SEVERITY_ORDER.get(i.severity, len(_SEVERITY_ORDER)))
