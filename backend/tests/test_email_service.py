"""Email through Resend (services/email_service.py) and the two emails of the accounts
(services/notification_service.py): an access request to the administrators, a full account to its user.

The HTTP call is always a fake: Resend is never reached. Sending runs in the background in production; here the
background runner is a plain call so a test sees the result at once.
"""

import asyncio
import logging
import sqlite3
from datetime import datetime, timezone
from typing import Optional

import httpx
import pytest

from config.constants import (
    ACCESS_REQUEST_NOTIFY_INTERVAL_S,
    ADMIN_EMAILS_ENV,
    CONTACT_EMAIL,
    EMAIL_FROM_DEFAULT,
    EMAIL_FROM_ENV,
    EMAIL_TIMEOUT_S,
    PLAN_FREE,
    PLAN_MEMBER,
    RESEND_API_KEY_ENV,
    RESEND_API_URL,
    SITE_URL_DEFAULT,
    SITE_URL_ENV,
    USER_STATUS_ACTIVE,
    USER_STATUS_BLOCKED,
)
from models.schemas import AdminUserChange
from services.admin_service import AdminService
from services.email_service import EmailService
from services.metadata_store import MetadataStore
from services.notification_service import NotificationService, _format_time

KEY = "re_test_secret_key_123"
ADMINS = ("root@example.com", "second@example.com")
START = datetime(2026, 12, 17, 10, 3, tzinfo=timezone.utc).timestamp()


class FakeResend:
    """Stands in for ``httpx.post``: records the calls, answers with ``status`` or raises ``error``."""

    def __init__(self, status: int = 200, error: Optional[Exception] = None) -> None:
        self.calls: list[dict] = []
        self.status = status
        self.error = error

    def __call__(self, url, *, json, headers, timeout):
        self.calls.append({"url": url, "json": json, "headers": headers, "timeout": timeout})
        if self.error is not None:
            raise self.error
        return httpx.Response(self.status, request=httpx.Request("POST", url))


class NoJobs:
    async def cancel_space_jobs(self, space_id, running=False):
        return 0


def now_inline(job) -> None:
    job()


def email_service(resend: FakeResend) -> EmailService:
    return EmailService(post=resend, run=now_inline)


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv(RESEND_API_KEY_ENV, KEY)
    monkeypatch.setenv(ADMIN_EMAILS_ENV, ",".join(ADMINS))
    monkeypatch.delenv(EMAIL_FROM_ENV, raising=False)
    monkeypatch.delenv(SITE_URL_ENV, raising=False)


class Env:
    """A database, the fake Resend, a clock the test moves, and the admin service wired to them."""

    def __init__(self, tmp_path) -> None:
        self.store = MetadataStore(str(tmp_path / "app.db"))
        self.store.init_db()
        self.resend = FakeResend()
        self.now = START
        self.notifications = NotificationService(email_service(self.resend), self.store, clock=lambda: self.now)
        self.admin = AdminService(self.store, NoJobs(), clock=lambda: self.now, notifications=self.notifications)
        self.root = self.store.get_or_create_user("root@example.com", plan=PLAN_MEMBER)

    def user(self, email: str = "alice@example.com", name: Optional[str] = "Alice", plan: str = PLAN_FREE) -> dict:
        return self.store.get_or_create_user(email, name, plan=plan)

    def ask(self, user: dict, message: str, plan: str = PLAN_FREE) -> None:
        self.admin.request_access(user["user_hash"], plan, message)

    def patch(self, user: dict, **change) -> None:
        asyncio.run(self.admin.update_user(self.root["user_hash"], user["user_hash"], AdminUserChange(**change)))

    @property
    def sent(self) -> list[dict]:
        return [call["json"] for call in self.resend.calls]


@pytest.fixture
def env(tmp_path, request):
    request.getfixturevalue("configured")  # sets the environment; no value is used
    return Env(tmp_path)


# ── the service ──────────────────────────────────────────────────────────
def test_without_a_key_nothing_is_sent_and_the_service_says_so_once(monkeypatch, caplog):
    monkeypatch.delenv(RESEND_API_KEY_ENV, raising=False)
    resend = FakeResend()
    with caplog.at_level(logging.INFO, logger="services.email_service"):
        service = email_service(resend)
        service.send(["a@example.com"], "Subject", "Body")
        service.send(["a@example.com"], "Subject", "Body")
    assert not service.enabled and resend.calls == []
    assert len([r for r in caplog.records if r.levelno == logging.INFO and "RESEND_API_KEY" in r.getMessage()]) == 1


@pytest.mark.usefixtures("configured")
def test_a_send_posts_plain_text_to_resend_with_the_key():
    resend = FakeResend()
    email_service(resend).send(["a@example.com", "b@example.com"], "Hello", "Plain body", reply_to="u@example.com")
    (call,) = resend.calls
    assert call["url"] == RESEND_API_URL == "https://api.resend.com/emails"
    assert call["headers"]["Authorization"] == f"Bearer {KEY}"
    assert call["json"] == {"from": EMAIL_FROM_DEFAULT, "to": ["a@example.com", "b@example.com"],
                            "subject": "Hello", "text": "Plain body", "reply_to": "u@example.com"}
    assert call["timeout"] == EMAIL_TIMEOUT_S


@pytest.mark.usefixtures("configured")
def test_the_sender_comes_from_the_environment_and_reply_to_is_left_out_when_unset(monkeypatch):
    monkeypatch.setenv(EMAIL_FROM_ENV, "Studio <hello@example.org>")
    resend = FakeResend()
    email_service(resend).send(["a@example.com"], "Hello", "Body")
    assert resend.calls[0]["json"]["from"] == "Studio <hello@example.org>"
    assert "reply_to" not in resend.calls[0]["json"]
    assert not {"html", "tracking", "open_tracking", "click_tracking"} & set(resend.calls[0]["json"])


@pytest.mark.usefixtures("configured")
def test_without_recipients_nothing_is_sent():
    resend = FakeResend()
    email_service(resend).send([], "Hello", "Body")
    assert resend.calls == []


@pytest.mark.usefixtures("configured")
def test_the_send_does_not_run_on_the_callers_thread():
    resend, queued = FakeResend(), []
    service = EmailService(post=resend, run=queued.append)
    service.send(["a@example.com"], "Hello", "Body")
    assert resend.calls == [] and len(queued) == 1  # handed to the background runner, not called
    queued[0]()
    assert len(resend.calls) == 1


@pytest.mark.parametrize("failure", [
    FakeResend(status=500), FakeResend(status=403), FakeResend(error=httpx.ConnectTimeout("timed out")),
    FakeResend(error=httpx.ConnectError(f"cannot reach https://api.resend.com with {KEY}")),
])
@pytest.mark.usefixtures("configured")
def test_a_failed_send_never_raises_and_the_log_has_neither_the_key_nor_the_message(caplog, failure):
    with caplog.at_level(logging.DEBUG):
        email_service(failure).send(["a@example.com"], "Secret subject", "Secret body words")
    logged = "\n".join(record.getMessage() + str(record.exc_text) for record in caplog.records)
    assert len(failure.calls) == 1
    assert "could not be sent" in logged.lower()
    assert KEY not in logged and "Secret body words" not in logged and "Secret subject" not in logged


# ── access request → administrators ──────────────────────────────────────
def test_a_new_request_emails_every_administrator_with_the_user_as_reply_to(env):
    alice = env.user()
    env.ask(alice, "I teach acoustics at ETH")
    (mail,) = env.sent
    assert mail["to"] == list(ADMINS) and mail["reply_to"] == "alice@example.com"
    assert mail["subject"] == "Access request: alice@example.com"
    created = _format_time(alice["created_at"])   # the store stamps accounts with the real clock, not the test's
    for expected in ("alice@example.com", "Alice", "I teach acoustics at ETH", created, f"{SITE_URL_DEFAULT}/admin"):
        assert expected in mail["text"]
    assert "<" not in mail["text"]  # plain text: no markup


def test_a_request_without_a_message_says_so(env):
    env.ask(env.user(), "   ")
    assert "(no message)" in env.sent[0]["text"]


def test_the_links_use_the_site_url_without_a_trailing_slash(env, monkeypatch):
    monkeypatch.setenv(SITE_URL_ENV, "https://staging.example.org/")
    env.ask(env.user(), "hello")
    assert "https://staging.example.org/admin" in env.sent[0]["text"]
    assert "org//admin" not in env.sent[0]["text"]


def test_the_same_message_again_sends_nothing(env):
    alice = env.user()
    env.ask(alice, "hello")
    env.ask(alice, "hello")
    env.ask(alice, " hello ")
    assert len(env.sent) == 1


def test_a_changed_message_the_same_day_sends_no_second_email(env):
    alice = env.user()
    env.ask(alice, "first")
    env.now += 3600
    env.ask(alice, "second")
    env.ask(alice, "third")
    assert len(env.sent) == 1
    assert env.store.admin_users("", None, 1, alice["user_hash"])[0]["access_request"] == "third"  # still stored


def test_a_changed_message_the_next_day_sends_one_more(env):
    alice = env.user()
    env.ask(alice, "first")
    env.now += ACCESS_REQUEST_NOTIFY_INTERVAL_S + 1
    env.ask(alice, "second")
    assert len(env.sent) == 2 and "second" in env.sent[1]["text"]
    env.ask(alice, "second")  # not changed
    assert len(env.sent) == 2


def test_each_user_has_their_own_daily_notification(env):
    env.ask(env.user("alice@example.com"), "hello")
    env.ask(env.user("bob@example.com", "Bob"), "hello")
    assert [m["reply_to"] for m in env.sent] == ["alice@example.com", "bob@example.com"]


def test_a_member_asking_and_an_empty_admin_list_send_nothing(env, monkeypatch):
    env.ask(env.user("mia@example.com", plan=PLAN_MEMBER), "hello", plan=PLAN_MEMBER)
    monkeypatch.delenv(ADMIN_EMAILS_ENV)
    env.ask(env.user(), "hello")
    assert env.sent == []


def test_without_a_key_the_request_is_stored_and_the_day_is_not_used_up(env, monkeypatch):
    alice = env.user()
    monkeypatch.delenv(RESEND_API_KEY_ENV)
    env.ask(alice, "first")
    assert env.sent == []
    assert env.store.admin_users("", None, 1, alice["user_hash"])[0]["access_request"] == "first"
    monkeypatch.setenv(RESEND_API_KEY_ENV, KEY)
    env.ask(alice, "second")
    assert len(env.sent) == 1


def test_a_failing_email_does_not_fail_the_request(env):
    env.resend.error = httpx.ReadTimeout("slow")
    alice = env.user()
    env.ask(alice, "hello")
    assert env.store.admin_users("", None, 1, alice["user_hash"])[0]["access_request"] == "hello"
    assert len(env.resend.calls) == 1


# ── full account → user ──────────────────────────────────────────────────
def test_a_free_account_becoming_a_member_gets_one_email(env):
    alice = env.user()
    env.patch(alice, plan=PLAN_MEMBER)
    (mail,) = env.sent
    assert mail["to"] == ["alice@example.com"]
    assert mail["subject"] == "Your Sound is blue account is now a full account"
    assert "reply_to" not in mail
    for expected in (f"{SITE_URL_DEFAULT}/", CONTACT_EMAIL, "import", "simulations", "Alice"):
        assert expected in mail["text"]


def test_other_changes_send_nothing_to_the_user(env):
    alice, mia = env.user(), env.user("mia@example.com", plan=PLAN_MEMBER)
    env.patch(mia, plan=PLAN_MEMBER)  # member to member: unchanged
    env.patch(mia, extra_generations=5)
    env.patch(alice, status=USER_STATUS_BLOCKED)
    env.patch(alice, plan=PLAN_FREE)  # free to free
    env.patch(mia, plan=PLAN_FREE)  # demotion
    assert env.sent == []


def test_a_blocked_account_made_a_member_is_not_told(env):
    alice = env.user()
    env.patch(alice, plan=PLAN_MEMBER, status=USER_STATUS_BLOCKED)
    assert env.sent == []


def test_a_member_after_an_unblock_is_told_once_only_by_the_plan_change(env):
    alice = env.user()
    env.patch(alice, plan=PLAN_MEMBER)
    env.patch(alice, status=USER_STATUS_BLOCKED)
    env.patch(alice, status=USER_STATUS_ACTIVE)
    assert len(env.sent) == 1


def test_the_hook_can_be_called_on_its_own(env):
    """The automatic @ethz.ch upgrade calls this one method: it reads the account as it is now."""
    alice = env.user(plan=PLAN_MEMBER)
    env.notifications.became_member(alice["user_hash"])
    env.notifications.became_member("0" * 64)  # unknown: nothing, no error
    assert len(env.sent) == 1 and env.sent[0]["to"] == ["alice@example.com"]


def test_a_reserved_address_is_never_emailed(env):
    ghost = env.user("anon+abc@local", plan=PLAN_MEMBER)
    env.notifications.became_member(ghost["user_hash"])
    assert env.sent == []


def test_a_failing_email_does_not_fail_the_grant(env):
    env.resend.error = httpx.ConnectTimeout("down")
    alice = env.user()
    env.patch(alice, plan=PLAN_MEMBER)
    assert env.store.get_user(alice["user_hash"])["plan"] == PLAN_MEMBER


def test_a_database_from_before_the_emails_gets_the_new_column(tmp_path):
    path = str(tmp_path / "old.db")
    with sqlite3.connect(path) as con:
        con.execute("CREATE TABLE access_requests (user_hash TEXT PRIMARY KEY, message TEXT NOT NULL, "
                    "created_at TEXT NOT NULL)")
        con.execute("INSERT INTO access_requests VALUES ('h', 'old request', '2026-01-01')")
    con.close()
    store = MetadataStore(path)
    store.init_db()
    assert store.claim_access_notification("h", "2026-12-17", "2026-12-16")
    assert not store.claim_access_notification("h", "2026-12-17", "2026-12-16")
