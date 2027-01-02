"""#850 cashboxes — migration tests (the records_source precedent).

Covers spec 2026-12-21-cashboxes-850-design.md, section
«Миграция и совместимость»:

* the three built-in cashboxes seed under FIXED uuids, zero commission;
* every legacy-method payment gets its cashbox and the initial ``receipt``
  ledger row: ``amount * 100`` kopecks, ``posting_revision = 1``, service
  and cashbox-name snapshots from the current record → activity → service
  link, ``actor_id = NULL`` («Система (миграция)»), ``payment_at`` /
  ``posted_at`` = the historical payment's ``created_at``;
* a payment without a legacy method stays unassigned and outside the
  ledger; the ``method`` column is gone at the #850 revision;
* a repeated backfill pass — the migration's OWN backfill SQL replayed
  against the already-migrated DB — creates no second ledger rows;
* a payment with a broken payment → record → activity → service chain
  aborts the upgrade BEFORE any DDL: the RuntimeError names the broken
  count and the DB stays at the parent revision (no cashboxes tables, no
  backfilled column — the pre-flight guarantee);
* the ledger is immutable: UPDATE and DELETE hit the RAISE(ABORT) triggers.

#913 PIN: the assertions stop at ``MIGRATION_REVISION`` (the #850 head,
c8a4e2f6b0d9) — the #913 chain RENAMES the cashbox world away from head
(``cashboxes`` → ``accounts``, ``cashbox_operations`` →
``account_operations``, ``payments.cashbox_id`` → ``payment_method_id``),
so upgrading to full head would void every ``cashbox*`` assertion here.
The #913 rename/transfer effects are covered by
``test_migration_accounts_913.py``, which migrates FROM this very #850
world to head — one migration, one test file, no overlap.
"""
import importlib.util
import sqlite3
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]

# Revision right BEFORE the #850 cashboxes migration (its parent).
PARENT_REVISION = "c6e2a0b8d4f8"
MIGRATION_REVISION = "c8a4e2f6b0d9"

# #913 PIN: the chain stops at the #850 head — full-head upgrades would
# rename the cashbox world away (see the module docstring).
TARGET_REVISION = MIGRATION_REVISION

# Fixed uuids of the built-in cashboxes (deterministic seed canon).
CASH_ID = "b86e9bfe-1e0b-580b-a7d4-286a2e47f625"
CARD_ID = "fee1289b-d6b8-5e88-8761-68a098e0d315"
TRANSFER_ID = "e061c273-a91e-50ad-8145-d6a7724ad3b1"

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched

# (payment_id, record_id, amount_rubles, method, created_at) — distinct
# historical dates so posted_at can be asserted against the payment's own
# created_at. The 4th payment has NO method: it must stay unassigned.
_TEST_PAYMENTS = (
    ("p1", "r1", 100, "cash", "2024-01-10 09:00:00"),
    ("p2", "r2", 200, "card", "2024-02-11 10:20:30"),
    ("p3", "r3", 300, "transfer", "2024-03-12 11:45:00"),
    ("p4", "r4", 400, None, "2024-04-13 08:05:59"),
)

# The shared chain for all four payments: staff → master → activity 'a1'
# (service 'svc1', «Услуга») + location. Raw INSERTs satisfy the NOT NULLs
# of the schema AT THE PARENT REVISION (services carries specialty_id, not
# the legacy specialty enum — the dictionary migration already landed).
_SEED_CHAIN_SQL = (
    "INSERT INTO staff (id, first_name, last_name, sort_order, is_active,"
    " created_at, updated_at) VALUES ('m1', 'Анна', 'Тестовая', 0, 1,"
    " datetime('now'), datetime('now'))",
    "INSERT INTO masters (staff_id, color, is_active, created_at, updated_at)"
    " VALUES ('m1', '#5B8C7A', 1, datetime('now'), datetime('now'))",
    "INSERT INTO specialties (id, title, created_at, updated_at)"
    " VALUES ('spec1', 'Живопись', datetime('now'), datetime('now'))",
    "INSERT INTO services (id, title, description, image_url, specialty_id,"
    " min_age, duration, record_info, is_active, created_at, updated_at)"
    " VALUES ('svc1', 'Услуга', 'о', 'https://example.com/x.jpg', 'spec1',"
    " 6, 90, 'и', 1, datetime('now'), datetime('now'))",
    "INSERT INTO locations (id, title, capacity, sort_order, is_active,"
    " created_at, updated_at) VALUES ('loc1', 'Студия', 20, 0, 1,"
    " datetime('now'), datetime('now'))",
    "INSERT INTO activities (id, master_id, service_id, location_id, start,"
    " duration, capacity, is_private, created_at, updated_at)"
    " VALUES ('a1', 'm1', 'svc1', 'loc1', datetime('now', '+1 day'), 90,"
    " 10, 0, datetime('now'), datetime('now'))",
)


def _cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _upgrade(db_path: Path, revision: str) -> None:
    command.upgrade(_cfg(db_path), revision)


def _seed_legacy_payments(db_path: Path) -> None:
    """Seed the activity chain + 4 legacy payments at the parent revision.

    The global src.db listener keeps ``PRAGMA foreign_keys=ON`` for every
    SQLAlchemy engine in the process, so the inserts follow the real FK
    order (staff/specialty/location → service → activity → records →
    payments).
    """
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        for sql in _SEED_CHAIN_SQL:
            conn.execute(text(sql))
        for pid, rid, amount, method, created_at in _TEST_PAYMENTS:
            conn.execute(text(
                "INSERT INTO records (id, activity_id, client_id, status,"
                " seats, comment, custom_price, created_at, updated_at)"
                " VALUES (:rid, 'a1', NULL, 'visited', 1, NULL, NULL,"
                " :ts, :ts)"
            ), {"rid": rid, "ts": created_at})
            conn.execute(text(
                "INSERT INTO payments (record_id, amount, method, id,"
                " created_at, updated_at)"
                " VALUES (:rid, :amount, :method, :pid, :ts, :ts)"
            ), {"rid": rid, "amount": amount, "method": method,
                "pid": pid, "ts": created_at})
    engine.dispose()


def _migrate_from_legacy(db_path: Path) -> None:
    """The full happy-path setup: parent revision → legacy data → the
    #850 revision (the #913 pin — see the module docstring)."""
    _upgrade(db_path, PARENT_REVISION)
    _seed_legacy_payments(db_path)
    _upgrade(db_path, TARGET_REVISION)


def _fetch_all(db_path: Path, sql: str, params: dict | None = None) -> list:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        rows = conn.execute(text(sql), params or {}).fetchall()
    engine.dispose()
    return [tuple(r) for r in rows]


def _scalar(db_path: Path, sql: str, params: dict | None = None):
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        value = conn.execute(text(sql), params or {}).scalar()
    engine.dispose()
    return value


def _tables(db_path: Path) -> set[str]:
    return {
        row[0] for row in _fetch_all(
            db_path, "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
    }


def _columns(db_path: Path, table: str) -> list[str]:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        cols = [row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))]
    engine.dispose()
    return cols


def _load_migration_module():
    """Import the migration module by revision file name (the
    anonym_unfold pattern) — to replay its OWN backfill SQL."""
    path = next(
        BACKEND_DIR.glob(f"alembic/versions/{MIGRATION_REVISION}_*.py"), None
    )
    assert path is not None, (
        f"migration file for {MIGRATION_REVISION} not found — "
        "update MIGRATION_REVISION when the revision id changes"
    )
    spec = importlib.util.spec_from_file_location(
        f"_migration_{MIGRATION_REVISION}", path
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestCashboxesPaymentLedgerMigration:
    def test_builtin_cashboxes_seeded_with_fixed_uuids(self, tmp_path: Path) -> None:
        """The three built-ins: fixed uuids, names, legacy codes, zero
        percent commission, active."""
        db = tmp_path / "cashbox_seed.db"
        _migrate_from_legacy(db)

        rows = _fetch_all(db, (
            "SELECT id, name, legacy_code, commission_kind,"
            " commission_basis_points, commission_fixed_kopecks, is_active"
            " FROM cashboxes ORDER BY legacy_code"
        ))
        assert rows == [
            (CARD_ID, "Карта", "card", "percent", 0, None, 1),
            (CASH_ID, "Наличные", "cash", "percent", 0, None, 1),
            (TRANSFER_ID, "Перевод", "transfer", "percent", 0, None, 1),
        ]

    def test_balances_and_initial_ledger_rows(self, tmp_path: Path) -> None:
        """100/200/300 ₽ land on cash/card/transfer as 10000/20000/30000
        kopecks; each migrated payment gets exactly one immutable-shaped
        receipt row with the historical date and the system actor."""
        db = tmp_path / "cashbox_ledger.db"
        _migrate_from_legacy(db)

        balances = dict(_fetch_all(db, (
            "SELECT c.legacy_code, COALESCE(SUM(o.amount_kopecks), 0)"
            " FROM cashboxes c"
            " LEFT JOIN cashbox_operations o ON o.cashbox_id = c.id"
            " GROUP BY c.id"
        )))
        assert balances == {"cash": 10000, "card": 20000, "transfer": 30000}

        rows = _fetch_all(db, (
            "SELECT o.payment_source_id, o.id, o.operation_type, o.slot,"
            " o.posting_revision, o.amount_kopecks, o.service_id,"
            " o.service_name, o.cashbox_name, o.reason, o.actor_id,"
            " o.payment_at, o.posted_at"
            " FROM cashbox_operations o ORDER BY o.payment_source_id"
        ))
        assert len(rows) == 3
        # ledger row id = the payment's id; ledger row per built-in cashbox
        cashbox_by_method = {"cash": "Наличные", "card": "Карта",
                             "transfer": "Перевод"}
        for row, (pid, _rid, amount, method, created_at) in zip(
            rows, _TEST_PAYMENTS[:3], strict=True
        ):
            assert row == (
                pid,                        # payment_source_id
                pid,                        # id — the payment's own id
                "payment",                  # operation_type
                "receipt",                  # slot
                1,                          # posting_revision
                amount * 100,               # kopecks
                "svc1",                     # service_id snapshot
                "Услуга",                   # service_name snapshot
                cashbox_by_method[method],  # cashbox_name snapshot
                None,                       # reason — initial receipt has none
                None,                       # actor_id — «Система (миграция)»
                created_at,                 # payment_at — historical date
                created_at,                 # posted_at — the same date
            )

    def test_payment_without_method_stays_unassigned(self, tmp_path: Path) -> None:
        """The method-less payment: no cashbox, no ledger row — and the old
        ``method`` column is gone at the #850 revision (single source of
        truth)."""
        db = tmp_path / "cashbox_unassigned.db"
        _migrate_from_legacy(db)

        assert _fetch_all(db, (
            "SELECT cashbox_id FROM payments WHERE id = 'p4'"
        )) == [(None,)]
        assert _scalar(db, (
            "SELECT COUNT(*) FROM cashbox_operations"
            " WHERE payment_source_id = 'p4'"
        )) == 0
        assert "cashbox_id" in _columns(db, "payments")
        assert "method" not in _columns(db, "payments")

    def test_second_backfill_pass_creates_no_second_rows(
        self, tmp_path: Path
    ) -> None:
        """Replay the migration's OWN backfill SQL against the migrated DB:
        the seed assignment update is a no-op and the ledger insert's
        NOT EXISTS guard + ON CONFLICT DO NOTHING keep exactly one row per
        payment."""
        db = tmp_path / "cashbox_idempotent.db"
        _migrate_from_legacy(db)
        module = _load_migration_module()

        # Recreate the mid-migration state the backfill SQL expects: the
        # ``method`` column exists again (values restored the same way the
        # downgrade does — from the assigned cashbox's legacy_code).
        engine = create_engine(f"sqlite:///{db}")
        with engine.begin() as conn:
            conn.execute(text(
                "ALTER TABLE payments ADD COLUMN method VARCHAR(20)"
            ))
            conn.execute(text(
                "UPDATE payments SET method ="
                " (SELECT c.legacy_code FROM cashboxes c"
                "  WHERE c.id = payments.cashbox_id)"
                " WHERE cashbox_id IS NOT NULL"
            ))
            # The migration's step 5 verbatim: assignment touches only
            # unassigned rows — here, none.
            conn.execute(text(
                "UPDATE payments SET cashbox_id ="
                " (SELECT id FROM cashboxes WHERE legacy_code = payments.method)"
                " WHERE method IS NOT NULL AND cashbox_id IS NULL"
            ))
            # The migration's step 6 verbatim — the module's own SQL.
            conn.execute(text(module._LEDGER_BACKFILL_SQL))
        engine.dispose()

        assert _scalar(db, "SELECT COUNT(*) FROM cashboxes") == 3
        assert _scalar(db, "SELECT COUNT(*) FROM cashbox_operations") == 3
        assert _scalar(db, (
            "SELECT COALESCE(SUM(amount_kopecks), 0) FROM cashbox_operations"
            " WHERE cashbox_id = :id"
        ), {"id": CASH_ID}) == 10000
        assert _scalar(db, (
            "SELECT COALESCE(SUM(amount_kopecks), 0) FROM cashbox_operations"
            " WHERE cashbox_id = :id"
        ), {"id": TRANSFER_ID}) == 30000

    def test_broken_chain_aborts_before_any_ddl(self, tmp_path: Path) -> None:
        """A payment whose record lost its activity (legacy corruption)
        aborts the upgrade with the broken-row count — and NOTHING is
        migrated: no tables, no column, version stamp still at the parent."""
        db = tmp_path / "cashbox_broken.db"
        _upgrade(db, PARENT_REVISION)
        _seed_legacy_payments(db)

        # Break p1's chain: r1 points at a non-existent activity. Real FK
        # enforcement would forbid this — a pre-listener production DB
        # allowed it, which is exactly what the pre-check guards; stdlib
        # sqlite3 (no engine listener) + foreign_keys=OFF reproduces it.
        raw = sqlite3.connect(db)
        raw.execute("PRAGMA foreign_keys=OFF")
        raw.execute("UPDATE records SET activity_id = 'a-missing' WHERE id = 'r1'")
        raw.commit()
        raw.close()

        with pytest.raises(RuntimeError, match="1 payment"):
            _upgrade(db, TARGET_REVISION)

        tables = _tables(db)
        assert "cashboxes" not in tables
        assert "cashbox_operations" not in tables
        assert "cashbox_id" not in _columns(db, "payments")
        assert "method" in _columns(db, "payments")
        assert _scalar(
            db, "SELECT version_num FROM alembic_version"
        ) == PARENT_REVISION

    def test_ledger_rows_are_immutable(self, tmp_path: Path) -> None:
        """UPDATE and DELETE on a ledger row both hit the RAISE(ABORT)
        triggers; the row itself survives untouched. The seed-reset unlock
        marker (a DATA row in cashbox_operations_unlock — the e2e canon's
        schema-stable stand-down, GH #850 Task 11) lifts the guards, and
        its removal re-arms them."""
        db = tmp_path / "cashbox_immutable.db"
        _migrate_from_legacy(db)

        engine = create_engine(f"sqlite:///{db}")
        try:
            with engine.begin() as conn, pytest.raises(
                IntegrityError, match="cashbox_operations immutable"
            ):
                conn.execute(text(
                    "UPDATE cashbox_operations SET amount_kopecks = 0"
                    " WHERE id = 'p1'"
                ))
            with engine.begin() as conn, pytest.raises(
                IntegrityError, match="cashbox_operations immutable"
            ):
                conn.execute(text(
                    "DELETE FROM cashbox_operations WHERE id = 'p1'"
                ))
            # The unlock marker ships ABSENT — the immutability contract
            # holds everywhere outside a reset.
            assert _scalar(db, "SELECT COUNT(*) FROM cashbox_operations_unlock") == 0
            # DATA marker → the guards stand down (the reset's DELETE path).
            with engine.begin() as conn:
                conn.execute(text(
                    "INSERT INTO cashbox_operations_unlock (id)"
                    " VALUES ('cashbox-unlock-seed-reset-marker')"
                ))
                conn.execute(text(
                    "UPDATE cashbox_operations SET amount_kopecks = amount_kopecks"
                    " WHERE id = 'p1'"
                ))
            # Marker removed → armed again.
            with engine.begin() as conn:
                conn.execute(text("DELETE FROM cashbox_operations_unlock"))
            with engine.begin() as conn, pytest.raises(
                IntegrityError, match="cashbox_operations immutable"
            ):
                conn.execute(text(
                    "UPDATE cashbox_operations SET amount_kopecks = 0"
                    " WHERE id = 'p1'"
                ))
        finally:
            engine.dispose()

        assert _scalar(db, "SELECT COUNT(*) FROM cashbox_operations") == 3
        assert _scalar(db, (
            "SELECT amount_kopecks FROM cashbox_operations WHERE id = 'p1'"
        )) == 10000
