"""The three rules of open sign-up: throwaway email domains are refused for a new account, a network may make only so
many free accounts and free generations a UTC day, and an address of the member domains (ethz.ch) is a full account.

Written against ``utils/email_policy.py``, ``services/network_limits.py`` and ``AuthSessionService.link_account``
(the unit of the login exchange that creates or finds the account); ``test_auth_sessions.py`` covers the exchange."""

import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from datetime import datetime, timezone

import pytest

from config.constants import (
    ADMIN_LOG_MEMBER_EMAIL_DOMAIN,
    PLAN_FREE,
    PLAN_MEMBER,
    USER_STATUS_ACTIVE,
    USER_STATUS_BLOCKED,
)
from services.api_errors import ApiError
from services.auth_session_service import AuthSessionService
from services.clerk_service import ClerkUser
from services.metadata_store import MetadataStore
from services.network_limits import NetworkLimits, parse_networks
from utils import email_policy

DAY = datetime(2026, 12, 16, 12, tzinfo=timezone.utc).timestamp()
SECONDS_PER_DAY = 24 * 3600
ETH_NETWORKS = parse_networks("129.132.0.0/16,82.130.64.0/18,2001:67c:10ec::/48")
SECRET = "test-secret"
HOME = "203.0.113.7"
OTHER_HOME = "203.0.113.8"
ETH_ADDRESS = "129.132.10.20"
ETH_IPV6_64 = "2001:67c:10ec:1234::/64"  # what client_ip() makes of an IPv6 visitor


class Env:
    def __init__(self, path, signups=3, generations=6):
        self.path = str(path)
        self.store = MetadataStore(self.path)
        self.store.init_db()
        self.clock = [DAY]
        self.network = NetworkLimits(
            self.store, clock=lambda: self.clock[0], secret=SECRET, exempt=ETH_NETWORKS,
            signups_per_day=signups, generations_per_day=generations,
        )
        self.service = AuthSessionService(self.store, network=self.network)
        self.counter = 0

    def sign_up(self, email, network=HOME, subject=None):
        self.counter += 1
        return self.service.link_account(subject or f"user_{self.counter}", ClerkUser(email, "Name"), network)

    def account(self, email, plan=PLAN_FREE, subject=None, status=USER_STATUS_ACTIVE) -> dict:
        """An account that exists already, tied to the Clerk user ``subject`` (None: from before Clerk logins)."""
        with self.store.transaction():
            user = self.store.create_user(email, None, plan=plan, space_id=f"space-{email}", status=status)
            if subject:
                self.store.add_user_identity("clerk", subject, user["user_hash"])
        return user

    def users(self) -> int:
        return len(self.rows("SELECT user_hash FROM users"))

    def rows(self, sql, params=()):
        with sqlite3.connect(self.path) as con:
            rows = con.execute(sql, params).fetchall()
        con.close()
        return rows


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path / "app.db")


def refused(callable_, *args, **kwargs) -> ApiError:
    with pytest.raises(ApiError) as caught:
        callable_(*args, **kwargs)
    return caught.value


# ── throwaway email domains ──────────────────────────────────────────────
def test_the_vendored_list_loads_and_skips_its_comments():
    domains = email_policy.disposable_domains()
    assert "mailinator.com" in domains
    assert not any(d.startswith("#") or not d for d in domains)
    assert len(domains) > 1000


@pytest.mark.parametrize("email, expected", [
    ("someone@mailinator.com", True),
    ("someone@MAILINATOR.COM", True),
    ("someone@sub.mailinator.com", True),  # a subdomain of a listed domain
    ("someone@deep.sub.mailinator.com", True),
    ("someone@xmailinator.com", False),  # a longer name that merely ends in the same letters
    ("someone@mailinator.com.example.org", False),
    ("someone@example.com", False),
    ("someone@ethz.ch", False),
    ("no-at-sign", False),
    ("", False),
])
def test_disposable_email_detection(email, expected):
    assert email_policy.is_disposable_email(email) is expected


def test_a_new_account_with_a_throwaway_domain_is_refused_and_no_row_is_made(env):
    error = refused(env.sign_up, "someone@mailinator.com")
    assert (error.status_code, error.code) == (403, "email_not_allowed")
    assert "permanent email address" in str(error.detail)
    assert env.users() == 0
    assert env.rows("SELECT * FROM user_identities") == []
    assert env.rows("SELECT * FROM daily_usage") == []  # a refusal costs the network nothing


def test_a_subdomain_of_a_throwaway_domain_is_refused_too(env):
    assert refused(env.sign_up, "someone@box.mailinator.com").code == "email_not_allowed"
    assert env.users() == 0


def test_a_permanent_domain_passes_and_makes_a_free_account(env):
    user = env.sign_up("someone@example.com")
    assert (user["plan"], user["status"]) == (PLAN_FREE, USER_STATUS_ACTIVE)


def test_an_existing_account_with_a_throwaway_domain_still_signs_in(env):
    first = env.account("old@mailinator.com", PLAN_FREE, "user_old")
    # linked already: the same Clerk user comes back
    assert env.service.link_account("user_old", ClerkUser("old@mailinator.com", "Old"), HOME)["user_hash"] == (
        first["user_hash"])
    # an account from before Clerk logins, linked by its email at its first Clerk login
    legacy = env.account("legacy@mailinator.com", PLAN_MEMBER)
    linked = env.service.link_account("user_legacy", ClerkUser("legacy@mailinator.com", "Legacy"), HOME)
    assert linked["user_hash"] == legacy["user_hash"]


# ── network caps: new accounts ───────────────────────────────────────────
def test_a_network_makes_a_limited_number_of_free_accounts_a_day(env):
    for n in range(3):
        env.sign_up(f"person{n}@example.com")
    error = refused(env.sign_up, "person3@example.com")
    assert (error.status_code, error.code) == (429, "network_signup_limit")
    assert "Too many new accounts from this connection today" in str(error.detail)
    assert env.users() == 3  # the refused one has no row
    env.sign_up("person3@example.com", network=OTHER_HOME)  # another network is its own count


def test_a_refused_signup_does_not_count(env):
    for n in range(3):
        env.sign_up(f"person{n}@example.com")
    refused(env.sign_up, "denied@mailinator.com")  # not counted: a throwaway is refused before the cap
    assert refused(env.sign_up, "late@example.com").code == "network_signup_limit"
    assert env.rows("SELECT SUM(count) FROM daily_usage WHERE key = 'network_signups'") == [(3,)]


def test_the_signup_cap_starts_again_on_the_next_utc_day(env):
    for n in range(3):
        env.sign_up(f"person{n}@example.com")
    refused(env.sign_up, "late@example.com")
    env.clock[0] += SECONDS_PER_DAY
    assert env.sign_up("late@example.com")["plan"] == PLAN_FREE


def test_exempt_networks_are_not_capped(env):
    for n in range(5):
        env.sign_up(f"person{n}@example.com", network=ETH_ADDRESS)
    for n in range(5):
        env.sign_up(f"six{n}@example.com", network=ETH_IPV6_64)
    assert env.users() == 10


def test_members_by_email_domain_are_not_capped_nor_counted(env):
    for n in range(5):
        assert env.sign_up(f"student{n}@ethz.ch")["plan"] == PLAN_MEMBER
    assert env.rows("SELECT * FROM daily_usage") == []
    env.sign_up("free@example.com")  # the network still has all its free sign-ups


def test_signing_in_to_an_existing_account_from_a_full_network_works(env):
    first = env.sign_up("person0@example.com")
    for n in range(1, 3):
        env.sign_up(f"person{n}@example.com")
    refused(env.sign_up, "person9@example.com")
    again = env.service.link_account("user_1", ClerkUser("person0@example.com", "Name"), HOME)
    assert again["user_hash"] == first["user_hash"]


def test_no_raw_address_is_stored_anywhere(env):
    env.sign_up("person0@example.com", network=HOME)
    env.sign_up("person1@example.com", network="2001:db8:1:2::/64")
    dump = "\n".join(sqlite3.connect(env.path).iterdump())
    for address in (HOME, "2001:db8:1:2", "203.0.113"):
        assert address not in dump
    scopes = [row[0] for row in env.rows("SELECT scope FROM daily_usage")]
    assert scopes and all(scope.startswith("net:") and len(scope) > 20 for scope in scopes)
    assert HOME.replace(".", "") not in "".join(scopes)


def test_a_new_day_gets_new_keys_so_days_cannot_be_linked(env):
    today = env.network.scope_of(HOME)
    assert env.network.scope_of(HOME) == today  # stable within a day
    env.clock[0] += SECONDS_PER_DAY
    tomorrow = env.network.scope_of(HOME)
    assert tomorrow != today and env.network.scope_of(OTHER_HOME) != tomorrow


def test_old_network_counters_are_deleted(env):
    env.sign_up("person0@example.com")
    env.store.add_daily_usage("2026-12-16", "someuser", "audio_tools", 5)  # not a network counter: stays
    env.clock[0] += 2 * SECONDS_PER_DAY
    env.sign_up("person1@example.com")
    assert env.rows("SELECT day FROM daily_usage WHERE scope LIKE 'net:%'") == [("2026-12-18",)]
    assert env.rows("SELECT COUNT(*) FROM daily_usage WHERE scope = 'someuser'") == [(1,)]


# ── exempt networks ──────────────────────────────────────────────────────
@pytest.mark.parametrize("address, exempt", [
    ("129.132.10.20", True),
    ("129.133.0.1", False),
    ("82.130.64.1", True),
    ("82.130.128.1", False),
    ("2001:67c:10ec:1234::/64", True),
    ("2001:67c:10ed:1234::/64", False),
    ("203.0.113.7", False),
    ("unknown", False),
    ("testclient", False),
])
def test_exempt_networks(env, address, exempt):
    assert (env.network.scope_of(address) is None) is exempt


def test_a_bad_exempt_entry_is_ignored():
    assert [str(n) for n in parse_networks("129.132.0.0/16, not-a-network ,,2001:67c:10ec::/48")] == [
        "129.132.0.0/16", "2001:67c:10ec::/48"]


# ── member email domains ─────────────────────────────────────────────────
@pytest.mark.parametrize("email, member", [
    ("a@ethz.ch", True),
    ("A@ETHZ.CH", True),
    ("a@student.ethz.ch", True),
    ("a@deep.student.ethz.ch", True),
    ("a@arch.ethz.ch", True),  # the architecture department, named by the operator
    ("a@arch.ethz.ch.evil.com", False),
    ("some-list@lists.ethz.ch", False),  # a mailing list: whoever reads its mail could verify it
    ("a@sub.lists.ethz.ch", False),
    ("A@LISTS.ETHZ.CH", False),
    ("a@ethz.ch.evil.com", False),
    ("a@notethz.ch", False),
    ("a@evilethz.ch", False),
    ("a@ethz.com", False),
    ("a@example.com", False),
    ("ethz.ch", False),
    ("", False),
])
def test_member_email_domains(email, member):
    assert email_policy.is_member_email(email, ("ethz.ch",)) is member


def test_the_default_member_domain_is_ethz_ch():
    assert email_policy.is_member_email("a@student.ethz.ch")


def test_a_new_account_at_a_member_domain_is_a_member(env):
    assert env.sign_up("a@ethz.ch")["plan"] == PLAN_MEMBER
    assert env.sign_up("b@student.ethz.ch")["plan"] == PLAN_MEMBER


def test_lookalike_domains_make_free_accounts(env):
    assert env.sign_up("a@ethz.ch.evil.com")["plan"] == PLAN_FREE
    assert env.sign_up("b@notethz.ch")["plan"] == PLAN_FREE


def test_a_free_account_with_a_member_domain_is_raised_at_its_next_sign_in(env):
    free = env.account("old@ethz.ch", PLAN_FREE, "user_old")
    env.store.upsert_access_request(free["user_hash"], "please")
    user = env.service.link_account("user_old", ClerkUser("old@ethz.ch", "Old"), HOME)
    assert user["plan"] == PLAN_MEMBER
    assert env.store.get_user(free["user_hash"])["plan"] == PLAN_MEMBER
    assert env.rows("SELECT * FROM access_requests") == []  # cleared as when an administrator grants it
    log = env.store.list_admin_log()
    assert [(r["action"], r["target"], r["old_value"], r["new_value"]) for r in log] == [
        ("plan", free["user_hash"], PLAN_FREE, PLAN_MEMBER)]
    assert log[0]["admin_hash"] == ADMIN_LOG_MEMBER_EMAIL_DOMAIN


def test_a_raise_that_already_happened_is_not_logged_again(env):
    env.account("old@ethz.ch", PLAN_FREE, "user_old")
    env.service.link_account("user_old", ClerkUser("old@ethz.ch", "Old"), HOME)
    env.service.link_account("user_old", ClerkUser("old@ethz.ch", "Old"), HOME)
    assert len(env.store.list_admin_log()) == 1


def test_an_administrators_plan_decision_is_never_undone_at_sign_in(env):
    free = env.account("demoted@ethz.ch", PLAN_FREE, "user_demoted")
    env.store.add_admin_log("admin_hash", "plan", free["user_hash"], PLAN_MEMBER, PLAN_FREE)  # an admin set it free
    user = env.service.link_account("user_demoted", ClerkUser("demoted@ethz.ch", "Demoted"), HOME)
    assert user["plan"] == PLAN_FREE
    assert len(env.store.list_admin_log()) == 1  # nothing added


def test_an_account_that_changes_to_a_member_address_is_raised(env):
    free = env.sign_up("someone@example.com", subject="user_x")
    user = env.service.link_account("user_x", ClerkUser("someone@student.ethz.ch", "Name"), HOME)
    assert user["user_hash"] == free["user_hash"]
    assert user["plan"] == PLAN_MEMBER


def test_a_legacy_account_linked_by_its_email_is_raised_too(env):
    legacy = env.account("legacy@ethz.ch", PLAN_FREE)
    linked = env.service.link_account("user_legacy", ClerkUser("legacy@ethz.ch", "Legacy"), HOME)
    assert (linked["user_hash"], linked["plan"]) == (legacy["user_hash"], PLAN_MEMBER)


def test_a_member_is_never_downgraded_and_a_blocked_account_is_not_touched(env):
    env.account("m@example.com", PLAN_MEMBER, "user_m")
    assert env.service.link_account("user_m", ClerkUser("m@example.com", "M"), HOME)["plan"] == PLAN_MEMBER
    env.account("b@ethz.ch", PLAN_FREE, "user_b", status=USER_STATUS_BLOCKED)
    user = env.service.link_account("user_b", ClerkUser("b@ethz.ch", "B"), HOME)
    assert (user["status"], user["plan"]) == (USER_STATUS_BLOCKED, PLAN_FREE)
    assert env.store.list_admin_log() == []


def test_an_unverified_email_never_makes_a_member(env):
    env.account("old@ethz.ch", PLAN_FREE, "user_old")
    user = env.service.link_account("user_old", ClerkUser(None, "Old"), HOME)  # Clerk verified no email
    assert user["plan"] == PLAN_FREE


def test_the_documented_defaults():
    """Run in a child process without the test suite's own settings (tests/conftest.py lifts the caps)."""
    names = ("FREE_SIGNUPS_PER_NETWORK_PER_DAY", "FREE_GENERATIONS_PER_NETWORK_PER_DAY", "FREE_LIMIT_EXEMPT_NETWORKS",
             "MEMBER_EMAIL_DOMAINS")
    child_env = {key: value for key, value in os.environ.items() if key not in names}
    program = ("from config import constants as c; print(c.FREE_SIGNUPS_PER_NETWORK_PER_DAY, "
               "c.FREE_GENERATIONS_PER_NETWORK_PER_DAY, ','.join(c.FREE_LIMIT_EXEMPT_NETWORKS), "
               "','.join(c.MEMBER_EMAIL_DOMAINS))")
    backend = Path(__file__).resolve().parent.parent
    out = subprocess.run([sys.executable, "-c", program], cwd=backend, env=child_env, capture_output=True,
                         text=True, check=True).stdout.split()
    assert out == ["3", "6", "129.132.0.0/16,82.130.64.0/18,2001:67c:10ec::/48", "ethz.ch"]
