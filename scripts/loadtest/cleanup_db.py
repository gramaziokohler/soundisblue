"""
Remove synthetic load-test users (loadtest-*@loadtest.local) and their projects
from the metadata DB. Dry run by default; stop the backend before using --apply.

Usage (on the server, from repo root):
    python scripts/loadtest/cleanup_db.py                 # show what would be removed
    python scripts/loadtest/cleanup_db.py --apply         # delete DB rows
    python scripts/loadtest/cleanup_db.py --apply --files # also delete the folders of their spaces
"""

from __future__ import annotations

import argparse
import shutil
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DB = REPO_ROOT / "backend" / "data" / "app.db"
# One folder per space id in each.
SPACE_DIRS = (
    REPO_ROOT / "backend" / "data" / "projects",
    REPO_ROOT / "backend" / "temp" / "static" / "sounds" / "generated",
)
LOADTEST_EMAIL_LIKE = "loadtest-%@loadtest.local"   # backend LOADTEST_EMAIL_DOMAIN


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--db", type=Path, default=DEFAULT_DB)
    p.add_argument("--apply", action="store_true", help="actually delete (default: dry run)")
    p.add_argument("--files", action="store_true", help="also delete the folders of their spaces on disk")
    args = p.parse_args()

    con = sqlite3.connect(args.db)
    rows = con.execute("SELECT user_hash, space_id FROM users WHERE email LIKE ?", (LOADTEST_EMAIL_LIKE,)).fetchall()
    users = [user_hash for user_hash, _ in rows]
    spaces = [space_id for _, space_id in rows if space_id]  # none: a user of an older build, without projects
    uq = ",".join("?" * len(users))
    sq = ",".join("?" * len(spaces))
    projects = [r[0] for r in con.execute(f"SELECT project_id FROM projects WHERE space_id IN ({sq})", spaces)]
    pq = ",".join("?" * len(projects))
    print(f"{len(users)} load-test users, {len(projects)} projects in {args.db}")

    if args.apply:
        statements = (
            (f"DELETE FROM project_shares WHERE project_id IN ({pq})", projects),
            (f"DELETE FROM project_revisions WHERE project_id IN ({pq})", projects),
            (f"DELETE FROM projects WHERE project_id IN ({pq})", projects),
            (f"DELETE FROM user_preferences WHERE user_hash IN ({uq})", users),
            (f"DELETE FROM users WHERE user_hash IN ({uq})", users),
        )
        with con:
            for sql, params in statements:
                con.execute(sql, params)
        print("Deleted DB rows.")
    con.close()

    for base in SPACE_DIRS:
        for space in spaces:
            folder = base / space
            if folder.is_dir():
                if args.apply and args.files:
                    shutil.rmtree(folder)
                    print(f"removed {folder}")
                else:
                    print(f"would remove {folder}" if not args.apply else f"left on disk: {folder}")

    if not args.apply:
        print("Dry run - pass --apply to delete.")


if __name__ == "__main__":
    main()
