"""services/clerk_service.py: only a session token Clerk signed for this app, still valid and complete, names a user;
only a verified primary email counts; only a correctly signed, fresh webhook is believed."""

import asyncio
import time

import httpx
import pytest

from services import clerk_service
from services.clerk_service import user_from_payload, verify_token, verify_webhook
from tests.fixtures.clerk import (
    ISSUER,
    OTHER_ORIGIN,
    WEBHOOK_KEY,
    FakeClerk,
    clerk_user_payload,
    new_rsa_key,
    unsigned_token,
    webhook,
)


@pytest.fixture
def clerk(monkeypatch):
    return FakeClerk().install(monkeypatch)


# ── session tokens ───────────────────────────────────────────────────────
def test_a_valid_token_names_the_user_and_the_session(clerk):
    claims = verify_token(clerk.token("user_alice", "sess_1", fva=[3, -1]))
    assert claims is not None
    assert (claims.subject, claims.session_id, claims.first_factor_age_min) == ("user_alice", "sess_1", 3)


@pytest.mark.parametrize("fva", [[-1, -1], None, "x", []])
def test_an_unknown_login_age_is_minus_one(clerk, fva):
    assert verify_token(clerk.token(fva=fva)).first_factor_age_min == -1


def test_a_token_signed_by_another_key_is_refused(clerk):
    assert verify_token(clerk.token(key=new_rsa_key())) is None


def test_alg_none_is_refused(clerk):
    assert verify_token(unsigned_token(clerk.claims(), "none")) is None


def test_hs256_keyed_with_the_public_key_is_refused(clerk):
    """Algorithm confusion: an HMAC 'signature' made with the published key must not verify."""
    assert verify_token(unsigned_token(clerk.claims(), "HS256", clerk.public_pem())) is None


def test_an_expired_token_is_refused(clerk):
    now = int(time.time())
    assert verify_token(clerk.token(iat=now - 300, nbf=now - 300, exp=now - 60)) is None


def test_a_token_not_yet_valid_is_refused(clerk):
    now = int(time.time())
    assert verify_token(clerk.token(nbf=now + 120, iat=now + 120, exp=now + 300)) is None


@pytest.mark.parametrize("issuer", ["https://clerk.example.test/", "https://evil.example.test", ISSUER.upper()])
def test_another_issuer_is_refused(clerk, issuer):
    assert verify_token(clerk.token(iss=issuer)) is None


@pytest.mark.parametrize("azp", [OTHER_ORIGIN, "", None, "https://app.example.test/"])
def test_a_wrong_or_missing_authorized_party_is_refused(clerk, azp):
    assert verify_token(clerk.token(azp=azp)) is None


def test_a_pending_session_is_refused(clerk):
    assert verify_token(clerk.token(sts="pending")) is None
    assert verify_token(clerk.token(sts="active")) is not None


@pytest.mark.parametrize("claim", ["exp", "nbf", "iat", "sub", "sid", "iss"])
def test_every_required_claim_must_be_there(clerk, claim):
    assert verify_token(clerk.token(**{claim: None})) is None


@pytest.mark.parametrize("subject", ["user_../../x", "admin", "user_a/b", "user_" + "a" * 200])
def test_a_subject_of_an_unexpected_shape_is_refused(clerk, subject):
    assert verify_token(clerk.token(subject)) is None


def test_garbage_is_refused(clerk):
    for token in ("", "abc", "a.b.c", "x" * 20000):
        assert verify_token(token) is None


def test_outside_clerk_mode_nothing_verifies(clerk, monkeypatch):
    monkeypatch.delenv("CLERK_ISSUER")
    assert verify_token(clerk.token()) is None


# ── users ────────────────────────────────────────────────────────────────
def test_the_verified_primary_email_is_the_users_email():
    user = user_from_payload(clerk_user_payload("user_a", "Alice@Example.com"))
    assert user.email == "alice@example.com"
    assert user.display_name == "Alice Liddell"


@pytest.mark.parametrize("status", ["unverified", "expired", ""])
def test_an_unverified_primary_email_is_no_email(status):
    """Another, verified address of the same user does not stand in for the primary one."""
    assert user_from_payload(clerk_user_payload("user_a", "alice@example.com", status=status)).email is None


def _clerk_api(monkeypatch, answer):
    """Clerk's Backend API as an httpx transport; returns the requests it got."""
    requests, real_client = [], httpx.AsyncClient

    def handler(request):
        requests.append(request)
        return answer(request)

    monkeypatch.setenv("CLERK_SECRET_KEY", "sk_test")
    monkeypatch.setattr(clerk_service.httpx, "AsyncClient",
                        lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs))
    return requests


def test_the_session_is_read_from_clerk(monkeypatch):
    requests = _clerk_api(monkeypatch, lambda r: httpx.Response(
        200, json={"id": "sess_1", "user_id": "user_alice", "status": "revoked"}))
    session = asyncio.run(clerk_service.fetch_session("sess_1"))
    assert session == clerk_service.ClerkSession(user_id="user_alice", status="revoked")
    assert not session.active_for("user_alice")
    assert requests[0].url.path == "/v1/sessions/sess_1"
    assert requests[0].headers["authorization"] == "Bearer sk_test"


def test_a_session_clerk_does_not_know_is_none(monkeypatch):
    _clerk_api(monkeypatch, lambda r: httpx.Response(404, json={}))
    assert asyncio.run(clerk_service.fetch_session("sess_1")) is None


@pytest.mark.parametrize("answer", [
    httpx.Response(500, json={}),
    httpx.Response(429, json={}),
    httpx.Response(200, json={"id": "sess_other", "user_id": "user_alice", "status": "active"}),
    httpx.Response(200, json={"id": "sess_1", "status": "active"}),
    httpx.Response(200, text="not json"),
])
def test_an_unexpected_session_answer_means_clerk_is_unavailable(monkeypatch, answer):
    _clerk_api(monkeypatch, lambda r: answer)
    with pytest.raises(clerk_service.ClerkUnavailable):
        asyncio.run(clerk_service.fetch_session("sess_1"))


def test_fetching_refuses_a_session_id_of_another_shape(monkeypatch):
    monkeypatch.setenv("CLERK_SECRET_KEY", "sk_test")
    with pytest.raises(ValueError):
        asyncio.run(clerk_service.fetch_session("../sessions/sess_1"))


def test_fetching_refuses_a_subject_that_is_not_a_clerk_id(monkeypatch):
    monkeypatch.setenv("CLERK_SECRET_KEY", "sk_test")
    with pytest.raises(ValueError):
        asyncio.run(clerk_service.fetch_user("../users/user_x"))
    with pytest.raises(ValueError):
        asyncio.run(clerk_service.delete_user("user_x?y=1"))


# ── webhooks (Svix signatures) ───────────────────────────────────────────
def test_a_signed_event_is_believed(clerk):
    body, headers = webhook("user.updated", {"id": "user_a"})
    assert verify_webhook(headers, body)


def test_one_of_several_signatures_may_match(clerk):
    body, headers = webhook("user.updated", {"id": "user_a"})
    headers["svix-signature"] = f"v1,AAAA v2,BBBB {headers['svix-signature']}"
    assert verify_webhook(headers, body)


def test_a_changed_body_is_refused(clerk):
    body, headers = webhook("user.updated", {"id": "user_a"})
    assert not verify_webhook(headers, body.replace(b"user_a", b"user_b"))


def test_another_secret_is_refused(clerk):
    body, headers = webhook("user.updated", {"id": "user_a"}, key=WEBHOOK_KEY[::-1])
    assert not verify_webhook(headers, body)


@pytest.mark.parametrize("age", [301, -301, 10_000])
def test_a_stale_or_future_timestamp_is_refused(clerk, age):
    body, headers = webhook("user.updated", {"id": "user_a"}, timestamp=int(time.time()) - age)
    assert not verify_webhook(headers, body)


@pytest.mark.parametrize("missing", ["svix-id", "svix-timestamp", "svix-signature"])
def test_a_missing_header_is_refused(clerk, missing):
    body, headers = webhook("user.updated", {"id": "user_a"})
    del headers[missing]
    assert not verify_webhook(headers, body)


def test_the_signature_of_another_message_id_is_refused(clerk):
    body, headers = webhook("user.updated", {"id": "user_a"})
    headers["svix-id"] = "msg_other"
    assert not verify_webhook(headers, body)
