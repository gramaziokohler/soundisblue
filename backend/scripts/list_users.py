"""Admin tool (read-only): every user's email, projects and space id.

Reads data/app.db (SELECT only). Run from backend/:

    python scripts/list_users.py                 # all users
    python scripts/list_users.py --active 30     # only users who changed a project in the last 30 min

Columns:
    SINCE        first visit
    LAST CHANGE  newest save, upload or rename of one of their projects
    MODELS       storage their models use
    SPACE        their folder under data/projects/ (private: the addresses of their media hold it)
"""

import argparse
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config.constants import APP_DB_PATH  # noqa: E402

USERS_SQL = """
SELECT u.email, u.created_at, u.space_id,
       COUNT(p.project_id) AS n_projects, MAX(p.updated_at) AS last_change, COALESCE(SUM(p.model_bytes), 0) AS bytes
FROM users u LEFT JOIN projects p ON p.space_id = u.space_id
GROUP BY u.user_hash
ORDER BY last_change DESC, u.created_at DESC
"""


def _time(value: str | None) -> str:
    return (value or "-")[:19].replace("T", " ")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--active", type=int, metavar="MIN", help="only users who changed a project in the last MIN min")
    args = parser.parse_args()

    conn = sqlite3.connect(f"file:{APP_DB_PATH}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(USERS_SQL).fetchall()
    conn.close()

    if args.active is not None:
        cutoff = (datetime.now(timezone.utc) - timedelta(minutes=args.active)).isoformat()
        rows = [r for r in rows if r["last_change"] and r["last_change"] >= cutoff]

    print(f"{'EMAIL':34} {'SINCE (UTC)':19} {'PROJECTS':>8} {'LAST CHANGE (UTC)':19} {'MODELS':>9} SPACE")
    for r in rows:
        print(f"{r['email'][:34]:34} {_time(r['created_at']):19} {r['n_projects']:>8} {_time(r['last_change']):19} "
              f"{r['bytes'] / 1e6:>6.1f} MB {r['space_id'] or '-'}")
    print(f"\n{len(rows)} user(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
