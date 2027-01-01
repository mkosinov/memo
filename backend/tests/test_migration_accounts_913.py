"""#913 accounts/payment methods — migration tests (the #850 precedent).

Covers spec 2027-01-01-accounts-payment-methods-913-design.md, section
«Миграция и совместимость» (the six steps) + Tests «Миграция»:

* the three built-in cashboxes become accounts AND same-UUID payment
  methods («Наличные»/«Карта»/«Перевод»), one commission period each;
  «Карта» carries 2,50 % = 250 basis points — the spec text's «200 basis
  points» is an arithmetic slip (2,50 % is 250 bp), asserted consistently
  with the «2,50 %» snapshot — effective from the business date of the
  method's earliest payment;
* former balances survive; every ledger operation carries the method
  snapshot (id + name), commission rows carry the textual rate snapshot
  («2,50 %»), receipt/manual rows get a NULL rate;
* locations: «Наличные» has no exclusions → empty availability list
  (= all locations); «Карта»/«Перевод» are excluded in location A → their
  lists = all active locations minus A, both available in B;
  A's ``default_payment_method_id`` = «Наличные»;
* payments keep their method link under the new column name
  (``cashbox_id`` → ``payment_method_id`` — values never rewritten, only
  the column renamed; the method-less payment stays unassigned);
* the shop payment attempt snapshots its method's account
  (``account_id`` = the same UUID) and
  ``certificate_settings.online_payment_method_id`` lands NULL (step 6);
* the immutable-ledger guards re-arm under the new names;
* a repeated full run of the migration against the already-migrated DB
  (the version stamp rolled back to the parent — the resume path the
  per-step done-state guards exist for) re-transfers nothing;
* a payment AND a shop attempt pointing at a missing cashbox abort the
  upgrade BEFORE any DDL with per-table orphan counts — the DB stays at
  the parent revision.

The legacy world is built the real way: upgrade to the #850 parent
(payments still carry ``method``), seed the payment chain, upgrade to
this migration's parent (the #850 cashbox world: fixed-UUID cashboxes,
backfilled receipt ledger), then seed the #913-specific legacy state
(2,50 % card commission, one live commission posting, 2 manual
operations, locations A/B, shop order + attempt, certificate settings).
"""
import sqlite3
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]

# Revision right BEFORE the #850 cashboxes migration: payments still
# carry the legacy ``method`` column — the entry point of the real chain.
_CASHBOXES_PARENT = "c6e2a0b8d4f8"
# This migration's parent — the #850 cashbox world at its head.
PARENT_REVISION = "915ab785a0d1"
MIGRATION_REVISION = "e7f2a4c6b8d0"

HEAD_REVISION = ScriptDirectory(
    str(BACKEND_DIR / "alembic")
).get_current_head()

# Fixed uuids of the built-in cashboxes (#850 deterministic seed canon) —
# after the migration the SAME uuid is the account, the method and the
# value of every link that pointed at the cashbox.
CASH_ID = "b86e9bfe-1e0b-580b-a7d4-286a2e47f625"
CARD_ID = "fee1289b-d6b8-5e88-8761-68a098e0d315"
TRANSFER_ID = "e061c273-a91e-50ad-8145-d6a7724ad3b1"

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched

# (payment_id, record_id, amount_rubles, method, created_at) — distinct
# historical dates (safe mid-day: any plausible business-zone offset keeps
# the calendar date, so ``effective_from`` literals are deterministic).
# The 4th payment has NO method: it must stay unassigned.
_TEST_PAYMENTS = (
    ("p1", "r1", 100, "cash", "2024-01-10 09:00:00"),
    ("p2", "r2", 200, "card", "2024-02-11 10:20:30"),
    ("p3", "r3", 300, "transfer", "2024-03-12 11:45:00"),
    ("p4", "r4", 400, None, "2024-04-13 08:05:59"),
)

# The shared chain for all four payments: staff → master → activity 'a1'
# (service 'svc1', «Услуга») + location 'loc1' («Локация А»). Raw INSERTs
# satisfy the NOT NULLs of the schema AT THE PARENT REVISION.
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
    " created_at, updated_at) VALUES ('loc1', 'Локация А', 20, 0, 1,"
    " datetime('now'), datetime('now'))",
    "INSERT INTO activities (id, master_id, service_id, location_id, start,"
    " duration, capacity, is_private, created_at, updated_at)"
    " VALUES ('a1', 'm1', 'svc1', 'loc1', datetime('now', '+1 day'), 90,"
    " 10, 0, datetime('now'), datetime('now'))",
)

# The #913-specific legacy state, seeded AT THE PARENT REVISION (the #850
# backfill has already created cashboxes + receipt ledger rows):
# «Карта» carries 2,50 % (250 bp — see the module docstring about the
# spec's «200 basis points» slip); p2 has its live commission posting
# (2,50 % of 20 000 kopecks = 500); two manual operations (a withdrawal
# on «Наличные», an adjustment on «Перевод»); location A's quick-record
# sublist = [«Наличные»], location B's list is empty; a shop order with
# an applied payment attempt on «Карта»; the certificate settings
# singleton.
_SEED_LEGACY_WORLD_SQL = (
    "UPDATE cashboxes SET commission_basis_points = 250"
    " WHERE legacy_code = 'card'",
    "INSERT INTO cashbox_operations (cashbox_id, amount_kopecks,"
    " operation_type, slot, payment_source_id, posting_revision,"
    " service_id, service_name, cashbox_name, reason, actor_id,"
    " payment_at, posted_at, id, created_at, updated_at)"
    " VALUES (:card_id, -500, 'commission', 'commission', 'p2', 1,"
    " 'svc1', 'Услуга', 'Карта', NULL, 'm1',"
    " '2024-02-11 10:20:30', '2024-02-11 10:20:30', 'op-commission-p2',"
    " datetime('now'), datetime('now'))",
    "INSERT INTO cashbox_operations (cashbox_id, amount_kopecks,"
    " operation_type, slot, payment_source_id, posting_revision,"
    " service_id, service_name, cashbox_name, reason, actor_id,"
    " payment_at, posted_at, id, created_at, updated_at)"
    " VALUES (:cash_id, -3000, 'withdrawal', 'manual', NULL, NULL,"
    " NULL, NULL, 'Наличные', 'Инкассация', 'm1',"
    " '2024-04-02 10:00:00', '2024-04-02 10:00:00', 'op-manual-cash',"
    " datetime('now'), datetime('now'))",
    "INSERT INTO cashbox_operations (cashbox_id, amount_kopecks,"
    " operation_type, slot, payment_source_id, posting_revision,"
    " service_id, service_name, cashbox_name, reason, actor_id,"
    " payment_at, posted_at, id, created_at, updated_at)"
    " VALUES (:transfer_id, 7000, 'adjustment', 'manual', NULL, NULL,"
    " NULL, NULL, 'Перевод', 'Корректировка', 'm1',"
    " '2024-04-03 11:30:00', '2024-04-03 11:30:00', 'op-manual-transfer',"
    " datetime('now'), datetime('now'))",
    "UPDATE locations SET quick_record_cashbox_ids = :cash_json"
    " WHERE id = 'loc1'",
    "INSERT INTO locations (id, title, capacity, sort_order, is_active,"
    " quick_record_cashbox_ids, created_at, updated_at)"
    " VALUES ('loc2', 'Локация Б', 10, 1, 1, '[]',"
    " datetime('now'), datetime('now'))",
    "INSERT INTO shop_orders (id, request_digest, items_digest, created_at,"
    " currency, total_kopecks, status)"
    " VALUES ('so1', 'digest-913', 'items-913', datetime('now'), 'RUB',"
    " 100000, 'pending')",
    "INSERT INTO shop_payment_attempts (id, order_id, cashbox_id, merchant,"
    " testing, total_kopecks, created_at, state, generation, retry_count)"
    " VALUES ('att1', 'so1', :card_id, 't-shop', 0, 100000,"
    " datetime('now'), 'applied', 0, 0)",
    "INSERT INTO certificate_settings (id, validity_days) VALUES (1, 30)",
)

# Former balances (kopecks) after the seed: receipts 10000/20000/30000
# from the #850 backfill, plus the commission −500 and the manual rows
# −3000/+7000. «Прежние балансы» after the migration = exactly these.
_FORMER_BALANCES = {"Наличные": 7000, "Карта": 19500, "Перевод": 37000}


def _cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _upgrade(db_path: Path, revision: str) -> None:
    command.upgrade(_cfg(db_path), revision)


def _seed_legacy_payments(db_path: Path) -> None:
    """Seed the activity chain + 4 legacy payments BEFORE #850 (the
    ``method`` column still exists there).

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


def _seed_legacy_world(db_path: Path) -> None:
    """Seed the #913-specific legacy state at the parent revision (see
    _SEED_LEGACY_WORLD_SQL)."""
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        for sql in _SEED_LEGACY_WORLD_SQL:
            conn.execute(text(sql), {
                "card_id": CARD_ID,
                "cash_id": CASH_ID,
                "transfer_id": TRANSFER_ID,
                "cash_json": f'["{CASH_ID}"]',
            })
    engine.dispose()


def _migrate_from_legacy(db_path: Path) -> None:
    """The full happy-path setup: #850 parent → legacy payments → the
    #850 cashbox world → the #913 legacy state → head."""
    _upgrade(db_path, _CASHBOXES_PARENT)
    _seed_legacy_payments(db_path)
    _upgrade(db_path, PARENT_REVISION)
    _seed_legacy_world(db_path)
    _upgrade(db_path, HEAD_REVISION)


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


class TestAccountsPaymentMethodsMigration:
    def test_accounts_methods_and_commission_periods(
        self, tmp_path: Path
    ) -> None:
        """Three accounts, three same-name methods on them with the SAME
        uuids, exactly one commission period per method; «Карта»'s period
        is 2,50 % (250 bp) from the business date of its earliest payment.
        The legacy cashbox tables/columns are gone."""
        db = tmp_path / "accounts_seed.db"
        _migrate_from_legacy(db)

        assert _fetch_all(db, (
            "SELECT id, name, is_active FROM accounts ORDER BY name"
        )) == [
            (CARD_ID, "Карта", 1),
            (CASH_ID, "Наличные", 1),
            (TRANSFER_ID, "Перевод", 1),
        ]

        # The method uuid = the account uuid = the former cashbox uuid;
        # show_to_client defaults on; legacy_code carried over.
        assert _fetch_all(db, (
            "SELECT pm.id, pm.account_id, pm.name, pm.legacy_code,"
            " pm.show_to_client, pm.is_active, pm.client_description"
            " FROM payment_methods pm ORDER BY pm.name"
        )) == [
            (CARD_ID, CARD_ID, "Карта", "card", 1, 1, None),
            (CASH_ID, CASH_ID, "Наличные", "cash", 1, 1, None),
            (TRANSFER_ID, TRANSFER_ID, "Перевод", "transfer", 1, 1, None),
        ]

        # Exactly ONE period per method; the rate copied from the cashbox;
        # effective_from = the business date of the method's earliest
        # payment (2024-01-10 / 2024-02-11 / 2024-03-12 — Moscow +3h keeps
        # the calendar date).
        assert _fetch_all(db, (
            "SELECT pcm.payment_method_id, pcm.effective_from,"
            " pcm.commission_kind, pcm.commission_basis_points,"
            " pcm.commission_fixed_kopecks"
            " FROM payment_method_commissions pcm"
            " ORDER BY pcm.payment_method_id"
        )) == [
            (CASH_ID, "2024-01-10", "percent", 0, None),
            (TRANSFER_ID, "2024-03-12", "percent", 0, None),
            (CARD_ID, "2024-02-11", "percent", 250, None),  # 2,50 % = 250 bp
        ]

        # The legacy schema is gone.
        tables = _tables(db)
        assert "cashboxes" not in tables
        assert "cashbox_operations" not in tables
        accounts_cols = _columns(db, "accounts")
        assert "legacy_code" not in accounts_cols
        assert "commission_kind" not in accounts_cols
        assert "commission_basis_points" not in accounts_cols
        assert "commission_fixed_kopecks" not in accounts_cols
        assert "name" in accounts_cols and "is_active" in accounts_cols

    def test_balances_and_operation_snapshots(self, tmp_path: Path) -> None:
        """Former balances survive (7000/19500/37000 kopecks); every
        ledger row carries the method snapshot; the commission posting
        carries the «2,50 %» rate snapshot; receipts and manual rows have
        a NULL rate; the columns are renamed in place."""
        db = tmp_path / "accounts_snapshots.db"
        _migrate_from_legacy(db)

        balances = dict(_fetch_all(db, (
            "SELECT a.name, COALESCE(SUM(o.amount_kopecks), 0)"
            " FROM accounts a"
            " LEFT JOIN account_operations o ON o.account_id = a.id"
            " GROUP BY a.id"
        )))
        assert balances == _FORMER_BALANCES

        # The receipt rows backfilled by #850: the method snapshot is the
        # same-UUID method of the former cashbox — values never rewritten,
        # only the columns renamed (cashbox_id → account_id, and the NEW
        # payment_method_id mirrors it); no rate outside commission rows.
        assert _fetch_all(db, (
            "SELECT o.payment_source_id, o.account_id, o.payment_method_id,"
            " o.account_name, o.payment_method_name, o.commission_rate"
            " FROM account_operations o WHERE o.slot = 'receipt'"
            " ORDER BY o.payment_source_id"
        )) == [
            ("p1", CASH_ID, CASH_ID, "Наличные", "Наличные", None),
            ("p2", CARD_ID, CARD_ID, "Карта", "Карта", None),
            ("p3", TRANSFER_ID, TRANSFER_ID, "Перевод", "Перевод", None),
        ]

        # p2's commission posting: the rate snapshot is the period
        # effective on its business payment date — «2,50 %».
        assert _fetch_all(db, (
            "SELECT o.account_id, o.payment_method_id,"
            " o.payment_method_name, o.account_name, o.commission_rate,"
            " o.amount_kopecks, o.service_id, o.service_name"
            " FROM account_operations o"
            " WHERE o.payment_source_id = 'p2' AND o.slot = 'commission'"
        )) == [(
            CARD_ID, CARD_ID, "Карта", "Карта", "2,50 %",
            -500, "svc1", "Услуга",
        )]

        # Manual rows keep their shape and get the method snapshot (every
        # legacy movement belongs to a method), rate stays NULL.
        assert _fetch_all(db, (
            "SELECT o.id, o.account_id, o.payment_method_id,"
            " o.payment_method_name, o.account_name, o.commission_rate,"
            " o.amount_kopecks, o.operation_type, o.slot, o.reason"
            " FROM account_operations o WHERE o.slot = 'manual'"
            " ORDER BY o.id"
        )) == [
            ("op-manual-cash", CASH_ID, CASH_ID, "Наличные", "Наличные",
             None, -3000, "withdrawal", "manual", "Инкассация"),
            ("op-manual-transfer", TRANSFER_ID, TRANSFER_ID, "Перевод",
             "Перевод", None, 7000, "adjustment", "manual", "Корректировка"),
        ]

        assert _scalar(db, "SELECT COUNT(*) FROM account_operations") == 6

        # The columns were renamed, not re-created: no cashbox names left.
        ops_cols = _columns(db, "account_operations")
        assert "account_id" in ops_cols and "account_name" in ops_cols
        assert "cashbox_id" not in ops_cols and "cashbox_name" not in ops_cols
        assert "payment_method_id" in ops_cols
        assert "payment_method_name" in ops_cols
        assert "commission_rate" in ops_cols

    def test_locations_default_and_method_availability(
        self, tmp_path: Path
    ) -> None:
        """The spec's step-5 rule: A's quick-record sublist [«Наличные»]
        becomes its default; «Наличные» has no exclusions → empty
        availability list (= all); «Карта»/«Перевод» are excluded in A →
        their lists = all active locations minus A (only B here), both
        available in B; the legacy JSON column is gone."""
        db = tmp_path / "accounts_locations.db"
        _migrate_from_legacy(db)

        assert _fetch_all(db, (
            "SELECT id, default_payment_method_id"
            " FROM locations ORDER BY id"
        )) == [("loc1", CASH_ID), ("loc2", None)]
        assert "quick_record_cashbox_ids" not in _columns(db, "locations")

        assert _fetch_all(db, (
            "SELECT payment_method_id, location_id"
            " FROM payment_method_locations ORDER BY payment_method_id"
        )) == [(TRANSFER_ID, "loc2"), (CARD_ID, "loc2")]
        # «Наличные» is excluded nowhere → its list stays EMPTY (= all).
        assert _scalar(db, (
            "SELECT COUNT(*) FROM payment_method_locations"
            " WHERE payment_method_id = :id"
        ), {"id": CASH_ID}) == 0

    def test_payments_attempts_and_certificate_settings(
        self, tmp_path: Path
    ) -> None:
        """payments: the column renamed with values preserved (the
        method-less payment stays unassigned); the shop attempt keeps its
        method link and snapshots the method's account; the certificate
        settings singleton gains online_payment_method_id = NULL."""
        db = tmp_path / "payments_attempts.db"
        _migrate_from_legacy(db)

        assert _fetch_all(db, (
            "SELECT id, payment_method_id FROM payments ORDER BY id"
        )) == [
            ("p1", CASH_ID),
            ("p2", CARD_ID),
            ("p3", TRANSFER_ID),
            ("p4", None),
        ]
        payments_cols = _columns(db, "payments")
        assert "payment_method_id" in payments_cols
        assert "cashbox_id" not in payments_cols
        assert "method" not in payments_cols

        # The applied attempt: method link kept, account snapshot = the
        # method's account (the same uuid in this legacy world).
        assert _fetch_all(db, (
            "SELECT payment_method_id, account_id"
            " FROM shop_payment_attempts WHERE id = 'att1'"
        )) == [(CARD_ID, CARD_ID)]
        attempts_cols = _columns(db, "shop_payment_attempts")
        assert "account_id" in attempts_cols
        assert "cashbox_id" not in attempts_cols

        # certificate_settings.online_payment_method_id = NULL (spec
        # step 6: the admin picks the method once after the release).
        assert "online_payment_method_id" in _columns(db, "certificate_settings")
        assert _fetch_all(db, (
            "SELECT id, validity_days, online_payment_method_id"
            " FROM certificate_settings"
        )) == [(1, 30, None)]

    def test_recreated_guards_keep_ledger_immutable(
        self, tmp_path: Path
    ) -> None:
        """Step 6 re-creates the #850 RAISE(ABORT) guards under the new
        names: UPDATE on a ledger row aborts; the unlock table is
        renamed; the old trigger/table names are gone."""
        db = tmp_path / "accounts_guards.db"
        _migrate_from_legacy(db)

        triggers = {
            row[0] for row in _fetch_all(
                db, "SELECT name FROM sqlite_master WHERE type = 'trigger'"
            )
        }
        assert {"account_operations_no_update", "account_operations_no_delete"} <= triggers
        assert not ({"cashbox_operations_no_update", "cashbox_operations_no_delete"} & triggers)

        tables = _tables(db)
        assert "account_operations_unlock" in tables
        assert "cashbox_operations_unlock" not in tables

        engine = create_engine(f"sqlite:///{db}")
        try:
            with engine.begin() as conn, pytest.raises(
                IntegrityError, match="account_operations immutable"
            ):
                conn.execute(text(
                    "UPDATE account_operations SET amount_kopecks = 0"
                    " WHERE id = 'op-manual-cash'"
                ))
        finally:
            engine.dispose()
        assert _scalar(db, (
            "SELECT amount_kopecks FROM account_operations"
            " WHERE id = 'op-manual-cash'"
        )) == -3000

    def test_second_run_creates_nothing_twice(self, tmp_path: Path) -> None:
        """Re-running the migration against the already-migrated DB (the
        version stamp rolled back to the parent — the interrupted-run
        resume path): every step's done-state guard holds, nothing is
        re-created or re-transferred."""
        db = tmp_path / "accounts_idempotent.db"
        _migrate_from_legacy(db)

        engine = create_engine(f"sqlite:///{db}")
        with engine.begin() as conn:
            conn.execute(text(
                "UPDATE alembic_version SET version_num = :v"
            ), {"v": PARENT_REVISION})
        engine.dispose()
        _upgrade(db, HEAD_REVISION)

        assert _scalar(db, "SELECT COUNT(*) FROM accounts") == 3
        assert _scalar(db, "SELECT COUNT(*) FROM payment_methods") == 3
        assert _scalar(db, (
            "SELECT COUNT(*) FROM payment_method_commissions"
        )) == 3
        assert _scalar(db, "SELECT COUNT(*) FROM account_operations") == 6
        assert _scalar(db, (
            "SELECT COUNT(*) FROM payment_method_locations"
        )) == 2
        # The «Карта» period and the rate snapshot survived untouched.
        assert _fetch_all(db, (
            "SELECT effective_from, commission_basis_points"
            " FROM payment_method_commissions"
            " WHERE payment_method_id = :id"
        ), {"id": CARD_ID}) == [("2024-02-11", 250)]
        assert _scalar(db, (
            "SELECT commission_rate FROM account_operations"
            " WHERE id = 'op-commission-p2'"
        )) == "2,50 %"
        assert _scalar(db, (
            "SELECT default_payment_method_id FROM locations"
            " WHERE id = 'loc1'"
        )) == CASH_ID
        balances = dict(_fetch_all(db, (
            "SELECT a.name, COALESCE(SUM(o.amount_kopecks), 0)"
            " FROM accounts a"
            " LEFT JOIN account_operations o ON o.account_id = a.id"
            " GROUP BY a.id"
        )))
        assert balances == _FORMER_BALANCES

    def test_broken_references_abort_before_any_ddl(
        self, tmp_path: Path
    ) -> None:
        """A payment AND a shop attempt pointing at a missing cashbox
        (legacy corruption) abort the upgrade with per-table counts —
        and NOTHING is migrated: no accounts, no methods, no rebuilds,
        the version stamp stays at the parent."""
        db = tmp_path / "accounts_broken.db"
        _upgrade(db, _CASHBOXES_PARENT)
        _seed_legacy_payments(db)
        _upgrade(db, PARENT_REVISION)
        _seed_legacy_world(db)

        # Orphan a payment and a shop attempt. Real FK enforcement would
        # forbid this — a pre-listener production DB allowed it, which is
        # exactly what the pre-check guards; stdlib sqlite3 (no engine
        # listener) + foreign_keys=OFF reproduces it.
        raw = sqlite3.connect(db)
        raw.execute("PRAGMA foreign_keys=OFF")
        raw.execute("UPDATE payments SET cashbox_id = 'missing' WHERE id = 'p1'")
        raw.execute(
            "UPDATE shop_payment_attempts SET cashbox_id = 'missing'"
            " WHERE id = 'att1'"
        )
        raw.commit()
        raw.close()

        with pytest.raises(RuntimeError, match=(
            "payments: 1, cashbox_operations: 0,"
            " shop_payment_attempts: 1"
        )):
            _upgrade(db, HEAD_REVISION)

        tables = _tables(db)
        assert "cashboxes" in tables
        assert "accounts" not in tables
        assert "payment_methods" not in tables
        assert "cashbox_id" in _columns(db, "payments")
        assert "payment_method_id" not in _columns(db, "payments")
        assert "cashbox_id" in _columns(db, "shop_payment_attempts")
        assert "quick_record_cashbox_ids" in _columns(db, "locations")
        assert "online_payment_method_id" not in _columns(
            db, "certificate_settings"
        )
        assert _scalar(
            db, "SELECT version_num FROM alembic_version"
        ) == PARENT_REVISION
