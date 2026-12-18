"""The session middleware: who the caller is, and that ``session_id`` is that user's private space."""

import re
import sqlite3
import threading

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import middleware.session as session
from config import constants
from routers import auth
from routers.model_deps import SpaceId
from services import access_service
from services.metadata_store import MetadataStore, user_hash_for_email

ALLOWED_CN = "allowed-client-id.access"


class Env:
    def __init__(self, path, monkeypatch):
        self.path = path
        self.monkeypatch = monkeypatch
        monkeypatch.setattr(session, "cf_configured", lambda: False)
        monkeypatch.setattr(session, "CF_ACCESS_REQUIRE", False)
        monkeypatch.setattr(session, "AUTH_DEV_BYPASS", False)
        self.start()
        self.app = FastAPI()
        self.app.add_middleware(session.SessionMiddleware)
        self.app.include_router(auth.router)

        @self.app.get("/who")
        @self.app.get(f"{constants.PUBLIC_API_PREFIX}/who")
        @self.app.get("/static/who")
        async def who(request: Request) -> dict:
            state = request.state
            return {"session_id": state.session_id, "user_hash": state.user_hash, "email": state.user_email}

        @self.app.get("/space")
        async def space(space_id: SpaceId) -> dict:
            return {"space_id": space_id}

    def start(self):
        """A server start: a new store on the same database file."""
        self.metadata = MetadataStore(str(self.path))
        self.metadata.init_db()
        for module in (session, auth):
            self.monkeypatch.setattr(module, "metadata_store", self.metadata)

    def browser(self, cookie=None, name=constants.SESSION_COOKIE) -> TestClient:
        # https: the cookie is Secure, and httpx would not send it back over http.
        client = TestClient(self.app, base_url="https://testserver")
        if cookie is not None:
            client.cookies.set(name, cookie)
        return client

    def cloudflare(self):
        """Cloudflare Access on: a token is verified when it is ``jwt:<email>`` or ``svc:<common name>``."""
        def claims(token):
            kind, _, value = token.partition(":")
            return {"jwt": {"email": value}, "svc": {"common_name": value}}.get(kind)

        self.monkeypatch.setattr(session, "cf_configured", lambda: True)
        self.monkeypatch.setattr(access_service, "_verify_cf_claims", claims)
        self.monkeypatch.setattr(access_service, "LOADTEST_SERVICE_TOKEN_IDS", frozenset({ALLOWED_CN}))

    def who(self, email, **headers) -> dict:
        """A request of a new browser, signed in as ``email``."""
        return self.browser().get("/who", headers={constants.CF_ACCESS_JWT_HEADER: f"jwt:{email}", **headers}).json()


@pytest.fixture
def env(tmp_path, monkeypatch):
    return Env(tmp_path / "app.db", monkeypatch)


# ── signed-in users ──────────────────────────────────────────────────────
def test_the_session_id_is_the_private_space_of_the_verified_email(env):
    env.cloudflare()
    me = env.who("Alice@Example.com")
    assert me["email"] == "alice@example.com"
    assert me["session_id"] == env.metadata.ensure_space_id(user_hash_for_email("alice@example.com"))
    assert re.fullmatch(constants.SPACE_ID_PATTERN, me["session_id"])


def test_two_users_never_share_a_session_id(env):
    env.cloudflare()
    spaces = {env.who(f"user{i}@example.com")["session_id"] for i in range(5)}
    assert len(spaces) == 5


def test_a_user_keeps_the_session_id_across_browsers_and_restarts(env):
    env.cloudflare()
    first = env.who("alice@example.com")["session_id"]
    assert env.who("alice@example.com")["session_id"] == first
    env.start()
    assert env.who("alice@example.com")["session_id"] == first


def test_a_shared_browser_cookie_does_not_carry_a_space_to_the_next_user(env):
    env.cloudflare()
    browser = env.browser(cookie="the-same-browser")
    spaces = [
        browser.get("/who", headers={constants.CF_ACCESS_JWT_HEADER: f"jwt:{name}@example.com"}).json()["session_id"]
        for name in ("alice", "bob", "alice")
    ]
    assert spaces[0] == spaces[2] != spaces[1]


def test_a_signed_in_user_needs_no_session_cookie(env):
    env.cloudflare()
    response = env.browser().get("/who", headers={constants.CF_ACCESS_JWT_HEADER: "jwt:alice@example.com"})
    assert "set-cookie" not in response.headers


def test_without_a_valid_token_nothing_is_served_when_access_is_required(env, monkeypatch):
    env.cloudflare()
    monkeypatch.setattr(session, "CF_ACCESS_REQUIRE", True)
    assert env.browser(cookie="c").get("/who").status_code == 401


def test_the_dev_bypass_is_one_stable_user(env, monkeypatch):
    monkeypatch.setattr(session, "AUTH_DEV_BYPASS", True)
    monkeypatch.setattr(session, "DEV_USER_EMAIL", "dev@example.com")
    assert len({env.browser().get("/who").json()["session_id"] for _ in range(2)}) == 1


def test_load_test_users_are_separate_users(env):
    env.cloudflare()

    def virtual_user(user_id):
        return env.browser().get("/who", headers={
            constants.CF_ACCESS_JWT_HEADER: f"svc:{ALLOWED_CN}", constants.LOADTEST_USER_HEADER: user_id}).json()

    one, two = virtual_user("vu-01"), virtual_user("vu-02")
    assert one["email"] == "loadtest-vu-01@loadtest.local"
    assert one["session_id"] != two["session_id"]
    assert virtual_user("vu-01")["session_id"] == one["session_id"]


# ── anonymous browsers (no Cloudflare Access) ────────────────────────────
def test_an_anonymous_browser_keeps_its_space(env):
    browser = env.browser()
    first = browser.get("/who")
    assert constants.SESSION_COOKIE in first.cookies
    again = browser.get("/who")
    assert again.json() == first.json()
    assert "set-cookie" not in again.headers
    env.start()
    assert browser.get("/who").json() == first.json()


def test_anonymous_browsers_do_not_share_a_space(env):
    assert env.browser().get("/who").json()["session_id"] != env.browser().get("/who").json()["session_id"]


def test_the_cookie_from_before_the_rename_names_the_same_user(env):
    new = env.browser("token-1").get("/who").json()
    assert env.browser("token-1", name=constants.SESSION_COOKIE_LEGACY).get("/who").json() == new


def test_a_cookie_that_holds_the_space_id_of_someone_else_opens_another_space(env):
    """The space id is in the owner's media addresses, so it must not work as a credential."""
    victim = env.browser("victim").get("/who").json()["session_id"]
    assert env.browser(victim).get("/who").json()["session_id"] != victim


def test_a_session_row_of_an_older_build_decides_nothing(env):
    """Older builds bound a cookie to a workspace, possibly another user's."""
    mine = env.browser("token-1").get("/who").json()
    with sqlite3.connect(env.path) as con:
        con.execute("INSERT OR REPLACE INTO sessions VALUES (?, ?, 'their-workspace', 'now', 'now')",
                    (user_hash_for_email("token-1"), mine["user_hash"]))
    con.close()
    assert env.browser("token-1").get("/who").json() == mine


# ── no identity ──────────────────────────────────────────────────────────
@pytest.mark.parametrize("path", [f"{constants.PUBLIC_API_PREFIX}/who", "/static/who"])
def test_public_and_media_requests_have_no_identity(env, path):
    response = env.browser("token-1").get(path)
    assert response.json() == {"session_id": "", "user_hash": None, "email": None}
    assert "set-cookie" not in response.headers
    assert env.metadata.get_user(user_hash_for_email("anon+token-1@local")) is None


def test_a_request_is_refused_when_the_identity_cannot_be_resolved(env, monkeypatch):
    """Never served under an id the client chose: the cookie could name a folder or another user's space."""
    def locked(*_args):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(env.metadata, "get_or_create_user", locked)
    response = env.browser("../../somewhere").get("/who")
    assert response.status_code == 503
    assert "session_id" not in response.text


# ── the database stays off the hot path ──────────────────────────────────
def count_lookups(env, monkeypatch, fail_first=0) -> list[int]:
    """Count the store's user lookups (the thread each ran in); the first ``fail_first`` find the database locked."""
    real = env.metadata.get_or_create_user
    threads: list[int] = []

    def lookup(*args):
        threads.append(threading.get_ident())
        if len(threads) <= fail_first:
            raise sqlite3.OperationalError("database is locked")
        return real(*args)

    monkeypatch.setattr(env.metadata, "get_or_create_user", lookup)
    return threads


def test_a_known_user_costs_no_store_call(env, monkeypatch):
    env.cloudflare()
    lookups = count_lookups(env, monkeypatch)
    first = env.who("alice@example.com")
    assert [env.who("alice@example.com") for _ in range(3)] == [first] * 3
    assert len(lookups) == 1
    anonymous = env.browser("token-1")
    assert anonymous.get("/who").json() == anonymous.get("/who").json()
    assert len(lookups) == 2


def test_the_first_lookup_runs_off_the_event_loop(env, monkeypatch):
    @env.app.get("/loop-thread")
    async def loop_thread() -> int:
        return threading.get_ident()

    lookups = count_lookups(env, monkeypatch)
    loop = env.browser("token-1").get("/loop-thread").json()
    assert len(lookups) == 1 and lookups[0] != loop


def test_a_known_user_is_served_while_another_thread_holds_the_database(env):
    browser = env.browser("token-1")
    first = browser.get("/who").json()
    holding, release = threading.Event(), threading.Event()

    def slow_writer():
        with env.metadata.transaction():
            holding.set()
            release.wait()

    writer = threading.Thread(target=slow_writer, daemon=True)
    writer.start()
    assert holding.wait(timeout=5)
    answers = []
    request = threading.Thread(target=lambda: answers.append(browser.get("/who").json()), daemon=True)
    try:
        request.start()
        request.join(timeout=5)
        assert answers == [first]
    finally:
        release.set()
        writer.join()
        request.join()


def test_a_failed_lookup_is_not_remembered(env, monkeypatch):
    lookups = count_lookups(env, monkeypatch, fail_first=1)
    browser = env.browser("token-1")
    assert browser.get("/who").status_code == 503
    me = browser.get("/who").json()
    assert me["session_id"] == env.metadata.ensure_space_id(me["user_hash"])
    assert len(lookups) == 2


def test_only_the_latest_users_are_remembered(env, monkeypatch):
    monkeypatch.setattr(session, "IDENTITY_CACHE_MAX_USERS", 2)
    lookups = count_lookups(env, monkeypatch)
    for cookie in ("a", "b", "c", "c", "b"):
        env.browser(cookie).get("/who")
    assert len(lookups) == 3
    env.browser("a").get("/who")  # the oldest made way for "c"
    assert len(lookups) == 4


def test_another_store_remembers_nothing_of_the_last_one(env, tmp_path, monkeypatch):
    """Ids are facts of one database: a store on another file must look them up again."""
    browser = env.browser("token-1")
    browser.get("/who")
    env.path = tmp_path / "other.db"
    env.start()
    lookups = count_lookups(env, monkeypatch)
    me = browser.get("/who").json()
    assert len(lookups) == 1 and me["session_id"] == env.metadata.ensure_space_id(me["user_hash"])


# ── what reads it ────────────────────────────────────────────────────────
def test_routes_get_the_same_space_as_the_session_id(env):
    browser = env.browser("token-1")
    assert browser.get("/space").json()["space_id"] == browser.get("/who").json()["session_id"]


def test_me_does_not_tell_the_space_id(env):
    browser = env.browser("token-1")
    me = browser.get("/api/me")
    assert me.json() == {
        "email": "anon+token-1@local", "user_id": user_hash_for_email("anon+token-1@local"),
        "display_name": "Anonymous", "plan": "member", "status": "active", "is_admin": False, "auth_mode": "dev",
        "terms_accepted": False, "generations": None, "access_requested": False,
    }
    assert browser.get("/who").json()["session_id"] not in me.text
