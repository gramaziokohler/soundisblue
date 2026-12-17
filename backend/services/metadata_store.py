"""SQLite metadata store — users and their private spaces, projects, share links, per-user libraries, bug reports.

It stores *metadata only*: all audio/media stays on the filesystem under
``data/``. See ``services/paths.py``.

Design notes:
  * One process-wide connection, WAL mode, guarded by a lock. All calls are
    short and synchronous; ``sqlite3`` with ``check_same_thread=False`` is safe
    because every access is serialized by the lock.
  * No ORM / no async driver on purpose (keeps the no-heavy-DB footprint).
  * IDs are opaque strings; user identity is the **hash** of a verified email so
    the raw address is only stored in one place (``users.email``) should it ever
    need to be purged.
  * API and worker processes share the file. A write that depends on a read goes
    through ``transaction()``, which locks out the other processes as well.
"""

import hashlib
import secrets
import logging
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Optional

from config.constants import (
    APP_DB_PATH,
    GENERATION_COUNTER_CLIPS,
    GENERATION_COUNTER_FOLEY,
    GENERATION_COUNTER_ORCHESTRATE,
    GENERATION_COUNTER_SPEECH,
    GENERATION_COUNTER_SPEECH_LINES,
    GENERATION_STATUS_RESERVED,
    GENERATION_STATUS_SPENT,
    PLAN_MEMBER,
    PROJECT_ID_BYTES,
    RESERVED_EMAIL_SUFFIXES,
    SHARE_ID_BYTES,
    SHARE_REPORT_STATUS_CLOSED,
    SHARE_REPORT_STATUS_OPEN,
    USER_HASH_BYTES,
    USER_STATUS_ACTIVE,
    USER_STATUS_BLOCKED,
)

logger = logging.getLogger(__name__)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def user_hash_for_email(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()


def _new_id() -> str:
    return uuid.uuid4().hex


def like_escape(text: str) -> str:
    """``text`` for a LIKE pattern with ``ESCAPE '\\'``: its own %, _ and backslashes match literally."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    user_hash     TEXT PRIMARY KEY,
    email         TEXT UNIQUE NOT NULL,
    display_name  TEXT,
    created_at    TEXT NOT NULL,
    space_id      TEXT,  -- private space, see ensure_space_id(); unique index in _migrate()
    -- Accounts (docs/plans/2026-12-16-public-accounts.md). The same columns are added to older files by _migrate(),
    -- which makes their users members. Every insert of this code names the plan; the default is 'member' because
    -- the code from before plans (a rollback) inserts users without one, and all of those are members.
    plan              TEXT NOT NULL DEFAULT 'member',   -- 'free' | 'member'
    status            TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'blocked' | 'deleting'
    extra_generations INTEGER NOT NULL DEFAULT 0,
    terms_accepted_at TEXT,
    -- Free generations an earlier, deleted account of the same email used (account_tombstones): they count toward
    -- the limit of this one.
    prior_generations INTEGER NOT NULL DEFAULT 0
);

-- What is kept of a deleted account, only when it was blocked or had used free generations, so that deleting an
-- account does not reset a block or the free generations: the SHA-256 of the lower-cased email, nothing else about
-- the person. Purged ACCOUNT_TOMBSTONE_RETENTION_DAYS after the deletion (services/account_deletion_service.py).
CREATE TABLE IF NOT EXISTS account_tombstones (
    email_hash         TEXT PRIMARY KEY,
    blocked            INTEGER NOT NULL DEFAULT 0,
    generations_used   INTEGER NOT NULL DEFAULT 0,
    extra_generations  INTEGER NOT NULL DEFAULT 0,
    deleted_at         TEXT NOT NULL
);

-- Which login names which user: (provider, subject) -> user_hash, e.g. ('clerk', 'user_…'). The login provider's id,
-- not the email, names the account; one identity per provider and user.
CREATE TABLE IF NOT EXISTS user_identities (
    provider      TEXT NOT NULL,
    subject       TEXT NOT NULL,
    user_hash     TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    PRIMARY KEY (provider, subject),
    UNIQUE (provider, user_hash)
);

-- Facts of the server itself, by key: the login mode of the last start ("auth_mode": a start in another mode ends
-- every login session, services/auth_session_service.note_auth_mode). No user data.
CREATE TABLE IF NOT EXISTS app_settings (
    key           TEXT PRIMARY KEY,
    value         TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- Our login sessions (AUTH_MODE=clerk, services/auth_session_service.py): only the SHA-256 of the cookie is kept.
-- expires_at and auth_time are Unix seconds; auth_time (the login's first factor) is NULL when unknown.
CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash          TEXT PRIMARY KEY,
    user_hash           TEXT NOT NULL,
    provider_session_id TEXT,
    created_at          TEXT NOT NULL,
    expires_at          INTEGER NOT NULL,
    auth_time           INTEGER
);

-- No code reads or writes the tables from here to `blob_refs`: they held shared workspaces, invites and links to
-- Speckle models. They stay because the schema is additive only (a rollback finds its rows).
CREATE TABLE IF NOT EXISTS sessions (
    token_hash    TEXT PRIMARY KEY,
    user_hash     TEXT NOT NULL,
    workspace_id  TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    last_seen     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
    id            TEXT PRIMARY KEY,
    owner_hash    TEXT NOT NULL,
    name          TEXT NOT NULL,
    sharing_mode  TEXT NOT NULL DEFAULT 'private',
    revision      INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id  TEXT NOT NULL,
    user_hash     TEXT NOT NULL,
    role          TEXT NOT NULL,
    joined_at     TEXT NOT NULL,
    PRIMARY KEY (workspace_id, user_hash)
);

CREATE TABLE IF NOT EXISTS invites (
    token_hash    TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    role          TEXT NOT NULL,
    created_by    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    expires_at    TEXT,
    revoked       INTEGER NOT NULL DEFAULT 0,
    max_uses      INTEGER NOT NULL DEFAULT 0,
    used_count    INTEGER NOT NULL DEFAULT 0,
    model_id      TEXT
);

CREATE TABLE IF NOT EXISTS model_workspace (
    model_id      TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_workspaces (
    model_id      TEXT NOT NULL,
    workspace_id  TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (model_id, workspace_id)
);

CREATE TABLE IF NOT EXISTS model_shares (
    share_id      TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    model_id      TEXT NOT NULL,
    created_by    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    revoked_at    TEXT
);

CREATE TABLE IF NOT EXISTS blobs (
    hash          TEXT PRIMARY KEY,
    ext           TEXT,
    mime          TEXT,
    byte_size     INTEGER NOT NULL DEFAULT 0,
    duration      REAL,
    created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blob_refs (
    hash          TEXT NOT NULL,
    workspace_id  TEXT NOT NULL,
    model_id      TEXT,
    kind          TEXT,
    ref_key       TEXT,
    PRIMARY KEY (hash, workspace_id, model_id, ref_key)
);

-- Durable per-user UI/acoustic preferences (Advanced Settings panel). Keyed by
-- user_hash so a user's settings follow their identity across browsers.
-- Stored as one JSON blob to keep the schema additive.
CREATE TABLE IF NOT EXISTS user_preferences (
    user_hash     TEXT PRIMARY KEY,
    data          TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- Per-user Gemini 3.8 prompted TTS voices for dialects without native library
-- voices (routers/tts_voices.py). One voice per (user, dialect, gender); the
-- audio-side voice lives at Google under gemini_voice_id until expire_time.
CREATE TABLE IF NOT EXISTS custom_voices (
    id              TEXT PRIMARY KEY,
    user_hash       TEXT NOT NULL,
    dialect_name    TEXT NOT NULL,
    language_code   TEXT NOT NULL,
    gender          TEXT NOT NULL,
    gemini_voice_id TEXT NOT NULL,
    description     TEXT NOT NULL,
    expire_time     TEXT,
    created_at      TEXT NOT NULL
);

-- Per-user acoustic materials (routers/materials.py). Keyed by user_hash so a
-- user's library follows their identity; band coefficients are JSON arrays
-- aligned with center_freqs.
CREATE TABLE IF NOT EXISTS user_materials (
    id                TEXT PRIMARY KEY,
    user_hash         TEXT NOT NULL,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    coeffs_json       TEXT NOT NULL,
    center_freqs_json TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);

-- Per-user source directivities (routers/directivities.py). Metadata only: the
-- processed balloon lives at data/directivities/<user_hash>/<id>.npz; fit_json /
-- preview_json are small summaries served to the client without opening the file.
CREATE TABLE IF NOT EXISTS user_directivities (
    id            TEXT PRIMARY KEY,
    user_hash     TEXT NOT NULL,
    name          TEXT NOT NULL,
    format        TEXT NOT NULL,
    source_label  TEXT NOT NULL DEFAULT '',
    fs            INTEGER NOT NULL,
    n_points      INTEGER NOT NULL,
    taps          INTEGER NOT NULL,
    fit_json      TEXT NOT NULL,
    preview_json  TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- In-app bug reports (routers/bug_reports.py). Screenshot media lives on disk
-- under data/bug_reports/<id>/; `context` is the client diagnostics JSON.
CREATE TABLE IF NOT EXISTS bug_reports (
    id              TEXT PRIMARY KEY,
    created_at      TEXT NOT NULL,
    user_hash       TEXT,
    user_email      TEXT,
    workspace_id    TEXT,  -- the reporter's space id (older rows: their workspace)
    category        TEXT NOT NULL,
    description     TEXT NOT NULL,
    page_url        TEXT,
    model_id        TEXT,
    user_agent      TEXT,
    app_version     TEXT,
    context         TEXT NOT NULL,
    screenshot_path TEXT,
    status          TEXT NOT NULL DEFAULT 'open'
);

-- Local models (docs/plans/2026-12-14-local-models.md). A project belongs to one
-- user's space; `model_revision` is the head (NULL: no model yet), `model_bytes`
-- its mesh blobs plus the kept source file. Files: services/paths.py.
CREATE TABLE IF NOT EXISTS projects (
    project_id      TEXT PRIMARY KEY,
    space_id        TEXT NOT NULL,
    name            TEXT NOT NULL,
    save_revision   INTEGER NOT NULL DEFAULT 0,
    model_revision  INTEGER,
    import_units    TEXT,
    import_up_axis  TEXT,
    model_bytes     INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

-- One row per push. `version` is the number the user sees: a live Rhino session
-- (`session_id`) keeps one version over many revisions. `geometry_deleted`: the
-- blobs are gone, the manifest stays for the simulations that ran on it.
CREATE TABLE IF NOT EXISTS project_revisions (
    project_id        TEXT NOT NULL,
    revision          INTEGER NOT NULL,
    parent_revision   INTEGER,
    version           INTEGER NOT NULL,
    session_id        TEXT,
    geometry_deleted  INTEGER NOT NULL DEFAULT 0,
    source_kind       TEXT NOT NULL,
    file_name         TEXT,
    n_objects         INTEGER NOT NULL,
    n_triangles       INTEGER NOT NULL,
    created_at        TEXT NOT NULL,
    PRIMARY KEY (project_id, revision)
);

-- Public read-only links (`/share/<share_id>`), at most one active per project;
-- `share_id` is an unguessable capability id.
CREATE TABLE IF NOT EXISTS project_shares (
    share_id      TEXT PRIMARY KEY,
    project_id    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    revoked_at    TEXT,
    blocked_at    TEXT  -- an administrator revoked it after a report: the project may not be shared again
);

-- Reports of shared projects (POST /api/public/share/{share_id}/report). No address or identity of the reporter.
-- project_id is cleared when the owner's account is deleted; the report stays.
CREATE TABLE IF NOT EXISTS share_reports (
    id          TEXT PRIMARY KEY,
    share_id    TEXT NOT NULL,
    project_id  TEXT,
    reason      TEXT NOT NULL,
    details     TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open',   -- 'open' | 'closed'
    closed_at   TEXT
);

-- A free account asks for a full one (POST /api/access-request); the row goes when the user becomes a member.
CREATE TABLE IF NOT EXISTS access_requests (
    user_hash   TEXT PRIMARY KEY,
    message     TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    notified_at TEXT                             -- when the administrators were last emailed about this request
);

-- Every change an administrator makes (services/admin_service.py). Values are plans, statuses and numbers, never an
-- email; a deleted user's hash is replaced by 'deleted'.
CREATE TABLE IF NOT EXISTS admin_log (
    id          INTEGER PRIMARY KEY,
    created_at  TEXT NOT NULL,
    admin_hash  TEXT NOT NULL,
    action      TEXT NOT NULL,
    target      TEXT NOT NULL,
    old_value   TEXT,
    new_value   TEXT
);

-- Scene generations of free accounts (services/generation_credits.py): one row per POST /api/scenarist, 'reserved'
-- until its scenario exists ('spent') or it ends otherwise ('refunded'); the counts are what its steps used.
CREATE TABLE IF NOT EXISTS generations (
    id                TEXT PRIMARY KEY,
    user_hash         TEXT NOT NULL,
    status            TEXT NOT NULL,       -- 'reserved' | 'spent' | 'refunded'
    created_at        TEXT NOT NULL,
    settled_at        TEXT,
    foley_runs        INTEGER DEFAULT 0,
    speech_runs       INTEGER DEFAULT 0,
    orchestrate_runs  INTEGER DEFAULT 0,
    clips             INTEGER DEFAULT 0,
    speech_lines      INTEGER DEFAULT 0,
    job_id            TEXT,                -- the scenarist job of a reserved generation (settle_stale_reservations)
    network           TEXT                 -- daily_usage scope of the network that started it (services/network_limits.py);
                                           -- a keyed hash that changes every UTC day, set to NULL after that day
);

-- Which generation a scenario belongs to (its own, or the one of the scenario it was duplicated from).
CREATE TABLE IF NOT EXISTS generation_scenarios (
    scenario_id    TEXT PRIMARY KEY,
    generation_id  TEXT NOT NULL
);

-- Daily counters by UTC day: scope is a user_hash, or 'all' for the whole app.
CREATE TABLE IF NOT EXISTS daily_usage (
    day    TEXT NOT NULL,
    scope  TEXT NOT NULL,
    key    TEXT NOT NULL,
    count  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, scope, key)
);

CREATE INDEX IF NOT EXISTS idx_generations_user ON generations(user_hash, status);
CREATE INDEX IF NOT EXISTS idx_generations_status ON generations(status);
CREATE INDEX IF NOT EXISTS idx_projects_space ON projects(space_id);
CREATE INDEX IF NOT EXISTS idx_project_shares_project ON project_shares(project_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_hash);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_hash);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_provider_session ON auth_sessions(provider_session_id);
CREATE INDEX IF NOT EXISTS idx_bug_reports_created ON bug_reports(created_at);
CREATE INDEX IF NOT EXISTS idx_share_reports_share ON share_reports(share_id, status);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);
CREATE INDEX IF NOT EXISTS idx_custom_voices_user ON custom_voices(user_hash);
CREATE INDEX IF NOT EXISTS idx_user_materials_user ON user_materials(user_hash);
CREATE INDEX IF NOT EXISTS idx_user_directivities_user ON user_directivities(user_hash);
CREATE INDEX IF NOT EXISTS idx_members_user ON workspace_members(user_hash);
CREATE INDEX IF NOT EXISTS idx_model_workspace ON model_workspace(workspace_id);
CREATE INDEX IF NOT EXISTS idx_model_workspaces_ws ON model_workspaces(workspace_id);
CREATE INDEX IF NOT EXISTS idx_blob_refs_ws ON blob_refs(workspace_id, model_id);
CREATE INDEX IF NOT EXISTS idx_model_shares_ws ON model_shares(workspace_id, model_id);
"""


_GENERATION_COUNTERS = frozenset({
    GENERATION_COUNTER_FOLEY, GENERATION_COUNTER_SPEECH, GENERATION_COUNTER_ORCHESTRATE, GENERATION_COUNTER_CLIPS,
    GENERATION_COUNTER_SPEECH_LINES,
})


def new_project_id() -> str:
    return secrets.token_hex(PROJECT_ID_BYTES)


def new_space_id() -> str:
    """A random private space id (``SPACE_ID_PATTERN``), never derived from the email."""
    return _new_id()


class MetadataStore:
    def __init__(self, db_path: str = APP_DB_PATH) -> None:
        self._db_path = db_path
        self._lock = threading.RLock()
        self._conn: Optional[sqlite3.Connection] = None
        self._in_transaction = False  # read and written only while holding the lock

    # ── connection / schema ──────────────────────────────────────────────
    def _connect(self) -> sqlite3.Connection:
        if self._conn is None:
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(self._db_path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA busy_timeout=5000")
            self._conn = conn
        return self._conn

    def init_db(self) -> None:
        with self._lock:
            conn = self._connect()
            conn.executescript(_SCHEMA)
            # API and workers boot together: the lock keeps "column missing?" and ALTER TABLE in one step.
            with self.transaction():
                self._migrate(conn)

    def _migrate(self, conn: sqlite3.Connection) -> None:
        """Idempotent additive migrations for databases created by older builds."""
        user_cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "space_id" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN space_id TEXT")
        for column, ddl in (
            # Everyone who had an account before there were plans keeps everything, and so does a user the code
            # from before plans inserts after a rollback.
            ("plan", f"TEXT NOT NULL DEFAULT '{PLAN_MEMBER}'"),
            ("status", f"TEXT NOT NULL DEFAULT '{USER_STATUS_ACTIVE}'"),
            ("extra_generations", "INTEGER NOT NULL DEFAULT 0"),
            ("terms_accepted_at", "TEXT"),
            ("prior_generations", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if column not in user_cols:
                conn.execute(f"ALTER TABLE users ADD COLUMN {column} {ddl}")
        generation_cols = {r["name"] for r in conn.execute("PRAGMA table_info(generations)").fetchall()}
        if "job_id" not in generation_cols:
            conn.execute("ALTER TABLE generations ADD COLUMN job_id TEXT")
        if "network" not in generation_cols:
            conn.execute("ALTER TABLE generations ADD COLUMN network TEXT")
        # SQLite cannot add a UNIQUE column, so the constraint is an index on old and new files alike.
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_space ON users(space_id)")
        share_cols = {r["name"] for r in conn.execute("PRAGMA table_info(project_shares)").fetchall()}
        if "blocked_at" not in share_cols:
            conn.execute("ALTER TABLE project_shares ADD COLUMN blocked_at TEXT")
        request_cols = {r["name"] for r in conn.execute("PRAGMA table_info(access_requests)").fetchall()}
        if "notified_at" not in request_cols:
            conn.execute("ALTER TABLE access_requests ADD COLUMN notified_at TEXT")

    def _query(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._connect().execute(sql, params).fetchall()

    def _execute(self, sql: str, params: tuple = ()) -> int:
        """Run one write and commit it, unless a ``transaction()`` is open. Returns the number of rows changed."""
        with self._lock:
            conn = self._connect()
            if self._in_transaction:
                self._check_transaction_open(conn)  # else sqlite3 would silently start another one
                return conn.execute(sql, params).rowcount
            try:
                changed = conn.execute(sql, params).rowcount
                conn.commit()
            except Exception:
                conn.rollback()  # a failed statement would otherwise keep the write lock
                raise
            return changed

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Run the store calls of the ``with`` block as one ``BEGIN IMMEDIATE`` transaction.

        The write lock is taken before the first read, so what the block reads (a project's head) cannot change
        until it commits: other threads wait on the store's lock, other processes on SQLite for the connection's
        ``busy_timeout``, then get ``sqlite3.OperationalError`` ("database is locked") with nothing written. An
        exception in the block rolls everything back. A nested call joins the open transaction.

        Keep the block short (write files before it) and never ``await`` inside it: other coroutines run on the
        same thread and would write into this transaction. A method that calls ``commit()`` itself does not belong
        in it: that is reported as RuntimeError.
        """
        with self._lock:
            if self._in_transaction:
                yield
                return
            conn = self._connect()
            conn.execute("BEGIN IMMEDIATE")
            self._in_transaction = True
            try:
                yield
                self._check_transaction_open(conn)
                conn.commit()
            except BaseException:
                conn.rollback()
                raise
            finally:
                self._in_transaction = False

    @staticmethod
    def _check_transaction_open(conn: sqlite3.Connection) -> None:
        if not conn.in_transaction:
            raise RuntimeError("the transaction was ended by a store method that commits by itself")

    def _execute_in_transaction(self, sql: str, params: tuple) -> int:
        """A write that is only correct together with others: refuse it outside ``transaction()``."""
        with self._lock:
            if not self._in_transaction:
                raise RuntimeError("this write must run inside MetadataStore.transaction()")
            return self._execute(sql, params)

    # ── users ────────────────────────────────────────────────────────────
    # A user is found by the email column, never by hashing the email: an account made by a login provider has a
    # random user_hash, and must be found again when the API runs behind Cloudflare Access (a rollback).
    def get_or_create_user(self, email: str, display_name: Optional[str] = None, *, plan: str = PLAN_MEMBER) -> dict:
        """The user with this email, created on the first visit (Cloudflare Access, dev and anonymous users: members).

        A new user's hash is the email's hash, unless a user of another email holds it (a login account that
        changed its email away), then it is random: the old owner's space never passes to the next one."""
        email = email.strip().lower()
        user = self.get_user_by_email(email)
        if user is not None:
            return user
        with self.transaction():
            user = self.get_user_by_email(email)
            if user is not None:
                return user
            user_hash = user_hash_for_email(email)
            if self.get_user(user_hash) is not None:
                user_hash = None
            return self.create_user(email, display_name or email.split("@")[0], plan=plan, user_hash=user_hash)

    def get_user_by_email(self, email: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM users WHERE email = ?", (email.strip().lower(),))
        return dict(rows[0]) if rows else None

    def create_user(
        self, email: str, display_name: Optional[str], *, plan: str, user_hash: Optional[str] = None,
        space_id: Optional[str] = None, status: str = USER_STATUS_ACTIVE, prior_generations: int = 0,
    ) -> dict:
        """Insert a user (``user_hash`` None: random). Fails when the email is taken: look it up first, in the same
        transaction()."""
        user_hash = user_hash or secrets.token_hex(USER_HASH_BYTES)
        email = email.strip().lower()
        self._execute(
            "INSERT INTO users (user_hash, email, display_name, created_at, space_id, plan, status, prior_generations) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (user_hash, email, display_name or email.split("@")[0], _now(), space_id, plan, status,
             int(prior_generations)),
        )
        return dict(self._query("SELECT * FROM users WHERE user_hash = ?", (user_hash,))[0])

    def get_user(self, user_hash: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM users WHERE user_hash = ?", (user_hash,))
        return dict(rows[0]) if rows else None

    def ensure_space_id(self, user_hash: str) -> str:
        """The user's private space id, created on first use. Unguessable, so never derived from the email."""
        user = self.get_user(user_hash)
        if user and not user["space_id"]:
            # "IS NULL" lets only one of two simultaneous first requests write; both read the stored value.
            self._execute(
                "UPDATE users SET space_id = ? WHERE user_hash = ? AND space_id IS NULL", (new_space_id(), user_hash)
            )
            user = self.get_user(user_hash)
        if not user:
            raise ValueError(f"unknown user: {user_hash}")
        return user["space_id"]

    def set_user_email(self, user_hash: str, email: str) -> None:
        """Change a user's email; check first, in the same transaction(), that no other user has it."""
        self._execute_in_transaction("UPDATE users SET email = ? WHERE user_hash = ?", (email.strip().lower(), user_hash))

    def set_user_display_name(self, user_hash: str, display_name: str) -> None:
        self._execute("UPDATE users SET display_name = ? WHERE user_hash = ?", (display_name, user_hash))

    def set_user_status(self, user_hash: str, status: str) -> bool:
        """'active', 'blocked' or 'deleting'; False for an unknown user."""
        return self._execute("UPDATE users SET status = ? WHERE user_hash = ?", (status, user_hash)) > 0

    def set_user_plan(self, user_hash: str, plan: str) -> bool:
        return self._execute("UPDATE users SET plan = ? WHERE user_hash = ?", (plan, user_hash)) > 0

    def set_user_extra_generations(self, user_hash: str, extra: int) -> bool:
        return self._execute(
            "UPDATE users SET extra_generations = ? WHERE user_hash = ?", (int(extra), user_hash)) > 0

    def users_with_status(self, status: str) -> list[str]:
        return [r["user_hash"] for r in self._query("SELECT user_hash FROM users WHERE status = ?", (status,))]

    def accept_terms(self, user_hash: str) -> None:
        """Record when the user accepted the terms, the first time only."""
        self._execute(
            "UPDATE users SET terms_accepted_at = ? WHERE user_hash = ? AND terms_accepted_at IS NULL",
            (_now(), user_hash),
        )

    # ── login identities ─────────────────────────────────────────────────
    def get_user_by_identity(self, provider: str, subject: str) -> Optional[dict]:
        rows = self._query(
            "SELECT u.* FROM user_identities i JOIN users u ON u.user_hash = i.user_hash "
            "WHERE i.provider = ? AND i.subject = ?",
            (provider, subject),
        )
        return dict(rows[0]) if rows else None

    def get_identity_subject(self, provider: str, user_hash: str) -> Optional[str]:
        """The login of this provider that names the user, if any."""
        rows = self._query(
            "SELECT subject FROM user_identities WHERE provider = ? AND user_hash = ?", (provider, user_hash)
        )
        return rows[0]["subject"] if rows else None

    def add_user_identity(self, provider: str, subject: str, user_hash: str) -> None:
        """Link a login to a user, inside the transaction() that checked neither is linked yet."""
        self._execute_in_transaction(
            "INSERT INTO user_identities (provider, subject, user_hash, created_at) VALUES (?, ?, ?, ?)",
            (provider, subject, user_hash, _now()),
        )

    # ── login sessions ───────────────────────────────────────────────────
    def create_auth_session(
        self, token_hash: str, user_hash: str, provider_session_id: Optional[str], expires_at: int,
        auth_time: Optional[int],
    ) -> None:
        self._execute(
            "INSERT INTO auth_sessions (token_hash, user_hash, provider_session_id, created_at, expires_at, auth_time) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (token_hash, user_hash, provider_session_id, _now(), int(expires_at), auth_time),
        )

    def get_auth_session(self, token_hash: str) -> Optional[dict]:
        """The session with its user's ids, email, plan and status; None when it does not exist (expired or not)."""
        rows = self._query(
            "SELECT s.token_hash, s.provider_session_id, s.expires_at, s.auth_time, u.user_hash, u.space_id, "
            "u.email, u.display_name, u.plan, u.status FROM auth_sessions s JOIN users u ON u.user_hash = s.user_hash "
            "WHERE s.token_hash = ?",
            (token_hash,),
        )
        return dict(rows[0]) if rows else None

    def delete_auth_session(self, token_hash: str) -> int:
        return self._execute("DELETE FROM auth_sessions WHERE token_hash = ?", (token_hash,))

    def delete_auth_sessions_of_provider_session(self, provider_session_id: str) -> int:
        return self._execute("DELETE FROM auth_sessions WHERE provider_session_id = ?", (provider_session_id,))

    def delete_auth_sessions_of_user(self, user_hash: str) -> int:
        return self._execute("DELETE FROM auth_sessions WHERE user_hash = ?", (user_hash,))

    def purge_expired_auth_sessions(self, now: int) -> int:
        return self._execute("DELETE FROM auth_sessions WHERE expires_at <= ?", (int(now),))

    def delete_all_auth_sessions(self) -> int:
        return self._execute("DELETE FROM auth_sessions")

    # ── settings of the server (app_settings) ───────────────────────────
    def get_setting(self, key: str) -> Optional[str]:
        rows = self._query("SELECT value FROM app_settings WHERE key = ?", (key,))
        return rows[0]["value"] if rows else None

    def set_setting(self, key: str, value: str) -> None:
        self._execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (key, value, _now()),
        )

    # ── scene generations (services/generation_credits.py) ──────────────
    def count_generations(self, user_hash: str) -> dict[str, int]:
        """The user's generations by status."""
        rows = self._query(
            "SELECT status, COUNT(*) AS n FROM generations WHERE user_hash = ? GROUP BY status", (user_hash,)
        )
        return {r["status"]: int(r["n"]) for r in rows}

    def create_generation(self, generation_id: str, user_hash: str, status: str,
                          created_at: Optional[str] = None, network: Optional[str] = None) -> None:
        """Inside the transaction() that checked the user may start one. ``network``: the daily_usage scope of the
        network that started it, kept so that a refund gives the network its place back."""
        self._execute_in_transaction(
            "INSERT INTO generations (id, user_hash, status, created_at, network) VALUES (?, ?, ?, ?, ?)",
            (generation_id, user_hash, status, created_at or _now(), network),
        )

    def get_generation(self, generation_id: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM generations WHERE id = ?", (generation_id,))
        return dict(rows[0]) if rows else None

    def generations_with_status(self, status: str) -> list[dict]:
        return [dict(r) for r in self._query(
            "SELECT id, user_hash, created_at, job_id FROM generations WHERE status = ?", (status,))]

    def set_generation_job(self, generation_id: str, job_id: str) -> None:
        self._execute("UPDATE generations SET job_id = ? WHERE id = ?", (job_id, generation_id))

    def remove_generation_scenario(self, scenario_id: str, generation_id: str) -> None:
        self._execute("DELETE FROM generation_scenarios WHERE scenario_id = ? AND generation_id = ?",
                      (scenario_id, generation_id))

    def settle_generation(self, generation_id: str, from_status: str, to_status: str) -> bool:
        """Move a generation from ``from_status`` to ``to_status``; False when it is not in ``from_status`` (any more):
        of two settlements racing, exactly one changes the row."""
        return self._execute(
            "UPDATE generations SET status = ?, settled_at = ? WHERE id = ? AND status = ?",
            (to_status, _now(), generation_id, from_status),
        ) > 0

    def add_generation_scenario(self, scenario_id: str, generation_id: str) -> None:
        self._execute(
            "INSERT OR IGNORE INTO generation_scenarios (scenario_id, generation_id) VALUES (?, ?)",
            (scenario_id, generation_id),
        )

    def find_scenario_generation(self, user_hash: str, scenario_id: str, status: str) -> Optional[dict]:
        """The generation of ``status`` that ``scenario_id`` belongs to, if it is the user's."""
        rows = self._query(
            "SELECT g.* FROM generation_scenarios s JOIN generations g ON g.id = s.generation_id "
            "WHERE s.scenario_id = ? AND g.user_hash = ? AND g.status = ?",
            (scenario_id, user_hash, status),
        )
        return dict(rows[0]) if rows else None

    def add_to_generation(self, generation_id: str, column: str, amount: int, cap: Optional[int] = None) -> bool:
        """Add ``amount`` (may be negative; never below 0) to a counted column, only while the result stays within
        ``cap``: the check and the change are one statement. False when nothing changed."""
        if column not in _GENERATION_COUNTERS:
            raise ValueError(f"not a counted column of a generation: {column}")
        sql = f"UPDATE generations SET {column} = MAX(0, COALESCE({column}, 0) + ?) WHERE id = ?"
        params: tuple = (amount, generation_id)
        if cap is not None:
            sql += f" AND COALESCE({column}, 0) + ? <= ?"
            params += (amount, cap)
        return self._execute(sql, params) > 0

    def get_daily_usage(self, day: str, scope: str, key: str) -> int:
        rows = self._query("SELECT count FROM daily_usage WHERE day = ? AND scope = ? AND key = ?", (day, scope, key))
        return int(rows[0]["count"]) if rows else 0

    def add_daily_usage(self, day: str, scope: str, key: str, amount: int) -> None:
        self._execute(
            "INSERT INTO daily_usage (day, scope, key, count) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(day, scope, key) DO UPDATE SET count = count + excluded.count",
            (day, scope, key, amount),
        )

    def take_daily_usage(self, day: str, scope: str, key: str, amount: int) -> None:
        """Give ``amount`` of a daily counter back (never below 0)."""
        self._execute("UPDATE daily_usage SET count = MAX(0, count - ?) WHERE day = ? AND scope = ? AND key = ?",
                      (int(amount), day, scope, key))

    def purge_network_usage(self, scope_prefix: str, before_day: str) -> None:
        """Forget the counters of networks (scopes starting with ``scope_prefix``) of days before ``before_day``, and
        the network a generation of those days was started from."""
        with self.transaction():
            self._execute("DELETE FROM daily_usage WHERE scope LIKE ? AND day < ?", (scope_prefix + "%", before_day))
            self._execute("UPDATE generations SET network = NULL WHERE network IS NOT NULL AND substr(created_at, 1, 10) < ?",
                          (before_day,))

    def count_used_generations(self, user_hash: str) -> int:
        """Generations the user has used: reserved or spent, plus those of an earlier account (prior_generations)."""
        rows = self._query(
            "SELECT (SELECT COUNT(*) FROM generations WHERE user_hash = ? AND status IN (?, ?)) "
            "+ COALESCE((SELECT prior_generations FROM users WHERE user_hash = ?), 0) AS n",
            (user_hash, GENERATION_STATUS_RESERVED, GENERATION_STATUS_SPENT, user_hash),
        )
        return int(rows[0]["n"])

    # ── what is kept of deleted accounts ─────────────────────────────────
    def put_account_tombstone(self, email_hash: str, blocked: bool, generations_used: int,
                              extra_generations: int) -> None:
        """Keep (or raise) what a deleted account leaves behind; inside the transaction() that read it."""
        self._execute(
            "INSERT INTO account_tombstones (email_hash, blocked, generations_used, extra_generations, deleted_at) "
            "VALUES (?, ?, ?, ?, ?) ON CONFLICT(email_hash) DO UPDATE SET "
            "blocked = MAX(blocked, excluded.blocked), "
            "generations_used = MAX(generations_used, excluded.generations_used), "
            "extra_generations = MAX(extra_generations, excluded.extra_generations), "
            "deleted_at = excluded.deleted_at",
            (email_hash, int(bool(blocked)), int(generations_used), int(extra_generations), _now()),
        )

    def get_account_tombstone(self, email_hash: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM account_tombstones WHERE email_hash = ?", (email_hash,))
        return dict(rows[0]) if rows else None

    def delete_account_tombstone(self, email_hash: str) -> None:
        self._execute("DELETE FROM account_tombstones WHERE email_hash = ?", (email_hash,))

    def purge_account_tombstones(self, deleted_before: str) -> int:
        """Remove what is kept of accounts deleted before ``deleted_before`` (ISO time)."""
        return self._execute("DELETE FROM account_tombstones WHERE deleted_at < ?", (deleted_before,))

    # ── projects ─────────────────────────────────────────────────────────
    def create_project(
        self, space_id: str, name: str, *, project_id: Optional[str] = None, save_revision: int = 0,
        import_units: Optional[str] = None, import_up_axis: Optional[str] = None,
    ) -> dict:
        """``project_id``: one from ``new_project_id()`` that was given out before the project exists."""
        project_id = project_id or new_project_id()
        now = _now()
        self._execute(
            "INSERT INTO projects (project_id, space_id, name, save_revision, import_units, import_up_axis, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (project_id, space_id, name, save_revision, import_units, import_up_axis, now, now),
        )
        return self.get_project(space_id, project_id) or {}

    def get_project(self, space_id: str, project_id: str) -> Optional[dict]:
        """The project's row; None when it does not exist in this space."""
        rows = self._query(
            "SELECT * FROM projects WHERE project_id = ? AND space_id = ?", (project_id, space_id)
        )
        return dict(rows[0]) if rows else None

    def list_projects(self, space_id: str) -> list[dict]:
        """The space's projects, most recently changed first."""
        rows = self._query(
            "SELECT * FROM projects WHERE space_id = ? ORDER BY updated_at DESC, project_id", (space_id,)
        )
        return [dict(r) for r in rows]

    def rename_project(self, space_id: str, project_id: str, name: str) -> Optional[dict]:
        """Rename one of the space's projects; None when it is not theirs."""
        self._execute(
            "UPDATE projects SET name = ?, updated_at = ? WHERE project_id = ? AND space_id = ?",
            (name, _now(), project_id, space_id),
        )
        return self.get_project(space_id, project_id)

    def set_project_import_options(
        self, space_id: str, project_id: str, units: Optional[str], up_axis: Optional[str]
    ) -> None:
        """Units and up axis the next imports force; None: as the file says."""
        self._execute(
            "UPDATE projects SET import_units = ?, import_up_axis = ?, updated_at = ? "
            "WHERE project_id = ? AND space_id = ?",
            (units, up_axis, _now(), project_id, space_id),
        )

    def advance_save_revision(self, space_id: str, project_id: str) -> int:
        """Count one more save of the project's scene; returns the new number. Compare the old one in the same
        transaction() first."""
        self._execute(
            "UPDATE projects SET save_revision = save_revision + 1, updated_at = ? "
            "WHERE project_id = ? AND space_id = ?",
            (_now(), project_id, space_id),
        )
        return (self.get_project(space_id, project_id) or {})["save_revision"]

    def delete_project(self, space_id: str, project_id: str) -> Optional[dict]:
        """Delete a project's rows (revisions and shares too) and return it; its files are the caller's job."""
        with self.transaction():
            row = self.get_project(space_id, project_id)
            if row is None:
                return None
            for table in ("project_shares", "project_revisions", "projects"):
                self._execute(f"DELETE FROM {table} WHERE project_id = ?", (project_id,))
            return row

    def count_projects(self, space_id: str) -> int:
        rows = self._query("SELECT COUNT(*) AS n FROM projects WHERE space_id = ?", (space_id,))
        return int(rows[0]["n"])

    def space_model_bytes(self, space_id: str) -> int:
        """Model storage used by the space, over all its projects."""
        rows = self._query(
            "SELECT COALESCE(SUM(model_bytes), 0) AS n FROM projects WHERE space_id = ?", (space_id,)
        )
        return int(rows[0]["n"])

    # ── project revisions ────────────────────────────────────────────────
    # Not scoped by space: read the project with get_project() first. The writes
    # must run inside transaction(), together with that read.
    def get_project_revision(self, project_id: str, revision: int) -> Optional[dict]:
        rows = self._query(
            "SELECT * FROM project_revisions WHERE project_id = ? AND revision = ?", (project_id, revision)
        )
        return dict(rows[0]) if rows else None

    def list_project_revisions(self, project_id: str) -> list[dict]:
        """Every revision row of a project, newest first (also those whose geometry was deleted)."""
        rows = self._query(
            "SELECT * FROM project_revisions WHERE project_id = ? ORDER BY revision DESC", (project_id,)
        )
        return [dict(r) for r in rows]

    def insert_project_revision(
        self,
        project_id: str,
        revision: int,
        *,
        parent_revision: Optional[int],
        version: int,
        source_kind: str,
        file_name: Optional[str],
        n_objects: int,
        n_triangles: int,
        session_id: Optional[str] = None,
        created_at: Optional[str] = None,
    ) -> None:
        """Add a revision row; pass the manifest's ``created_at`` to keep both equal."""
        self._execute_in_transaction(
            "INSERT INTO project_revisions (project_id, revision, parent_revision, version, session_id, "
            "source_kind, file_name, n_objects, n_triangles, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (project_id, revision, parent_revision, version, session_id, source_kind, file_name, n_objects,
             n_triangles, created_at or _now()),
        )

    def set_project_model(self, space_id: str, project_id: str, model_revision: int, model_bytes: int) -> bool:
        """Move the project's head and record its model storage; False when it is not in this space."""
        return self._execute_in_transaction(
            "UPDATE projects SET model_revision = ?, model_bytes = ?, updated_at = ? "
            "WHERE project_id = ? AND space_id = ?",
            (model_revision, model_bytes, _now(), project_id, space_id),
        ) > 0

    def mark_revision_geometry_deleted(self, project_id: str, revision: int) -> None:
        """The revision's blobs are gone but its manifest stays, because a simulation ran on it."""
        self._execute_in_transaction(
            "UPDATE project_revisions SET geometry_deleted = 1 WHERE project_id = ? AND revision = ?",
            (project_id, revision),
        )

    def delete_project_revision(self, project_id: str, revision: int) -> None:
        self._execute_in_transaction(
            "DELETE FROM project_revisions WHERE project_id = ? AND revision = ?", (project_id, revision)
        )

    # ── user preferences ─────────────────────────────────────────────────
    def get_preferences(self, user_hash: str) -> dict:
        """Return the user's stored preferences blob (empty dict when unset)."""
        if not user_hash:
            return {}
        import json

        rows = self._query("SELECT data FROM user_preferences WHERE user_hash = ?", (user_hash,))
        if not rows:
            return {}
        try:
            parsed = json.loads(rows[0]["data"])
            return parsed if isinstance(parsed, dict) else {}
        except (ValueError, TypeError):
            logger.warning("Corrupt preferences JSON for user %s", user_hash)
            return {}

    def set_preferences(self, user_hash: str, data: dict) -> dict:
        """Upsert the user's preferences blob and return the stored value."""
        import json

        if not user_hash:
            return data
        payload = json.dumps(data)
        self._execute(
            "INSERT INTO user_preferences (user_hash, data, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(user_hash) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            (user_hash, payload, _now()),
        )
        return data

    # ── bug reports ──────────────────────────────────────────────────────
    def add_bug_report(
        self,
        report_id: str,
        category: str,
        description: str,
        context: dict,
        *,
        user_hash: Optional[str] = None,
        user_email: Optional[str] = None,
        space_id: Optional[str] = None,
        page_url: Optional[str] = None,
        project_id: Optional[str] = None,
        user_agent: Optional[str] = None,
        app_version: Optional[str] = None,
        screenshot_path: Optional[str] = None,
    ) -> dict:
        """Insert a bug report row and return it (``context`` stored as JSON)."""
        import json

        self._execute(
            "INSERT INTO bug_reports (id, created_at, user_hash, user_email, workspace_id, category, "
            "description, page_url, model_id, user_agent, app_version, context, screenshot_path) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (report_id, _now(), user_hash, user_email, space_id, category, description,
             page_url, project_id, user_agent, app_version, json.dumps(context), screenshot_path),
        )
        return dict(self._query("SELECT * FROM bug_reports WHERE id = ?", (report_id,))[0])

    def open_bug_reports(self, report_ids: list[str]) -> set[str]:
        """Those of ``report_ids`` that are still open."""
        if not report_ids:
            return set()
        marks = ",".join("?" * len(report_ids))
        rows = self._query(f"SELECT id FROM bug_reports WHERE status = 'open' AND id IN ({marks})", tuple(report_ids))
        return {r["id"] for r in rows}

    def list_bug_reports(self, limit: int = 50, status: Optional[str] = None) -> list[dict]:
        """Most recent bug reports first, optionally filtered by status."""
        if status:
            rows = self._query(
                "SELECT * FROM bug_reports WHERE status = ? ORDER BY created_at DESC LIMIT ?",
                (status, limit),
            )
        else:
            rows = self._query("SELECT * FROM bug_reports ORDER BY created_at DESC LIMIT ?", (limit,))
        return [dict(r) for r in rows]

    # ── custom TTS voices ────────────────────────────────────────────────
    def list_custom_voices(self, user_hash: str) -> list[dict]:
        if not user_hash:
            return []
        rows = self._query(
            "SELECT * FROM custom_voices WHERE user_hash = ? ORDER BY dialect_name, gender", (user_hash,)
        )
        return [dict(r) for r in rows]

    def add_custom_voice(
        self,
        user_hash: str,
        dialect_name: str,
        language_code: str,
        gender: str,
        gemini_voice_id: str,
        description: str,
        expire_time: Optional[str] = None,
    ) -> dict:
        """Insert a custom voice, replacing any previous one for the same
        (user, dialect, gender). Returns the stored row plus ``replaced`` (the
        Gemini voice id that was superseded, so the caller can delete it)."""
        old = self._query(
            "SELECT id, gemini_voice_id FROM custom_voices "
            "WHERE user_hash = ? AND lower(dialect_name) = lower(?) AND gender = ?",
            (user_hash, dialect_name, gender),
        )
        for row in old:
            self._execute("DELETE FROM custom_voices WHERE id = ?", (row["id"],))
        vid = _new_id()
        self._execute(
            "INSERT INTO custom_voices (id, user_hash, dialect_name, language_code, gender, "
            "gemini_voice_id, description, expire_time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (vid, user_hash, dialect_name, language_code, gender, gemini_voice_id, description,
             expire_time, _now()),
        )
        row = dict(self._query("SELECT * FROM custom_voices WHERE id = ?", (vid,))[0])
        row["replaced"] = [r["gemini_voice_id"] for r in old]
        return row

    def delete_custom_voice(self, user_hash: str, voice_id: str) -> Optional[dict]:
        """Delete one of the user's custom voices; returns the deleted row."""
        rows = self._query(
            "SELECT * FROM custom_voices WHERE id = ? AND user_hash = ?", (voice_id, user_hash)
        )
        if not rows:
            return None
        self._execute("DELETE FROM custom_voices WHERE id = ?", (voice_id,))
        return dict(rows[0])

    # ── custom acoustic materials ────────────────────────────────────────
    def list_user_materials(self, user_hash: str) -> list[dict]:
        if not user_hash:
            return []
        rows = self._query(
            "SELECT * FROM user_materials WHERE user_hash = ? ORDER BY lower(name)", (user_hash,)
        )
        return [dict(r) for r in rows]

    def count_user_materials(self, user_hash: str) -> int:
        rows = self._query("SELECT COUNT(*) AS n FROM user_materials WHERE user_hash = ?", (user_hash,))
        return int(rows[0]["n"])

    def get_user_material(self, user_hash: str, material_id: str) -> Optional[dict]:
        rows = self._query(
            "SELECT * FROM user_materials WHERE id = ? AND user_hash = ?", (material_id, user_hash)
        )
        return dict(rows[0]) if rows else None

    def create_user_material(
        self,
        user_hash: str,
        material_id: str,
        name: str,
        description: str,
        coeffs_json: str,
        center_freqs_json: str,
    ) -> dict:
        now = _now()
        self._execute(
            "INSERT INTO user_materials (id, user_hash, name, description, coeffs_json, "
            "center_freqs_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (material_id, user_hash, name, description, coeffs_json, center_freqs_json, now, now),
        )
        return self.get_user_material(user_hash, material_id) or {}

    def update_user_material(
        self,
        user_hash: str,
        material_id: str,
        name: str,
        description: str,
        coeffs_json: str,
    ) -> Optional[dict]:
        """Update one of the user's materials; None when it is not theirs."""
        if self.get_user_material(user_hash, material_id) is None:
            return None
        self._execute(
            "UPDATE user_materials SET name = ?, description = ?, coeffs_json = ?, updated_at = ? "
            "WHERE id = ? AND user_hash = ?",
            (name, description, coeffs_json, _now(), material_id, user_hash),
        )
        return self.get_user_material(user_hash, material_id)

    def delete_user_material(self, user_hash: str, material_id: str) -> Optional[dict]:
        """Delete one of the user's materials; returns the deleted row."""
        row = self.get_user_material(user_hash, material_id)
        if row is None:
            return None
        self._execute(
            "DELETE FROM user_materials WHERE id = ? AND user_hash = ?", (material_id, user_hash)
        )
        return row

    # ── source directivities ─────────────────────────────────────────────
    def list_user_directivities(self, user_hash: str) -> list[dict]:
        if not user_hash:
            return []
        rows = self._query(
            "SELECT * FROM user_directivities WHERE user_hash = ? ORDER BY lower(name)", (user_hash,)
        )
        return [dict(r) for r in rows]

    def count_user_directivities(self, user_hash: str) -> int:
        rows = self._query("SELECT COUNT(*) AS n FROM user_directivities WHERE user_hash = ?", (user_hash,))
        return int(rows[0]["n"])

    def get_user_directivity(self, user_hash: str, directivity_id: str) -> Optional[dict]:
        rows = self._query(
            "SELECT * FROM user_directivities WHERE id = ? AND user_hash = ?", (directivity_id, user_hash)
        )
        return dict(rows[0]) if rows else None

    def create_user_directivity(
        self,
        user_hash: str,
        directivity_id: str,
        name: str,
        fmt: str,
        source_label: str,
        fs: int,
        n_points: int,
        taps: int,
        fit_json: str,
        preview_json: str,
    ) -> dict:
        now = _now()
        self._execute(
            "INSERT INTO user_directivities (id, user_hash, name, format, source_label, fs, n_points, "
            "taps, fit_json, preview_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (directivity_id, user_hash, name, fmt, source_label, int(fs), int(n_points), int(taps),
             fit_json, preview_json, now, now),
        )
        return self.get_user_directivity(user_hash, directivity_id) or {}

    def rename_user_directivity(self, user_hash: str, directivity_id: str, name: str) -> Optional[dict]:
        """Rename one of the user's directivities; None when it is not theirs."""
        if self.get_user_directivity(user_hash, directivity_id) is None:
            return None
        self._execute(
            "UPDATE user_directivities SET name = ?, updated_at = ? WHERE id = ? AND user_hash = ?",
            (name, _now(), directivity_id, user_hash),
        )
        return self.get_user_directivity(user_hash, directivity_id)

    def delete_user_directivity(self, user_hash: str, directivity_id: str) -> Optional[dict]:
        """Delete one of the user's directivities; returns the deleted row."""
        row = self.get_user_directivity(user_hash, directivity_id)
        if row is None:
            return None
        self._execute(
            "DELETE FROM user_directivities WHERE id = ? AND user_hash = ?", (directivity_id, user_hash)
        )
        return row

    # ── public share links ───────────────────────────────────────────────
    # Not scoped by space: read the project with get_project() first, in the same transaction().
    def get_project_share(self, project_id: str) -> Optional[dict]:
        """The project's active link; it has at most one."""
        rows = self._query(
            "SELECT * FROM project_shares WHERE project_id = ? AND revoked_at IS NULL", (project_id,)
        )
        return dict(rows[0]) if rows else None

    def get_or_create_project_share(self, project_id: str) -> dict:
        with self.transaction():
            share = self.get_project_share(project_id)
            if share is None:
                self._execute(
                    "INSERT INTO project_shares (share_id, project_id, created_at) VALUES (?, ?, ?)",
                    (secrets.token_urlsafe(SHARE_ID_BYTES), project_id, _now()),
                )
                share = self.get_project_share(project_id)
            return share or {}

    def find_project_share(self, share_id: str) -> Optional[dict]:
        """A link by its id, also a revoked one."""
        rows = self._query("SELECT * FROM project_shares WHERE share_id = ?", (share_id,))
        return dict(rows[0]) if rows else None

    def add_project_share(self, share_id: str, project_id: str, created_at: str) -> None:
        """Give a new project a link whose id exists already: an old shared scene keeps its link
        (services/shared_scene_import.py). Inside the transaction() that creates the project."""
        self._execute_in_transaction(
            "INSERT INTO project_shares (share_id, project_id, created_at) VALUES (?, ?, ?)",
            (share_id, project_id, created_at),
        )

    def revoke_project_share(self, project_id: str) -> None:
        self._execute(
            "UPDATE project_shares SET revoked_at = ? WHERE project_id = ? AND revoked_at IS NULL",
            (_now(), project_id),
        )

    def resolve_share(self, share_id: str) -> Optional[dict]:
        """The project an active link shows; None for an unknown and for a revoked link, and while the owner's account
        is not active (blocked, being deleted)."""
        rows = self._query(
            "SELECT p.* FROM project_shares s JOIN projects p ON p.project_id = s.project_id "
            "WHERE s.share_id = ? AND s.revoked_at IS NULL AND NOT EXISTS ("
            "SELECT 1 FROM users u WHERE u.space_id = p.space_id AND u.status != ?)",
            (share_id, USER_STATUS_ACTIVE),
        )
        return dict(rows[0]) if rows else None

    def project_share_blocked(self, project_id: str) -> bool:
        """An administrator revoked a link of the project after a report: it may not be shared again."""
        rows = self._query(
            "SELECT 1 FROM project_shares WHERE project_id = ? AND blocked_at IS NOT NULL LIMIT 1", (project_id,))
        return bool(rows)

    def block_share(self, share_id: str) -> bool:
        """Revoke a link (if it is not already) and keep its project from being shared again; False: no such link."""
        now = _now()
        return self._execute(
            "UPDATE project_shares SET revoked_at = COALESCE(revoked_at, ?), blocked_at = COALESCE(blocked_at, ?) "
            "WHERE share_id = ?",
            (now, now, share_id),
        ) > 0

    def revoke_space_shares(self, space_id: str) -> int:
        """Revoke every active link of the space's projects."""
        return self._execute(
            "UPDATE project_shares SET revoked_at = ? WHERE revoked_at IS NULL AND project_id IN "
            "(SELECT project_id FROM projects WHERE space_id = ?)",
            (_now(), space_id),
        )

    # ── reports of shared projects ───────────────────────────────────────
    def count_open_share_reports(self, share_id: str) -> int:
        rows = self._query(
            "SELECT COUNT(*) AS n FROM share_reports WHERE share_id = ? AND status = ?",
            (share_id, SHARE_REPORT_STATUS_OPEN),
        )
        return int(rows[0]["n"])

    def add_share_report(self, share_id: str, project_id: str, reason: str, details: str) -> str:
        report_id = _new_id()
        self._execute(
            "INSERT INTO share_reports (id, share_id, project_id, reason, details, created_at, status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (report_id, share_id, project_id, reason, details, _now(), SHARE_REPORT_STATUS_OPEN),
        )
        return report_id

    def list_share_reports(self, limit: int) -> list[dict]:
        """Open reports first, then newest; with the project's name and whether its link still works."""
        rows = self._query(
            "SELECT r.id, r.share_id, r.reason, r.details, r.created_at, r.status, "
            "COALESCE(p.name, '') AS project_name, "
            "(s.share_id IS NOT NULL AND s.revoked_at IS NULL) AS share_active "
            "FROM share_reports r LEFT JOIN project_shares s ON s.share_id = r.share_id "
            "LEFT JOIN projects p ON p.project_id = r.project_id "
            "ORDER BY (r.status = ?) DESC, r.created_at DESC, r.id DESC LIMIT ?",
            (SHARE_REPORT_STATUS_OPEN, limit),
        )
        return [{**dict(r), "share_active": bool(r["share_active"])} for r in rows]

    def get_share_report(self, report_id: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM share_reports WHERE id = ?", (report_id,))
        return dict(rows[0]) if rows else None

    def close_share_report(self, report_id: str) -> bool:
        return self._execute(
            "UPDATE share_reports SET status = ?, closed_at = COALESCE(closed_at, ?) WHERE id = ?",
            (SHARE_REPORT_STATUS_CLOSED, _now(), report_id),
        ) > 0

    # ── access requests ──────────────────────────────────────────────────
    def upsert_access_request(self, user_hash: str, message: str) -> bool:
        """Store the account's request (one per account, the latest text kept). True when it is new or its text
        changed: sending the same text again only renews its date."""
        with self.transaction():
            old = self._query("SELECT message FROM access_requests WHERE user_hash = ?", (user_hash,))
            self._execute(
                "INSERT INTO access_requests (user_hash, message, created_at) VALUES (?, ?, ?) "
                "ON CONFLICT(user_hash) DO UPDATE SET message = excluded.message, created_at = excluded.created_at",
                (user_hash, message, _now()),
            )
            return not old or old[0]["message"] != message

    def claim_access_notification(self, user_hash: str, now: str, not_after: str) -> bool:
        """Mark the request as announced at ``now`` unless it was announced at ``not_after`` or later. True when
        this call claimed it (one winner when two arrive together)."""
        return self._execute(
            "UPDATE access_requests SET notified_at = ? WHERE user_hash = ? "
            "AND (notified_at IS NULL OR notified_at <= ?)",
            (now, user_hash, not_after),
        ) > 0

    def has_access_request(self, user_hash: str) -> bool:
        return bool(self._query("SELECT 1 FROM access_requests WHERE user_hash = ?", (user_hash,)))

    def delete_access_request(self, user_hash: str) -> None:
        self._execute("DELETE FROM access_requests WHERE user_hash = ?", (user_hash,))

    # ── administration ───────────────────────────────────────────────────
    def add_admin_log(self, admin_hash: str, action: str, target: str, old_value: Optional[str],
                      new_value: Optional[str]) -> None:
        self._execute(
            "INSERT INTO admin_log (created_at, admin_hash, action, target, old_value, new_value) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (_now(), admin_hash, action, target, old_value, new_value),
        )

    def has_plan_decision(self, user_hash: str) -> bool:
        """Whether the plan of this account was ever set by an administrator or by the member-domain rule."""
        return bool(self._query(
            "SELECT 1 FROM admin_log WHERE action = 'plan' AND target = ? LIMIT 1", (user_hash,)))

    def list_admin_log(self) -> list[dict]:
        return [dict(r) for r in self._query("SELECT * FROM admin_log ORDER BY id")]

    @staticmethod
    def _real_users(alias: str) -> tuple[str, tuple]:
        """SQL condition (and its parameters) leaving out anonymous browsers and load-test users."""
        sql = " AND ".join(f"{alias}.email NOT LIKE ? ESCAPE '\\'" for _ in RESERVED_EMAIL_SUFFIXES)
        return sql, tuple("%" + like_escape(suffix) for suffix in RESERVED_EMAIL_SUFFIXES)

    def admin_overview(self, day: str) -> dict:
        """Accounts by plan and status, and what they did on ``day`` (UTC, YYYY-MM-DD)."""
        real, params = self._real_users("u")
        users = self._query(
            "SELECT COUNT(*) AS total, "
            "COALESCE(SUM(u.plan = ?), 0) AS member, COALESCE(SUM(u.plan != ?), 0) AS free, "
            f"COALESCE(SUM(u.status = ?), 0) AS blocked FROM users u WHERE {real}",
            (PLAN_MEMBER, PLAN_MEMBER, USER_STATUS_BLOCKED, *params),
        )[0]
        usage = {r["key"]: int(r["n"]) for r in self._query(
            "SELECT d.key, SUM(d.count) AS n FROM daily_usage d JOIN users u ON u.user_hash = d.scope "
            f"WHERE d.day = ? AND {real} GROUP BY d.key",
            (day, *params),
        )}
        signups = self._query(
            f"SELECT COUNT(*) AS n FROM users u WHERE substr(u.created_at, 1, 10) = ? AND {real}", (day, *params))
        return {"users": {k: int(users[k]) for k in ("total", "free", "member", "blocked")},
                "usage": usage, "signups": int(signups[0]["n"])}

    def admin_users(self, query: str, after: Optional[tuple[int, str, str]], limit: int,
                    user_hash: Optional[str] = None) -> list[dict]:
        """Accounts in one statement (no query per user): those with an open access request first, then newest, by
        ``(has_request, created_at, user_hash)`` descending; ``after`` is the key of the last row of the previous
        page. ``query`` matches the email or the name (its LIKE wildcards are taken literally). ``user_hash``: that
        account only."""
        real, params = self._real_users("u")
        has_request = "(a.user_hash IS NOT NULL)"
        where = [real]
        args: list = [GENERATION_STATUS_RESERVED, GENERATION_STATUS_SPENT, *params]
        if query:
            pattern = f"%{like_escape(query)}%"
            where.append("(u.email LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')")
            args += [pattern, pattern]
        if after is not None:
            where.append(f"({has_request} < ? OR ({has_request} = ? AND (u.created_at < ? OR "
                         "(u.created_at = ? AND u.user_hash < ?))))")
            args += [after[0], after[0], after[1], after[1], after[2]]
        if user_hash is not None:
            where.append("u.user_hash = ?")
            args.append(user_hash)
        rows = self._query(
            "SELECT u.user_hash, u.email, u.display_name, u.plan, u.status, u.extra_generations, u.created_at, "
            f"a.message AS access_request, {has_request} AS has_request, "
            "(SELECT COUNT(*) FROM generations g WHERE g.user_hash = u.user_hash AND g.status IN (?, ?)) "
            "+ COALESCE(u.prior_generations, 0) AS generations_used, "
            "(SELECT COUNT(*) FROM projects p WHERE p.space_id = u.space_id) AS projects "
            "FROM users u LEFT JOIN access_requests a ON a.user_hash = u.user_hash "
            f"WHERE {' AND '.join(where)} "
            f"ORDER BY {has_request} DESC, u.created_at DESC, u.user_hash DESC LIMIT ?",
            (*args, limit),
        )
        return [dict(r) for r in rows]

    # ── account deletion (services/account_deletion_service.py) ─────────
    def table_columns(self) -> dict[str, list[str]]:
        """Every table of the database with its columns."""
        tables = [r["name"] for r in self._query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
        return {t: [c["name"] for c in self._query(f"PRAGMA table_info({t})")] for t in tables}

    def bug_reports_of(self, user_hash: str, email: str, space_id: Optional[str]) -> list[dict]:
        rows = self._query(
            "SELECT id, screenshot_path FROM bug_reports WHERE user_hash = ? OR user_email = ? OR workspace_id = ?",
            (user_hash, email, space_id or user_hash),
        )
        return [dict(r) for r in rows]

    def run_statements(self, statements: list[tuple[str, dict]]) -> list[int]:
        """Run the given statements (SQL written by the caller, never from a request; named parameters) as one
        transaction; returns the rows each changed."""
        with self.transaction():
            return [self._execute(sql, params) for sql, params in statements]

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None


# Process-wide singleton.
metadata_store = MetadataStore()
