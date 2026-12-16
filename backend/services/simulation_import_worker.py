"""Simulation bundle import: a CPU-queue subprocess worker (variant ``simulation_import``).

Job contract::

    JOB_TYPE_SIMULATION_IMPORT  {"variant": "simulation_import",
                                 "kwargs": {"space_id", "project_id", "upload_id", "file_name"}}

The job finds the complete file at ``services.paths.upload_simulation_path(space_id, upload_id)``; the project exists
(the upload route checked it, the job checks again). Same progress_file / result_file contract as the other workers
(model_import_worker.py). The result of a done job is a ``SimulationImportResult`` (services/simulation_import.py).
The upload's folder is deleted after a successful import only, else by the janitor (24 h).
"""

import sys
import traceback

from services.metadata_store import MetadataStore
from services.model_import_worker import user_message
from services.simulation_import import import_simulation
from utils.atomic_json import write_json, write_progress_json


def run_simulation_import(
    space_id: str, project_id: str, upload_id: str, file_name: str, progress_file: str, result_file: str
) -> None:
    metadata = None

    def progress(value: int, status: str) -> None:
        write_progress_json(progress_file, {"value": value, "status": status})

    try:
        metadata = MetadataStore()
        metadata.init_db()
        result = import_simulation(metadata, space_id, project_id, upload_id, file_name, progress)
        write_json(result_file, {"type": "done", "result": result})
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[simulation_import] Error: {exc}\n{tb}", file=sys.stderr)
        write_json(result_file, {"type": "error", "message": user_message(exc), "traceback": tb})
    finally:
        if metadata is not None:
            metadata.close()
