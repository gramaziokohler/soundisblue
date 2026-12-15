"""Durable records of finished acoustics simulation jobs.

A simulation's result lives in its Redis job hash only for ``JOB_RESULT_TTL_S``
(1 h) after it completes, and a client only applies it while it is polling. When
the browser tab dies, a reload filters the job out, or the run outlasts the
client's bookkeeping, the result is otherwise lost although its IR files are on
disk. The worker therefore writes one JSON record per finished simulation job:

    temp/finished_simulations/<space_id>/<project_id>_r<revision>_<job_id>.json
    {"job_id", "job_type", "completed", "project_id", "simulated_revision", "meta", "result"}

The name carries the model revision the run read (plain ``<job_id>.json`` for a run on inline geometry), so
``simulated_revisions`` answers without opening the files, whose results can be megabytes.

``meta`` is the card mapping the submitting client attached to the job (project id,
card ``configId``, model revision). The client lists the records of its project
(``GET /api/finished-simulations``) and applies those its cards have not got yet
(``reconcileFinishedSimulations`` in ``frontend/src/hooks/useJobRecovery.ts``).
The records sit in temp/ and are pruned by the temp janitor together with the
IR files their results point to.
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path
from typing import Any, NamedTuple, Optional

from config.constants import (
    JOB_TYPE_PFFDTD,
    JOB_TYPE_PYROOMACOUSTICS,
    PROJECT_ID_PATTERN,
    SIMULATION_VARIANTS,
    TEMP_FINISHED_SIMULATIONS_DIR,
)
from utils.atomic_json import write_json

# Job variants whose result is a card's simulation (not a preflight, path view, SED ...).
_SIMULATION_VARIANTS = {
    JOB_TYPE_PYROOMACOUSTICS: set(SIMULATION_VARIANTS),
    JOB_TYPE_PFFDTD: {None, "pffdtd", "hybrid"},
}


def is_simulation_job(job_type: str, payload: Optional[dict]) -> bool:
    variants = _SIMULATION_VARIANTS.get(job_type)
    return variants is not None and (payload or {}).get("variant") in variants


class SimulatedModel(NamedTuple):
    space_id: str
    project_id: str
    revision: int


def simulated_model(payload: Optional[dict]) -> Optional[SimulatedModel]:
    """The stored model revision a job reads; None for a job that names none (inline geometry, SED, import ...)."""
    kwargs = (payload or {}).get("kwargs") or {}
    space_id, project_id, revision = (kwargs.get(k) for k in ("space_id", "project_id", "model_revision"))
    if not space_id or not project_id or type(revision) is not int:
        return None
    return SimulatedModel(space_id, project_id, revision)


def with_simulated_revision(job_type: str, payload: Optional[dict], result: Any) -> Any:
    """A card simulation's result, naming the model revision it ran on."""
    model = simulated_model(payload) if is_simulation_job(job_type, payload) else None
    return {**result, "simulated_revision": model.revision} if model and isinstance(result, dict) else result


def _safe_name(value: str) -> str:
    return "".join(ch for ch in value if ch.isalnum() or ch in "-_")


def _space_dir(session_id: str) -> Path:
    return Path(TEMP_FINISHED_SIMULATIONS_DIR) / _safe_name(session_id)


def _meta_project_id(meta: Optional[dict]) -> Optional[str]:
    """Project named by a client's job meta. Read compat, the backend's only one for job meta: a job published
    before the rename names it ``modelId`` (an inline-geometry run has no other project id)."""
    meta = meta or {}
    return meta.get("projectId") or meta.get("modelId")


def write_record(
    job_id: str,
    job_type: str,
    session_id: str,
    payload: Optional[dict],
    meta: Optional[dict],
    result: Any,
) -> Optional[Path]:
    """Write the record of a finished simulation job; None when the job is not one."""
    if not session_id or not is_simulation_job(job_type, payload):
        return None
    model = simulated_model(payload)
    project_id = _meta_project_id(meta) or (model.project_id if model else None)
    record = {
        "job_id": job_id,
        "job_type": job_type,
        "completed": time.time(),
        "project_id": project_id,
        "simulated_revision": model.revision if model else None,
        "meta": meta or None,
        "result": result,
    }
    prefix = f"{_safe_name(model.project_id)}_r{model.revision}_" if model else ""
    path = _space_dir(session_id) / f"{prefix}{_safe_name(job_id)}.json"
    os.makedirs(path.parent, exist_ok=True)
    write_json(str(path), record)
    return path


def list_records(session_id: str, project_id: str) -> list[dict]:
    """Records of one project of the space, newest first. Unreadable files are skipped."""
    folder = _space_dir(session_id)
    if not session_id or not project_id or not folder.is_dir():
        return []
    records = []
    for path in folder.glob("*.json"):
        record = _read_record(path)
        if record is not None and record.get("project_id") == project_id:
            records.append(record)
    records.sort(key=lambda r: float(r.get("completed") or 0.0), reverse=True)
    return records


def _read_record(path: Path) -> Optional[dict]:
    """A record file; None when unreadable. Read compat, the only one for this format: records written before the
    rename name the project ``model_id``. Their ``meta`` is the client's and stays as written."""
    try:
        with open(path, encoding="utf-8") as f:
            record = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict):
        return None
    if "model_id" in record:
        record = {**{k: v for k, v in record.items() if k != "model_id"}, "project_id": record["model_id"]}
    return record


def simulated_revisions(project_id: str) -> set[int]:
    """Model revisions of the project with a finished run on record: its card may not have saved the result yet."""
    if not re.fullmatch(PROJECT_ID_PATTERN, project_id):
        return set()
    names = (path.name for path in Path(TEMP_FINISHED_SIMULATIONS_DIR).glob(f"*/{project_id}_r*_*.json"))
    found = (re.match(rf"{project_id}_r(\d+)_", name) for name in names)
    return {int(match.group(1)) for match in found if match}
