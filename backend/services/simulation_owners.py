"""Which spaces may read a simulation's files: the routes keyed by a simulation id answer 404 to anyone else.

A simulation's files (results JSON, IRs, grid stores, PFFDTD fields and free-positioning data) sit in shared temp
folders named by its id. The owners are recorded beside them:

    SIMULATION_OWNERS_DIR/<simulation_id>/<space_id>    (empty files)

A space becomes an owner when it queues the run (``routers/simulation_deps.new_simulation_id``) and when it loads a
project that holds the run's saved files (``project_scene_service.load_json``); a save copies only runs the space
owns. The temp janitor prunes the records after 24 h like the files they guard. A run finished before the records
existed is found once through the space's finished-simulation records (``services/finished_simulations.py``).
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from config.constants import SIMULATION_OWNERS_DIR, TEMP_FINISHED_SIMULATIONS_DIR

_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def _marker(simulation_id: str, space_id: str) -> Path:
    if not _ID.match(simulation_id or "") or not _ID.match(space_id or ""):
        raise ValueError("invalid simulation or space id")
    return Path(SIMULATION_OWNERS_DIR) / simulation_id / space_id


def claim(simulation_id: str, space_id: str) -> None:
    """Record ``space_id`` as an owner of the simulation (again: a fresh time, so the janitor keeps it a day more)."""
    path = _marker(simulation_id, space_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()  # also refreshes the time of an existing record


def owns(simulation_id: str, space_id: str) -> bool:
    """True when the space ran or loaded the simulation."""
    try:
        path = _marker(simulation_id, space_id)
    except ValueError:
        return False
    if path.exists():
        try:
            os.utime(path)  # in use: the janitor keeps the record as long as the files it guards
        except OSError:  # pruned just now: it was there when asked
            pass
        return True
    if _in_finished_records(simulation_id, space_id):
        claim(simulation_id, space_id)
        return True
    return False


def _in_finished_records(simulation_id: str, space_id: str) -> bool:
    """A finished run of this space produced the simulation (runs queued before the owner records existed).

    Only ``result.simulation_id`` counts: the worker writes it from the id the server gave the run. ``meta`` (and
    anything else) is the client's (POST /api/jobs/{id}/meta), so a mere mention of the id proves nothing.
    """
    folder = Path(TEMP_FINISHED_SIMULATIONS_DIR) / space_id
    if not folder.is_dir():
        return False
    needle = simulation_id.encode()
    for path in folder.glob("*.json"):
        try:
            data = path.read_bytes()
            if needle not in data:  # cheap test first: the records can be megabytes long
                continue
            record = json.loads(data)
        except (OSError, ValueError):
            continue
        result = record.get("result") if isinstance(record, dict) else None
        if isinstance(result, dict) and result.get("simulation_id") == simulation_id:
            return True
    return False
