"""How much media a space may hold (services/media_quota.py): FREE_MEDIA_MAX_BYTES for a free account,
MEDIA_STORAGE_LIMIT_BYTES for a member, counted over the space's projects, generated sounds and impulse responses,
cached per space and checked before anything is stored (403 "storage_limit"). The scene JSON is still saved at the
limit, within SCENE_JSON_MAX_BYTES."""

import pytest

from config.constants import (
    FREE_MEDIA_MAX_BYTES,
    MEDIA_STORAGE_LIMIT_BYTES,
    PLAN_FREE,
    PLAN_MEMBER,
)
from services import media_quota as quota_module
from services import paths
from services import project_scene_service as scene_module
from services.api_errors import ApiError, api_error_handler
from services.media_quota import MediaQuota, media_quota
from tests.test_project_scene import Env, event, scene_of, send, source_data, target_data, with_scene

GIB = 1024 ** 3


@pytest.fixture
def env(tmp_path, monkeypatch):
    environment = Env(tmp_path, monkeypatch)
    environment.app.add_exception_handler(ApiError, api_error_handler)  # as main.py does
    environment.app.middleware_stack = None  # built by the first request already: build it again with the handler
    return environment


def limit_to(monkeypatch, nbytes: int) -> None:
    """The anonymous users of these tests are members: their limit is the one that counts here."""
    monkeypatch.setattr(quota_module, "MEDIA_STORAGE_LIMIT_BYTES", nbytes)


def fill(space_id: str, nbytes: int) -> None:
    folder = paths.user_sounds_dir(space_id)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "big.wav").write_bytes(b"x" * nbytes)
    media_quota.forget(space_id)


def test_the_limits():
    assert FREE_MEDIA_MAX_BYTES == GIB and MEDIA_STORAGE_LIMIT_BYTES == 50 * GIB
    quota = MediaQuota()
    assert quota.limit(PLAN_FREE) == FREE_MEDIA_MAX_BYTES
    assert quota.limit(None) == FREE_MEDIA_MAX_BYTES  # an unknown plan is a free one
    assert quota.limit(PLAN_MEMBER) == MEDIA_STORAGE_LIMIT_BYTES


def test_the_sum_counts_projects_generated_sounds_and_impulse_responses(env, monkeypatch):
    monkeypatch.setattr(paths, "IMPULSE_RESPONSE_DIR", str(env.irs))
    user = env.client
    pid = user.project()
    user.folder(pid).mkdir(parents=True)
    (user.folder(pid) / "a.bin").write_bytes(b"x" * 10)
    user.generated("g.wav", b"x" * 20)
    paths.space_impulse_responses_dir(user.space_id).mkdir(parents=True)
    (paths.space_impulse_responses_dir(user.space_id) / "ir.wav").write_bytes(b"x" * 30)
    assert MediaQuota().used(user.space_id) == 60


def test_the_sum_is_cached_and_follows_writes_and_deletes(env, monkeypatch):
    user = env.client
    quota = MediaQuota()
    walks = []
    measure = quota_module._measure
    monkeypatch.setattr(quota_module, "_measure", lambda space: walks.append(space) or measure(space))
    user.generated("g.wav", b"x" * 20)
    assert [quota.used(user.space_id) for _ in range(3)] == [20, 20, 20]
    quota.added(user.space_id, 5)
    assert quota.used(user.space_id) == 25 and len(walks) == 1
    quota.forget(user.space_id)  # a delete
    assert quota.used(user.space_id) == 20 and len(walks) == 2


def test_check_refuses_what_does_not_fit_with_a_text_about_deleting_projects(env, monkeypatch):
    quota = MediaQuota()
    fill(env.client.space_id, 100)
    limit_to(monkeypatch, 115)
    quota.check(env.client.space_id, PLAN_MEMBER, 10)
    with pytest.raises(ApiError) as info:
        quota.check(env.client.space_id, PLAN_MEMBER, 20)
    assert info.value.status_code == 403 and info.value.code == "storage_limit"
    assert "Delete projects" in info.value.detail


def test_check_reserves_the_room_until_the_write_settles(env, monkeypatch):
    """Two uploads that each fit, but not together, cannot both pass the check before either is written."""
    space = env.client.space_id
    quota = MediaQuota()
    limit_to(monkeypatch, 100)
    first = quota.check(space, PLAN_MEMBER, 60)
    with pytest.raises(ApiError):
        quota.check(space, PLAN_MEMBER, 60)
    first.release()  # the write failed: its room is free again
    second = quota.check(space, PLAN_MEMBER, 60)
    second.done(10)  # it wrote less than it reserved
    assert quota.used(space) == 10
    quota.check(space, PLAN_MEMBER, 90).release()
    with pytest.raises(ApiError):
        quota.check(space, PLAN_MEMBER, 91)


def test_parallel_checks_never_pass_together(env, monkeypatch):
    import threading

    space = env.client.space_id
    quota = MediaQuota()
    limit_to(monkeypatch, 100)
    passed, start = [], threading.Barrier(8)

    def upload():
        start.wait()
        try:
            passed.append(quota.check(space, PLAN_MEMBER, 30))
        except ApiError:
            pass

    threads = [threading.Thread(target=upload) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(passed) == 3


def test_a_failed_scene_upload_gives_its_room_back(env, monkeypatch):
    user = env.client
    pid = user.project()
    limit_to(monkeypatch, 15)
    copy = scene_module.shutil.copyfileobj

    def broken(*_args, **_kwargs):
        raise OSError("disk error")

    monkeypatch.setattr(scene_module.shutil, "copyfileobj", broken)
    with pytest.raises(OSError):
        user.http.post(f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files={"audio": ("a.wav", b"x" * 10)})
    monkeypatch.setattr(scene_module.shutil, "copyfileobj", copy)
    stored = user.http.post(f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"},
                            files={"audio": ("a.wav", b"x" * 10)})
    assert stored.status_code == 200


# ── at the routes ────────────────────────────────────────────────────────
def test_a_scene_upload_that_does_not_fit_is_refused_and_not_stored(env, monkeypatch):
    user = env.client
    pid = user.project()
    fill(user.space_id, 100)
    limit_to(monkeypatch, 103)
    small = user.http.post(f"/api/projects/{pid}/scene/audio", data={"sound_id": "s"}, files={"audio": ("a.wav", b"xx")})
    assert small.status_code == 200
    for path, files in ((f"/api/projects/{pid}/scene/audio", {"audio": ("b.wav", b"x" * 10)}),
                        (f"/api/projects/{pid}/scene/image", {"image": ("p", b"x" * 10, "image/png")})):
        refused = user.http.post(path, data={"sound_id": "s"}, files=files)
        assert refused.status_code == 403 and refused.json()["code"] == "storage_limit"
    assert [p.name for p in (user.folder(pid) / "audio").iterdir()] == [small.json()["filename"]]


def test_a_full_space_still_saves_its_scene_but_copies_no_more_media(env, monkeypatch):
    user = env.client
    pid = user.project()
    url = user.generated("hum.wav", b"x" * 50)
    fill(user.space_id, 100)
    limit_to(monkeypatch, 120)
    saved = user.save(pid, scene_of(sound_events=[event(audio_filename="hum.wav")]), audio_urls=[url])
    assert saved.status_code == 200 and saved.json()["audio_files_copied"] == 0
    assert not (user.folder(pid) / "audio" / "hum.wav").exists()
    assert user.load(pid).json()["soundscape_data"]["sound_events"][0]["id"] == "e1"


def test_a_scene_json_above_the_cap_is_refused(env, monkeypatch):
    monkeypatch.setattr(scene_module, "SCENE_JSON_MAX_BYTES", 4000)
    user = env.client
    pid = user.project()
    small = user.save(pid, scene_of(sound_events=[event(audio_filename="a.wav")]))
    assert small.status_code == 200, small.text
    big = user.save(pid, scene_of(sound_events=[event(id=f"e{n}", audio_filename=f"{n}.wav") for n in range(50)]), base_revision=1)
    assert big.status_code == 413
    assert user.load(pid).json()["save_revision"] == 1


def test_sending_scenes_that_do_not_fit_is_refused(env, monkeypatch):
    user = env.client
    source = with_scene(user, "Office", source_data())
    target = with_scene(user, "Lobby", target_data())
    media_quota.forget(user.space_id)
    limit_to(monkeypatch, media_quota.used(user.space_id))
    refused = send(user, source, target)
    assert refused.status_code == 403 and refused.json()["code"] == "storage_limit"
    assert user.load(target).json()["save_revision"] == 1
