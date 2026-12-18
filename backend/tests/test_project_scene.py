# backend/tests/test_project_scene.py
"""Saving and loading a project's scene: round trip, stale saves, copied media, scoping and file-name safety.

The routes run on a temporary data root and database; ``temp`` stands in for backend/temp, where generated sounds,
impulse responses and result files wait until a save copies them into the project.
"""

import json
import threading
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from middleware.static_files import ProjectMediaFiles
from config import constants
from routers import project_scene, sed_extract
from services import grid_heatmap_store, paths, project_scene_files as files, simulation_owners
from services import directivity_service
from services.metadata_store import MetadataStore, user_hash_for_email
from services.project_scene_service import ProjectSceneService
from services.scene_transfer_service import SceneTransferService
from tests.test_transfer_scenes import _zoned_source, source_data, target_data

WAV = b"RIFF-sound"


class Env:
    def __init__(self, root, monkeypatch):
        self.root = root
        self.projects = root / "projects"
        self.static = root / "static"
        self.generated = self.static / "sounds" / "generated"
        self.irs = self.static / "impulse_responses"
        self.results = root / "simulations"
        self.analysis = root / "analysis"
        for folder in (self.projects, self.generated, self.irs, self.results, self.analysis):
            folder.mkdir(parents=True)
        monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(self.projects))
        monkeypatch.setattr(paths, "GENERATED_SOUNDS_PARENT", str(self.generated))
        monkeypatch.setattr(files, "TEMP_STATIC_DIR", str(self.static))
        monkeypatch.setattr(files, "IMPULSE_RESPONSE_DIR", str(self.irs))
        monkeypatch.setattr(files, "PYROOMACOUSTICS_RIR_DIR", str(root / "pyroom_rir"))
        monkeypatch.setattr(files, "PFFDTD_RIR_DIR", str(root / "pffdtd_rir"))
        monkeypatch.setattr(files, "TEMP_SIMULATIONS_DIR", str(self.results))
        monkeypatch.setattr(paths, "TEMP_ANALYSIS_DIR", str(self.analysis))
        monkeypatch.setattr(grid_heatmap_store, "GRID_HEATMAP_DIR", str(root / "grids"))
        monkeypatch.setattr(grid_heatmap_store, "TEMP_SIMULATIONS_DIR", str(self.results))
        monkeypatch.setattr(directivity_service, "DIRECTIVITY_DATA_DIR", str(root / "directivities"))
        monkeypatch.setattr(simulation_owners, "SIMULATION_OWNERS_DIR", str(root / "owners"))

        self.metadata = MetadataStore(str(root / "app.db"))
        self.metadata.init_db()
        monkeypatch.setattr(session, "metadata_store", self.metadata)
        monkeypatch.setattr(session, "cf_configured", lambda: False)
        monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
        self.scenes = ProjectSceneService(self.metadata)
        project_scene.init_project_scene_router(self.scenes, SceneTransferService(self.scenes))
        self.app = FastAPI()
        self.app.add_middleware(session.SessionMiddleware)
        self.app.include_router(project_scene.router)
        self.client = self.user("owner")

    def user(self, name: str) -> "User":
        return User(self, name)


class User:
    """One browser: its own cookie, hence its own private space."""

    def __init__(self, env: Env, name: str):
        self.env = env
        self.http = TestClient(env.app)
        token = f"{name}-token".ljust(32, "x")
        self.http.cookies.set(constants.SESSION_COOKIE, token)
        self.http.get("/api/projects/0000000000000000/scene")  # the middleware creates the identity
        self.user_hash = user_hash_for_email(f"anon+{token}@local")
        self.space_id = env.metadata.ensure_space_id(self.user_hash)

    def project(self, name: str = "Hall") -> str:
        return self.env.metadata.create_project(self.space_id, name)["project_id"]

    def folder(self, project_id: str):
        return self.env.projects / self.space_id / project_id

    def generated(self, name: str, content: bytes = WAV) -> str:
        folder = self.env.generated / self.space_id
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(content)
        return f"/static/sounds/generated/{self.space_id}/{name}"

    def save(self, project_id: str, scene: dict | None = None, base_revision: int = 0, **extra):
        body = {"soundscape_data": scene or scene_of(), "base_revision": base_revision, **extra}
        return self.http.put(f"/api/projects/{project_id}/scene", json=body)

    def load(self, project_id: str):
        return self.http.get(f"/api/projects/{project_id}/scene")


def scene_of(**fields) -> dict:
    return {"project_id": "ignored", **fields}


def event(**fields) -> dict:
    return {"id": "e1", "display_name": "Hum", "position": [1.0, 2.0, 3.0], **fields}


@pytest.fixture
def env(tmp_path, monkeypatch):
    return Env(tmp_path, monkeypatch)


# ── save and load ────────────────────────────────────────────────────────
def test_a_scene_comes_back_as_it_was_saved(env):
    user = env.client
    pid = user.project("Hall")
    url = user.generated("hum.wav")
    scene = scene_of(
        model_revision=3,
        sound_configs=[{"index": 0, "prompt": "Hum", "entity_node_ids": ["object-1"]}],
        sound_events=[event(audio_filename="hum.wav")],
        receivers=[{"id": "r1", "name": "Seat", "position": [0.0, 0.0, 1.2]}],
        simulation_configs=[{"id": "s1", "display_name": "Run", "type": "resonance", "simulated_revision": 2}],
    )

    saved = user.save(pid, scene, audio_urls=[url])
    assert saved.status_code == 200
    assert saved.json() == {"save_revision": 1, "audio_files_copied": 1, "ir_files_copied": 0, "media_skipped": False}

    loaded = user.load(pid).json()
    data = loaded["soundscape_data"]
    assert loaded["save_revision"] == 1 and loaded["missing_audio_filenames"] == []
    assert data["project_id"] == pid and data["model_name"] == "Hall"
    assert data["model_revision"] == 3 and data["simulation_configs"][0]["simulated_revision"] == 2
    assert data["sound_configs"][0]["entity_node_ids"] == ["object-1"]
    assert data["sound_events"][0]["position"] == [1.0, 2.0, 3.0]
    assert data["receivers"][0]["name"] == "Seat"


def test_sound_groups_come_back_as_they_were_saved(env):
    """A card's group and the timeline's group mute / solo / volume maps survive a save and a load."""
    user = env.client
    pid = user.project("Hall")
    scene = scene_of(
        sound_configs=[{"index": 0, "prompt": "Hum", "scene_group_id": "g-zone"}, {"index": 1, "prompt": "Wind"}],
        muted_scene_groups=["scene-1::g-zone"],
        soloed_scene_groups=["scene-1::shared"],
        scene_group_volumes_db={"scene-1::g-zone": -6.5},
    )

    assert user.save(pid, scene).status_code == 200

    data = user.load(pid).json()["soundscape_data"]
    assert data["sound_configs"][0]["scene_group_id"] == "g-zone"
    assert data["sound_configs"][1]["scene_group_id"] is None
    assert data["muted_scene_groups"] == ["scene-1::g-zone"]
    assert data["soloed_scene_groups"] == ["scene-1::shared"]
    assert data["scene_group_volumes_db"] == {"scene-1::g-zone": -6.5}


def test_a_scene_saved_before_project_id_loads_and_is_saved_back_with_project_id(env):
    """Files written before S5.1 name the project ``model_id``; a Speckle-era file also has the Speckle project
    as ``project_id``, which must not win. Nothing is migrated on disk until the next save."""
    user = env.client
    pid = user.project("Hall")
    fixture = (Path(__file__).parent / "fixtures" / "soundscape_before_project_id.json").read_text(encoding="utf-8")
    user.folder(pid).mkdir(parents=True)
    (user.folder(pid) / "soundscape.json").write_text(fixture.replace("@@project@@", pid), encoding="utf-8")

    data = user.load(pid).json()["soundscape_data"]
    assert data["project_id"] == pid and "model_id" not in data
    assert data["model_revision"] == 2 and data["sound_events"][0]["display_name"] == "Hum"

    assert user.save(pid, data).status_code == 200
    on_disk = json.loads((user.folder(pid) / "soundscape.json").read_text(encoding="utf-8"))
    assert on_disk["project_id"] == pid and "model_id" not in on_disk


def test_levels_in_dba_and_the_level_profile_come_back_as_saved(env):
    user = env.client
    pid = user.project("Hall")
    profile = {"a_correction_db": -1.25, "octave_db": [-12.5, -9.0, -7.5, -6.0, -8.0, -11.0, None]}
    scene = scene_of(
        version="1.1",
        global_settings={"listening_gain_db": 20.0},
        sound_configs=[{"index": 0, "prompt": "Hum", "level_dba": 45.0, "dbfs": -53.0}],
        sound_events=[event(audio_filename="hum.wav", level_dba=45.0, current_level_dba=48.5, volume_dbfs=-53.0,
                            current_volume_dbfs=-49.5, level_profile=profile)],
    )
    assert user.save(pid, scene).status_code == 200

    data = user.load(pid).json()["soundscape_data"]
    assert data["version"] == "1.1" and data["global_settings"]["listening_gain_db"] == 20.0
    assert data["sound_configs"][0]["level_dba"] == 45.0 and data["sound_configs"][0]["dbfs"] == -53.0
    saved = data["sound_events"][0]
    assert (saved["level_dba"], saved["current_level_dba"]) == (45.0, 48.5)
    assert (saved["volume_dbfs"], saved["current_volume_dbfs"]) == (-53.0, -49.5)
    assert saved["level_profile"] == profile


def test_a_scene_with_dbfs_levels_only_loads_with_its_legacy_levels(env):
    """A '1.0' scene has no dB(A) fields: they load as null and the client converts (dB(A) = dBFS + 98)."""
    user = env.client
    pid = user.project("Hall")
    fixture = (Path(__file__).parent / "fixtures" / "soundscape_dbfs_levels.json").read_text(encoding="utf-8")
    user.folder(pid).mkdir(parents=True)
    (user.folder(pid) / "soundscape.json").write_text(fixture.replace("@@project@@", pid), encoding="utf-8")

    data = user.load(pid).json()["soundscape_data"]
    assert data["version"] == "1.0" and data["global_settings"]["listening_gain_db"] is None
    assert data["sound_configs"][0]["dbfs"] == -42.0 and data["sound_configs"][0]["level_dba"] is None
    saved = data["sound_events"][0]
    assert (saved["volume_dbfs"], saved["current_volume_dbfs"]) == (-42.0, -40.0)
    assert saved["level_dba"] is None and saved["current_level_dba"] is None and saved["level_profile"] is None


def test_a_project_without_a_model_saves_and_loads(env):
    pid = env.client.project()
    assert env.client.load(pid).json() == {
        "soundscape_data": None,
        "save_revision": 0,
        "audio_base_url": f"/project-files/{env.client.space_id}/{pid}/audio",
        "ir_base_url": f"/project-files/{env.client.space_id}/{pid}/ir_files",
        "missing_audio_filenames": [],
    }
    assert env.client.save(pid).json()["save_revision"] == 1
    assert env.client.load(pid).json()["soundscape_data"]["model_revision"] is None


def test_the_space_id_appears_only_in_the_media_urls(env):
    pid = env.client.project()
    saved = env.client.save(pid)
    assert env.client.space_id not in saved.text
    body = env.client.load(pid).json()
    del body["audio_base_url"], body["ir_base_url"]
    assert env.client.space_id not in json.dumps(body)
    assert env.client.space_id not in env.client.http.get(f"/api/projects/{pid}/stats").text


def test_an_unreadable_scene_is_an_error_and_not_an_empty_project(env):
    """Answering "nothing saved" would let the next autosave write an empty scene over the damaged file."""
    pid = env.client.project()
    env.client.save(pid)
    (env.client.folder(pid) / "soundscape.json").write_text('{"project_id": ', encoding="utf-8")
    answer = env.client.load(pid)
    assert answer.status_code == 500 and "could not be read" in answer.json()["detail"]


# ── stale saves ──────────────────────────────────────────────────────────
def test_a_stale_save_is_refused_and_writes_nothing(env):
    user = env.client
    pid = user.project()
    user.save(pid, scene_of(created_at="first"))
    user.save(pid, scene_of(created_at="second"), base_revision=1)
    before = sorted(p.relative_to(user.folder(pid)) for p in user.folder(pid).rglob("*"))

    url = user.generated("late.wav")
    stale = user.save(pid, scene_of(created_at="late"), base_revision=1, audio_urls=[url])

    assert stale.status_code == 409
    assert stale.json()["detail"]["save_revision"] == 2
    assert user.load(pid).json()["soundscape_data"]["created_at"] == "second"
    assert user.load(pid).json()["save_revision"] == 2
    assert sorted(p.relative_to(user.folder(pid)) for p in user.folder(pid).rglob("*")) == before


def test_a_save_must_say_what_it_is_based_on(env):
    pid = env.client.project()
    body = {"soundscape_data": scene_of()}
    assert env.client.http.put(f"/api/projects/{pid}/scene", json=body).status_code == 422


def test_of_two_saves_at_once_one_wins(env, monkeypatch):
    """Both pass the first check; the transaction lets only one through, and the file is the winner's."""
    user = env.client
    pid = user.project()
    both_checked = threading.Barrier(2, timeout=10)
    copy_media = env.scenes._copy_media

    def wait_then_copy(*args):
        both_checked.wait()
        return copy_media(*args)

    monkeypatch.setattr(env.scenes, "_copy_media", wait_then_copy)
    answers = {}

    def save(name):
        answers[name] = user.save(pid, scene_of(created_at=name)).status_code

    threads = [threading.Thread(target=save, args=(name,)) for name in ("a", "b")]
    [t.start() for t in threads]
    [t.join() for t in threads]

    assert sorted(answers.values()) == [200, 409]
    winner = next(name for name, status in answers.items() if status == 200)
    loaded = user.load(pid).json()
    assert loaded["save_revision"] == 1 and loaded["soundscape_data"]["created_at"] == winner
    assert [p.name for p in user.folder(pid).glob("soundscape*")] == ["soundscape.json"]


def test_a_project_deleted_during_a_save_leaves_no_folder(env, monkeypatch):
    user = env.client
    pid = user.project()
    copy_media = env.scenes._copy_media

    def delete_then_copy(*args):
        env.metadata.delete_project(user.space_id, pid)
        return copy_media(*args)

    monkeypatch.setattr(env.scenes, "_copy_media", delete_then_copy)
    assert user.save(pid, audio_urls=[user.generated("hum.wav")]).status_code == 404
    assert not user.folder(pid).exists()


# ── media ────────────────────────────────────────────────────────────────
def test_a_save_copies_the_media_the_scene_needs(env):
    user = env.client
    pid = user.project()
    (env.irs / user.space_id).mkdir()
    (env.irs / user.space_id / "seat.wav").write_bytes(b"IR")
    (env.results / "simulation_run-a_results.json").write_text("{}", encoding="utf-8")
    (env.results / "pffdtd_run-b_results.json").write_text("{}", encoding="utf-8")
    (env.analysis / user.space_id).mkdir()
    (env.analysis / user.space_id / "analysis_a1.json").write_text("{}", encoding="utf-8")
    (env.analysis / user.space_id / "scenarios_s1.json").write_text("{}", encoding="utf-8")
    (env.root / "grids" / "run-a").mkdir(parents=True)
    (env.root / "grids" / "run-a" / "grid_g.npz").write_bytes(b"grid")
    library = env.root / "directivities" / user.user_hash
    library.mkdir(parents=True)
    (library / "dir_x.npz").write_bytes(b"balloon")
    for run in ("run-a", "run-b", "run-gone"):
        simulation_owners.claim(run, user.space_id)
    scene = scene_of(simulation_configs=[
        {"id": "s1", "display_name": "Run", "type": "pyroomacoustics", "current_simulation_id": "run-a"},
        {"id": "s2", "display_name": "Run", "type": "pffdtd", "current_simulation_id": "run-b"},
        {"id": "s3", "display_name": "Run", "type": "pffdtd", "current_simulation_id": "run-gone"},
    ])

    saved = user.save(
        pid, scene, audio_urls=[user.generated("hum 1.wav").replace(" ", "%20")],
        ir_urls=["/static/impulse_responses/x/seat.wav"],
        analysis_ids=["a1"], scenario_ids=["s1"], directivity_ids=["dir_x"],
    )

    assert saved.json() == {"save_revision": 1, "audio_files_copied": 1, "ir_files_copied": 1, "media_skipped": False}
    kept = {p.relative_to(user.folder(pid)).as_posix() for p in user.folder(pid).rglob("*") if p.is_file()}
    assert kept == {
        "soundscape.json", "audio/hum 1.wav", "ir_files/seat.wav",
        "simulation_run-a_results.json", "pffdtd_run-b_results.json",
        "analysis/analysis_a1.json", "analysis/scenarios_s1.json",
        f"{constants.GRID_HEATMAP_SAVED_DIRNAME}/run-a/grid_g.npz",
        "directivities/dir_x.npz",
    }


def test_a_load_puts_the_files_the_session_works_with_back_into_temp(env):
    user = env.client
    pid = user.project()
    ir = env.irs / user.space_id / "seat.wav"
    ir.parent.mkdir()
    ir.write_bytes(b"IR")
    analysis = env.analysis / user.space_id / "analysis_a1.json"
    analysis.parent.mkdir()
    analysis.write_text("{}", encoding="utf-8")
    user.save(pid, ir_urls=["seat.wav"], analysis_ids=["a1"])
    ir.unlink(), analysis.unlink()  # the janitor

    user.load(pid)
    assert ir.read_bytes() == b"IR" and analysis.is_file()


def test_a_save_copies_only_the_runs_of_the_callers_space(env):
    """A scene naming another space's run copies none of its files, and loading it makes nobody its owner."""
    victim, thief = env.user("victim"), env.client
    simulation_owners.claim("run-v", victim.space_id)
    (env.results / "simulation_run-v_results.json").write_text("{}", encoding="utf-8")
    (env.root / "grids" / "run-v").mkdir(parents=True)
    (env.root / "grids" / "run-v" / "grid_g.npz").write_bytes(b"grid")
    pid = thief.project()
    scene = scene_of(simulation_configs=[
        {"id": "s1", "display_name": "Run", "type": "pyroomacoustics", "current_simulation_id": "run-v"}])

    assert thief.save(pid, scene).status_code == 200
    thief.load(pid)
    kept = {p.relative_to(thief.folder(pid)).as_posix() for p in thief.folder(pid).rglob("*") if p.is_file()}
    assert kept == {"soundscape.json"}
    assert not simulation_owners.owns("run-v", thief.space_id)


def test_a_load_makes_the_space_owner_of_the_runs_its_project_holds(env):
    """After the janitor pruned the owners, loading the project gives its saved runs back to the space."""
    import shutil

    user = env.client
    pid = user.project()
    simulation_owners.claim("run-a", user.space_id)
    (env.results / "simulation_run-a_results.json").write_text("{}", encoding="utf-8")
    scene = scene_of(simulation_configs=[
        {"id": "s1", "display_name": "Run", "type": "pyroomacoustics", "current_simulation_id": "run-a"},
        {"id": "s2", "display_name": "Run", "type": "pyroomacoustics", "current_simulation_id": "run-unsaved"}])
    user.save(pid, scene)
    shutil.rmtree(env.root / "owners")  # the janitor

    user.load(pid)
    assert simulation_owners.owns("run-a", user.space_id)
    assert not simulation_owners.owns("run-unsaved", user.space_id)


def test_a_sound_missing_from_the_project_is_recovered_or_reported(env):
    user = env.client
    pid = user.project()
    user.generated("late.wav")  # generated, but its copy never reached the project
    scene = scene_of(
        sound_events=[event(audio_filename="late.wav"), event(id="e2", audio_filename="gone.wav")],
        analysis_state={"configs": [{"type": "audio", "audio_filename": "gone-too.wav"}]},
    )
    user.save(pid, scene)

    loaded = user.load(pid).json()
    assert sorted(loaded["missing_audio_filenames"]) == ["gone-too.wav", "gone.wav"]
    assert [e["audio_filename"] for e in loaded["soundscape_data"]["sound_events"]] == ["late.wav", ""]
    assert loaded["soundscape_data"]["analysis_state"]["configs"][0]["audio_filename"] == ""
    assert (user.folder(pid) / "audio" / "late.wav").read_bytes() == WAV


def test_uploaded_audio_and_images_land_in_the_media_folder(env):
    user = env.client
    pid = user.project()
    audio = user.http.post(
        f"/api/projects/{pid}/scene/audio", data={"sound_id": "../../x y"},
        files={"audio": ("../../evil.mp3", b"mp3")},
    ).json()
    image = user.http.post(
        f"/api/projects/{pid}/scene/image", files={"image": ("p", b"png", "image/png")}
    ).json()
    folder = user.folder(pid) / "audio"
    assert (folder / audio["filename"]).read_bytes() == b"mp3" and audio["filename"].endswith(".mp3")
    assert (folder / image["filename"]).read_bytes() == b"png" and image["filename"].endswith(".png")
    assert {p.name for p in folder.iterdir()} == {audio["filename"], image["filename"]}

    wrong = user.http.post(f"/api/projects/{pid}/scene/image", files={"image": ("p", b"x", "text/html")})
    assert wrong.status_code == 415
    odd = user.http.post(
        f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files={"audio": ("a.html", b"<script>")}
    )
    assert odd.status_code == 415


def test_an_oversized_sound_is_refused_with_a_clear_message(env, monkeypatch):
    monkeypatch.setattr(project_scene, "SCENE_AUDIO_MAX_BYTES", 1024)
    user = env.client
    pid = user.project()
    response = user.http.post(
        f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files={"audio": ("a.wav", b"x" * 4096)})
    assert response.status_code == 413
    assert "MB" in response.json()["detail"]
    assert not (user.folder(pid) / "audio").exists()
    small = user.http.post(f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files={"audio": ("a.wav", b"x")})
    assert small.status_code == 200


def test_an_oversized_image_is_cut_off_while_it_streams_in(env, monkeypatch):
    """The image route reads its body through ``capped_form``, like the sound route, with a clear message."""
    caps = []
    real = project_scene.capped_form

    def spy(request, max_bytes, too_large):
        caps.append(max_bytes)
        return real(request, max_bytes, too_large)

    monkeypatch.setattr(project_scene, "capped_form", spy)
    monkeypatch.setattr(project_scene, "SCENE_IMAGE_MAX_BYTES", 1024)
    user = env.client
    pid = user.project()
    response = user.http.post(
        f"/api/projects/{pid}/scene/image", files={"image": ("p.png", b"x" * 4096, "image/png")})
    assert response.status_code == 413 and "MB" in response.json()["detail"]
    assert caps == [1024]
    assert not (user.folder(pid) / "audio").exists()
    small = user.http.post(f"/api/projects/{pid}/scene/image", files={"image": ("p.png", b"x", "image/png")})
    assert small.status_code == 200
    assert user.http.post(f"/api/projects/{pid}/scene/image", data={"image": "text"}).status_code == 422


def test_media_uploads_keep_the_servers_disk_reserve(env, monkeypatch):
    """Like model uploads: below the free-disk reserve nothing is stored, 507 with a plain message."""
    from services import upload_sessions

    monkeypatch.setattr(upload_sessions, "free_disk_bytes", lambda: 0)
    user = env.client
    pid = user.project()
    audio = user.http.post(f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files={"audio": ("a.wav", b"x")})
    image = user.http.post(f"/api/projects/{pid}/scene/image", files={"image": ("p.png", b"x", "image/png")})
    for response in (audio, image):
        assert response.status_code == 507
        assert "disk is nearly full" in response.json()["detail"]
    assert not (user.folder(pid) / "audio").exists()


def test_a_sound_upload_stops_reading_once_past_the_cap(env, monkeypatch):
    """A body without a length, or with a false one, is cut off while it streams in, never held whole."""
    import asyncio

    from fastapi import HTTPException
    from starlette.requests import Request

    from routers.model_deps import capped_form

    chunk, cap = b"x" * 1024, 8 * 1024
    reads = 0

    head = b'--b\r\nContent-Disposition: form-data; name="audio"; filename="a.wav"\r\n\r\n'

    async def receive():
        nonlocal reads
        reads += 1
        return {"type": "http.request", "body": head if reads == 1 else chunk, "more_body": True}

    def request(headers: list) -> Request:
        content_type = (b"content-type", b"multipart/form-data; boundary=b")
        return Request({"type": "http", "method": "POST", "headers": [content_type, *headers]}, receive)

    async def read(headers: list):
        async with capped_form(request(headers), cap, "too large"):
            pass

    for headers in ([], [(b"content-length", b"10")]):
        reads = 0
        with pytest.raises(HTTPException) as refused:
            asyncio.run(read(headers))
        assert refused.value.status_code == 413 and reads <= cap // len(chunk) + 1
    reads = 0
    with pytest.raises(HTTPException) as declared:
        asyncio.run(read([(b"content-length", str(10 * cap).encode())]))
    assert declared.value.status_code == 413 and reads == 0


def test_stats_count_what_is_in_the_folder(env):
    user = env.client
    pid = user.project()
    assert user.http.get(f"/api/projects/{pid}/stats").json()["found"] is False
    (env.results / "pffdtd_b_results.json").write_text("{}", encoding="utf-8")
    simulation_owners.claim("b", user.space_id)
    user.save(
        pid,
        scene_of(
            sound_events=[event(audio_filename="hum.wav")],
            simulation_configs=[{"id": "s", "display_name": "Run", "type": "pffdtd", "current_simulation_id": "b"}],
        ),
        audio_urls=[user.generated("hum.wav")],
    )
    stats = user.http.get(f"/api/projects/{pid}/stats").json()
    assert stats["found"] and stats["sound_events"] == 1 and stats["simulation_configs"] == 1
    assert stats["audio_files"] == 1 and stats["audio_size_bytes"] == len(WAV)
    assert stats["simulation_result_files"] == 1 and stats["last_modified"]


# ── scoping and file names ───────────────────────────────────────────────
def test_another_space_sees_no_project(env):
    pid = env.client.project()
    env.client.save(pid)
    other = env.user("other")
    target = other.project()
    audio = {"audio": ("a.wav", b"x")}
    assert other.load(pid).status_code == 404
    assert other.save(pid, base_revision=1).status_code == 404
    assert other.http.get(f"/api/projects/{pid}/stats").status_code == 404
    assert other.http.post(
        f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files=audio).status_code == 404
    assert other.http.post(
        f"/api/projects/{pid}/scene/image", files={"image": ("p", b"x", "image/png")}).status_code == 404
    for source, destination in ((pid, target), (target, pid)):
        sent = other.http.post(f"/api/projects/{source}/scene/send-scenes", json={
            "target_project_id": destination, "usage_indices": [0], "base_revision": 0})
        assert sent.status_code == 404
    assert other.load("..%2f..").status_code == 404
    assert not (env.projects / other.space_id / pid).exists()


@pytest.mark.parametrize("name", ["../secret.wav", "..\\secret.wav", "%2e%2e%2fsecret.wav", "C:secret.wav"])
def test_file_names_cannot_leave_their_folder(env, name):
    user = env.client
    pid = user.project()
    # Around, but not in, the folders a save may take files from.
    for folder in (env.static, env.generated, env.root, env.projects):
        (folder / "secret.wav").write_bytes(b"secret")
    (env.root / "secret_results.json").write_text("{}", encoding="utf-8")
    scene = scene_of(
        sound_events=[event(audio_filename=name)],
        simulation_configs=[{"id": "s", "display_name": "Run", "type": "pffdtd", "current_simulation_id": "../../secret"}],
    )

    saved = user.save(
        pid, scene, audio_urls=[f"/static/sounds/generated/{user.space_id}/a%2f{name}", f"/static/../{name}"],
        ir_urls=[name], analysis_ids=["../x"], scenario_ids=["..\\x"], directivity_ids=["../x"],
    )

    assert saved.status_code == 200
    assert saved.json()["audio_files_copied"] == 0
    loaded = user.load(pid).json()
    assert loaded["missing_audio_filenames"] == [name]
    assert [p.name for p in env.projects.rglob("secret*")] == ["secret.wav"]  # the one put there above


def test_a_sound_of_another_space_is_not_copied(env):
    other = env.user("other")
    theirs = other.project()
    (other.folder(theirs) / "audio").mkdir(parents=True)
    (other.folder(theirs) / "audio" / "hum.wav").write_bytes(WAV)
    pid = env.client.project()
    url = f"/project-files/{other.space_id}/{theirs}/audio/hum.wav"
    assert env.client.save(pid, audio_urls=[url]).json()["audio_files_copied"] == 0


def test_only_the_media_of_a_project_is_served(env):
    user = env.client
    pid = user.project()
    user.save(pid, audio_urls=[user.generated("hum.wav")])
    (user.folder(pid) / "model" / "source").mkdir(parents=True)
    (user.folder(pid) / "model" / "source" / "latest.3dm").write_bytes(b"3dm")
    app = FastAPI()
    app.mount("/project-files", ProjectMediaFiles(directory=str(env.projects)))
    web = TestClient(app)
    base = user.load(pid).json()["audio_base_url"]
    assert web.get(f"{base}/hum.wav").content == WAV
    root = base.removesuffix("/audio")
    for path in ("soundscape.json", "model/source/latest.3dm", "audio/..%2fsoundscape.json", "audio"):
        assert web.get(f"{root}/{path}").status_code == 404, path


def test_a_saved_sound_is_found_by_its_url_in_its_own_space_only(env):
    user, other = env.client, env.user("other")
    pid = user.project()
    user.save(pid, audio_urls=[user.generated("sed_1.wav")])
    saved = user.folder(pid) / "audio" / "sed_1.wav"
    url = f"http://localhost:8000{user.load(pid).json()['audio_base_url']}/sed_1.wav"
    assert paths.project_file_from_url(url, user.space_id) == saved
    assert paths.project_file_from_url(url, other.space_id) is None
    assert paths.project_file_from_url(url.replace("sed_1", "..%2f..%2fx"), user.space_id) is None
    assert paths.project_file_from_url("/static/sounds/generated/x/sed_1.wav", user.space_id) is None


def test_a_sound_segment_is_deleted_only_in_the_project_named(env, monkeypatch):
    monkeypatch.setattr(sed_extract, "GENERATED_SOUNDS_PARENT", str(env.generated))
    env.app.include_router(sed_extract.router)
    user = env.client
    first, second = user.project("First"), user.project("Second")
    url = user.generated("sed_1.wav")
    for pid in (first, second):
        user.save(pid, audio_urls=[url])
    deleted = user.http.delete("/api/extract-sed-segments/sed_1.wav", params={"project_id": second})
    assert set(deleted.json()["deleted"]) == {"sed_1.wav"}  # names, never paths: those hold the space id
    assert (user.folder(first) / "audio" / "sed_1.wav").is_file()
    assert not (user.folder(second) / "audio" / "sed_1.wav").exists()
    theirs = env.user("other").http.delete("/api/extract-sed-segments/sed_1.wav", params={"project_id": first})
    assert theirs.status_code == 404


def test_an_unchanged_file_is_not_copied_again(env, monkeypatch):
    user = env.client
    pid = user.project()
    url = user.generated("hum.wav")
    user.save(pid, audio_urls=[url])
    copied = []
    copy2 = files.shutil.copy2
    monkeypatch.setattr(files.shutil, "copy2", lambda source, dest: copied.append(source.name) or copy2(source, dest))
    assert user.save(pid, base_revision=1, audio_urls=[url]).json()["audio_files_copied"] == 1
    assert copied == []
    user.generated("hum.wav", b"reprocessed, longer")
    user.save(pid, base_revision=2, audio_urls=[url])
    assert copied == ["hum.wav"]
    assert (user.folder(pid) / "audio" / "hum.wav").read_bytes() == b"reprocessed, longer"


# ── scenes sent to another project ───────────────────────────────────────
def send(user, source, target, **body):
    return user.http.post(
        f"/api/projects/{source}/scene/send-scenes",
        json={"target_project_id": target, "usage_indices": [1], "base_revision": 1, **body},
    )


def with_scene(user, name, scene) -> str:
    pid = user.project(name)
    urls = [user.generated(e["audio_filename"], e["audio_filename"].encode()) for e in scene["sound_events"]]
    assert user.save(pid, scene, audio_urls=urls).status_code == 200
    return pid


def test_sent_scenes_are_added_to_the_target(env):
    user = env.client
    source = with_scene(user, "Office", source_data())
    target = with_scene(user, "Lobby", target_data())
    (user.folder(target) / "audio" / "a0.wav").write_bytes(b"its own a0")

    sent = send(user, source, target)

    assert sent.status_code == 200
    assert (sent.json()["scenes_sent"], sent.json()["sounds_sent"], sent.json()["events_sent"]) == (1, 2, 3)
    merged = user.load(target).json()
    assert merged["save_revision"] == 2  # an open tab of the target gets the 409 on its next save
    data = merged["soundscape_data"]
    assert data["project_id"] == target and data["model_name"] == "Lobby"
    assert data["analysis_state"]["configs"][2]["display_name"] == "Morning"
    new_events = data["sound_events"][1:]
    assert all(e["position"] == [0.0, 0.0, 0.0] for e in new_events)
    renamed = next(e["audio_filename"] for e in new_events if e["audio_filename"].startswith("a0_"))
    assert (user.folder(target) / "audio" / renamed).read_bytes() == b"a0.wav"
    assert (user.folder(target) / "audio" / "a0.wav").read_bytes() == b"its own a0"
    assert user.load(source).json()["save_revision"] == 1


def test_a_scene_split_into_zones_comes_back_as_it_was_saved(env):
    user = env.client
    pid = user.project()
    scene = _zoned_source()
    assert user.save(pid, scene).status_code == 200
    saved = scene["analysis_state"]["configs"][1]
    loaded = user.load(pid).json()["soundscape_data"]["analysis_state"]["configs"][1]
    for key in ("zoneRuns", "zonesDecision", "sharedBeds", "sceneGroups"):
        assert loaded[key] == saved[key]


def test_a_scene_split_into_zones_is_sent_with_every_zone_file(env):
    user = env.client
    zoned = _zoned_source()
    zone_files = ["sc1", "sc-kitchen", "fol-kitchen", "sc-hall"]
    (env.analysis / user.space_id).mkdir()
    for file_id in zone_files:
        (env.analysis / user.space_id / f"scenarios_{file_id}.json").write_text(file_id, encoding="utf-8")
    source = user.project("Office")
    urls = [user.generated(e["audio_filename"], e["audio_filename"].encode()) for e in zoned["sound_events"]]
    assert user.save(source, zoned, audio_urls=urls, scenario_ids=zone_files).status_code == 200
    target = user.project("Lobby")

    assert send(user, source, target).status_code == 200

    morning = next(c for c in user.load(target).json()["soundscape_data"]["analysis_state"]["configs"]
                   if c.get("scene_id") == "scene-morning")
    copied = user.folder(target) / "analysis"
    for run in morning["zoneRuns"]:
        assert (copied / f"scenarios_{run['scenarioId']}.json").read_text(encoding="utf-8") == run["scenarioId"]
    assert (copied / "scenarios_fol-kitchen.json").is_file()
    groups = {g["id"] for g in morning["sceneGroups"]}
    assert {run["groupId"] for run in morning["zoneRuns"]} <= groups


def test_scenes_can_be_sent_to_a_project_that_was_never_saved(env):
    user = env.client
    source = with_scene(user, "Office", source_data())
    target = user.project("New")
    assert send(user, source, target, usage_indices=[3], keep_positions=True).status_code == 200
    data = user.load(target).json()["soundscape_data"]
    assert data["model_name"] == "New" and data["sound_events"][-1]["position"] == [5.0, 6.0, 7.0]


def test_scenes_that_cannot_be_sent_change_nothing(env):
    user = env.client
    source = with_scene(user, "Office", source_data())
    target = user.project("New")
    stale = send(user, source, target, base_revision=0)
    assert stale.status_code == 409 and stale.json()["detail"]["save_revision"] == 1
    assert send(user, source, target, usage_indices=[]).status_code == 400
    assert send(user, source, target, usage_indices=[99]).status_code == 400
    assert send(user, source, source).status_code == 400
    assert send(user, target, source, base_revision=0).status_code == 400  # nothing saved yet to send
    assert user.load(target).json()["save_revision"] == 0


# ── a save copies only the caller's own files ────────────────────────────
RUN_V = "11111111-2222-4333-8444-555555555555"
RUN_T = "66666666-7777-4888-9999-aaaaaaaaaaaa"


def _kept(user, pid) -> set[str]:
    return {p.relative_to(user.folder(pid)).as_posix() for p in user.folder(pid).rglob("*") if p.is_file()}


def test_a_save_never_copies_a_sound_of_another_space_named_by_its_static_url(env):
    victim, thief = env.user("victim"), env.client
    url = victim.generated("secret.wav", b"RIFF-victim")
    pid = thief.project()

    assert thief.save(pid, audio_urls=[url]).json()["audio_files_copied"] == 0
    assert "audio/secret.wav" not in _kept(thief, pid)
    # The same name in the caller's own folder is what a save copies
    own = thief.generated("secret.wav", b"RIFF-own")
    assert thief.save(pid, base_revision=1, audio_urls=[own]).json()["audio_files_copied"] == 1
    assert (thief.folder(pid) / "audio" / "secret.wav").read_bytes() == b"RIFF-own"


def test_a_save_never_copies_from_the_shared_folders(env):
    thief = env.client
    (env.generated / "tts").mkdir(parents=True)
    (env.generated / "tts" / "line.wav").write_bytes(b"RIFF-shared")
    (env.irs / "hall.wav").write_bytes(b"IR-shared")
    pid = thief.project()

    saved = thief.save(pid, audio_urls=["/static/sounds/generated/tts/line.wav", "line.wav"],
                       ir_urls=["/static/impulse_responses/hall.wav"]).json()
    assert saved["audio_files_copied"] == 0 and saved["ir_files_copied"] == 0
    assert _kept(thief, pid) == {"soundscape.json"}


def test_a_save_copies_solver_irs_only_of_the_callers_runs(env):
    victim, thief = env.user("victim"), env.client
    rir = env.root / "pyroom_rir"
    rir.mkdir()
    (rir / f"sim_{RUN_V}_src_0_rcv_0.wav").write_bytes(b"IR-victim")
    (rir / f"sim_{RUN_T}_src_0_rcv_0.wav").write_bytes(b"IR-own")
    simulation_owners.claim(RUN_V, victim.space_id)
    simulation_owners.claim(RUN_T, thief.space_id)
    pid = thief.project()

    saved = thief.save(pid, ir_urls=[f"/static/pyroomacoustics_rir/sim_{RUN_V}_src_0_rcv_0.wav",
                                     f"/static/pyroomacoustics_rir/sim_{RUN_T}_src_0_rcv_0.wav"]).json()
    assert saved["ir_files_copied"] == 1
    assert _kept(thief, pid) == {"soundscape.json", f"ir_files/sim_{RUN_T}_src_0_rcv_0.wav"}


def test_a_load_recovers_only_the_callers_own_sounds(env):
    thief = env.client
    (env.generated / "tts").mkdir(parents=True)
    (env.generated / "tts" / "line.wav").write_bytes(b"RIFF-shared")
    pid = thief.project()
    thief.save(pid, scene_of(sound_events=[event(audio_filename="line.wav")]))

    assert thief.load(pid).json()["missing_audio_filenames"] == ["line.wav"]


def test_a_full_space_saves_the_scene_and_says_that_its_media_were_skipped(env, monkeypatch):
    from services.media_quota import media_quota

    user = env.client
    pid = user.project()
    monkeypatch.setattr(media_quota, "has_room", lambda space_id, plan: False)
    saved = user.save(pid, audio_urls=[user.generated("hum.wav")]).json()
    assert saved == {"save_revision": 1, "audio_files_copied": 0, "ir_files_copied": 0, "media_skipped": True}
    assert _kept(user, pid) == {"soundscape.json"}
