"""Administration (routers/admin.py, services/admin_service.py), access requests and reports of shared projects.

Only an administrator (ADMIN_EMAILS, and in clerk mode also a valid Cloudflare Access login when Access is configured)
reaches /api/admin: anyone else gets the 404 of a path that has no route. A change takes effect on the next request,
is written to admin_log, and an administrator cannot block or demote their own account.
"""

import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from config.constants import (
    ADMIN_USERS_PAGE_SIZE,
    FREE_GENERATIONS_PER_DAY_ALL,
    JOB_STATUS_CANCELLED,
    JOB_STATUS_QUEUED,
    JOB_STATUS_RUNNING,
    JOB_TYPE_SOUND,
    PLAN_FREE,
    PLAN_MEMBER,
    SHARE_REPORTS_OPEN_PER_SHARE_MAX,
)
from routers import share
from services import access_service
from services.job_store import job_key
from services.plan_service import Account
from services.rate_limiter import ClientRateLimiter
from tests.fixtures.accounts_app import AccountsApp

ADMIN_ROUTES = (
    ("GET", "/api/admin/overview"),
    ("GET", "/api/admin/users"),
    ("PATCH", "/api/admin/users/1"),
    ("GET", "/api/admin/reports"),
    ("POST", "/api/admin/reports/1/close"),
)


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(share, "_report_limiter", ClientRateLimiter(10_000, 100_000, 3600))
    return AccountsApp(tmp_path, monkeypatch)


def code(response) -> str:
    return response.json().get("code")


def not_found_like_an_unknown_route(client: TestClient, method: str, path: str) -> None:
    response = client.request(method, path, json={})
    unknown = client.request(method, "/api/admin/no-such-route", json={})
    assert (response.status_code, response.json()) == (unknown.status_code, unknown.json())
    assert response.status_code in (401, 404)


# ── who may ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
def test_every_admin_route_is_a_404_for_free_and_member_accounts(env, method, path):
    not_found_like_an_unknown_route(env.browser("alice"), method, path)
    not_found_like_an_unknown_route(env.member("mia"), method, path)
    assert env.browser("alice").request(method, path, json={}).status_code == 404


@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
def test_every_admin_route_tells_an_anonymous_caller_nothing_more_than_an_unknown_route(env, method, path):
    not_found_like_an_unknown_route(env.anonymous(), method, path)


@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
def test_an_admin_email_without_the_access_login_is_refused_when_access_is_configured(env, monkeypatch, method,
                                                                                         path):
    root = env.browser("root")
    assert root.get("/api/admin/overview").status_code == 200
    monkeypatch.setattr(access_service, "cf_configured", lambda: True)
    monkeypatch.setattr(access_service, "extract_email", lambda request: None)
    assert root.request(method, path, json={}).status_code == 404
    monkeypatch.setattr(access_service, "extract_email", lambda request: "root@example.com")
    assert root.get("/api/admin/overview").status_code == 200


def test_every_admin_route_is_in_the_access_table_as_admin():
    from config.access_policy import ROUTE_ACCESS, Level
    admin_entries = {key for key, rule in ROUTE_ACCESS.items() if key[1].startswith("/api/admin")}
    assert admin_entries == set(ADMIN_ROUTES) - {("PATCH", "/api/admin/users/1"), ("POST", "/api/admin/reports/1/close")} \
        | {("PATCH", "/api/admin/users/{user_id}"), ("POST", "/api/admin/reports/{report_id}/close")}
    assert all(ROUTE_ACCESS[key].level is Level.ADMIN for key in admin_entries)


# ── overview ─────────────────────────────────────────────────────────────
def test_the_overview_counts_real_accounts_and_todays_use(env):
    root = env.browser("root")
    env.browser("alice")
    env.member("mia")
    env.metadata.get_or_create_user("anon+xyz@local")  # an anonymous browser: not counted
    env.metadata.get_or_create_user("loadtest-vu-01@loadtest.local")
    day = time.strftime("%Y-%m-%d", time.gmtime())
    alice = env.user("alice")["user_hash"]
    env.metadata.add_daily_usage(day, alice, "generation_starts", 2)
    env.metadata.add_daily_usage(day, alice, "clips", 7)
    env.metadata.add_daily_usage(day, env.user("mia")["user_hash"], "speech_lines", 3)
    env.metadata.add_daily_usage(day, "all", "free_generation_starts", 2)  # not a user
    env.sessions.set_user_status(alice, "blocked")
    body = root.get("/api/admin/overview").json()
    assert body == {
        "users": {"total": 3, "free": 2, "member": 1, "blocked": 1},
        "today": {"generations": 2, "sound_clips": 7, "speech_lines": 3, "signups": 3},
        "free_generations_per_day": FREE_GENERATIONS_PER_DAY_ALL,
    }


# ── users ────────────────────────────────────────────────────────────────
def test_the_user_list_shows_what_the_admin_needs_and_never_the_space_id(env):
    root = env.browser("root")
    env.browser("alice")
    env.project("alice")
    env.credits.reserve(Account(user_hash=env.user("alice")["user_hash"], plan=PLAN_FREE))
    page = root.get("/api/admin/users").json()
    alice = next(u for u in page["users"] if u["email"] == "alice@example.com")
    assert set(alice) == {"user_id", "email", "display_name", "plan", "status", "extra_generations",
                          "generations_used", "projects", "created_at", "access_request"}
    assert alice["user_id"] == env.user("alice")["user_hash"] and alice["projects"] == 1
    assert alice["generations_used"] == 1
    assert alice["plan"] == PLAN_FREE and alice["access_request"] is None
    assert env.user("alice")["space_id"] not in json.dumps(page)


def test_open_access_requests_come_first_then_the_newest(env):
    root = env.browser("root")
    for name in ("ann", "bob", "cid"):
        env.browser(name)
    for n, name in enumerate(("root", "ann", "bob", "cid")):
        env.rows_write("UPDATE users SET created_at = ? WHERE email = ?",
                       (f"2026-12-16T10:00:0{n}+00:00", f"{name}@example.com"))
    assert env.browser("ann").post("/api/access-request", json={"message": "I teach acoustics"}).status_code == 204
    users = root.get("/api/admin/users").json()["users"]
    assert [u["email"] for u in users] == ["ann@example.com", "cid@example.com", "bob@example.com",
                                           "root@example.com"]
    assert users[0]["access_request"] == "I teach acoustics"


def test_paging_with_equal_timestamps_returns_every_user_once(env, monkeypatch):
    root = env.browser("root")
    for n in range(ADMIN_USERS_PAGE_SIZE + 7):
        env.metadata.get_or_create_user(f"user{n:03d}@example.com")
    env.rows_write("UPDATE users SET created_at = '2026-12-16T10:00:00+00:00'")
    seen, cursor, pages = [], None, 0
    while True:
        url = "/api/admin/users" + (f"?cursor={cursor}" if cursor else "")
        body = root.get(url).json()
        pages += 1
        assert len(body["users"]) <= ADMIN_USERS_PAGE_SIZE
        seen += [u["user_id"] for u in body["users"]]
        cursor = body["next_cursor"]
        if not cursor:
            break
    assert pages == 2
    assert len(seen) == len(set(seen)) == ADMIN_USERS_PAGE_SIZE + 8  # the root account too


@pytest.mark.parametrize("cursor", ["x", "e30", "bm90IGpzb24", "W10", "WzEsMiwzXQ", "A" * 600])
def test_a_malformed_cursor_is_a_400(env, cursor):
    response = env.browser("root").get(f"/api/admin/users?cursor={cursor}")
    assert response.status_code == 400 and code(response) == "bad_cursor"


def test_the_search_matches_email_or_name_with_like_wildcards_taken_literally(env):
    root = env.browser("root")
    env.metadata.get_or_create_user("a_b@example.com", "Plain")
    env.metadata.get_or_create_user("axb@example.com", "100% Sure")
    env.metadata.get_or_create_user("other@example.com", "Someone")

    def found(q):
        return sorted(u["email"] for u in root.get("/api/admin/users", params={"q": q}).json()["users"])

    assert found("a_b") == ["a_b@example.com"]
    assert found("100%") == ["axb@example.com"]
    assert found("SOMEONE") == ["other@example.com"]
    assert found("%") == ["axb@example.com"]


# ── changing an account ──────────────────────────────────────────────────
def test_granting_generations_and_the_member_plan_take_effect_on_the_next_request(env):
    root = env.browser("root")
    alice = env.browser("alice")
    alice.post("/api/access-request", json={"message": "please"})
    user_id = env.user("alice")["user_hash"]
    response = root.patch(f"/api/admin/users/{user_id}", json={"extra_generations": 5})
    assert response.status_code == 200 and response.json()["extra_generations"] == 5
    assert alice.get("/api/me").json()["generations"]["limit"] == 3 + 5
    changed = root.patch(f"/api/admin/users/{user_id}", json={"plan": PLAN_MEMBER}).json()
    assert changed["plan"] == PLAN_MEMBER and changed["access_request"] is None  # cleared
    assert alice.get("/api/me").json()["plan"] == PLAN_MEMBER
    assert env.rows("SELECT COUNT(*) FROM access_requests") == [(0,)]


def test_the_routes_hand_the_emails_to_the_notification_service(env, monkeypatch):
    """The wording and the rules of the emails are in test_email_service.py; here: who calls it, with whom."""
    told: list[tuple] = []
    monkeypatch.setattr(env.admin, "_notifications", SimpleNamespace(
        became_member=lambda user_hash: told.append(("member", user_hash)),
        access_requested=lambda user_hash, message: told.append(("request", user_hash, message))))
    root, alice = env.browser("root"), env.browser("alice")
    user_id = env.user("alice")["user_hash"]
    alice.post("/api/access-request", json={"message": "please"})
    alice.post("/api/access-request", json={"message": "please"})  # the same text: nobody is told again
    root.patch(f"/api/admin/users/{user_id}", json={"extra_generations": 2})
    root.patch(f"/api/admin/users/{user_id}", json={"plan": PLAN_MEMBER})
    root.patch(f"/api/admin/users/{user_id}", json={"plan": PLAN_MEMBER})  # already a member
    assert told == [("request", user_id, "please"), ("member", user_id)]


@pytest.mark.parametrize("change", [{"plan": "gold"}, {"status": "deleting"}, {"extra_generations": 1001},
                                    {"extra_generations": -1}, {"email": "x@example.com"}])
def test_a_change_out_of_range_is_refused(env, change):
    root = env.browser("root")
    env.browser("alice")
    assert root.patch(f"/api/admin/users/{env.user('alice')['user_hash']}", json=change).status_code == 422


def test_an_unknown_user_is_a_404(env):
    assert env.browser("root").patch("/api/admin/users/" + "0" * 64, json={"plan": "member"}).status_code == 404


@pytest.mark.parametrize("change", [{"status": "blocked"}, {"plan": PLAN_FREE}])
def test_an_admin_cannot_block_or_demote_their_own_account(env, change):
    root = env.browser("root")
    response = root.patch(f"/api/admin/users/{env.user('root')['user_hash']}", json=change)
    assert response.status_code == 409 and code(response) == "own_account"
    assert root.get("/api/admin/overview").status_code == 200


def test_an_account_being_deleted_cannot_be_changed(env):
    root = env.browser("root")
    env.browser("alice")
    user_id = env.user("alice")["user_hash"]
    env.sessions.mark_for_deletion(user_id)
    response = root.patch(f"/api/admin/users/{user_id}", json={"status": "active"})
    assert response.status_code == 409 and code(response) == "deleting"


def test_blocking_takes_effect_at_once_hides_shares_and_cancels_queued_jobs(env):
    root = env.browser("root")
    alice = env.browser("alice")
    _, share_id = env.shared("alice")
    visitor = env.anonymous()
    assert visitor.get(f"/api/public/share/{share_id}").status_code == 200
    space = env.user("alice")["space_id"]
    queued = env.redis(env.jobs.enqueue(JOB_TYPE_SOUND, space, {}))
    other = env.redis(env.jobs.enqueue(JOB_TYPE_SOUND, "f" * 32, {}))
    user_id = env.user("alice")["user_hash"]

    assert root.patch(f"/api/admin/users/{user_id}", json={"status": "blocked"}).json()["status"] == "blocked"
    response = alice.get("/api/me")
    assert response.status_code == 403 and code(response) == "blocked"
    assert visitor.get(f"/api/public/share/{share_id}").status_code == 404
    assert env.redis(env.jobs.get(queued)).status == JOB_STATUS_CANCELLED
    assert env.redis(env.jobs.get(other)).status == JOB_STATUS_QUEUED

    root.patch(f"/api/admin/users/{user_id}", json={"status": "active"})
    assert alice.get("/api/me").status_code == 200
    assert visitor.get(f"/api/public/share/{share_id}").status_code == 200


def test_blocking_stops_a_running_job_too(env):
    root = env.browser("root")
    env.browser("alice")
    space = env.user("alice")["space_id"]
    job_id = env.redis(env.jobs.enqueue(JOB_TYPE_SOUND, space, {}))
    env.redis(env.jobs.redis.hset(job_key(job_id), "status", JOB_STATUS_RUNNING))
    root.patch(f"/api/admin/users/{env.user('alice')['user_hash']}", json={"status": "blocked"})
    assert env.redis(env.jobs.redis.hget(job_key(job_id), "cancel_requested")) == "1"  # its worker stops it


def test_every_change_is_written_to_the_admin_log(env):
    root = env.browser("root")
    env.browser("alice")
    user_id = env.user("alice")["user_hash"]
    root.patch(f"/api/admin/users/{user_id}", json={"plan": PLAN_MEMBER, "extra_generations": 2})
    root.patch(f"/api/admin/users/{user_id}", json={"plan": PLAN_MEMBER})  # no change: nothing logged
    log = env.rows("SELECT admin_hash, action, target, old_value, new_value FROM admin_log ORDER BY id")
    admin_hash = env.user("root")["user_hash"]
    assert log == [(admin_hash, "plan", user_id, PLAN_FREE, PLAN_MEMBER),
                   (admin_hash, "extra_generations", user_id, "0", "2")]


# ── cloudflare mode ──────────────────────────────────────────────────────
def test_the_admin_routes_and_blocking_work_in_cloudflare_mode(env, monkeypatch):
    import middleware.session as session

    monkeypatch.setenv("AUTH_MODE", "cloudflare")
    monkeypatch.setattr(session, "cf_configured", lambda: True)
    monkeypatch.setattr(session, "extract_email", lambda request: request.headers.get("x-test-email"))

    def as_(email):
        return TestClient(env.app, base_url="https://testserver", headers={"x-test-email": email})

    root, bob = as_("root@example.com"), as_("bob@example.com")
    assert bob.get("/api/me").json()["plan"] == PLAN_MEMBER
    assert bob.get("/api/admin/overview").status_code == 404
    user_id = env.metadata.get_user_by_email("bob@example.com")["user_hash"]
    assert root.patch(f"/api/admin/users/{user_id}", json={"status": "blocked"}).status_code == 200
    response = bob.get("/api/me")
    assert response.status_code == 403 and code(response) == "blocked"


# ── access requests ──────────────────────────────────────────────────────
def test_an_access_request_is_stored_once_per_user(env):
    alice = env.browser("alice")
    assert alice.post("/api/access-request", json={"message": "first"}).status_code == 204
    assert alice.post("/api/access-request", json={"message": "second"}).status_code == 204
    assert env.rows("SELECT message FROM access_requests") == [("second",)]
    assert alice.post("/api/access-request", json={"message": "x" * 1001}).status_code == 422


def test_me_tells_a_free_account_that_its_request_is_open(env):
    alice = env.browser("alice")
    assert alice.get("/api/me").json()["access_requested"] is False
    alice.post("/api/access-request", json={"message": "please"})
    assert alice.get("/api/me").json()["access_requested"] is True
    env.browser("root").patch(f"/api/admin/users/{env.user('alice')['user_hash']}", json={"plan": PLAN_MEMBER})
    assert alice.get("/api/me").json()["access_requested"] is False  # granted: the request is gone


def test_me_never_reports_a_request_for_a_member(env):
    mia = env.member("mia")
    env.metadata.upsert_access_request(env.user("mia")["user_hash"], "left over")
    assert mia.get("/api/me").json()["access_requested"] is False


def test_a_member_has_nothing_to_request(env):
    assert env.member("mia").post("/api/access-request", json={"message": "hi"}).status_code == 204
    assert env.rows("SELECT COUNT(*) FROM access_requests") == [(0,)]


# ── reports of shared projects ───────────────────────────────────────────
def test_a_visitor_reports_a_live_share_and_nothing_about_them_is_stored(env):
    _, share_id = env.shared("alice")
    visitor = env.anonymous()
    response = visitor.post(f"/api/public/share/{share_id}/report", json={"reason": "privacy", "details": "my face"},
                            headers={"x-forwarded-for": "203.0.113.9"})
    assert response.status_code == 204
    assert env.rows("SELECT share_id, reason, details, status FROM share_reports") == [
        (share_id, "privacy", "my face", "open")]
    assert "203.0.113" not in str(env.rows("SELECT * FROM share_reports"))


@pytest.mark.parametrize("body", [{"reason": "spam"}, {"reason": "other", "details": "x" * 1001}, {},
                                  {"reason": "other", "ip": "1.2.3.4"}])
def test_a_malformed_report_is_a_422(env, body):
    _, share_id = env.shared("alice")
    assert env.anonymous().post(f"/api/public/share/{share_id}/report", json=body).status_code == 422


def test_a_report_body_above_the_cap_is_refused_before_it_is_parsed(env):
    _, share_id = env.shared("alice")
    response = env.anonymous().post(f"/api/public/share/{share_id}/report",
                                    content=b'{"reason": "other", "details": "' + b"x" * 20_000 + b'"}',
                                    headers={"content-type": "application/json"})
    assert response.status_code == 413


def test_an_unknown_or_revoked_share_cannot_be_reported(env):
    project_id, share_id = env.shared("alice")
    visitor = env.anonymous()
    assert visitor.post("/api/public/share/nope/report", json={"reason": "other"}).status_code == 404
    env.browser("alice").delete(f"/api/projects/{project_id}/share")
    assert visitor.post(f"/api/public/share/{share_id}/report", json={"reason": "other"}).status_code == 404
    assert env.rows("SELECT COUNT(*) FROM share_reports") == [(0,)]


def test_reports_are_limited_per_address_and_in_total(env, monkeypatch):
    monkeypatch.setattr(share, "_report_limiter", ClientRateLimiter(5, 7, 3600))
    monkeypatch.setattr(share, "client_ip", lambda request: request.headers["x-test-ip"])
    _, share_id = env.shared("alice")

    def report(ip):
        return env.anonymous().post(f"/api/public/share/{share_id}/report", json={"reason": "other"},
                                    headers={"x-test-ip": ip})

    assert [report("198.51.100.1").status_code for _ in range(6)] == [204] * 5 + [429]
    assert code(report("198.51.100.1")) == "rate_limited"
    assert [report("198.51.100.2").status_code for _ in range(3)] == [204, 204, 429]  # 7 in total


def test_a_share_keeps_at_most_the_open_reports_it_may_have(env):
    _, share_id = env.shared("alice")
    visitor = env.anonymous()
    for _ in range(SHARE_REPORTS_OPEN_PER_SHARE_MAX + 3):
        assert visitor.post(f"/api/public/share/{share_id}/report", json={"reason": "other"}).status_code == 204
    assert env.rows("SELECT COUNT(*) FROM share_reports") == [(SHARE_REPORTS_OPEN_PER_SHARE_MAX,)]


def test_the_admin_sees_reports_open_first_and_closes_one(env):
    root = env.browser("root")
    _, share_id = env.shared("alice", "Lobby")
    visitor = env.anonymous()
    visitor.post(f"/api/public/share/{share_id}/report", json={"reason": "copyright", "details": "my song"})
    visitor.post(f"/api/public/share/{share_id}/report", json={"reason": "other"})
    reports = root.get("/api/admin/reports").json()["reports"]
    assert [r["status"] for r in reports] == ["open", "open"]
    first = reports[0]
    assert set(first) == {"id", "share_id", "project_name", "reason", "details", "created_at", "status",
                          "share_active"}
    assert first["project_name"] == "Lobby" and first["share_active"] is True
    assert root.post(f"/api/admin/reports/{first['id']}/close", json={"revoke_share": False}).status_code == 204
    reports = root.get("/api/admin/reports").json()["reports"]
    assert [r["status"] for r in reports] == ["open", "closed"] and reports[1]["share_active"] is True
    assert visitor.get(f"/api/public/share/{share_id}").status_code == 200


def test_closing_a_report_with_revoke_stops_the_share_and_its_recreation(env):
    root = env.browser("root")
    project_id, share_id = env.shared("alice")
    visitor = env.anonymous()
    visitor.post(f"/api/public/share/{share_id}/report", json={"reason": "illegal"})
    report_id = root.get("/api/admin/reports").json()["reports"][0]["id"]
    assert root.post(f"/api/admin/reports/{report_id}/close", json={"revoke_share": True}).status_code == 204
    assert visitor.get(f"/api/public/share/{share_id}").status_code == 404
    assert root.get("/api/admin/reports").json()["reports"][0]["share_active"] is False
    alice = env.browser("alice")
    for response in (alice.post(f"/api/projects/{project_id}/share"),
                     alice.post(f"/api/projects/{project_id}/share/regenerate")):
        assert response.status_code == 403 and code(response) == "share_blocked"
    log = env.rows("SELECT action, target FROM admin_log ORDER BY id")
    assert log == [("close_report", report_id), ("revoke_share", share_id)]


def test_closing_an_unknown_report_is_a_404(env):
    assert env.browser("root").post("/api/admin/reports/nope/close", json={}).status_code == 404
