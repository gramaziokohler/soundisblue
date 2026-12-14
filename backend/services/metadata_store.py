"""SQLite metadata store — users, sessions, workspaces, membership, blob refs, projects.

This is the durable metadata layer for multi-user / shared-session support.
It stores *metadata only*: all audio/media stays on the filesystem under
``data/`` (content-addressed blobs / workspace dirs). See ``services/paths.py``.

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
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator, Optional

from config.constants import APP_DB_PATH, PROJECT_ID_BYTES, SHARE_ID_BYTES

logger = logging.getLogger(__name__)


ROLE_OWNER = "owner"
ROLE_VIEWER = "viewer"
# Legacy role: older builds let editors save. Only the owner writes now; existing
# editor rows are migrated to viewer in _migrate(). Kept only for that migration.
ROLE_EDITOR = "editor"
VALID_ROLES = (ROLE_OWNER, ROLE_VIEWER)

# Role precedence. Used by ensure_member() so joining through an invite can only
# upgrade a membership, never silently demote it (an owner stays owner).
ROLE_RANK = {ROLE_VIEWER: 1, ROLE_OWNER: 2}

SHARING_PRIVATE = "private"
SHARING_LINK = "link"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _iso_before(seconds: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(seconds=seconds)).isoformat()


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def user_hash_for_email(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()


def _new_id() -> str:
    return uuid.uuid4().hex


_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    user_hash     TEXT PRIMARY KEY,
    email         TEXT UNIQUE NOT NULL,
    display_name  TEXT,
    created_at    TEXT NOT NULL,
    space_id      TEXT  -- private space, see ensure_space_id(); unique index in _migrate()
);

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

-- Workspace-scoped model index. Unlike `model_workspace` (a legacy global
-- one-row-per-model shortcut) this keeps one row per (model, workspace) so two
-- workspaces using the same Speckle model never overwrite each other's routing.
CREATE TABLE IF NOT EXISTS model_workspaces (
    model_id      TEXT NOT NULL,
    workspace_id  TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (model_id, workspace_id)
);

-- Public read-only share links (`/share/<share_id>`). One live (non-revoked)
-- share per (workspace, model); `share_id` is an unguessable capability id.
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
-- user_hash so a user's settings follow their identity across browsers and
-- workspaces. Stored as one JSON blob to keep the schema additive.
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
-- user's library follows their identity across workspaces; band coefficients
-- are JSON arrays aligned with center_freqs.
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
    workspace_id    TEXT,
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

CREATE TABLE IF NOT EXISTS project_shares (
    share_id      TEXT PRIMARY KEY,
    project_id    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    revoked_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_projects_space ON projects(space_id);
CREATE INDEX IF NOT EXISTS idx_project_shares_project ON project_shares(project_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_hash);
CREATE INDEX IF NOT EXISTS idx_bug_reports_created ON bug_reports(created_at);
CREATE INDEX IF NOT EXISTS idx_custom_voices_user ON custom_voices(user_hash);
CREATE INDEX IF NOT EXISTS idx_user_materials_user ON user_materials(user_hash);
CREATE INDEX IF NOT EXISTS idx_user_directivities_user ON user_directivities(user_hash);
CREATE INDEX IF NOT EXISTS idx_members_user ON workspace_members(user_hash);
CREATE INDEX IF NOT EXISTS idx_model_workspace ON model_workspace(workspace_id);
CREATE INDEX IF NOT EXISTS idx_model_workspaces_ws ON model_workspaces(workspace_id);
CREATE INDEX IF NOT EXISTS idx_blob_refs_ws ON blob_refs(workspace_id, model_id);
CREATE INDEX IF NOT EXISTS idx_model_shares_ws ON model_shares(workspace_id, model_id);
"""


def new_project_id() -> str:
    return secrets.token_hex(PROJECT_ID_BYTES)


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
        # SQLite cannot add a UNIQUE column, so the constraint is an index on old and new files alike.
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_space ON users(space_id)")
        invite_cols = {r["name"] for r in conn.execute("PRAGMA table_info(invites)").fetchall()}
        if "max_uses" not in invite_cols:
            conn.execute("ALTER TABLE invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 0")
        if "used_count" not in invite_cols:
            conn.execute("ALTER TABLE invites ADD COLUMN used_count INTEGER NOT NULL DEFAULT 0")
        if "model_id" not in invite_cols:
            conn.execute("ALTER TABLE invites ADD COLUMN model_id TEXT")
        # Owner-only writes: the editor role is gone, every non-owner is a viewer.
        conn.execute(
            "UPDATE workspace_members SET role = ? WHERE role = ?", (ROLE_VIEWER, ROLE_EDITOR)
        )
        conn.execute("UPDATE invites SET role = ? WHERE role = ?", (ROLE_VIEWER, ROLE_EDITOR))
        # workspaces.owner_hash is the source of truth for ownership. Older join
        # flows could overwrite the owner's membership row (owner → editor →
        # viewer), leaving a workspace whose owner can't save. Repair on boot.
        conn.execute(
            "INSERT INTO workspace_members (workspace_id, user_hash, role, joined_at) "
            "SELECT w.id, w.owner_hash, ?, w.created_at FROM workspaces w "
            "WHERE NOT EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id = w.id AND m.user_hash = w.owner_hash)",
            (ROLE_OWNER,),
        )
        conn.execute(
            "UPDATE workspace_members SET role = ? WHERE role != ? AND EXISTS "
            "(SELECT 1 FROM workspaces w WHERE w.id = workspace_members.workspace_id "
            "AND w.owner_hash = workspace_members.user_hash)",
            (ROLE_OWNER, ROLE_OWNER),
        )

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
        same thread and would write into this transaction. Methods that call ``commit()`` themselves
        (``touch_session``, ``revoke_share``, …) do not belong in it; one that does is reported as RuntimeError.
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
    def get_or_create_user(self, email: str, display_name: Optional[str] = None) -> dict:
        email = email.strip().lower()
        uh = user_hash_for_email(email)
        rows = self._query("SELECT * FROM users WHERE user_hash = ?", (uh,))
        if rows:
            return dict(rows[0])
        default_name = display_name or email.split("@")[0]
        self._execute(
            "INSERT OR IGNORE INTO users (user_hash, email, display_name, created_at) VALUES (?, ?, ?, ?)",
            (uh, email, default_name, _now()),
        )
        return dict(self._query("SELECT * FROM users WHERE user_hash = ?", (uh,))[0])

    def get_user(self, user_hash: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM users WHERE user_hash = ?", (user_hash,))
        return dict(rows[0]) if rows else None

    def ensure_space_id(self, user_hash: str) -> str:
        """The user's private space id, created on first use. Unguessable, so never derived from the email."""
        user = self.get_user(user_hash)
        if user and not user["space_id"]:
            # "IS NULL" lets only one of two simultaneous first requests write; both read the stored value.
            self._execute(
                "UPDATE users SET space_id = ? WHERE user_hash = ? AND space_id IS NULL", (_new_id(), user_hash)
            )
            user = self.get_user(user_hash)
        if not user:
            raise ValueError(f"unknown user: {user_hash}")
        return user["space_id"]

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
        workspace_id: Optional[str] = None,
        page_url: Optional[str] = None,
        model_id: Optional[str] = None,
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
            (report_id, _now(), user_hash, user_email, workspace_id, category, description,
             page_url, model_id, user_agent, app_version, json.dumps(context), screenshot_path),
        )
        return dict(self._query("SELECT * FROM bug_reports WHERE id = ?", (report_id,))[0])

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

    # ── workspaces ───────────────────────────────────────────────────────
    def create_workspace(self, owner_hash: str, name: str, workspace_id: Optional[str] = None) -> dict:
        wid = workspace_id or _new_id()
        now = _now()
        self._execute(
            "INSERT OR IGNORE INTO workspaces (id, owner_hash, name, sharing_mode, revision, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 1, ?, ?)",
            (wid, owner_hash, name, SHARING_PRIVATE, now, now),
        )
        self._execute(
            "INSERT OR IGNORE INTO workspace_members (workspace_id, user_hash, role, joined_at) VALUES (?, ?, ?, ?)",
            (wid, owner_hash, ROLE_OWNER, now),
        )
        return self.get_workspace(wid)  # type: ignore[return-value]

    def get_workspace(self, workspace_id: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM workspaces WHERE id = ?", (workspace_id,))
        return dict(rows[0]) if rows else None

    def get_or_create_default_workspace(self, user_hash: str, name: str) -> dict:
        rows = self._query(
            "SELECT w.* FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id "
            "WHERE m.user_hash = ? AND w.owner_hash = ? ORDER BY w.created_at ASC LIMIT 1",
            (user_hash, user_hash),
        )
        if rows:
            return dict(rows[0])
        return self.create_workspace(user_hash, name)

    def get_owned_workspace(self, user_hash: str) -> Optional[dict]:
        """The single workspace this user owns (oldest owned), if any.

        Enforces the "one user = one workspace" model: users join many
        workspaces as members but own exactly one personal workspace.
        """
        rows = self._query(
            "SELECT w.* FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id "
            "WHERE m.user_hash = ? AND w.owner_hash = ? ORDER BY w.created_at ASC LIMIT 1",
            (user_hash, user_hash),
        )
        return dict(rows[0]) if rows else None

    def set_sharing_mode(self, workspace_id: str, mode: str) -> None:
        if mode not in (SHARING_PRIVATE, SHARING_LINK):
            raise ValueError(f"invalid sharing mode: {mode}")
        self._execute(
            "UPDATE workspaces SET sharing_mode = ?, updated_at = ? WHERE id = ?",
            (mode, _now(), workspace_id),
        )

    def rename_workspace(self, workspace_id: str, name: str) -> None:
        self._execute(
            "UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?",
            (name, _now(), workspace_id),
        )

    def bump_revision(self, workspace_id: str) -> int:
        self._execute(
            "UPDATE workspaces SET revision = revision + 1, updated_at = ? WHERE id = ?",
            (_now(), workspace_id),
        )
        ws = self.get_workspace(workspace_id)
        return int(ws["revision"]) if ws else 0

    # ── membership ───────────────────────────────────────────────────────
    def ensure_member(self, workspace_id: str, user_hash: str, role: str) -> tuple[bool, str]:
        """Add a membership if absent, or upgrade it when ``role`` outranks the
        current one. Never downgrades — an owner keeps their role even if
        they open a lower-privilege invite link to their own workspace.

        Returns ``(changed, effective_role)``.
        """
        if role not in VALID_ROLES:
            raise ValueError(f"invalid role: {role}")
        current = self.get_member_role(workspace_id, user_hash)
        if current is None:
            self._execute(
                "INSERT INTO workspace_members (workspace_id, user_hash, role, joined_at) VALUES (?, ?, ?, ?)",
                (workspace_id, user_hash, role, _now()),
            )
            return True, role
        if ROLE_RANK.get(role, 0) > ROLE_RANK.get(current, 0):
            self._execute(
                "UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_hash = ?",
                (role, workspace_id, user_hash),
            )
            return True, role
        return False, current

    def get_member_role(self, workspace_id: str, user_hash: str) -> Optional[str]:
        rows = self._query(
            "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_hash = ?",
            (workspace_id, user_hash),
        )
        return rows[0]["role"] if rows else None

    def list_workspaces_for_user(self, user_hash: str) -> list[dict]:
        rows = self._query(
            "SELECT w.*, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id "
            "WHERE m.user_hash = ? ORDER BY w.updated_at DESC",
            (user_hash,),
        )
        return [dict(r) for r in rows]

    def list_members(self, workspace_id: str) -> list[dict]:
        rows = self._query(
            "SELECT m.user_hash, m.role, m.joined_at, u.email, u.display_name "
            "FROM workspace_members m LEFT JOIN users u ON u.user_hash = m.user_hash "
            "WHERE m.workspace_id = ? ORDER BY m.joined_at ASC",
            (workspace_id,),
        )
        return [dict(r) for r in rows]

    def remove_member(self, workspace_id: str, user_hash: str) -> None:
        self._execute(
            "DELETE FROM workspace_members WHERE workspace_id = ? AND user_hash = ?",
            (workspace_id, user_hash),
        )

    def transfer_ownership(self, workspace_id: str, from_hash: str, to_hash: str) -> bool:
        """Move ownership to another existing member. The caller becomes a
        viewer — only the owner's changes are saved."""
        with self._lock:
            conn = self._connect()
            cur = conn.execute(
                "UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_hash = ? AND role = ?",
                (ROLE_VIEWER, workspace_id, from_hash, ROLE_OWNER),
            )
            if cur.rowcount == 0:
                conn.rollback()
                return False
            cur2 = conn.execute(
                "UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_hash = ?",
                (ROLE_OWNER, workspace_id, to_hash),
            )
            if cur2.rowcount == 0:
                conn.rollback()
                return False
            conn.execute(
                "UPDATE workspaces SET owner_hash = ?, updated_at = ? WHERE id = ?",
                (to_hash, _now(), workspace_id),
            )
            conn.commit()
            return True

    def count_members_by_role(self, workspace_id: str, role: str) -> int:
        rows = self._query(
            "SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = ?",
            (workspace_id, role),
        )
        return int(rows[0]["n"]) if rows else 0

    # ── sessions ─────────────────────────────────────────────────────────
    def get_session(self, token: str) -> Optional[dict]:
        if not token:
            return None
        rows = self._query("SELECT * FROM sessions WHERE token_hash = ?", (hash_token(token),))
        return dict(rows[0]) if rows else None

    def create_session(self, token: str, user_hash: str, workspace_id: str) -> dict:
        now = _now()
        self._execute(
            "INSERT OR REPLACE INTO sessions (token_hash, user_hash, workspace_id, created_at, last_seen) "
            "VALUES (?, ?, ?, ?, ?)",
            (hash_token(token), user_hash, workspace_id, now, now),
        )
        return self.get_session(token)  # type: ignore[return-value]

    def touch_session(self, token: str, min_interval_s: int = 300) -> None:
        """Refresh last_seen, but only if it is stale (avoids a write per poll)."""
        if not token:
            return
        with self._lock:
            conn = self._connect()
            conn.execute(
                "UPDATE sessions SET last_seen = ? WHERE token_hash = ? "
                "AND (last_seen IS NULL OR last_seen < ?)",
                (_now(), hash_token(token), _iso_before(min_interval_s)),
            )
            conn.commit()

    def set_session_workspace(self, token: str, workspace_id: str) -> None:
        self._execute(
            "UPDATE sessions SET workspace_id = ?, last_seen = ? WHERE token_hash = ?",
            (workspace_id, _now(), hash_token(token)),
        )

    def sessions_for_workspace(self, workspace_id: str) -> list[dict]:
        rows = self._query("SELECT * FROM sessions WHERE workspace_id = ?", (workspace_id,))
        return [dict(r) for r in rows]

    def sessions_for_user(self, user_hash: str) -> list[dict]:
        rows = self._query("SELECT * FROM sessions WHERE user_hash = ?", (user_hash,))
        return [dict(r) for r in rows]

    def set_workspace_for_token_hash(self, token_hash: str, workspace_id: str) -> None:
        self._execute(
            "UPDATE sessions SET workspace_id = ?, last_seen = ? WHERE token_hash = ?",
            (workspace_id, _now(), token_hash),
        )

    # ── model ↔ workspace index (for ?model_id= bootstrap) ───────────────
    def link_model(self, model_id: str, workspace_id: str) -> None:
        now = _now()
        self._execute(
            "INSERT INTO model_workspace (model_id, workspace_id, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(model_id) DO UPDATE SET workspace_id = excluded.workspace_id, updated_at = excluded.updated_at",
            (model_id, workspace_id, now),
        )
        self._execute(
            "INSERT INTO model_workspaces (model_id, workspace_id, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(model_id, workspace_id) DO UPDATE SET updated_at = excluded.updated_at",
            (model_id, workspace_id, now),
        )

    def resolve_model_workspace(self, model_id: str, prefer_workspace_id: Optional[str] = None) -> Optional[str]:
        """Resolve which workspace owns `model_id`.

        Prefers the explicitly requested workspace when it has the model, then
        the most recently updated workspace that still exists. Falls back to the
        legacy global index for pre-migration databases.
        """
        if prefer_workspace_id:
            rows = self._query(
                "SELECT 1 FROM model_workspaces WHERE model_id = ? AND workspace_id = ?",
                (model_id, prefer_workspace_id),
            )
            if rows:
                return prefer_workspace_id
        rows = self._query(
            "SELECT mw.workspace_id FROM model_workspaces mw JOIN workspaces w ON w.id = mw.workspace_id "
            "WHERE mw.model_id = ? ORDER BY mw.updated_at DESC LIMIT 1",
            (model_id,),
        )
        if rows:
            return rows[0]["workspace_id"]
        legacy = self._query("SELECT workspace_id FROM model_workspace WHERE model_id = ?", (model_id,))
        return legacy[0]["workspace_id"] if legacy else None

    def unlink_model(self, model_id: str) -> None:
        self._execute("DELETE FROM model_workspace WHERE model_id = ?", (model_id,))
        self._execute("DELETE FROM model_workspaces WHERE model_id = ?", (model_id,))

    # ── invites ──────────────────────────────────────────────────────────
    def create_invite(
        self,
        workspace_id: str,
        role: str,
        created_by: str,
        expires_at: Optional[str] = None,
        max_uses: int = 0,
        model_id: Optional[str] = None,
    ) -> str:
        if role not in VALID_ROLES:
            raise ValueError(f"invalid role: {role}")
        token = uuid.uuid4().hex
        self._execute(
            "INSERT INTO invites "
            "(token_hash, workspace_id, role, created_by, created_at, expires_at, revoked, max_uses, used_count, model_id) "
            "VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)",
            (
                hash_token(token),
                workspace_id,
                role,
                created_by,
                _now(),
                expires_at,
                max(0, int(max_uses)),
                model_id,
            ),
        )
        return token

    def resolve_invite(self, token: str) -> Optional[dict]:
        rows = self._query("SELECT * FROM invites WHERE token_hash = ?", (hash_token(token),))
        if not rows:
            return None
        invite = dict(rows[0])
        if invite["revoked"]:
            return None
        expires = invite.get("expires_at")
        if expires and expires < _now():
            return None
        max_uses = int(invite.get("max_uses") or 0)
        if max_uses > 0 and int(invite.get("used_count") or 0) >= max_uses:
            return None
        return invite

    def record_invite_use(self, token: str) -> None:
        self._execute(
            "UPDATE invites SET used_count = used_count + 1 WHERE token_hash = ?",
            (hash_token(token),),
        )

    def list_invites(self, workspace_id: str) -> list[dict]:
        """Invite metadata for management UI. `token_hash` is exposed as `id` —
        it is a one-way hash and cannot be used to join."""
        rows = self._query(
            "SELECT token_hash, role, created_by, created_at, expires_at, revoked, max_uses, used_count, model_id "
            "FROM invites WHERE workspace_id = ? ORDER BY created_at DESC",
            (workspace_id,),
        )
        out: list[dict] = []
        for r in rows:
            d = dict(r)
            d["id"] = d.pop("token_hash")
            d["revoked"] = bool(d["revoked"])
            out.append(d)
        return out

    def revoke_invite_by_id(self, workspace_id: str, invite_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            cur = conn.execute(
                "UPDATE invites SET revoked = 1 WHERE token_hash = ? AND workspace_id = ?",
                (invite_id, workspace_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def revoke_invite(self, token: str) -> None:
        self._execute("UPDATE invites SET revoked = 1 WHERE token_hash = ?", (hash_token(token),))

    # ── public share links ───────────────────────────────────────────────
    def get_share(self, workspace_id: str, model_id: str) -> Optional[dict]:
        rows = self._query(
            "SELECT * FROM model_shares WHERE workspace_id = ? AND model_id = ? AND revoked_at IS NULL "
            "ORDER BY created_at DESC LIMIT 1",
            (workspace_id, model_id),
        )
        return dict(rows[0]) if rows else None

    def get_or_create_share(self, workspace_id: str, model_id: str, created_by: str) -> dict:
        existing = self.get_share(workspace_id, model_id)
        if existing:
            return existing
        share_id = secrets.token_urlsafe(SHARE_ID_BYTES)
        self._execute(
            "INSERT INTO model_shares (share_id, workspace_id, model_id, created_by, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (share_id, workspace_id, model_id, created_by, _now()),
        )
        return self.get_share(workspace_id, model_id) or {}

    def revoke_share(self, workspace_id: str, model_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            cur = conn.execute(
                "UPDATE model_shares SET revoked_at = ? WHERE workspace_id = ? AND model_id = ? AND revoked_at IS NULL",
                (_now(), workspace_id, model_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def regenerate_share(self, workspace_id: str, model_id: str, created_by: str) -> dict:
        self.revoke_share(workspace_id, model_id)
        return self.get_or_create_share(workspace_id, model_id, created_by)

    def resolve_share(self, share_id: str) -> Optional[dict]:
        rows = self._query(
            "SELECT * FROM model_shares WHERE share_id = ? AND revoked_at IS NULL", (share_id,)
        )
        return dict(rows[0]) if rows else None

    # ── blobs (media registry / refcounting — used by the media layer) ───
    def register_blob(self, blob_hash: str, ext: str = "", mime: str = "", byte_size: int = 0, duration: Optional[float] = None) -> None:
        self._execute(
            "INSERT OR IGNORE INTO blobs (hash, ext, mime, byte_size, duration, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (blob_hash, ext, mime, byte_size, duration, _now()),
        )

    def add_blob_ref(self, blob_hash: str, workspace_id: str, model_id: Optional[str], kind: str, ref_key: str) -> None:
        self._execute(
            "INSERT OR IGNORE INTO blob_refs (hash, workspace_id, model_id, kind, ref_key) VALUES (?, ?, ?, ?, ?)",
            (blob_hash, workspace_id, model_id, kind, ref_key),
        )

    def remove_model_blob_refs(self, workspace_id: str, model_id: str) -> list[str]:
        """Drop a model's refs; return the hashes that may now be unreferenced."""
        rows = self._query(
            "SELECT DISTINCT hash FROM blob_refs WHERE workspace_id = ? AND model_id = ?",
            (workspace_id, model_id),
        )
        hashes = [r["hash"] for r in rows]
        self._execute("DELETE FROM blob_refs WHERE workspace_id = ? AND model_id = ?", (workspace_id, model_id))
        return hashes

    def is_blob_referenced(self, blob_hash: str) -> bool:
        rows = self._query("SELECT 1 FROM blob_refs WHERE hash = ? LIMIT 1", (blob_hash,))
        return bool(rows)

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None


# Process-wide singleton.
metadata_store = MetadataStore()
