"""/static and /project-files serve a file only to the space it belongs to (clerk and cloudflare modes); dev mode
keeps them open. Ownership is read from what is actually served, after the path is decoded and normalised."""

import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import middleware.session as session
from config import constants
from middleware.static_files import OwnedStaticFiles, ProjectMediaFiles
from services import access_service, simulation_owners
from services.api_errors import ApiError, api_error_handler
from services.metadata_store import MetadataStore
from services.rate_limiter import ClientRateLimiter
from tests.fixtures.clerk import ORIGIN, FakeClerk
from routers import auth
from services.auth_session_service import AuthSessionService

SIM = str(uuid.uuid4())
OTHER_SIM = str(uuid.uuid4())


class Media:
    def __init__(self, tmp_path, monkeypatch, mode):
        monkeypatch.setenv("AUTH_MODE", mode)
        monkeypatch.setattr(session, "CF_ACCESS_REQUIRE", False)
        monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
        monkeypatch.setattr(simulation_owners, "SIMULATION_OWNERS_DIR", str(tmp_path / "owners"))
        monkeypatch.setattr(simulation_owners, "TEMP_FINISHED_SIMULATIONS_DIR", str(tmp_path / "finished"))
        self.path = tmp_path / "app.db"
        self.metadata = MetadataStore(str(self.path))
        self.metadata.init_db()
        for module in (session, auth):
            monkeypatch.setattr(module, "metadata_store", self.metadata)
        self.clerk = None
        if mode == "clerk":
            self.clerk = FakeClerk().install(monkeypatch)
            monkeypatch.setattr(auth, "_service", AuthSessionService(self.metadata))
            # The same two people sign in for every case: the per-login limit of a real server is not under test here
            monkeypatch.setattr(auth, "_subject_limiter", ClientRateLimiter(10_000, 100_000, 60))
        if mode == "cloudflare":
            def claims(token):
                kind, _, value = token.partition(":")
                return {"email": value} if kind == "jwt" else None

            monkeypatch.setattr(session, "cf_configured", lambda: True)
            monkeypatch.setattr(access_service, "_verify_cf_claims", claims)

        self.alice = self.space("alice@example.com", "user_alice")
        self.bob = self.space("bob@example.com", "user_bob")
        static, projects = tmp_path / "static", tmp_path / "projects"
        self.files = {
            "mine": static / "sounds" / "generated" / self.alice / "a b.wav",
            "theirs": static / "sounds" / "generated" / self.bob / "b.wav",
            "tts": static / "sounds" / "generated" / "tts" / "legacy.wav",
            "flat": static / "sounds" / "generated" / "flat.wav",
            "my_ir": static / "impulse_responses" / self.alice / "ir.wav",
            "their_ir": static / "impulse_responses" / self.bob / "ir.wav",
            "rir": static / "pyroomacoustics_rir" / f"sim_{SIM}_src_s1_rcv_r1.wav",
            "other_rir": static / "pyroomacoustics_rir" / f"sim_{OTHER_SIM}_src_s1_rcv_r1.wav",
            "wave": static / "pffdtd_rir" / f"pffdtd_{SIM}_free_p3_r1.wav",
            "results": static / "temp" / f"simulation_{SIM}_results.json",
            "elsewhere": static / "other" / "x.wav",
            "my_project": projects / self.alice / "p1" / "audio" / "x.wav",
            "their_project": projects / self.bob / "p2" / "audio" / "y.wav",
        }
        for path in self.files.values():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"RIFF")
        simulation_owners.claim(SIM, self.alice)

        app = self.app = FastAPI()
        app.add_middleware(session.SessionMiddleware)
        app.add_exception_handler(ApiError, api_error_handler)
        app.include_router(auth.router)
        app.mount("/static", OwnedStaticFiles(directory=str(static)))
        app.mount("/project-files", ProjectMediaFiles(directory=str(projects)))

    def space(self, email, subject):
        if self.clerk:
            self.clerk.add_user(subject, email)
            user = AuthSessionService(self.metadata).link_account(subject, self.clerk.users[subject])
            return user["space_id"]
        user = self.metadata.get_or_create_user(email)
        return self.metadata.ensure_space_id(user["user_hash"])

    def browser(self, who="alice") -> TestClient:
        client = TestClient(self.app, base_url="https://testserver", headers={"origin": ORIGIN})
        if who is None:
            return client
        email, subject = {"alice": ("alice@example.com", "user_alice"), "bob": ("bob@example.com", "user_bob")}[who]
        if self.clerk:
            token = self.clerk.token(subject, f"sess_{who}")
            assert client.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"}).status_code == 200
        else:
            client.headers[constants.CF_ACCESS_JWT_HEADER] = f"jwt:{email}"
        return client

    def users(self) -> int:
        return len(self.metadata._query("SELECT * FROM users"))


@pytest.fixture(params=["clerk", "cloudflare"])
def media(request, tmp_path, monkeypatch):
    return Media(tmp_path, monkeypatch, request.param)


def url(media, name):
    return {
        "mine": f"/static/sounds/generated/{media.alice}/a%20b.wav",
        "theirs": f"/static/sounds/generated/{media.bob}/b.wav",
        "tts": "/static/sounds/generated/tts/legacy.wav",
        "flat": "/static/sounds/generated/flat.wav",
        "my_ir": f"/static/impulse_responses/{media.alice}/ir.wav",
        "their_ir": f"/static/impulse_responses/{media.bob}/ir.wav",
        "rir": f"/static/pyroomacoustics_rir/sim_{SIM}_src_s1_rcv_r1.wav",
        "other_rir": f"/static/pyroomacoustics_rir/sim_{OTHER_SIM}_src_s1_rcv_r1.wav",
        "wave": f"/static/pffdtd_rir/pffdtd_{SIM}_free_p3_r1.wav",
        "results": f"/static/temp/simulation_{SIM}_results.json",
        "elsewhere": "/static/other/x.wav",
        "my_project": f"/project-files/{media.alice}/p1/audio/x.wav",
        "their_project": f"/project-files/{media.bob}/p2/audio/y.wav",
    }[name]


@pytest.mark.parametrize("name", ["mine", "my_ir", "rir", "wave", "my_project"])
def test_the_owner_gets_their_media(media, name):
    assert media.browser().get(url(media, name)).status_code == 200


@pytest.mark.parametrize("name", ["theirs", "their_ir", "other_rir", "their_project", "tts", "flat", "results",
                                  "elsewhere"])
def test_media_of_another_space_or_of_no_known_owner_is_not_found(media, name):
    response = media.browser().get(url(media, name))
    assert response.status_code == 404
    assert media.files[name].exists()


def test_the_owner_of_a_simulation_is_who_ran_or_loaded_it(media):
    bob = media.browser("bob")
    assert bob.get(url(media, "rir")).status_code == 404
    simulation_owners.claim(SIM, media.bob)
    assert bob.get(url(media, "rir")).status_code == 200


@pytest.mark.parametrize("path", [
    "/static/sounds/generated/{alice}/..%2F{bob}/b.wav",
    "/static/sounds/generated/{alice}/%2e%2e/{bob}/b.wav",
    "/static/sounds/generated/{alice}/..%5C{bob}%5Cb.wav",
    "/static/sounds/generated/{alice}%5C..%5C{bob}/b.wav",
    "/static/sounds/generated/{bob_upper}/b.wav",
    "/static/Sounds/Generated/{bob}/b.wav",
    "/static/impulse_responses/{alice}/../{bob}/ir.wav",
    "/static/pyroomacoustics_rir/sim_{sim}_x%2F..%2F..%2Fsounds%2Fgenerated%2F{bob}%2Fb.wav",
    "/project-files/{alice}/..%2F{bob}/p2/audio/y.wav",
    "/project-files/{alice}/%2e%2e/{bob}/p2/audio/y.wav",
    "/project-files/{bob_upper}/p2/audio/y.wav",
])
def test_encoded_traversal_reaches_nobody_elses_files(media, path):
    path = path.format(alice=media.alice, bob=media.bob, bob_upper=media.bob.upper(), sim=SIM)
    assert media.browser().get(path).status_code == 404


def test_without_identity_no_media_and_no_user_is_created(media):
    users = media.users()
    response = media.browser(None).get(url(media, "mine"))
    assert response.status_code in (401, 404)
    anonymous = media.browser(None)
    anonymous.cookies.set(constants.SESSION_COOKIE, "never-seen")
    assert anonymous.get(url(media, "mine")).status_code in (401, 404)
    assert media.users() == users


def test_in_clerk_mode_media_need_a_session(tmp_path, monkeypatch):
    media = Media(tmp_path, monkeypatch, "clerk")
    response = media.browser(None).get(url(media, "mine"))
    assert response.status_code == 401 and response.json()["code"] == "signed_out"


def test_in_dev_mode_media_stay_open(tmp_path, monkeypatch):
    media = Media(tmp_path, monkeypatch, "dev")
    users = media.users()
    anonymous = media.browser(None)
    for name in ("mine", "theirs", "rir", "their_project"):
        assert anonymous.get(url(media, name)).status_code == 200
    assert media.users() == users
