"""POST /api/webhooks/clerk: signed Clerk events change accounts and end sessions; anything else changes nothing."""

import time

import pytest

from config import constants
from routers import clerk_webhooks
from services.rate_limiter import ClientRateLimiter
from tests.fixtures.clerk import clerk_user_payload, webhook
from tests.test_auth_sessions import ALICE, Env, code


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(clerk_webhooks, "_limiter", ClientRateLimiter(1000, 100_000, 60))
    return Env(tmp_path / "app.db", monkeypatch)


def send(env, event_type, data, **kwargs):
    body, headers = webhook(event_type, data, **kwargs)
    return env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)


def test_a_revoked_clerk_session_ends_ours_on_the_next_request(env):
    browser = env.signed_in()
    assert browser.get("/who").status_code == 200
    for event in ("session.revoked", "session.ended", "session.removed"):
        assert send(env, event, {"id": "sess_alice", "user_id": "user_alice"}).status_code == 204
    assert browser.get("/who").status_code == 401
    assert env.rows("SELECT * FROM auth_sessions") == []


def test_ending_one_clerk_session_keeps_the_others(env):
    env.signed_in()
    phone = env.browser()
    env.sign_in(phone, session_id="sess_phone")
    send(env, "session.revoked", {"id": "sess_alice"})
    assert phone.get("/who").status_code == 200


def test_a_deleted_clerk_user_is_marked_deleting_and_signed_out(env):
    browser = env.signed_in()
    user_hash = browser.get("/who").json()["user_hash"]
    assert send(env, "user.deleted", {"id": "user_alice", "deleted": True}).status_code == 204
    assert env.metadata.get_user(user_hash)["status"] == "deleting"
    assert browser.get("/who").status_code == 401
    assert code(env.sign_in(env.browser())) == "deleting"


def test_an_updated_user_gets_the_new_verified_email_and_name(env):
    """What Clerk holds now counts, fetched from Clerk; the event only says that something changed."""
    user_hash = env.signed_in().get("/who").json()["user_hash"]
    env.clerk.add_user("user_alice", "alice@new.example.com", name="Al Ice")
    send(env, "user.updated", clerk_user_payload("user_alice", "alice@new.example.com", first="Al", last="Ice"))
    user = env.metadata.get_user(user_hash)
    assert (user["email"], user["display_name"]) == ("alice@new.example.com", "Al Ice")
    env.clerk.add_user("user_alice", "unverified@example.com", verified=False)
    send(env, "user.updated", clerk_user_payload("user_alice", "unverified@example.com", status="unverified"))
    assert env.metadata.get_user(user_hash)["email"] == "alice@new.example.com"


def test_an_updated_user_is_read_from_clerk_not_from_the_event(env):
    user_hash = env.signed_in().get("/who").json()["user_hash"]
    assert send(env, "user.updated", clerk_user_payload("user_alice", "mallory@example.com")).status_code == 204
    assert env.metadata.get_user(user_hash)["email"] == ALICE  # Clerk still says alice


def test_while_clerk_is_down_an_update_answers_503_so_that_svix_retries(env):
    user_hash = env.signed_in().get("/who").json()["user_hash"]
    env.clerk.add_user("user_alice", "alice@new.example.com")
    env.clerk.unavailable = True
    body, headers = webhook("user.updated", clerk_user_payload("user_alice", "alice@new.example.com"))
    first = env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)
    assert first.status_code == 503
    env.clerk.unavailable = False
    retry = env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)
    assert retry.status_code == 204  # the failed delivery was not remembered as done
    assert env.metadata.get_user(user_hash)["email"] == "alice@new.example.com"


def test_a_delivery_already_processed_is_acknowledged_without_running_again(env, monkeypatch):
    calls = []
    original = env.service.handle_clerk_event

    async def spy(event_type, data):
        calls.append(event_type)
        await original(event_type, data)

    monkeypatch.setattr(env.service, "handle_clerk_event", spy)
    body, headers = webhook("session.revoked", {"id": "sess_alice"})
    for _ in range(3):
        response = env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)
        assert response.status_code == 204
    assert calls == ["session.revoked"]


def test_processed_deliveries_are_remembered_for_a_bounded_time_and_number(monkeypatch):
    now = [0.0]
    seen = clerk_webhooks._Deliveries(max_entries=3, keep_s=10.0, clock=lambda: now[0])
    for msg in ("a", "b", "c", "d"):
        seen.done(msg)
    assert not seen.processed("a") and seen.processed("d")
    now[0] = 11.0
    assert not seen.processed("d")
    assert constants.CLERK_WEBHOOK_SEEN_KEEP_S == 2 * constants.CLERK_WEBHOOK_TOLERANCE_S


def test_events_of_unknown_users_and_of_unknown_types_change_nothing(env):
    before = env.rows("SELECT * FROM users")
    assert send(env, "user.updated", clerk_user_payload("user_nobody", ALICE)).status_code == 204
    assert send(env, "organization.created", {"id": "org_1"}).status_code == 204
    assert env.rows("SELECT * FROM users") == before


def test_a_replayed_event_changes_nothing_more(env):
    browser = env.signed_in()
    body, headers = webhook("user.deleted", {"id": "user_alice", "deleted": True})
    for _ in range(2):
        response = env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)
        assert response.status_code == 204
    assert browser.get("/who").status_code == 401


@pytest.mark.parametrize("change", ["signature", "stale", "body"])
def test_an_unsigned_stale_or_altered_event_is_refused(env, change):
    browser = env.signed_in()
    body, headers = webhook("session.revoked", {"id": "sess_alice"},
                            timestamp=int(time.time()) - 3600 if change == "stale" else None)
    if change == "signature":
        headers["svix-signature"] = "v1,bm90IGEgc2lnbmF0dXJl"
    if change == "body":
        body = body.replace(b"sess_alice", b"sess_alicf")
    response = env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)
    assert response.status_code == 400 and code(response) == "bad_signature"
    assert browser.get("/who").status_code == 200


def test_an_oversized_body_is_refused_before_it_is_read_whole(env):
    big = b'{"type": "user.updated", "data": {"pad": "' + b"x" * constants.CLERK_WEBHOOK_MAX_BYTES + b'"}}'
    body, headers = webhook("user.updated", {}, body=big)
    response = env.browser(origin=None).post(constants.CLERK_WEBHOOK_PATH, content=body, headers=headers)
    assert response.status_code == 413 and code(response) == "too_large"


def test_the_webhook_is_rate_limited(env, monkeypatch):
    monkeypatch.setattr(clerk_webhooks, "_limiter", ClientRateLimiter(1, 1000, 60))
    assert send(env, "organization.created", {}).status_code == 204
    response = send(env, "organization.created", {})
    assert response.status_code == 429 and code(response) == "rate_limited"


def test_the_route_exists_only_in_clerk_mode(env, monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "dev")
    assert send(env, "user.deleted", {"id": "user_alice"}).status_code == 404
