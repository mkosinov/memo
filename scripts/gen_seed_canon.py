#!/usr/bin/env python3
"""Generate the canonical seed-reset SQL script for e2e (GH #310).

Runs at shard-stack startup, right after the seed subprocess (see
scripts/e2e-shard-start.sh): the DB is guaranteed to hold the pristine
seed at that moment, so the snapshot it produces IS the canon. The
Playwright side (fixtures/seed-reset.ts) applies this file before every
test instead of a hand-maintained SQL statement.

Output file layout (one statement stream, applied by `sqlite3` CLI):

    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=OFF;
    BEGIN IMMEDIATE;
    DELETE FROM "<table>";   -- every table except the blacklist
    INSERT INTO "<table>" ("<col>", ...) VALUES (...);  -- seed rows
    COMMIT;

The data block carries the LEDGER UNLOCK MARKER protocol (GH #850
Task 11): the ledger's immutability triggers (`account_operations_no_*`
— RAISE(ABORT) on UPDATE/DELETE unless the marker row exists — see
migration c8a4e2f6b0d9; renamed by the #913 migration e7f2a4c6b8d0
together with the marker value `account-unlock-seed-reset-marker`)
would abort the reset's own DELETE. The generator emits two PLAIN DATA
statements around the transaction when the source schema carries
`account_operations_unlock` (an alembic DB — on a create_all DB there
are no triggers and no marker table, so the canon stays exactly as
before): `INSERT OR REPLACE` of the marker row before `BEGIN IMMEDIATE`
lifts the guard, `DELETE` of the same row after `COMMIT` restores it.
DATA writes from a second process keep the live backend's connections
healthy — a schema change (DROP/CREATE TRIGGER) from outside provably
poisons them ("database disk image is malformed" on their next write,
reproduced deterministically), which is why the marker is DATA, never
DDL.

Blacklist (spec rev 4 §Решение п.3; #482 spec §5; #581 rename):
  - audit_logs — append-only journal, never wiped by design;
  - sessions   — the auth-cookie invariant (GH #252 §3.1): storageState
                 logins from globalSetup must survive per-test resets;
  - domain_events, notification_tasks, notification_task_attempts — the
                 notification journal chain (#581 names): content is
                 nondeterministic (runtime events/tasks/attempts), so it
                 must not be reset nor replayed from a snapshot (the
                 audit_logs precedent, GH #482 §5).
                 notification_templates is NOT blacklisted: it is a
                 deterministic seed table and stays in the canon.

`BEGIN IMMEDIATE` takes the write lock up front (no WAL upgrade deadlock
with the live backend pool); row order is pinned by `ORDER BY rowid` so
the file — and therefore every reset — is byte-deterministic for a given
seed. The write is atomic (tmp file + os.replace); a stale file from a
previous stack is removed up front so a failed generation never leaves a
usable-but-stale canon behind.

Usage: python3 gen_seed_canon.py <db-path> <out-path>
"""
import os
import sqlite3
import sys
import tempfile

BLACKLIST_TABLES = {
    "audit_logs",
    "sessions",
    # #482 §5 — nondeterministic notification journal chain (#581 names;
    # audit_logs precedent):
    "domain_events",
    "notification_tasks",
    "notification_task_attempts",
    # #818 — the stop-crane is OPERATOR state, not seed data: the canon
    # must never bake a sending_paused value in (mirrors CANON_EXCEPTIONS
    # in frontend/admin/e2e/globalSetup.ts — the reset side needs the
    # same exception, or its DELETE plus the settings service's
    # defensive re-seed would silently re-pause the crane mid-run).
    "notification_settings",
}


def sql_literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return repr(value)
    if isinstance(value, bytes):
        return "X'" + value.hex() + "'"
    return "'" + str(value).replace("'", "''") + "'"


def list_tables(conn: sqlite3.Connection) -> list[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master "
        "WHERE type = 'table' AND name NOT LIKE 'sqlite_%' "
        "ORDER BY name"
    ).fetchall()
    return [r[0] for r in rows if r[0] not in BLACKLIST_TABLES]


def list_triggers(conn: sqlite3.Connection) -> list[tuple[str, str]]:
    """(Kept for the docstring contract) — unused since the marker
    protocol replaced the DDL snapshot; the marker needs NO schema
    knowledge beyond the marker table's existence."""
    rows = conn.execute(
        "SELECT name, sql FROM sqlite_master "
        "WHERE type = 'trigger' AND sql IS NOT NULL "
        "ORDER BY name"
    ).fetchall()
    return [(str(r[0]), str(r[1])) for r in rows]


def has_unlock_marker_table(conn: sqlite3.Connection) -> bool:
    """Does the source schema carry the ledger unlock marker table?

    Migration c8a4e2f6b0d9 creates it together with the ledger
    immutability triggers (as `cashbox_operations_unlock`; the #913
    migration e7f2a4c6b8d0 renames it to `account_operations_unlock`);
    a create_all schema (backend unit tests) has neither — the marker
    protocol must not emit statements against a missing table there.
    """
    row = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master "
        "WHERE type = 'table' AND name = 'account_operations_unlock'"
    ).fetchone()
    return bool(row and row[0])


def prepare_certificate_test_reset(conn: sqlite3.Connection) -> bool:
    """Let the test fixture reset its isolated certificate ledger atomically."""
    trigger = "certificate_operations_no_delete"
    row = conn.execute("SELECT sql FROM sqlite_master WHERE name = ?", (trigger,)).fetchone()
    if row is None or not has_unlock_marker_table(conn):
        return False

    marker = "certificate-unlock-seed-reset-marker"
    if marker not in row[0]:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(f"DROP TRIGGER {trigger}")
            guard = (
                "WHEN NOT EXISTS (SELECT 1 FROM account_operations_unlock "
                f"WHERE id = '{marker}')"
            )
            conn.execute(row[0].replace("\nBEGIN", f"\n{guard}\nBEGIN", 1))
    return True


def dump_table(conn: sqlite3.Connection, table: str, out) -> None:
    cols = [r[1] for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()]
    if not cols:
        return
    col_list = ", ".join(f'"{c}"' for c in cols)
    for row in conn.execute(f'SELECT * FROM "{table}" ORDER BY rowid'):
        values = ", ".join(sql_literal(v) for v in row)
        out.write(f'INSERT INTO "{table}" ({col_list}) VALUES ({values});\n')


def main() -> None:
    if len(sys.argv) not in (3, 4) or (len(sys.argv) == 4 and sys.argv[3] != "--certificate-test-reset"):
        sys.exit(f"usage: {sys.argv[0]} <db-path> <out-path> [--certificate-test-reset]")
    db_path, out_path = sys.argv[1:3]

    prepare_fixture = len(sys.argv) == 4
    mode = "rw" if prepare_fixture else "ro"
    conn = sqlite3.connect(f"file:{db_path}?mode={mode}", uri=True)
    try:
        tables = list_tables(conn)
        if not tables:
            sys.exit(f"[gen_seed_canon] no tables found in {db_path} — was the stack seeded?")
        unlock_marker = has_unlock_marker_table(conn)
        certificate_reset = prepare_fixture and prepare_certificate_test_reset(conn)

        # Remove a stale canon up front: a failed generation must abort the
        # stack (set -e in the shard script), never silently keep the old file.
        try:
            os.remove(out_path)
        except FileNotFoundError:
            pass

        out_dir = os.path.dirname(os.path.abspath(out_path))
        fd, tmp_path = tempfile.mkstemp(dir=out_dir, prefix=".canon.", suffix=".sql")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                out.write("-- Canonical seed reset (auto-generated by gen_seed_canon.py, GH #310)\n")
                out.write("-- Apply to a LIVE non-empty test DB: idempotent DELETE + re-INSERT.\n")
                out.write("-- Exceptions by design: audit_logs (append-only), sessions (auth cookies),\n")
                out.write("-- domain_events/notification_tasks/notification_task_attempts (nondeterministic #482).\n")
                out.write("PRAGMA busy_timeout=5000;\n")
                out.write("PRAGMA foreign_keys=OFF;\n")
                # WAL + synchronous=NORMAL: no fsync on commit (the reset runs
                # hundreds of times per shard; crash-durability of a throwaway
                # test DB is worthless, lock-safety is fully preserved).
                out.write("PRAGMA synchronous=NORMAL;\n")
                # Ledger unlock marker (#850): a DATA stand-down for the
                # immutability triggers — lift before the transaction,
                # restore after COMMIT (see the module docstring). The
                # emitted DELETE also keeps the globalSetup canon-sanity
                # table-coverage check satisfied for the marker table.
                if unlock_marker:
                    out.write(
                        "INSERT OR REPLACE INTO account_operations_unlock (id)"
                        " VALUES ('account-unlock-seed-reset-marker');\n"
                    )
                out.write("BEGIN IMMEDIATE;\n")
                for t in tables:
                    if t == "certificate_operations" and certificate_reset:
                        out.write(
                            "INSERT INTO account_operations_unlock (id)"
                            " VALUES ('certificate-unlock-seed-reset-marker');\n"
                        )
                    out.write(f'DELETE FROM "{t}";\n')
                    if t == "certificate_operations" and certificate_reset:
                        out.write(
                            "DELETE FROM account_operations_unlock"
                            " WHERE id = 'certificate-unlock-seed-reset-marker';\n"
                        )
                for t in tables:
                    dump_table(conn, t, out)
                out.write("COMMIT;\n")
                if unlock_marker:
                    out.write(
                        "DELETE FROM account_operations_unlock;\n"
                    )
            os.replace(tmp_path, out_path)
        except BaseException:
            try:
                os.remove(tmp_path)
            except FileNotFoundError:
                pass
            raise
    finally:
        conn.close()

    size = os.path.getsize(out_path)
    print(f"[gen_seed_canon] canon written: {out_path} ({size} bytes, {len(tables)} tables)")


if __name__ == "__main__":
    main()
