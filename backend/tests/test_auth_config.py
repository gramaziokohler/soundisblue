"""AUTH_MODE, the start-up check, administrators and API-key changes in each mode, the client address, and the
additive migration of the users table."""

import sqlite3
from types import SimpleNamespace

import pytest

from config import constants
from services import access_service
from services.access_service import auth_mode, check_auth_config, is_admin, may_change_api_keys
from services.metadata_store import MetadataStore, user_hash_for_email
from tests.fixtures.clerk import ISSUER, ORIGIN, PUBLISHABLE_KEY, SECRET_KEY, WEBHOOK_SECRET
from utils.client_address import client_ip

CLERK_ENV = {
    "CLERK_ISSUER": ISSUER,
    "CLERK_SECRET_KEY": SECRET_KEY,
    "CLERK_PUBLISHABLE_KEY": PUBLISHABLE_KEY,
    "CLERK_AUTHORIZED_PARTIES": ORIGIN,
    "CLERK_WEBHOOK_SECRET": WEBHOOK_SECRET,
}
ADMIN = "admin@example.com"


@pytest.fixture
def clean_env(monkeypatch):
    for name in ("AUTH_MODE", "ADMIN_EMAILS", *CLERK_ENV):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(access_service, "cf_configured", lambda: False)
    return monkeypatch


def clerk_env(monkeypatch, **overrides):
    monkeypatch.setenv("AUTH_MODE", "clerk")
    for name, value in {**CLERK_ENV, **overrides}.items():
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)


# ── the mode ─────────────────────────────────────────────────────────────
def test_unset_mode_follows_cloudflare_access(clean_env):
    assert auth_mode() == "dev"
    clean_env.setattr(access_service, "cf_configured", lambda: True)
    assert auth_mode() == "cloudflare"


@pytest.mark.parametrize("value", ["clerk", "CLERK", " cloudflare ", "dev"])
def test_an_explicit_mode_wins(clean_env, value):
    clean_env.setenv("AUTH_MODE", value)
    assert auth_mode() == value.strip().lower()


def test_clerk_wins_over_configured_cloudflare_access(clean_env):
    clean_env.setattr(access_service, "cf_configured", lambda: True)
    clerk_env(clean_env)
    assert check_auth_config() == "clerk"


def test_an_unknown_mode_refuses_to_start(clean_env):
    clean_env.setenv("AUTH_MODE", "clark")
    with pytest.raises(RuntimeError, match="AUTH_MODE"):
        check_auth_config()
    with pytest.raises(RuntimeError):
        auth_mode()


@pytest.mark.parametrize("missing", list(CLERK_ENV))
def test_clerk_mode_refuses_to_start_naming_the_missing_setting_never_a_value(clean_env, missing):
    clerk_env(clean_env, **{missing: None})
    with pytest.raises(RuntimeError) as error:
        check_auth_config()
    message = str(error.value)
    assert missing in message
    for value in CLERK_ENV.values():
        assert value not in message


@pytest.mark.parametrize("setting, value", [
    ("CLERK_ISSUER", "http://clerk.example.test"),
    ("CLERK_AUTHORIZED_PARTIES", "https://app.example.test/path"),
    ("CLERK_AUTHORIZED_PARTIES", "*"),
    ("CLERK_WEBHOOK_SECRET", "not-a-svix-secret"),
])
def test_clerk_mode_refuses_a_malformed_setting(clean_env, setting, value):
    clerk_env(clean_env, **{setting: value})
    with pytest.raises(RuntimeError, match=setting):
        check_auth_config()


def test_dev_mode_with_cloudflare_access_configured_refuses_to_start(clean_env):
    """Dev mode lets anyone change the server's keys: it must never run behind a real Access setup."""
    clean_env.setattr(access_service, "cf_configured", lambda: True)
    clean_env.setenv("AUTH_MODE", "dev")
    with pytest.raises(RuntimeError, match="AUTH_MODE=dev"):
        check_auth_config()


def test_the_defaults_start(clean_env):
    assert check_auth_config() == "dev"
    clean_env.setattr(access_service, "cf_configured", lambda: True)
    assert check_auth_config() == "cloudflare"


# ── administrators and the server's API keys ─────────────────────────────
def request(email=None, access_email=None, cf_token=None):
    headers = {constants.CF_ACCESS_JWT_HEADER: cf_token} if cf_token else {}
    return SimpleNamespace(state=SimpleNamespace(user_email=email, access_email=access_email), headers=headers,
                           cookies={})


def test_dev_mode_lets_everyone_change_the_keys(clean_env):
    assert may_change_api_keys(request("anon+x@local"))


def test_cloudflare_mode_without_access_configured_fails_closed(clean_env):
    clean_env.setenv("AUTH_MODE", "cloudflare")
    clean_env.setenv("ADMIN_EMAILS", "anon+x@local")
    assert not may_change_api_keys(request("anon+x@local"))


def test_clerk_mode_without_access_does_not_open_key_changes_to_the_public(clean_env):
    """Once Access is gone, ``not cf_configured()`` must not mean 'everyone may'."""
    clerk_env(clean_env)
    assert not may_change_api_keys(request("someone@example.com"))
    clean_env.setenv("ADMIN_EMAILS", ADMIN)
    assert not may_change_api_keys(request("someone@example.com"))
    assert may_change_api_keys(request(ADMIN))
    assert is_admin(request(ADMIN.upper()))


def test_clerk_mode_with_access_configured_also_needs_an_admin_access_token(clean_env):
    clerk_env(clean_env)
    clean_env.setenv("ADMIN_EMAILS", f"{ADMIN}, ops@example.com")
    clean_env.setattr(access_service, "cf_configured", lambda: True)
    clean_env.setattr(access_service, "_verify_cf_claims",
                      lambda token: {"email": token.partition(":")[2]} if token.startswith("jwt:") else None)
    assert not is_admin(request(ADMIN))
    assert not is_admin(request(ADMIN, cf_token="jwt:user@example.com"))
    assert not is_admin(request(ADMIN, cf_token="forged"))
    assert is_admin(request(ADMIN, cf_token=f"jwt:{ADMIN}"))
    assert is_admin(request(ADMIN, cf_token="jwt:ops@example.com"))
    assert not is_admin(request("user@example.com", cf_token=f"jwt:{ADMIN}"))


def test_cloudflare_mode_admin_is_the_verified_access_email(clean_env):
    clean_env.setattr(access_service, "cf_configured", lambda: True)
    clean_env.setenv("ADMIN_EMAILS", ADMIN)
    assert is_admin(request(ADMIN, access_email=ADMIN))
    assert not is_admin(request(ADMIN, access_email=None))


# ── the client's address ─────────────────────────────────────────────────
@pytest.mark.parametrize("peer, header, expected", [
    ("127.0.0.1", "203.0.113.9", "203.0.113.9"),
    ("::1", "203.0.113.9", "203.0.113.9"),
    ("127.0.0.1", None, "127.0.0.1"),
    ("198.51.100.7", "203.0.113.9", "198.51.100.7"),  # only a local proxy may name the client
    ("testclient", "203.0.113.9", "testclient"),
])
def test_the_forwarded_address_counts_only_behind_a_local_proxy(peer, header, expected):
    headers = {constants.CLIENT_IP_HEADER: header} if header else {}
    assert client_ip(SimpleNamespace(client=SimpleNamespace(host=peer), headers=headers)) == expected


@pytest.mark.parametrize("peer, header, expected", [
    ("2001:db8:1:2:aaaa::1", None, "2001:db8:1:2::/64"),
    ("2001:db8:1:2:bbbb:cccc:dddd:eeee", None, "2001:db8:1:2::/64"),  # the same client: it owns the /64
    ("2001:db8:1:3::1", None, "2001:db8:1:3::/64"),
    ("::1", "2001:db8:9:9:1:2:3:4", "2001:db8:9:9::/64"),
    ("::ffff:203.0.113.9", None, "203.0.113.9"),
    ("127.0.0.1", "203.0.113.9", "203.0.113.9"),
])
def test_an_ipv6_client_is_counted_by_its_64_network(peer, header, expected):
    """A client owns at least a /64: counted per address, it could change address for every request."""
    headers = {constants.CLIENT_IP_HEADER: header} if header else {}
    assert client_ip(SimpleNamespace(client=SimpleNamespace(host=peer), headers=headers)) == expected


# ── the users table ──────────────────────────────────────────────────────
OLD_USERS = """CREATE TABLE users (user_hash TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT,
created_at TEXT NOT NULL, space_id TEXT)"""


def test_an_old_database_keeps_its_users_as_active_members(tmp_path):
    path = tmp_path / "app.db"
    with sqlite3.connect(path) as con:
        con.execute(OLD_USERS)
        con.execute("INSERT INTO users VALUES (?, 'old@example.com', 'Old', 'then', 'space1')",
                    (user_hash_for_email("old@example.com"),))
    con.close()
    store = MetadataStore(str(path))
    store.init_db()
    store.init_db()  # idempotent
    old = store.get_user(user_hash_for_email("old@example.com"))
    assert (old["plan"], old["status"], old["extra_generations"], old["terms_accepted_at"]) == (
        "member", "active", 0, None)
    created = store.get_or_create_user("new@example.com")
    assert created["plan"] == "member"
    free = store.create_user("clerk@example.com", "Clerk", plan="free")
    assert free["plan"] == "free" and free["user_hash"] != user_hash_for_email("clerk@example.com")


def test_a_user_is_found_by_email_whatever_their_hash(tmp_path):
    store = MetadataStore(str(tmp_path / "app.db"))
    store.init_db()
    made = store.create_user("alice@example.com", "Alice", plan="free")
    assert store.get_or_create_user("Alice@Example.com")["user_hash"] == made["user_hash"]


def test_a_taken_email_hash_gives_a_new_user_a_random_one(tmp_path):
    """A Clerk account may change its email away; its old hash must not hand its space to the next owner of it."""
    store = MetadataStore(str(tmp_path / "app.db"))
    store.init_db()
    first = store.get_or_create_user("alice@example.com")
    with store.transaction():
        store.set_user_email(first["user_hash"], "alice@new.example.com")
    second = store.get_or_create_user("alice@example.com")
    assert second["user_hash"] != first["user_hash"]
    assert len(second["user_hash"]) == len(first["user_hash"])
