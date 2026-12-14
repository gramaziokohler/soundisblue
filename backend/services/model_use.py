"""Which revisions of a model something outside the store still needs (plan §2.12).

``open_model_store`` is how every process that changes models opens its store: the API (``main.py``), the import job
and the project file jobs. The simulation jobs only read geometry and open a plain ``ModelStore``.

- In use: a queued or running job reads the geometry (card simulations, the geometry check, the voxel preview). The
  job's payload names the revision, so the answer is right whichever process asks. Redis not answering is an error,
  never "not in use": a commit or a deletion is then refused and can be tried again.
- Simulated: a saved card ran on it, or a run finished that no card has saved yet.
- Simulation counts, for the storage list: the saved cards alone.
"""

from collections import Counter
from functools import lru_cache
from typing import Optional

from services import finished_simulations
from services.job_store import WorkerJobStore
from services.metadata_store import MetadataStore
from services.model_store import ModelStore
from services.project_scene_service import ProjectSceneService, SceneUnreadableError


@lru_cache(maxsize=1)
def _job_store() -> WorkerJobStore:
    """The blocking client: the model store runs in threads and in worker processes."""
    return WorkerJobStore()


def open_model_store(metadata: MetadataStore, jobs: Optional[WorkerJobStore] = None, **options) -> ModelStore:
    """A ``ModelStore`` that keeps what jobs and simulations need. ``jobs``: default the process's own client."""
    scenes = ProjectSceneService(metadata)

    def revisions_in_use(space_id: str, project_id: str) -> set[int]:
        payloads = (jobs or _job_store()).unfinished_payloads()
        models = (finished_simulations.simulated_model(payload) for payload in payloads)
        return {m.revision for m in models if m and (m.space_id, m.project_id) == (space_id, project_id)}

    def simulated_revisions(space_id: str, project_id: str) -> Optional[set[int]]:
        try:
            scene = scenes.read(space_id, project_id)
        except SceneUnreadableError:
            return None  # nobody can tell: keep every manifest
        saved = {config.simulated_revision for config in scene.simulation_configs} if scene else set()
        return (saved | finished_simulations.simulated_revisions(project_id)) - {None}

    def simulation_counts(space_id: str, project_id: str) -> Optional[Counter[int]]:
        try:
            scene = scenes.read(space_id, project_id)
        except SceneUnreadableError:
            return None
        ran_on = (config.simulated_revision for config in scene.simulation_configs) if scene else ()
        return Counter(revision for revision in ran_on if revision is not None)

    return ModelStore(
        metadata, revisions_in_use=revisions_in_use, simulated_revisions=simulated_revisions,
        simulation_counts=simulation_counts, **options)
