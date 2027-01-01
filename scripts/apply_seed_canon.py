#!/usr/bin/env python3
"""Apply the canonical seed-reset SQL (GH #310) through PYTHON sqlite3.

The applier MUST be python — NOT the sqlite3 CLI (GH #850 Task 11). The
backend registers a python ``lower()`` UDF (GH #212 full-Unicode folding,
GH #599 the deterministic flag) and dictionary tables carry FUNCTIONAL
partial unique indexes ``lower(trim(name))`` among active rows —
``ux_accounts_active_lower_name`` and ``ux_payment_methods_active_lower_name``
(#913: the #850 cashboxes renamed to accounts plus the new methods table)
and their twin ``ux_specialties_lower_title``. Index entries that
the sqlite3 CLI (builtin ``lower``) writes for those tables diverge from
what the backend's UDF-registered connections maintain: their next
index-maintenance UPDATE dies with "database disk image is malformed"
(reproduced deterministically — python sqlite3 3.45.1 vs Apple CLI
3.43.2, UDF-registered connection only). Applying through python
sqlite3 WITH the same UDF registered writes entries byte-equivalent to
the backend's own semantics, and the poison disappears.

The markers themselves stay plain DATA (see gen_seed_canon.py: the
ledger unlock marker row is emitted by the generator as INSERT/DELETE
statements) — no DDL happens here.

Usage: apply_seed_canon.py <db-path> <canon-path>
"""
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "backend"))

from src.domain.phone_digits import to_national_digits  # noqa: E402


def _memo_phone_national(value):
    """Mirror of the backend connect listener's UDF (src/db/database.py)."""
    return to_national_digits(value)


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(f"usage: {sys.argv[0]} <db-path> <canon-path>")
    db_path, canon_path = sys.argv[1], sys.argv[2]

    import sqlite3

    conn = sqlite3.connect(db_path)
    try:
        # Mirror the backend connect listener's UDF registrations EXACTLY
        # (src/db/database.py) — see the module docstring for why.
        conn.create_function(
            "lower",
            1,
            lambda s: s.lower() if s is not None else None,
            deterministic=True,
        )
        conn.create_function("memo_phone_national", 1, _memo_phone_national)
        conn.execute("PRAGMA busy_timeout=5000")
        with open(canon_path, encoding="utf-8") as fh:
            conn.executescript(fh.read())
        conn.commit()
    finally:
        conn.close()


if __name__ == "__main__":
    main()
