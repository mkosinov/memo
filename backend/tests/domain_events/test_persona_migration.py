"""#611 Task 1 Step 1 — RED tests for the persona migration chain.

The chain under test does not exist yet: ``OLD_HEAD`` below pins today's
chain head (``d4f6a8b0c2e1``) and ``command.upgrade(cfg, "head")`` must
carry a seeded DB PAST it (a preflight revision, then expand /
backfill / contract, each with a working downgrade):

* preflight — the chain's FIRST revision stops loudly on any of the
  unrepresentable states (NULL / unknown ``users.role``, duplicate
  staff / client links, ``role='client'`` with a staff link, sessions
  whose owner user is gone), leaves the DB untouched and names the
  offending user ids / session tokens;
* upgrade — identity links move onto the cards (``staff.user_id`` /
  ``clients.user_id``), sessions get a NOT NULL ``audience``
  ('staff'/'client', enforced by a CHECK), client-only users end with
  ``role IS NULL``, the users-side link columns disappear, and the
  named phone/email uniques survive the batch table recreation;
* downgrade — the pre-migration shape is restored (reverse links,
  ``role='client'`` back from NULL, named constraints preserved) until
  shared-account data makes it unrepresentable (role NULL without a
  client card; a staff link without a staff role) — then it stops
  loudly, without partially downgrading.

Staging note: two violations cannot be INSERTed into the real OLD_HEAD
schema (``users.role`` is NOT NULL; UNIQUE constraints are autoindexes
SQLite refuses to DROP), so ``_rebuild_users`` rebuilds ``users`` with
the constraint / NOT NULL surgically removed while preserving every
other named constraint (verified against the pinned OLD_HEAD DDL).

RED state (pre-implementation): ``head == OLD_HEAD`` — every upgrade
below is a no-op, so the migrated-shape assertions (tests 1, 7–11)
fail outright, and the four preflight tests fail with "DID NOT RAISE".
"""

from __future__ import annotations

import re
import shutil
import sqlite3
from dataclasses import dataclass
from pathlib import Path

import pytest
from alembic.config import Config

from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[2]

#: Today's alembic head — the last revision BEFORE the persona chain.
OLD_HEAD = "d4f6a8b0c2e1"
# The #611 downgrade guard lives in the 611 audit-role-snapshot
# migration: its downgrade preflight raises BEFORE applying, so a
# failing walk from head stops exactly here. Migrations stacked on
# top (audience GH #284, tariff_type GH #676, ...) are clean and
# get undone before the guard fires (GH #676 conformance update).
AUDIT_SNAPSHOT_REVISION = "f2a4b6c8d0e2"

#: Dev DB (real-data round trip). Recreated by backend/scripts/recreate_dev_db.sh.
DEV_DB = BACKEND_DIR / "memo.db"

pytestmark = pytest.mark.pure_unit  # own tmp-file DBs; the session DB is untouched

_TS = "2026-11-01 10:00:00"

# Seed ids — stable and readable; later subtasks reference them.
U_ADMIN, U_MASTER, U_CLIENT, U_BOTH = "u-admin", "u-master", "u-client", "u-both"
S_ADMIN, S_MASTER, S_BOTH = "s-admin", "s-master", "s-both"
C_CLIENT, C_BOTH, C_ORPHAN = "c-client", "c-both", "c-orphan"
TOK_ADMIN, TOK_MASTER, TOK_CLIENT, TOK_BOTH = (
    "tok-admin",
    "tok-master",
    "tok-client",
    "tok-both",
)

#: an orphan-session staging pair: ``u-orphan`` is deliberately NEVER
#: inserted — the session below points at a user that does not exist
#: (possible only in legacy DBs written with FK enforcement off).
U_ORPHAN, TOK_ORPHAN = "u-orphan", "tok-orphan"

#: token → (owner user id, expected session audience after the migration).
SESSION_AUDIENCES = {
    TOK_ADMIN: (U_ADMIN, "staff"),
    TOK_MASTER: (U_MASTER, "staff"),
    TOK_CLIENT: (U_CLIENT, "client"),
    TOK_BOTH: (U_BOTH, "staff"),
}

#: snake_case aliases handed to the tests via the fixture.
_IDS = {
    "u_admin": U_ADMIN,
    "u_master": U_MASTER,
    "u_client": U_CLIENT,
    "u_both": U_BOTH,
    "s_admin": S_ADMIN,
    "s_master": S_MASTER,
    "s_both": S_BOTH,
    "c_client": C_CLIENT,
    "c_both": C_BOTH,
    "c_orphan": C_ORPHAN,
}


# ── raw-SQL helpers (the ORM models change in a later subtask — no src imports)


def _alembic_config(db_url: str) -> Config:
    """Alembic config bound to a temp DB (same overrides as test_migration.py)."""
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _db_url(path: Path) -> str:
    return f"sqlite:///{path}"


def _version(path: Path) -> str:
    con = sqlite3.connect(path)
    try:
        return con.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    finally:
        con.close()


def _columns(path: Path, table: str) -> set[str]:
    con = sqlite3.connect(path)
    try:
        return {row[1] for row in con.execute(f"PRAGMA table_info({table})")}
    finally:
        con.close()


def _one(path: Path, sql: str, params: tuple = ()):
    con = sqlite3.connect(path)
    try:
        return con.execute(sql, params).fetchone()[0]
    finally:
        con.close()


def _table_ddl(path: Path, table: str) -> str:
    con = sqlite3.connect(path)
    try:
        return con.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
            (table,),
        ).fetchone()[0]
    finally:
        con.close()


def _fk_targets(path: Path, tables: tuple[str, ...]) -> dict[str, dict[str, str]]:
    """{table: {from_column: referenced_table}} from PRAGMA foreign_key_list."""
    con = sqlite3.connect(path)
    try:
        return {
            table: {
                row[3]: row[2]
                for row in con.execute(f"PRAGMA foreign_key_list({table})")
            }
            for table in tables
        }
    finally:
        con.close()


def _alembic_tmp_tables(path: Path) -> list[str]:
    """Table names a batch recreate may have forgotten to clean up."""
    con = sqlite3.connect(path)
    try:
        return [
            row[0]
            for row in con.execute(
                "SELECT name FROM sqlite_master WHERE name LIKE '_alembic_tmp_%'"
            )
        ]
    finally:
        con.close()


def _run(path: Path, sql: str, params: tuple = ()) -> None:
    con = sqlite3.connect(path)
    try:
        con.execute(sql, params)
        con.commit()
    finally:
        con.close()


def _insert_staff(path: Path, sid: str, first_name: str, last_name: str) -> None:
    _run(
        path,
        "INSERT INTO staff (id, first_name, last_name, avatar_url, sort_order,"
        " created_at, updated_at, is_active)"
        " VALUES (?, ?, ?, NULL, 0, ?, ?, 1)",
        (sid, first_name, last_name, _TS, _TS),
    )


def _insert_client(path: Path, cid: str, name: str, phone: str) -> None:
    _run(
        path,
        "INSERT INTO clients (id, name, phone, email, channel, created_at,"
        " updated_at, is_active) VALUES (?, ?, ?, NULL, 'phone', ?, ?, 1)",
        (cid, name, phone, _TS, _TS),
    )


def _insert_user(
    path: Path,
    uid: str,
    *,
    role: str | None,
    phone: str,
    staff_id: str | None = None,
    client_id: str | None = None,
    email: str | None = None,
) -> None:
    _run(
        path,
        "INSERT INTO users (id, phone, email, password_hash, role, staff_id,"
        " client_id, email_is_confirmed, phone_is_confirmed, created_at,"
        " updated_at, is_active)"
        " VALUES (?, ?, ?, NULL, ?, ?, ?, 1, 1, ?, ?, 1)",
        (uid, phone, email, role, staff_id, client_id, _TS, _TS),
    )


def _insert_session(path: Path, token: str, uid: str) -> None:
    _run(
        path,
        "INSERT INTO sessions (token, user_id, created_at, last_extended_at,"
        " idle_deadline, absolute_deadline)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (token, uid, _TS, _TS, "2026-11-01 11:00:00", "2026-11-08 10:00:00"),
    )


def _rebuild_users(
    path: Path,
    *,
    drop_unique: str | None = None,
    nullable: str | None = None,
) -> None:
    """Rebuild ``users`` dropping one named UNIQUE constraint and/or one
    column's NOT NULL — staging that the REAL OLD_HEAD schema forbids
    (SQLite autoindexes cannot be DROPped; the column refuses NULL).
    Preflight must catch these states in a production-shaped DB anyway.
    Every other named constraint survives the rebuild."""
    con = sqlite3.connect(path)
    con.isolation_level = None
    try:
        ddl = con.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
        ).fetchone()[0]
        new_ddl = ddl
        if drop_unique:
            stripped = re.sub(
                rf"\s*CONSTRAINT {drop_unique} UNIQUE \([^)]*\),?", "", new_ddl
            )
            assert stripped != new_ddl, f"{drop_unique} not found in users DDL"
            # if the removed constraint was the last line, the previous
            # line now dangles a comma before the closing paren
            stripped = re.sub(r",\s*\)", "\n)", stripped)
            new_ddl = stripped
        if nullable:
            relaxed, n = re.subn(
                rf"(\b{nullable} [A-Z]+(?:\([^)]*\))?) NOT NULL", r"\1", new_ddl
            )
            assert n == 1, f"column {nullable!r}: {n} NOT NULL matches (want 1)"
            new_ddl = relaxed
        body = new_ddl.replace(
            'CREATE TABLE "users"', "CREATE TABLE users_rebuild", 1
        )
        con.execute("PRAGMA foreign_keys=OFF")
        con.execute("BEGIN")
        con.execute(body)
        con.execute("INSERT INTO users_rebuild SELECT * FROM users")
        con.execute("DROP TABLE users")
        con.execute("ALTER TABLE users_rebuild RENAME TO users")
        con.execute("COMMIT")
        con.execute("PRAGMA foreign_keys=ON")
    finally:
        con.close()


# ── fixture: clean DB at OLD_HEAD + deterministic persona seed


@dataclass
class MigDB:
    cfg: Config
    path: Path
    url: str
    ids: dict[str, str]


def _seed(path: Path) -> None:
    _insert_staff(path, S_ADMIN, "Alisa", "Adminova")
    _insert_staff(path, S_MASTER, "Masha", "Masterova")
    _insert_staff(path, S_BOTH, "Boris", "Bothin")
    _insert_staff(path, "s-extra", "Extra", "Spare")  # unowned — for test 6

    _insert_client(path, C_CLIENT, "Cleo Client", "+79990000101")
    _insert_client(path, C_BOTH, "Bo Bothcard", "+79990000102")
    _insert_client(path, C_ORPHAN, "Orcha Orphan", "+79990000103")

    _insert_user(
        path, U_ADMIN, role="admin", staff_id=S_ADMIN,
        phone="+79990000201", email="admin@example.test",
    )
    _insert_user(
        path, U_MASTER, role="master", staff_id=S_MASTER,
        phone="+79990000202", email="master@example.test",
    )
    _insert_user(
        path, U_CLIENT, role="client", client_id=C_CLIENT,
        phone="+79990000101",  # same phone as the client card (phone-bound user)
    )
    _insert_user(
        path, U_BOTH, role="master", staff_id=S_BOTH, client_id=C_BOTH,
        phone="+79990000204", email="both@example.test",
    )

    _insert_session(path, TOK_ADMIN, U_ADMIN)
    _insert_session(path, TOK_MASTER, U_MASTER)
    _insert_session(path, TOK_CLIENT, U_CLIENT)
    _insert_session(path, TOK_BOTH, U_BOTH)


@pytest.fixture
def mig_db(tmp_path: Path) -> MigDB:
    """A clean temp DB upgraded to OLD_HEAD and seeded with the four
    canonical persona states + one session per user."""
    path = tmp_path / "persona.db"
    url = _db_url(path)
    command.upgrade(_alembic_config(url), OLD_HEAD)
    _seed(path)
    return MigDB(cfg=_alembic_config(url), path=path, url=url, ids=dict(_IDS))


# ── shared post-migration state assertions (tests 1 and 10)


def _assert_migrated_state(path: Path) -> None:
    """The full post-upgrade contract: links on the cards, audiences
    classified, client-only role NULL, users-side columns gone, CHECK +
    uniques in place and enforced."""
    con = sqlite3.connect(path)
    try:
        # identity links live on the staff/client cards now
        staff_links = dict(con.execute("SELECT id, user_id FROM staff").fetchall())
        assert staff_links[S_ADMIN] == U_ADMIN, "s-admin lost its admin user"
        assert staff_links[S_MASTER] == U_MASTER, "s-master lost its master user"
        assert staff_links[S_BOTH] == U_BOTH, "s-both lost its user"
        client_links = dict(con.execute("SELECT id, user_id FROM clients").fetchall())
        assert client_links[C_CLIENT] == U_CLIENT, "c-client lost its user"
        assert client_links[C_BOTH] == U_BOTH, "c-both lost its user"
        assert client_links[C_ORPHAN] is None, "c-orphan must stay unlinked"

        # every session classified by its owner's persona
        audiences = dict(con.execute("SELECT token, audience FROM sessions").fetchall())
        expected = {tok: aud for tok, (_, aud) in SESSION_AUDIENCES.items()}
        assert audiences == expected, f"audience drift: {audiences}"

        # role: client-only → NULL, staff roles untouched
        roles = dict(con.execute("SELECT id, role FROM users").fetchall())
        assert roles[U_CLIENT] is None, "client-only user must end with role NULL"
        assert roles[U_ADMIN] == "admin" and roles[U_MASTER] == "master"
        assert roles[U_BOTH] == "master"

        # the users-side link columns are gone
        users_cols = {row[1] for row in con.execute("PRAGMA table_info(users)")}
        assert "staff_id" not in users_cols, "users.staff_id survived the migration"
        assert "client_id" not in users_cols, "users.client_id survived the migration"

        # sessions.audience is NOT NULL and CHECK-guarded
        sess_info = {row[1]: row for row in con.execute("PRAGMA table_info(sessions)")}
        assert "audience" in sess_info, "sessions.audience missing"
        assert sess_info["audience"][3] == 1, "sessions.audience must be NOT NULL"
        sess_ddl = _table_ddl(path, "sessions").lower()
        assert "check" in sess_ddl, "sessions DDL has no CHECK constraint"
        assert "'staff'" in sess_ddl and "'client'" in sess_ddl, (
            f"sessions CHECK must allow exactly staff/client: {_table_ddl(path, 'sessions')}"
        )

        # a UNIQUE index exists on staff.user_id and on clients.user_id
        for table in ("staff", "clients"):
            uniques = [
                row
                for row in con.execute(f"PRAGMA index_list({table})").fetchall()
                if row[2]  # unique flag
            ]
            covered = any(
                [c[2] for c in con.execute(f"PRAGMA index_info({row[1]})").fetchall()]
                == ["user_id"]
                for row in uniques
            )
            assert covered, f"no UNIQUE index on {table}.user_id"

        # the named users uniques survived the batch recreation
        users_ddl = _table_ddl(path, "users").lower()
        for name in ("uq_users_phone", "uq_users_email"):
            assert name in users_ddl, f"named constraint {name} lost on users"

        # FK targets survive the batch recreations: the cards reference
        # users, sessions keeps its owner FK, users itself is FK-free
        # (both persona link FKs died with their columns)
        fks = _fk_targets(path, ("sessions", "staff", "clients", "users"))
        assert fks["sessions"] == {"user_id": "users"}, f"sessions FKs: {fks['sessions']}"
        assert fks["staff"] == {"user_id": "users"}, f"staff FKs: {fks['staff']}"
        assert fks["clients"] == {"user_id": "users"}, f"clients FKs: {fks['clients']}"
        assert fks["users"] == {}, (
            f"users must be FK-free at head, got: {fks['users']}"
        )

        # batch mode leaves no scratch tables behind
        leftovers = _alembic_tmp_tables(path)
        assert not leftovers, f"batch scratch tables left behind: {leftovers}"

        # the unique is enforced: a second staff row with the same user_id is rejected
        with pytest.raises(sqlite3.IntegrityError):
            con.execute(
                "INSERT INTO staff (id, first_name, last_name, avatar_url,"
                " sort_order, created_at, updated_at, is_active, user_id)"
                " VALUES ('s-dup', 'Dup', 'Dupov', NULL, 0, ?, ?, 1, ?)",
                (_TS, _TS, U_ADMIN),
            )
    finally:
        con.close()


# ── 1. happy-path upgrade


def test_identity_links_and_session_audiences_migrate(mig_db: MigDB) -> None:
    """Upgrade to head: links move onto the cards, sessions get their
    audience, client-only role becomes NULL, the shape contract holds."""
    command.upgrade(mig_db.cfg, "head")
    _assert_migrated_state(mig_db.path)


# ── 2–7. preflight stops on each of the six unrepresentable states


def _expect_preflight_stop(mig: MigDB, needles: list[str]) -> None:
    """The upgrade must raise (any exception class), name every
    offending id + the word "preflight", and leave the DB untouched."""
    with pytest.raises(Exception) as excinfo:
        command.upgrade(mig.cfg, "head")
    msg = str(excinfo.value)
    for needle in needles:
        assert needle in msg, f"{needle!r} missing from: {msg!r}"
    assert "preflight" in msg.lower(), f"'preflight' missing from: {msg!r}"
    assert _version(mig.path) == OLD_HEAD, "a failed preflight must not advance"
    assert "user_id" not in _columns(mig.path, "staff"), (
        "a failed preflight must not touch the schema"
    )


def test_preflight_stops_on_null_role(mig_db: MigDB) -> None:
    """role IS NULL (staged: NOT NULL surgically relaxed) → stop + id + no-op DB."""
    _rebuild_users(mig_db.path, nullable="role")
    _insert_user(mig_db.path, "u-broken", role=None, phone="+79990000901")
    _expect_preflight_stop(mig_db, ["u-broken"])


def test_preflight_stops_on_unknown_role(mig_db: MigDB) -> None:
    """role='superuser' → stop + id + no-op DB."""
    _insert_user(
        mig_db.path, "u-super", role="superuser",
        phone="+79990000902", email="super@example.test",
    )
    _expect_preflight_stop(mig_db, ["u-super"])


def test_preflight_stops_on_duplicate_staff_link(mig_db: MigDB) -> None:
    """Two users → one staff card (staged: uq_users_staff_id dropped)
    → stop + BOTH ids + no-op DB."""
    _rebuild_users(mig_db.path, drop_unique="uq_users_staff_id")
    _insert_user(
        mig_db.path, "u-dup1", role="admin", staff_id=S_MASTER,
        phone="+79990000903", email="dup1@example.test",
    )
    _insert_user(
        mig_db.path, "u-dup2", role="master", staff_id=S_MASTER,
        phone="+79990000904", email="dup2@example.test",
    )
    _expect_preflight_stop(mig_db, ["u-dup1", "u-dup2"])


def test_preflight_stops_on_duplicate_client_link(mig_db: MigDB) -> None:
    """Two users → one client card (staged: uq_users_client_id dropped)
    → stop + BOTH ids + no-op DB."""
    _rebuild_users(mig_db.path, drop_unique="uq_users_client_id")
    _insert_user(
        mig_db.path, "u-dup1", role="client", client_id=C_ORPHAN,
        phone="+79990000905", email="cdup1@example.test",
    )
    _insert_user(
        mig_db.path, "u-dup2", role="client", client_id=C_ORPHAN,
        phone="+79990000906", email="cdup2@example.test",
    )
    _expect_preflight_stop(mig_db, ["u-dup1", "u-dup2"])


def test_preflight_stops_on_client_role_with_staff_link(mig_db: MigDB) -> None:
    """role='client' + staff_id set (an unrepresentable hybrid) → stop + id + no-op DB."""
    _insert_user(
        mig_db.path, "u-mixed", role="client", staff_id="s-extra",
        phone="+79990000907", email="mixed@example.test",
    )
    _expect_preflight_stop(mig_db, ["u-mixed"])


def test_preflight_stops_on_orphan_session(mig_db: MigDB) -> None:
    """A session whose user_id has no matching users.id (possible only
    in legacy DBs written with FK OFF) cannot be classified — preflight
    stops and names the session token + the orphan user id."""
    _insert_session(mig_db.path, TOK_ORPHAN, U_ORPHAN)  # raw sqlite3: FK off, INSERT succeeds
    _expect_preflight_stop(mig_db, [TOK_ORPHAN, U_ORPHAN])


# ── 7–9. downgrade: restoration and its hard stops


def test_downgrade_restores_original_schema(mig_db: MigDB) -> None:
    """head → OLD_HEAD: reverse links, role='client' back from NULL,
    audience/link columns gone, ALL named users constraints preserved."""
    command.upgrade(mig_db.cfg, "head")
    assert _version(mig_db.path) != OLD_HEAD, (
        "the persona chain did not advance past d4f6a8b0c2e1 — nothing to downgrade"
    )
    command.downgrade(mig_db.cfg, OLD_HEAD)
    assert _version(mig_db.path) == OLD_HEAD, "downgrade did not land on OLD_HEAD"

    users_cols = _columns(mig_db.path, "users")
    assert {"staff_id", "client_id"} <= users_cols, "link columns not restored"
    assert _one(mig_db.path, "SELECT staff_id FROM users WHERE id=?", (U_ADMIN,)) == S_ADMIN
    assert _one(mig_db.path, "SELECT staff_id FROM users WHERE id=?", (U_MASTER,)) == S_MASTER
    assert _one(mig_db.path, "SELECT client_id FROM users WHERE id=?", (U_BOTH,)) == C_BOTH
    assert _one(mig_db.path, "SELECT client_id FROM users WHERE id=?", (U_CLIENT,)) == C_CLIENT

    roles = {}
    con = sqlite3.connect(mig_db.path)
    try:
        roles = dict(con.execute("SELECT id, role FROM users").fetchall())
    finally:
        con.close()
    assert roles[U_CLIENT] == "client", "client-only role not restored from NULL"
    assert roles[U_ADMIN] == "admin" and roles[U_MASTER] == "master"
    assert roles[U_BOTH] == "master"

    assert "audience" not in _columns(mig_db.path, "sessions"), (
        "sessions.audience survived the downgrade"
    )
    assert "user_id" not in _columns(mig_db.path, "staff"), "staff.user_id survived"
    assert "user_id" not in _columns(mig_db.path, "clients"), "clients.user_id survived"

    users_ddl = _table_ddl(mig_db.path, "users").lower()
    for name in (
        "uq_users_phone",
        "uq_users_email",
        "uq_users_staff_id",
        "uq_users_client_id",
        "fk_users_staff_id_staff",
        "fk_users_client_id_clients",
    ):
        assert name in users_ddl, f"named constraint {name} not restored on users"

    # FK targets restored exactly: users carries the two persona links
    # back, sessions keeps its owner FK, the cards are FK-free again —
    # and the batch recreations left no scratch tables behind
    fks = _fk_targets(mig_db.path, ("sessions", "staff", "clients", "users"))
    assert fks["users"] == {"staff_id": "staff", "client_id": "clients"}, (
        f"users FK targets not restored: {fks['users']}"
    )
    assert fks["sessions"] == {"user_id": "users"}, f"sessions FKs: {fks['sessions']}"
    assert fks["staff"] == {}, f"staff must be FK-free at OLD_HEAD: {fks['staff']}"
    assert fks["clients"] == {}, f"clients must be FK-free at OLD_HEAD: {fks['clients']}"
    leftovers = _alembic_tmp_tables(mig_db.path)
    assert not leftovers, f"batch scratch tables left behind: {leftovers}"


def test_downgrade_stops_when_role_null_without_client_link(mig_db: MigDB) -> None:
    """A role-NULL user whose client card was unlinked cannot be mapped
    back to role='client' — downgrade stops loudly and fully."""
    command.upgrade(mig_db.cfg, "head")
    _run(mig_db.path, "UPDATE clients SET user_id = NULL WHERE id = ?", (C_CLIENT,))

    with pytest.raises(Exception) as excinfo:
        command.downgrade(mig_db.cfg, OLD_HEAD)
    assert U_CLIENT in str(excinfo.value), (
        f"{U_CLIENT!r} missing from: {str(excinfo.value)!r}"
    )
    # The guard fires in the 611-audit-snapshot downgrade's own preflight,
    # BEFORE that step touches anything: the walk stops exactly at its
    # revision — the guarded step applied nothing, and nothing below it
    # (the pre-#611 shape) was reached. Migrations stacked ABOVE the guard
    # are clean (no data guards) and may already be undone at this point.
    assert _version(mig_db.path) == AUDIT_SNAPSHOT_REVISION, (
        "the guard must stop the downgrade at its own revision"
    )


def test_downgrade_stops_on_staff_link_without_staff_role(mig_db: MigDB) -> None:
    """A staff card pointing at a role-NULL user is unmappable back —
    downgrade stops loudly and fully."""
    command.upgrade(mig_db.cfg, "head")
    _run(mig_db.path, "UPDATE staff SET user_id = ? WHERE id = ?", (U_CLIENT, S_MASTER))

    with pytest.raises(Exception) as excinfo:
        command.downgrade(mig_db.cfg, OLD_HEAD)
    assert U_CLIENT in str(excinfo.value), (
        f"{U_CLIENT!r} missing from: {str(excinfo.value)!r}"
    )
    # Same stop point as the client-link twin above: the guard raises in
    # its own preflight, so the version rests at the guard revision.
    assert _version(mig_db.path) == AUDIT_SNAPSHOT_REVISION, (
        "the guard must stop the downgrade at its own revision"
    )


# ── 10. round trip


def test_upgrade_downgrade_upgrade_round_trip(mig_db: MigDB) -> None:
    """head → OLD_HEAD → head → OLD_HEAD → head: every leg clean, the
    final migrated state equals the single-upgrade contract."""
    command.upgrade(mig_db.cfg, "head")
    command.downgrade(mig_db.cfg, OLD_HEAD)
    command.upgrade(mig_db.cfg, "head")
    command.downgrade(mig_db.cfg, OLD_HEAD)
    command.upgrade(mig_db.cfg, "head")
    _assert_migrated_state(mig_db.path)


# ── 11. real dev-DB copy round trip


@pytest.mark.skipif(
    not DEV_DB.exists(),
    reason=f"dev DB {DEV_DB} is missing (recreate with bash backend/scripts/recreate_dev_db.sh)",
)
def test_dev_db_copy_round_trip(tmp_path: Path) -> None:
    """The real dev DB survives head → OLD_HEAD → head: client-only
    users demoted to role NULL with exactly one back-linked card, and
    every pre-migration staff link (users with a staff role) lands on
    the staff card."""
    dst = tmp_path / DEV_DB.name
    for suffix in ("", "-wal", "-shm"):
        src = DEV_DB.with_name(DEV_DB.name + suffix)
        if src.exists():
            shutil.copy(src, tmp_path / (dst.name + suffix))

    cfg = _alembic_config(_db_url(dst))
    # Normalize the copy to head FIRST — since the persona chain landed,
    # recreate_dev_db.sh stamps the dev DB at head (users.staff_id is
    # gone there), while a fresh checkout may still carry the pre-#611
    # shape; this leg migrates the latter and no-ops on the former. The
    # identity links are captured AT HEAD — they live on the cards now.
    command.upgrade(cfg, "head")
    con = sqlite3.connect(dst)
    try:
        pre_links = con.execute(
            "SELECT s.id, s.user_id FROM staff s"
            " JOIN users u ON u.id = s.user_id"
            " WHERE u.role IN ('admin', 'master')"
        ).fetchall()
    finally:
        con.close()

    command.downgrade(cfg, OLD_HEAD)
    command.upgrade(cfg, "head")

    con = sqlite3.connect(dst)
    try:
        # a user whose phone matches a client card is client-only now
        for uid, phone in con.execute("SELECT id, phone FROM users").fetchall():
            if phone is None:
                continue
            matches = con.execute(
                "SELECT id FROM clients WHERE phone = ?", (phone,)
            ).fetchall()
            if not matches:
                continue
            role = con.execute("SELECT role FROM users WHERE id = ?", (uid,)).fetchone()[0]
            assert role is None, (
                f"user {uid} (phone {phone} matches a client card) must be client-only"
            )
            linked = con.execute(
                "SELECT id FROM clients WHERE user_id = ?", (uid,)
            ).fetchall()
            assert len(linked) == 1, (
                f"user {uid}: expected exactly one back-linked client card, got {linked}"
            )
        # every staff identity link captured at head survives the round trip
        for sid, uid in pre_links:
            back = con.execute(
                "SELECT user_id FROM staff WHERE id = ?", (sid,)
            ).fetchone()
            assert back is not None and back[0] == uid, (
                f"staff card {sid} (linked to user {uid})"
                f" lost the identity link: {back}"
            )
    finally:
        con.close()


# ── 12. audit role snapshot nullable (#611 5.3) ──────────────────────────────


def _audit_notnull(path: Path) -> int:
    """The ``notnull`` flag of ``audit_logs.user_role`` (PRAGMA col 3)."""
    con = sqlite3.connect(path)
    try:
        info = {
            row[1]: row for row in con.execute("PRAGMA table_info(audit_logs)")
        }
        return info["user_role"][3]
    finally:
        con.close()


def _audit_roles(path: Path) -> dict[str, str | None]:
    """journal rows by id → their ``user_role`` snapshot."""
    con = sqlite3.connect(path)
    try:
        return dict(con.execute("SELECT id, user_role FROM audit_logs").fetchall())
    finally:
        con.close()


def test_audit_user_role_nullable_up_down_up(mig_db: MigDB) -> None:
    """audit_logs.user_role becomes NULLable at head — a role-less
    (client-only) actor journals with a NULL snapshot (#611 5.3). The
    downgrade fills NULLs with a safe existing role value and restores
    NOT NULL; up → down → up on a fresh DB is re-runnable and keeps
    every row."""
    command.upgrade(mig_db.cfg, "head")

    # NULLable at head: PRAGMA says so and a NULL snapshot inserts fine.
    assert _audit_notnull(mig_db.path) == 0, (
        "audit_logs.user_role must be nullable at head"
    )
    _run(
        mig_db.path,
        "INSERT INTO audit_logs (id, user_id, user_role, action, entity,"
        " entity_id, entity_label, created_at)"
        " VALUES ('a-staff', ?, 'master', 'update', 'services', 'svc-1',"
        " 'Гончарка', ?)",
        (U_MASTER, _TS),
    )
    _run(
        mig_db.path,
        "INSERT INTO audit_logs (id, user_id, user_role, action, entity,"
        " entity_id, entity_label, created_at)"
        " VALUES ('a-roleless', ?, NULL, 'create', 'records', 'rec-1',"
        " 'Запись', ?)",
        (U_CLIENT, _TS),
    )

    # downgrade one step: NOT NULL restored, NULLs filled with a safe
    # existing role value.
    command.downgrade(mig_db.cfg, "d8a6f0c4e2b9")
    assert _version(mig_db.path) == "d8a6f0c4e2b9"
    assert _audit_notnull(mig_db.path) == 1, (
        "audit_logs.user_role must be NOT NULL below the 5.3 revision"
    )
    roles = _audit_roles(mig_db.path)
    assert roles["a-staff"] == "master", "staff snapshot must survive"
    assert roles["a-roleless"] == "admin", (
        f"NULL snapshot must be filled with a safe role value, got {roles['a-roleless']!r}"
    )
    # the restored NOT NULL is enforced
    with pytest.raises(sqlite3.IntegrityError):
        _run(
            mig_db.path,
            "INSERT INTO audit_logs (id, user_id, user_role, action, entity,"
            " entity_id, entity_label, created_at)"
            " VALUES ('a-null', ?, NULL, 'create', 'records', 'rec-2',"
            " 'Запись', ?)",
            (U_CLIENT, _TS),
        )

    # re-upgrade: nullable again, both rows intact.
    command.upgrade(mig_db.cfg, "head")
    assert _audit_notnull(mig_db.path) == 0
    assert _audit_roles(mig_db.path) == {
        "a-staff": "master",
        "a-roleless": "admin",
    }
