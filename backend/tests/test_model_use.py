# backend/tests/test_model_use.py
"""The store as the API and the workers open it: queued jobs and saved simulations decide what a commit may remove."""

import asyncio
import sys
from pathlib import Path

import fakeredis
import pytest
from redis.exceptions import RedisError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from config.constants import (  # noqa: E402
    JOB_TYPE_MODEL_IMPORT,
    JOB_TYPE_PFFDTD,
    JOB_TYPE_PYROOMACOUSTICS,
    MODEL_SIMULATION_VARIANT,
    MODEL_VERSIONS_KEEP,
    SOUNDSCAPE_JSON_FILENAME,
)
from models.schemas import SoundscapeData  # noqa: E402
from services import finished_simulations, paths  # noqa: E402
from services.job_store import AsyncJobStore, WorkerJobStore  # noqa: E402
from services.model_use import open_model_store  # noqa: E402
from services.model_versions import GeometryDeletedError, VersionInUseError  # noqa: E402
from services.project_scene_service import ProjectSceneService  # noqa: E402
from tests.test_model_store import OTHER_SPACE, SPACE, Env  # noqa: E402
from workers import _subprocess_common  # noqa: E402


class WiredEnv(Env):
    """The store over a fake Redis and the scene file, instead of two plain sets."""

    def __init__(self, root: Path):
        self.server = fakeredis.FakeServer()
        self.jobs = WorkerJobStore(client=fakeredis.FakeRedis(server=self.server, decode_responses=True))
        super().__init__(root)
        self.scenes = ProjectSceneService(self.metadata)

    def make_store(self, **options):
        return open_model_store(self.metadata, self.jobs, **options)

    def enqueue(self, revision, *, job_type=JOB_TYPE_PYROOMACOUSTICS, variant=MODEL_SIMULATION_VARIANT, space=SPACE,
                project=None) -> str:
        async def push() -> str:
            api = AsyncJobStore(client=fakeredis.aioredis.FakeRedis(server=self.server, decode_responses=True))
            return await api.enqueue(job_type, "ws", {"variant": variant, "kwargs": {
                "space_id": space, "project_id": project or self.project, "model_revision": revision}})
        return asyncio.run(push())

    def save_scene(self, *revisions) -> None:
        scene = SoundscapeData(project_id=self.project, simulation_configs=[
            {"id": f"s{i}", "display_name": "Run", "type": "pyroomacoustics", "simulated_revision": r}
            for i, r in enumerate(revisions)])
        self.scenes.write(SPACE, self.project, scene, self.row()["save_revision"])

    def commit_versions(self, n: int, start: int = 0) -> None:
        for i in range(start, start + n):
            self.commit(i)

    def manifest_exists(self, revision: int) -> bool:
        return paths.model_revision_path(SPACE, self.project, revision).exists()


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    monkeypatch.setattr(finished_simulations, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
    e = WiredEnv(tmp_path)
    yield e
    e.metadata.close()


# ── jobs ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("job_type, variant", [
    (JOB_TYPE_PYROOMACOUSTICS, MODEL_SIMULATION_VARIANT),
    (JOB_TYPE_PYROOMACOUSTICS, "hybrid_rays"),
    (JOB_TYPE_PYROOMACOUSTICS, "pyroomacoustics_preflight"),
    (JOB_TYPE_PYROOMACOUSTICS, "pffdtd_voxel_preview"),
    (JOB_TYPE_PFFDTD, None),
    (JOB_TYPE_PFFDTD, "hybrid"),
])
def test_a_queued_job_keeps_its_revision(env, job_type, variant):
    env.commit(0)
    env.enqueue(1, job_type=job_type, variant=variant)
    env.commit_versions(MODEL_VERSIONS_KEEP, start=1)
    assert env.has_blob(0) and env.rows()[1]["geometry_deleted"] == 0


def test_a_running_job_keeps_its_revision_until_a_commit_finds_it_finished(env):
    env.commit(0)
    job_id = env.enqueue(1)
    assert env.jobs.lease_simulation(1, 0).job_id == job_id
    env.commit_versions(MODEL_VERSIONS_KEEP, start=1)
    assert env.has_blob(0)
    with pytest.raises(VersionInUseError):
        env.store.delete_version(SPACE, env.project, 1)
    with pytest.raises(VersionInUseError):
        env.store.free(SPACE, project_ids=[env.project])
    assert [v.in_use for v in env.store.usage(SPACE).projects[0].versions if v.revision == 1] == [True]

    env.jobs.complete(job_id, {"simulation_id": "x"})
    assert env.has_blob(0)  # finishing removes nothing by itself
    env.commit(50)
    assert not env.has_blob(0) and 1 not in env.rows() and not env.manifest_exists(1)


@pytest.mark.parametrize("finish", ["fail", "mark_cancelled"])
def test_a_job_that_ended_without_a_result_releases_its_revision(env, finish):
    env.commit(0)
    job_id = env.enqueue(1)
    getattr(env.jobs, finish)(job_id, *(["boom"] if finish == "fail" else []))
    env.commit_versions(MODEL_VERSIONS_KEEP, start=1)
    assert not env.has_blob(0) and not env.manifest_exists(1)


def test_jobs_of_other_projects_spaces_and_kinds_protect_nothing(env):
    env.commit(0)
    env.enqueue(1, project=env.new_project())
    env.enqueue(1, space=OTHER_SPACE)
    env.enqueue(None, job_type=JOB_TYPE_MODEL_IMPORT, variant="model_import")
    env.commit_versions(MODEL_VERSIONS_KEEP, start=1)
    assert not env.has_blob(0) and 1 not in env.rows()


def test_without_the_job_queue_nothing_is_removed(env):
    env.commit_versions(2)
    env.server.connected = False
    with pytest.raises(RedisError):
        env.commit(9)
    with pytest.raises(RedisError):
        env.store.delete_version(SPACE, env.project, 1)
    env.server.connected = True
    assert sorted(env.rows()) == [1, 2] and env.has_blob(0) and not env.has_blob(9)


# ── simulations ──────────────────────────────────────────────────────────


def test_only_a_simulated_version_keeps_its_manifest(env):
    env.save_scene(1, None, -1)  # -1: an imported run whose model version is not in the project
    env.commit_versions(MODEL_VERSIONS_KEEP + 2)
    assert env.rows()[1]["geometry_deleted"] == 1 and env.manifest_exists(1) and not env.has_blob(0)
    assert env.store.read_manifest(SPACE, env.project, 1).objects[0].id == "o0"
    with pytest.raises(GeometryDeletedError):
        env.store.require_geometry(SPACE, env.project, 1)
    assert 2 not in env.rows() and not env.manifest_exists(2)

    env.save_scene()  # the card was deleted
    env.commit(50)
    assert 1 not in env.rows() and not env.manifest_exists(1)


def test_a_project_without_a_saved_scene_has_no_simulated_version(env):
    env.commit_versions(MODEL_VERSIONS_KEEP + 1)
    assert 1 not in env.rows() and not env.manifest_exists(1)


def test_an_unreadable_scene_keeps_every_manifest(env):
    env.save_scene(1)
    (paths.project_dir(SPACE, env.project) / SOUNDSCAPE_JSON_FILENAME).write_text("{", encoding="utf-8")
    env.commit_versions(MODEL_VERSIONS_KEEP + 2)
    assert env.manifest_exists(1) and env.manifest_exists(2) and not env.has_blob(1)


class RunsHere:
    """A warm pool that runs the job at once, in this process."""

    def submit(self, target, kwargs):
        target(**kwargs)
        return self

    def done(self):
        return True

    def result(self):
        return None

    def kill(self):
        raise AssertionError("not cancelled")


def finish_with_worker(env, tmp_path) -> dict:
    """Run the queued simulation as a CPU slot does; returns what the job store holds when it completes."""
    job = env.jobs.lease_simulation(1, 0)
    result_file = tmp_path / "result.json"
    state = type("State", (), {"should_stop": staticmethod(lambda _job_id: False)})
    completed = {}
    complete = env.jobs.complete

    def observe(job_id, result):
        completed.update(result=result, recorded=finished_simulations.simulated_revisions(env.project))
        complete(job_id, result)

    env.jobs.complete = observe
    _subprocess_common.run_subprocess_job(
        env.jobs, state, "w", job, lambda: result_file.write_text('{"type": "done", "result": {"simulation_id": "x"}}'),
        {}, str(tmp_path / "progress.json"), str(result_file), pool=RunsHere())
    return completed


def test_a_finished_run_no_card_has_saved_yet_keeps_its_manifest(env, tmp_path):
    env.commit(0)
    env.enqueue(1)
    completed = finish_with_worker(env, tmp_path)
    assert completed["result"] == {"simulation_id": "x", "simulated_revision": 1}
    assert completed["recorded"] == {1}  # on record before the job stops counting as unfinished
    env.commit_versions(MODEL_VERSIONS_KEEP, start=1)
    assert env.manifest_exists(1) and not env.has_blob(0)
