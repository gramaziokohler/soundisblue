"""Clerk mode (AUTH_MODE=clerk): the token exchange, our session cookie, account linking, and the middleware's gate
(signed out, blocked, deleting, Origin check, the paths open without a session, per-user rate limit)."""

import asyncio
import hashlib
import os
import re
import sqlite3
import threading

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import middleware.session as session
from config import constants
from routers import auth, clerk_webhooks
from services import auth_session_service, clerk_service
from services.api_errors import ApiError, api_error_handler
from services.auth_session_service import AuthSessionService
from services.clerk_service import ClerkSession
from services.generation_credits import GenerationCredits
from services.metadata_store import MetadataStore, user_hash_for_email
from services.network_limits import NetworkLimits
from services.rate_limiter import ClientRateLimiter
from tests.fixtures.clerk import ORIGIN, OTHER_ORIGIN, PUBLISHABLE_KEY, FakeClerk, new_rsa_key

ALICE = "alice@example.com"


class Env:
    def __init__(self, path, monkeypatch):
        self.path = path
        self.monkeypatch = monkeypatch
        self.clerk = FakeClerk().install(monkeypatch)
        self.clerk.add_user("user_alice", ALICE, name="Alice")
        self.clock = [1_000_000.0]
        monkeypatch.setattr(auth_session_service, "_clock", lambda: self.clock[0])
        monkeypatch.setattr(session, "_user_limiter", ClientRateLimiter(1000, 100_000, 60))
        monkeypatch.setattr(auth, "_exchange_limiter", ClientRateLimiter(1000, 100_000, 60))
        monkeypatch.setattr(auth, "_subject_limiter", ClientRateLimiter(1000, 100_000, 60))
        monkeypatch.setattr(auth, "_failed_limiter", ClientRateLimiter(1000, 100_000, 60))
        self.metadata = MetadataStore(str(path))
        self.metadata.init_db()
        for module in (session, auth):
            monkeypatch.setattr(module, "metadata_store", self.metadata)
        self.service = AuthSessionService(self.metadata)
        monkeypatch.setattr(auth, "_service", self.service)
        monkeypatch.setattr(auth, "_credits", GenerationCredits(self.metadata))
        monkeypatch.setattr(clerk_webhooks, "_service", self.service)

        app = self.app = FastAPI()
        app.add_middleware(session.SessionMiddleware)
        app.add_exception_handler(ApiError, api_error_handler)
        app.include_router(auth.router)
        app.include_router(clerk_webhooks.router)

        @app.get("/who")
        @app.get(f"{constants.PUBLIC_API_PREFIX}/who")
        @app.get("/api/publicity")
        @app.get("/api/public-x")
        @app.get("/api/healthzz")
        async def who(request: Request) -> dict:
            s = request.state
            return {"session_id": s.session_id, "user_hash": s.user_hash, "email": s.user_email, "plan": s.plan,
                    "status": s.user_status, "auth_age_s": s.auth_age_s}

        @app.post("/api/things")
        @app.post(f"{constants.PUBLIC_API_PREFIX}/ping")
        async def mutate() -> dict:
            return {"ok": True}

        @app.put("/api/projects/{project_id}/scene")
        async def autosave(project_id: str) -> dict:
            return {"saved": project_id}

    def browser(self, origin=ORIGIN) -> TestClient:
        headers = {"origin": origin} if origin else {}
        return TestClient(self.app, base_url="https://testserver", headers=headers)

    def sign_in(self, browser, subject="user_alice", session_id=None, **claims):
        token = self.clerk.token(subject, session_id or f"sess_{subject.removeprefix('user_')}", **claims)
        return browser.post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})

    def signed_in(self, subject="user_alice", **claims) -> TestClient:
        browser = self.browser()
        assert self.sign_in(browser, subject, **claims).status_code == 200
        return browser

    def rows(self, sql, params=()):
        with sqlite3.connect(self.path) as con:
            rows = con.execute(sql, params).fetchall()
        con.close()
        return rows


@pytest.fixture
def env(tmp_path, monkeypatch):
    return Env(tmp_path / "app.db", monkeypatch)


def code(response) -> str:
    return response.json().get("code")


# ── the exchange and the cookie ──────────────────────────────────────────
def test_signing_in_sets_a_hardened_cookie_whose_value_is_stored_only_hashed(env):
    response = env.sign_in(env.browser())
    assert response.status_code == 200
    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f"{constants.AUTH_COOKIE}=")
    for flag in ("HttpOnly", "Secure", "Path=/", f"Max-Age={constants.AUTH_SESSION_MAX_AGE_S}"):
        assert flag in cookie
    assert "samesite=lax" in cookie.lower()
    value = response.cookies[constants.AUTH_COOKIE]
    assert len(value) >= 43  # 32 random bytes, url-safe
    stored = env.rows("SELECT token_hash, provider_session_id FROM auth_sessions")
    assert stored == [(hashlib.sha256(value.encode()).hexdigest(), "sess_alice")]
    assert value not in str(env.rows("SELECT * FROM auth_sessions"))


def test_a_new_clerk_user_gets_a_free_account_that_no_email_hash_opens(env):
    me = env.sign_in(env.browser()).json()
    assert me["plan"] == "free" and me["status"] == "active" and me["email"] == ALICE
    assert me["user_id"] != user_hash_for_email(ALICE)
    user = env.metadata.get_user(me["user_id"])
    assert re.fullmatch(constants.SPACE_ID_PATTERN, user["space_id"])
    assert env.rows("SELECT provider, subject, user_hash FROM user_identities") == [
        ("clerk", "user_alice", me["user_id"])]


def test_a_signed_in_browser_is_served_as_its_user(env):
    browser = env.signed_in()
    who = browser.get("/who").json()
    user = env.metadata.get_user(who["user_hash"])
    assert who["session_id"] == user["space_id"] and who["email"] == ALICE and who["plan"] == "free"
    assert who["status"] == "active"


def test_the_age_of_the_login_is_known_only_when_clerk_tells_it(env):
    assert env.signed_in(fva=[3, -1]).get("/who").json()["auth_age_s"] == 180
    assert env.signed_in(fva=[-1, -1]).get("/who").json()["auth_age_s"] is None


@pytest.mark.parametrize("header", ["", "Bearer", "Basic abc", "Bearer not-a-jwt"])
def test_an_exchange_without_a_valid_token_sets_no_cookie(env, header):
    response = env.browser().post("/api/auth/session", headers={"Authorization": header} if header else {})
    assert response.status_code == 401 and code(response) == "signed_out"
    assert "set-cookie" not in response.headers


def test_a_forged_token_is_refused_at_the_exchange(env):
    token = env.clerk.token(key=new_rsa_key())
    response = env.browser().post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401 and code(response) == "signed_out"
    assert env.rows("SELECT * FROM users") == []


def test_a_new_exchange_replaces_the_session_of_that_browser(env):
    browser = env.browser()
    env.sign_in(browser)
    old = browser.cookies[constants.AUTH_COOKIE]
    env.sign_in(browser)
    assert browser.cookies[constants.AUTH_COOKIE] != old
    assert len(env.rows("SELECT * FROM auth_sessions")) == 1
    stale = env.browser()
    stale.cookies.set(constants.AUTH_COOKIE, old)
    assert stale.get("/who").status_code == 401


def test_an_expired_session_is_refused_and_later_purged(env):
    browser = env.signed_in()
    assert browser.get("/who").status_code == 200
    env.clock[0] += constants.AUTH_SESSION_MAX_AGE_S + 1
    response = browser.get("/who")
    assert response.status_code == 401 and code(response) == "signed_out"
    env.signed_in()  # any exchange purges what expired
    assert len(env.rows("SELECT * FROM auth_sessions")) == 1


def test_the_session_is_not_renewed_by_use(env):
    browser = env.signed_in()
    for _ in range(3):
        env.clock[0] += constants.AUTH_SESSION_MAX_AGE_S / 3 - 1
        assert browser.get("/who").status_code == 200
    env.clock[0] += 10
    assert browser.get("/who").status_code == 401


def test_logout_ends_the_session_on_the_next_request(env):
    browser = env.signed_in()
    token = browser.cookies[constants.AUTH_COOKIE]
    assert browser.get("/who").status_code == 200  # now in the middleware's cache
    response = browser.post("/api/auth/logout")
    assert response.status_code == 204
    assert f"{constants.AUTH_COOKIE}=" in response.headers["set-cookie"]
    again = env.browser()
    again.cookies.set(constants.AUTH_COOKIE, token)
    assert again.get("/who").status_code == 401
    assert env.rows("SELECT * FROM auth_sessions") == []


def test_logout_works_when_already_signed_out(env):
    assert env.browser().post("/api/auth/logout").status_code == 204


@pytest.mark.parametrize("status, expected", [("blocked", "blocked"), ("deleting", "deleting")])
def test_blocking_takes_effect_on_the_next_request(env, status, expected):
    browser = env.signed_in()
    user_hash = browser.get("/who").json()["user_hash"]
    env.service.set_user_status(user_hash, status)
    response = browser.get("/who")
    assert response.status_code == 403 and code(response) == expected
    again = env.sign_in(env.browser())
    assert again.status_code == 403 and code(again) == expected
    assert "set-cookie" not in again.headers


# ── linking accounts ─────────────────────────────────────────────────────
def test_an_unverified_email_is_refused(env):
    env.clerk.add_user("user_bob", "bob@example.com", verified=False)
    response = env.sign_in(env.browser(), "user_bob", "sess_bob")
    assert response.status_code == 403 and code(response) == "email_unverified"
    assert env.rows("SELECT * FROM users") == [] and "set-cookie" not in response.headers


def test_a_user_unknown_to_clerk_is_refused(env):
    response = env.sign_in(env.browser(), "user_ghost", "sess_ghost")
    assert response.status_code == 403 and code(response) == "email_unverified"


def test_an_account_of_the_same_verified_email_is_linked_and_keeps_its_plan(env):
    existing = env.metadata.get_or_create_user(ALICE)  # arrived through Cloudflare Access: a member
    assert existing["plan"] == "member"
    me = env.sign_in(env.browser()).json()
    assert me["user_id"] == existing["user_hash"] and me["plan"] == "member"


def test_an_email_linked_to_another_clerk_user_is_refused(env):
    env.signed_in()
    env.clerk.add_user("user_mallory", ALICE)
    response = env.sign_in(env.browser(), "user_mallory", "sess_m")
    assert response.status_code == 409 and code(response) == "email_in_use"
    assert len(env.rows("SELECT * FROM user_identities")) == 1


@pytest.mark.parametrize("email", ["anon+sometoken@local", "loadtest-vu-01@loadtest.local"])
def test_internal_addresses_are_never_linked(env, email):
    env.metadata.get_or_create_user(email)
    env.clerk.add_user("user_x", email)
    response = env.sign_in(env.browser(), "user_x", "sess_x")
    assert response.status_code == 409 and code(response) == "email_in_use"
    assert env.rows("SELECT * FROM user_identities") == []


def test_a_known_user_follows_a_changed_email_unless_it_is_taken(env):
    first = env.sign_in(env.browser()).json()
    env.clerk.add_user("user_alice", "alice@new.example.com")
    assert env.sign_in(env.browser()).json() == {**first, "email": "alice@new.example.com"}
    env.metadata.get_or_create_user("taken@example.com")
    env.clerk.add_user("user_alice", "taken@example.com")
    again = env.sign_in(env.browser()).json()
    assert again["user_id"] == first["user_id"] and again["email"] == "alice@new.example.com"


def test_nobody_signs_in_while_the_clerk_api_is_down(env):
    """Without Clerk the session behind a token cannot be checked, so a known user is refused too."""
    assert env.sign_in(env.browser()).status_code == 200
    env.clerk.unavailable = True
    for subject, session_id in (("user_alice", "sess_alice"), ("user_new", "sess_new")):
        response = env.sign_in(env.browser(), subject, session_id)
        assert response.status_code == 503 and code(response) == "login_unavailable"
        assert "set-cookie" not in response.headers


@pytest.mark.parametrize("status", ["revoked", "ended", "removed", "expired", "abandoned", "replaced", "pending"])
def test_a_token_of_a_session_that_is_no_longer_active_is_refused(env, status):
    """A token lives 60 s: one of a session revoked seconds ago must not buy a 12-hour cookie."""
    token = env.clerk.token()
    env.clerk.sessions["sess_alice"] = ClerkSession(user_id="user_alice", status=status)
    response = env.browser().post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401 and code(response) == "signed_out"
    assert "set-cookie" not in response.headers and env.rows("SELECT * FROM auth_sessions") == []


@pytest.mark.parametrize("session", [None, ClerkSession(user_id="user_mallory", status="active")])
def test_a_token_whose_session_clerk_does_not_hold_for_that_user_is_refused(env, session):
    token = env.clerk.token()
    if session is None:
        del env.clerk.sessions["sess_alice"]
    else:
        env.clerk.sessions["sess_alice"] = session
    response = env.browser().post("/api/auth/session", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401 and code(response) == "signed_out"


@pytest.mark.parametrize("change", ["forget", "sign_out"])
def test_a_change_during_a_session_read_is_not_undone_by_the_late_cache_write(env, monkeypatch, change):
    """A block (every session forgotten) or a logout lands while the middleware reads the session's row."""
    browser = env.signed_in()
    token = browser.cookies[constants.AUTH_COOKIE]
    auth_session_service.forget_cached_sessions()
    read_row, entered, release = env.metadata.get_auth_session, threading.Event(), threading.Event()

    def slow_read(token_hash):
        row = read_row(token_hash)
        if not entered.is_set():
            entered.set()
            release.wait(5)
        return row

    monkeypatch.setattr(env.metadata, "get_auth_session", slow_read)

    async def scenario():
        reading = asyncio.create_task(auth_session_service.resolve_session(env.metadata, token))
        await asyncio.to_thread(entered.wait, 5)
        if change == "forget":
            env.metadata.delete_auth_session(auth_session_service.hash_token(token))
            auth_session_service.forget_cached_sessions()
        else:
            await env.service.sign_out(token)
        release.set()
        await reading
        return await auth_session_service.resolve_session(env.metadata, token)

    assert asyncio.run(scenario()) is None


def test_two_first_logins_at_once_make_one_account(env):
    """Two API processes (two stores on one file) exchange the first token of the same user at the same time."""
    other = MetadataStore(str(env.path))
    services = [AuthSessionService(env.metadata), AuthSessionService(other)]
    user = env.clerk.users["user_alice"]
    barrier = threading.Barrier(2)
    results, errors = [], []

    def link(service):
        try:
            barrier.wait()
            results.append(service.link_account("user_alice", user)["user_hash"])
        except Exception as exc:  # noqa: BLE001 - reported below
            errors.append(exc)

    threads = [threading.Thread(target=link, args=(s,)) for s in services]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == [] and len(set(results)) == 1
    assert len(env.rows("SELECT * FROM users")) == 1
    assert len(env.rows("SELECT * FROM user_identities")) == 1


# ── what passes without a session ────────────────────────────────────────
@pytest.mark.parametrize("path", ["/who", "/api/me", "/static/sounds/x.wav", "/project-files/a/b/audio/c.wav",
                                  "/api/publicity", "/api/public-x", "/api/healthzz", "/api/auth/session",
                                  "/api/public/%2e%2e/who", "/API/PUBLIC/who"])
def test_without_a_session_everything_else_is_signed_out(env, path):
    response = env.browser().get(path)
    assert response.status_code == 401 and code(response) == "signed_out"
    assert isinstance(response.json()["detail"], str)


@pytest.mark.parametrize("path", ["/api/healthz", f"{constants.PUBLIC_API_PREFIX}/who"])
def test_the_health_probe_and_public_routes_need_no_session(env, path):
    assert env.browser(origin=None).get(path).status_code == 200


def test_a_clerk_mode_request_never_becomes_anonymous(env):
    browser = env.browser()
    browser.cookies.set(constants.SESSION_COOKIE, "an-old-anonymous-cookie")
    assert browser.get("/who").status_code == 401
    assert env.rows("SELECT * FROM users") == []


def test_a_cloudflare_access_token_is_no_login_in_clerk_mode(env, monkeypatch):
    monkeypatch.setattr(session, "cf_configured", lambda: True)
    monkeypatch.setattr(session, "extract_email", lambda request: ALICE)
    assert env.browser().get("/who").status_code == 401


# ── cross-site requests ──────────────────────────────────────────────────
@pytest.mark.parametrize("origin", [OTHER_ORIGIN, None, "null", f"{ORIGIN}.evil.test", ORIGIN + "/"])
def test_a_state_changing_request_needs_an_allowed_origin(env, origin):
    browser = env.signed_in()
    browser.headers.pop("origin", None)
    if origin:
        browser.headers["origin"] = origin
    response = browser.post("/api/things")
    assert response.status_code == 403 and code(response) == "bad_origin"
    assert browser.get("/who").status_code == 200  # reading needs no Origin


def test_the_allowed_origins_pass(env):
    browser = env.signed_in()
    assert browser.post("/api/things").status_code == 200
    browser.headers["origin"] = "http://localhost:3000"
    assert browser.post("/api/things").status_code == 200


def test_the_exchange_and_logout_need_an_allowed_origin(env):
    browser = env.browser(origin=OTHER_ORIGIN)
    assert code(env.sign_in(browser)) == "bad_origin"
    assert code(browser.post("/api/auth/logout")) == "bad_origin"


def test_public_routes_need_no_origin(env):
    assert env.browser(origin=None).post(f"{constants.PUBLIC_API_PREFIX}/ping").status_code == 200


# ── rate limits ──────────────────────────────────────────────────────────
def test_signed_in_changes_are_limited_per_user_but_autosave_never(env, monkeypatch):
    monkeypatch.setattr(session, "_user_limiter", ClientRateLimiter(2, 1000, 60))
    alice = env.signed_in()
    env.clerk.add_user("user_bob", "bob@example.com")
    bob = env.signed_in("user_bob")
    assert [alice.post("/api/things").status_code for _ in range(3)] == [200, 200, 429]
    assert code(alice.post("/api/things")) == "rate_limited"
    assert all(alice.put("/api/projects/p1/scene").status_code == 200 for _ in range(5))
    assert alice.get("/who").status_code == 200
    assert bob.post("/api/things").status_code == 200


def test_the_exchange_is_limited_per_client(env, monkeypatch):
    monkeypatch.setattr(auth, "_exchange_limiter", ClientRateLimiter(1, 1000, 60))
    assert env.sign_in(env.browser()).status_code == 200
    response = env.sign_in(env.browser())
    assert response.status_code == 429 and code(response) == "rate_limited"


def test_a_class_behind_one_address_can_sign_in_but_one_login_cannot_hammer(env, monkeypatch):
    """300 a minute per address (a school behind one network), 20 per Clerk user once the token verified."""
    assert constants.AUTH_EXCHANGE_RATE_PER_CLIENT == 300 and constants.AUTH_EXCHANGE_RATE_PER_SUBJECT == 20
    monkeypatch.setattr(auth, "_subject_limiter", ClientRateLimiter(2, 1000, 60))
    assert [env.sign_in(env.browser()).status_code for _ in range(3)] == [200, 200, 429]
    env.clerk.add_user("user_bob", "bob@example.com")
    assert env.sign_in(env.browser(), "user_bob").status_code == 200


def test_failed_exchanges_from_one_address_are_limited(env, monkeypatch):
    assert constants.AUTH_EXCHANGE_FAILED_PER_CLIENT == 60
    monkeypatch.setattr(auth, "_failed_limiter", ClientRateLimiter(2, 1000, 60))
    forged = new_rsa_key()
    bad = [env.sign_in(env.browser(), key=forged).status_code for _ in range(2)]
    assert bad == [401, 401]
    refused = env.sign_in(env.browser())  # even a good token, from that address, for the rest of the minute
    assert refused.status_code == 429 and code(refused) == "rate_limited"


def test_no_sign_in_limit_is_shared_by_all_addresses():
    """Before a token is verified nothing counts over all addresses, so a flood from many addresses (or failures, of
    which an attacker makes as many as he likes) never locks anyone else out; after it, per Clerk user only."""
    for limiter in (auth._exchange_limiter, auth._failed_limiter, auth._subject_limiter):
        assert limiter.overall is None
    assert auth._exchange_limiter.per_client == constants.AUTH_EXCHANGE_RATE_PER_CLIENT == 300
    assert auth._failed_limiter.per_client == constants.AUTH_EXCHANGE_FAILED_PER_CLIENT == 60
    assert auth._subject_limiter.per_client == constants.AUTH_EXCHANGE_RATE_PER_SUBJECT == 20
    failed = ClientRateLimiter(per_client=2, overall=None, window_s=60)
    for n in range(5000):
        failed.allow(f"198.51.{n // 256}.{n % 256}")
    assert not failed.full("203.0.113.9") and failed.allow("203.0.113.9")


def test_a_flood_of_failures_from_other_addresses_leaves_a_good_sign_in_alone(env, monkeypatch):
    monkeypatch.setattr(auth, "_failed_limiter", ClientRateLimiter(1, None, 60))
    monkeypatch.setattr(auth, "_exchange_limiter", ClientRateLimiter(1000, None, 60))
    for n in range(50):
        auth._failed_limiter.allow(f"198.51.100.{n}")  # failures of others
    assert env.sign_in(env.browser()).status_code == 200


# ── /api/me and the terms ────────────────────────────────────────────────
def test_me_tells_the_account_but_not_the_space(env):
    browser = env.signed_in()
    me = browser.get("/api/me").json()
    assert me == {"email": ALICE, "user_id": me["user_id"], "display_name": "Alice", "plan": "free",
                  "status": "active", "is_admin": False, "auth_mode": "clerk", "terms_accepted": False,
                  "access_requested": False,
                  "generations": {"used": 0, "limit": constants.FREE_GENERATIONS, "running": False}}
    assert browser.get("/who").json()["session_id"] not in str(me)


def test_the_terms_are_accepted_once(env):
    browser = env.signed_in()
    assert browser.post("/api/auth/accept-terms").status_code == 204
    user_hash = browser.get("/who").json()["user_hash"]
    first = env.metadata.get_user(user_hash)["terms_accepted_at"]
    env.clock[0] += 60
    browser.post("/api/auth/accept-terms")
    assert env.metadata.get_user(user_hash)["terms_accepted_at"] == first
    assert browser.get("/api/me").json()["terms_accepted"] is True


# ── what the frontend reads before anyone signs in ──────────────────────
@pytest.mark.parametrize("mode, key", [("clerk", PUBLISHABLE_KEY), ("cloudflare", None), ("dev", None)])
def test_the_login_setup_is_public_and_never_cached(env, monkeypatch, mode, key):
    monkeypatch.setenv("AUTH_MODE", mode)
    response = env.browser(origin=None).get(f"{constants.PUBLIC_API_PREFIX}/auth-config")
    assert response.status_code == 200
    assert response.json() == {"auth_mode": mode, "clerk_publishable_key": key}
    assert response.headers["cache-control"] == "no-store"
    assert "set-cookie" not in response.headers


def test_the_login_setup_never_tells_a_secret(env):
    body = env.browser(origin=None).get(f"{constants.PUBLIC_API_PREFIX}/auth-config").text
    for name in ("CLERK_SECRET_KEY", "CLERK_WEBHOOK_SECRET", "CLERK_ISSUER"):
        assert os.environ[name] not in body


def test_outside_clerk_mode_there_is_no_exchange(env, monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "dev")
    response = env.sign_in(env.browser())
    assert response.status_code == 404


# ── Clerk is asked again, now and then ──────────────────────────────────
def _until(check, timeout_s: float = 3.0) -> bool:
    import time as _time

    end = _time.monotonic() + timeout_s
    while _time.monotonic() < end:
        if check():
            return True
        _time.sleep(0.02)
    return False


def test_a_session_clerk_ended_is_removed_at_the_next_check(env, monkeypatch):
    asked = []
    fetch = env.clerk.fetch_session

    async def counting(session_id):
        asked.append(session_id)
        return await fetch(session_id)

    monkeypatch.setattr(clerk_service, "fetch_session", counting)
    with env.browser() as browser:
        assert env.sign_in(browser).status_code == 200
        asked.clear()
        env.clerk.sessions["sess_alice"] = ClerkSession(user_id="user_alice", status="revoked")
        assert browser.get("/who").status_code == 200  # checked at sign-in: not asked again so soon
        assert asked == []
        env.clock[0] += constants.AUTH_SESSION_RECHECK_S + 1
        assert browser.get("/who").status_code == 200  # the check runs behind the request, never delaying it
        assert _until(lambda: env.rows("SELECT * FROM auth_sessions") == [])
        assert asked == ["sess_alice"]
        assert browser.get("/who").status_code == 401


def test_while_clerk_is_down_a_check_changes_nothing(env):
    with env.browser() as browser:
        assert env.sign_in(browser).status_code == 200
        env.clerk.unavailable = True
        env.clock[0] += constants.AUTH_SESSION_RECHECK_S + 1
        assert browser.get("/who").status_code == 200
        assert not _until(lambda: env.rows("SELECT * FROM auth_sessions") == [], timeout_s=0.3)
        assert browser.get("/who").status_code == 200


def test_starting_in_another_mode_ends_every_login_session(env):
    assert env.service.note_auth_mode("clerk") == 0
    env.signed_in()
    assert env.service.note_auth_mode("clerk") == 0  # the same mode: nothing ends
    assert len(env.rows("SELECT * FROM auth_sessions")) == 1
    assert env.service.note_auth_mode("cloudflare") == 1
    assert env.rows("SELECT * FROM auth_sessions") == []
    assert env.rows("SELECT value FROM app_settings WHERE key = 'auth_mode'") == [("cloudflare",)]


# ── sign-up rules (utils/email_policy.py, services/network_limits.py) ─────
def test_a_new_account_at_a_throwaway_domain_is_refused_at_the_exchange(env):
    env.clerk.add_user("user_temp", "someone@mailinator.com")
    browser = env.browser()
    response = env.sign_in(browser, "user_temp")
    assert response.status_code == 403 and code(response) == "email_not_allowed"
    assert "permanent email address" in response.json()["detail"]
    assert constants.AUTH_COOKIE not in response.headers.get("set-cookie", "")
    assert env.rows("SELECT email FROM users") == []


def test_a_network_past_its_daily_sign_ups_gets_no_new_account_but_may_sign_in_again(env, monkeypatch):
    monkeypatch.setattr(env.service, "_network", NetworkLimits(env.metadata, secret="s", exempt=(),
                                                               signups_per_day=1))
    env.clerk.add_user("user_bob", "bob@example.com")
    first = env.browser()
    assert env.sign_in(first).status_code == 200
    second = env.sign_in(env.browser(), "user_bob")
    assert second.status_code == 429 and code(second) == "network_signup_limit"
    assert env.rows("SELECT email FROM users") == [(ALICE,)]
    assert env.sign_in(env.browser()).status_code == 200  # alice has an account: not a new one


def test_a_new_account_at_a_member_domain_is_a_member_at_the_exchange(env):
    env.clerk.add_user("user_eth", "student@student.ethz.ch")
    response = env.sign_in(env.browser(), "user_eth")
    assert response.status_code == 200 and response.json()["plan"] == "member"
