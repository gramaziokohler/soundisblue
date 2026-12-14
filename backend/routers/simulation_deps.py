"""The stored model a simulation request runs on: the same two form fields on every run, check and preview route."""

from dataclasses import dataclass
from typing import Annotated, Optional

from fastapi import Depends, Form

from routers.model_deps import SpaceId, in_thread
from services.model_store import ModelStore

_store: Optional[ModelStore] = None


def init_simulation_deps(store: ModelStore) -> None:
    global _store
    _store = store


@dataclass(frozen=True)
class ModelRef:
    space_id: str
    project_id: str
    model_revision: int

    def job_kwargs(self) -> dict:
        """The three arguments every simulation job takes. The model store also finds them in the queued payload
        (``services/model_use.py``) and keeps the revision until the job is finished."""
        return {"space_id": self.space_id, "project_id": self.project_id, "model_revision": self.model_revision}


async def _simulation_model(
    space_id: SpaceId, project_id: str = Form(...), model_revision: int = Form(...)
) -> ModelRef:
    """404 for a project or revision the caller's space does not have, 410 when its geometry was deleted."""
    await in_thread(_store.require_geometry, space_id, project_id, model_revision)
    return ModelRef(space_id, project_id, model_revision)


SimulationModel = Annotated[ModelRef, Depends(_simulation_model)]
