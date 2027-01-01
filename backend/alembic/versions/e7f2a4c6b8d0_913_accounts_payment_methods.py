"""Accounts, payment methods and commission periods — the #913 rename.

Revision ID: e7f2a4c6b8d0
Revises: 915ab785a0d1
Create Date: 2027-01-01

The #913 migration (spec 2027-01-01-accounts-payment-methods-913-design.md,
section «Миграция и совместимость» — the six authoritative steps, one
transaction of intent on a NON-transactional-DDL driver: every step
re-checks its target state, so an interrupted run resumes without
re-transferring anything):

1. ``cashboxes`` → ``accounts`` (same UUIDs; legacy columns stay until
   step 2 read them).
2. One payment method per former cashbox row — the SAME UUID as the
   account (so ``payments.cashbox_id`` /
   ``cashbox_operations.cashbox_id`` values are never rewritten, only
   the columns are renamed), name / ``legacy_code`` / ``is_active``
   carried over, ``show_to_client = 1``, plus ONE commission period:
   ``effective_from`` = the earliest business-date of the method's
   payments (fallback: the migration-run business date when the method
   has no payments), the rate copied from the cashbox.
3. ``cashbox_operations`` → ``account_operations`` (``cashbox_name`` →
   ``account_name``, ``cashbox_id`` → ``account_id``); NEW snapshot
   columns ``payment_method_id`` / ``payment_method_name`` /
   ``commission_rate`` — the rate snapshot of the period effective on
   the operation's business payment date («2,50 %» percent / «30,00 ₽»
   fixed, the spec format), only on ``slot = 'commission'`` rows.
4. ``payments.cashbox_id`` → ``payment_method_id`` — a table rebuild
   (SQLite cannot retarget a FK in place), the column data rides over.
5. Locations: ``S_L`` = the former ``quick_record_cashbox_ids`` list.
   ``default_payment_method_id`` = the first element of ``S_L`` (NULL
   when empty). A method is EXCLUDED in every location whose ``S_L`` is
   non-empty and does not contain it; a method with no exclusion
   anywhere gets an EMPTY ``payment_method_locations`` list (= available
   in all), otherwise the full active-location list minus exclusions.
6. The old columns go: ``quick_record_cashbox_ids`` dropped, the
   accounts commission/``legacy_code`` columns dropped (a table REBUILD
   — SQLite 3.35+ refuses DROP COLUMN on a UNIQUE-constrained column),
   shop payment attempts rebuilt (``cashbox_id`` → ``payment_method_id``
   + NEW ``account_id`` snapshot = the method's account),
   ``certificate_settings.online_payment_method_id`` added (NULL),
   the immutable-ledger triggers re-created under their new names and
   the seed-reset unlock table/marker renamed to match (the #850
   stand-down mechanism, data-only).

Pre-check FIRST — before ANY DDL (the #850 precedent: pysqlite
auto-commits DDL, so an abort must happen before the first statement
leaves the schema untouched): every ``payments.cashbox_id``,
``cashbox_operations.cashbox_id`` AND ``shop_payment_attempts.cashbox_id``
must resolve to a cashbox row (attempts are included: their
``account_id`` snapshot is derived from the same link); otherwise the
migration raises with the per-table counts of orphaned rows.

Business dates: ``effective_from`` and the rate matching use the
BUSINESS_TIMEZONE wall-clock date (``src/util/business_time.py`` rule).
The migration does not import ``src.*`` (repo canon), so the zone comes
from the ``BUSINESS_TIMEZONE`` env var with the ``src/core/config.py``
default; the offset is expressed as a SQLite date modifier. All
Russian zones and UTC are fixed-offset (no DST), which is the product's
entire geography; a DST-capable custom zone pins its CURRENT offset —
applied consistently to both the period dates and the rate matching,
so the migration stays internally coherent.

Downgrade: per spec, rolling back needs a DATABASE BACKUP restore —
the old schema cannot express the account/method split (a refused
downgrade, the #922 destructive-guard precedent).
"""

import os
from collections.abc import Sequence
from datetime import datetime
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e7f2a4c6b8d0"
down_revision: str | None = "915ab785a0d1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The business wall-clock zone: the env var the app settings read
# (src/core/config.py, default «Europe/Moscow»); the migration never
# imports src.* — the default literal is mirrored here ONCE with this
# comment as the pointer.
_BUSINESS_TIMEZONE = os.environ.get("BUSINESS_TIMEZONE", "Europe/Moscow")
_date_offset_minutes = int(
    datetime.now(ZoneInfo(_BUSINESS_TIMEZONE)).utcoffset().total_seconds() // 60
)
_DATE_OFFSET = f"+{_date_offset_minutes} minutes"

# ---------------------------------------------------------------------------
# Helpers (guarded existence probes — plain pragma/sqlite_master SQL).
# ---------------------------------------------------------------------------

_TABLE_EXISTS_SQL = (
    "SELECT COUNT(*) FROM sqlite_master"
    " WHERE type = 'table' AND name = :name"
)

_INDEX_EXISTS_SQL = (
    "SELECT COUNT(*) FROM sqlite_master"
    " WHERE type = 'index' AND name = :name"
)


def _table_exists(bind, name: str) -> bool:
    return bool(bind.execute(sa.text(_TABLE_EXISTS_SQL), {"name": name}).scalar_one())


def _index_exists(bind, name: str) -> bool:
    return bool(bind.execute(sa.text(_INDEX_EXISTS_SQL), {"name": name}).scalar_one())


def _has_column(bind, table: str, column: str) -> bool:
    return bool(
        bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM pragma_table_info(:table) WHERE name = :column"
            ),
            {"table": table, "column": column},
        ).scalar_one()
    )


# ---------------------------------------------------------------------------
# Step 0 — the orphan pre-check (per-table counts; aborts before ANY DDL).
# ---------------------------------------------------------------------------

_ORPHAN_PAYMENTS_SQL = """
SELECT COUNT(*) FROM payments p
WHERE p.cashbox_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM cashboxes c WHERE c.id = p.cashbox_id)
"""

_ORPHAN_OPERATIONS_SQL = """
SELECT COUNT(*) FROM cashbox_operations o
WHERE NOT EXISTS (SELECT 1 FROM cashboxes c WHERE c.id = o.cashbox_id)
"""

_ORPHAN_ATTEMPTS_SQL = """
SELECT COUNT(*) FROM shop_payment_attempts a
WHERE NOT EXISTS (SELECT 1 FROM cashboxes c WHERE c.id = a.cashbox_id)
"""

# ---------------------------------------------------------------------------
# Step 1 — rename cashboxes → accounts (the old expression index goes with
# its old name; the new name is created for the renamed table).
# ---------------------------------------------------------------------------

_RENAME_CASHBOXES_SQL = "ALTER TABLE cashboxes RENAME TO accounts"

_UX_ACCOUNTS_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_active_lower_name"
    " ON accounts (lower(trim(name))) WHERE is_active = 1"
)

# ---------------------------------------------------------------------------
# Step 2 — payment_methods / commissions / locations join, one method per
# former cashbox (raw mirrors of src/models/*.py, the #850 convention:
# Alembic never imports src.*).
# ---------------------------------------------------------------------------

_PAYMENT_METHODS_DDL = """
CREATE TABLE IF NOT EXISTS payment_methods (
    account_id VARCHAR(36) NOT NULL,
    name VARCHAR(100) NOT NULL,
    legacy_code VARCHAR(20),
    show_to_client BOOLEAN DEFAULT 1 NOT NULL,
    client_description TEXT,
    is_active BOOLEAN NOT NULL,
    id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE (legacy_code),
    FOREIGN KEY (account_id) REFERENCES accounts (id)
)
"""

_UX_PAYMENT_METHODS_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_methods_active_lower_name"
    " ON payment_methods (lower(trim(name))) WHERE is_active = 1"
)

_PAYMENT_METHOD_COMMISSIONS_DDL = """
CREATE TABLE IF NOT EXISTS payment_method_commissions (
    payment_method_id VARCHAR(36) NOT NULL,
    effective_from DATE NOT NULL,
    commission_kind VARCHAR(10) NOT NULL,
    commission_basis_points INTEGER NOT NULL,
    commission_fixed_kopecks INTEGER,
    id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods (id)
)
"""

_UQ_COMMISSIONS_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS"
    " uq_payment_method_commissions_method_from"
    " ON payment_method_commissions (payment_method_id, effective_from)"
)

_PAYMENT_METHOD_LOCATIONS_DDL = """
CREATE TABLE IF NOT EXISTS payment_method_locations (
    payment_method_id VARCHAR(36) NOT NULL,
    location_id VARCHAR(36) NOT NULL,
    PRIMARY KEY (payment_method_id, location_id),
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods (id),
    FOREIGN KEY (location_id) REFERENCES locations (id)
)
"""

# The method UUID = the account UUID (both = the former cashbox UUID):
# the payments/operations link values survive as pure column renames.
_CREATE_METHODS_SQL = """
INSERT INTO payment_methods (
    account_id, name, legacy_code, show_to_client, client_description,
    is_active, id, created_at, updated_at
)
SELECT
    c.id, c.name, c.legacy_code, 1, NULL,
    c.is_active, c.id, c.created_at, c.updated_at
FROM accounts c
WHERE NOT EXISTS (
    SELECT 1 FROM payment_methods pm WHERE pm.id = c.id
)
"""

# One commission period per method: effective_from = the earliest
# business-date among the method's payments (the payments still carry
# cashbox_id — the method's UUID), fallback = the migration-run business
# date. Guard: a method that already has ANY period is skipped, so a
# partial re-run never adds a second period.
_CREATE_COMMISSION_PERIODS_SQL = """
INSERT INTO payment_method_commissions (
    payment_method_id, effective_from, commission_kind,
    commission_basis_points, commission_fixed_kopecks,
    id, created_at, updated_at
)
SELECT
    pm.id,
    COALESCE(
        (SELECT date(min(p.created_at), :date_offset)
         FROM payments p WHERE p.cashbox_id = pm.id),
        date('now', :date_offset)
    ),
    c.commission_kind, c.commission_basis_points, c.commission_fixed_kopecks,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4'
          || substr(hex(randomblob(2)), 2) || '-'
          || substr('89ab', abs(random()) % 4 + 1, 1)
          || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM payment_methods pm
JOIN accounts c ON c.id = pm.id
WHERE NOT EXISTS (
    SELECT 1 FROM payment_method_commissions pcm
    WHERE pcm.payment_method_id = pm.id
)
"""

# ---------------------------------------------------------------------------
# Step 3 — cashbox_operations → account_operations + snapshot fill.
# ---------------------------------------------------------------------------

_RENAME_OPERATIONS_SQL = "ALTER TABLE cashbox_operations RENAME TO account_operations"

_DROP_OLD_TRIGGERS_SQL = (
    "DROP TRIGGER IF EXISTS cashbox_operations_no_update",
    "DROP TRIGGER IF EXISTS cashbox_operations_no_delete",
)

_RENAME_OPERATIONS_COLUMNS_SQL = (
    # (column to rename, the ALTER statement)
    ("cashbox_name", "ALTER TABLE account_operations RENAME COLUMN cashbox_name TO account_name"),
    ("cashbox_id", "ALTER TABLE account_operations RENAME COLUMN cashbox_id TO account_id"),
)

_OPERATIONS_NEW_COLUMNS_SQL = (
    # (column to add, the ALTER statement)
    ("payment_method_id", "ALTER TABLE account_operations ADD COLUMN payment_method_id VARCHAR(36)"),
    ("payment_method_name", "ALTER TABLE account_operations ADD COLUMN payment_method_name VARCHAR(100)"),
    ("commission_rate", "ALTER TABLE account_operations ADD COLUMN commission_rate VARCHAR(20)"),
)

_UQ_OPERATIONS_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_account_operations_posting"
    " ON account_operations (payment_source_id, posting_revision, slot)"
)

# Snapshot fill, guarded to rows not yet filled (a partial re-run adds
# nothing). commission_rate: the period effective on the operation's
# business payment date, formatted like the spec examples —
# «2,50 %» percent / «30,00 ₽» fixed; NULL when the payment predates
# every period of the method and on every non-commission row.
_FILL_OPERATION_SNAPSHOTS_SQL = """
UPDATE account_operations
SET payment_method_id = account_id,
    payment_method_name = (
        SELECT pm.name FROM payment_methods pm
        WHERE pm.id = account_operations.account_id
    ),
    commission_rate = CASE
        WHEN slot = 'commission' THEN (
            SELECT CASE c.commission_kind
                       WHEN 'percent' THEN printf(
                           '%d,%02d %%',
                           c.commission_basis_points / 100,
                           c.commission_basis_points % 100)
                       ELSE printf(
                           '%d,%02d ₽',
                           c.commission_fixed_kopecks / 100,
                           c.commission_fixed_kopecks % 100)
                   END
            FROM payment_method_commissions c
            WHERE c.payment_method_id = account_operations.account_id
              AND c.effective_from <= date(account_operations.payment_at, :date_offset)
            ORDER BY c.effective_from DESC
            LIMIT 1
        )
        ELSE NULL
    END
WHERE payment_method_id IS NULL
"""

# ---------------------------------------------------------------------------
# Step 4 — payments rebuild: cashbox_id → payment_method_id, FK retargeted
# to payment_methods (SQLite cannot retarget a FK in place — the standard
# create-copy-drop-rename recipe; the env.py migration connection runs
# with PRAGMA foreign_keys=OFF, GH #211). Column order mirrors the ORM
# Payment model; the constraints are the live ones verbatim.
# ---------------------------------------------------------------------------

_DROP_PAYMENTS_REBUILD_SQL = "DROP TABLE IF EXISTS payments_m913"

_PAYMENTS_REBUILD_DDL = """
CREATE TABLE payments_m913 (
    record_id VARCHAR(36),
    sale_id VARCHAR(36),
    amount_kopecks INTEGER,
    amount INTEGER,
    payment_method_id VARCHAR(36),
    id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT fk_payments_shop_order FOREIGN KEY (sale_id) REFERENCES shop_orders (id),
    CONSTRAINT uq_payments_sale UNIQUE (sale_id),
    CONSTRAINT ck_payment_target_amount CHECK (
        (record_id IS NOT NULL AND sale_id IS NULL AND amount IS NOT NULL
         AND amount_kopecks IS NULL)
        OR (record_id IS NULL AND sale_id IS NOT NULL AND amount IS NULL
            AND typeof(amount_kopecks) = 'integer' AND amount_kopecks > 0)
    ),
    FOREIGN KEY (record_id) REFERENCES records (id),
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods (id)
)
"""

_COPY_PAYMENTS_SQL = """
INSERT INTO payments_m913 (
    record_id, sale_id, amount_kopecks, amount, payment_method_id,
    id, created_at, updated_at
)
SELECT record_id, sale_id, amount_kopecks, amount, cashbox_id,
       id, created_at, updated_at
FROM payments
"""

_PAYMENTS_SWAP_SQL = (
    "DROP TABLE payments",
    "ALTER TABLE payments_m913 RENAME TO payments",
)

# ---------------------------------------------------------------------------
# Step 5 — locations: default method + availability rows.
# ---------------------------------------------------------------------------

_LOCATIONS_DEFAULT_COLUMN_SQL = (
    "ALTER TABLE locations ADD COLUMN default_payment_method_id VARCHAR(36)"
)

# S_L[0] (NULL when the list is empty); guarded to unfilled rows so a
# partial re-run never overwrites.
_LOCATIONS_DEFAULT_FILL_SQL = """
UPDATE locations
SET default_payment_method_id = json_extract(quick_record_cashbox_ids, '$[0]')
WHERE default_payment_method_id IS NULL
  AND quick_record_cashbox_ids IS NOT NULL
"""

# Availability rows per the spec rule: a method's list stays EMPTY
# (= available in all) until SOME location's S_L excludes it; then it
# gets every ACTIVE location except the excluders. The NOT EXISTS guard
# makes a partial re-run idempotent (composite PK anyway).
_FILL_METHOD_LOCATIONS_SQL = """
INSERT INTO payment_method_locations (payment_method_id, location_id)
SELECT pm.id, l.id
FROM payment_methods pm
JOIN locations l ON l.is_active = 1
WHERE (
        l.quick_record_cashbox_ids IS NULL
        OR json_array_length(l.quick_record_cashbox_ids) = 0
        OR EXISTS (
            SELECT 1 FROM json_each(l.quick_record_cashbox_ids) je
            WHERE je.value = pm.id
        )
      )
  AND EXISTS (
      SELECT 1 FROM locations l2
      WHERE l2.quick_record_cashbox_ids IS NOT NULL
        AND json_array_length(l2.quick_record_cashbox_ids) > 0
        AND NOT EXISTS (
            SELECT 1 FROM json_each(l2.quick_record_cashbox_ids) je2
            WHERE je2.value = pm.id
        )
      )
  AND NOT EXISTS (
      SELECT 1 FROM payment_method_locations x
      WHERE x.payment_method_id = pm.id AND x.location_id = l.id
  )
"""

# ---------------------------------------------------------------------------
# Step 6 — the old schema goes: shop attempts rebuild, certificate
# settings column, locations JSON column, accounts legacy columns
# (rebuild — legacy_code sits under a UNIQUE constraint, which SQLite
# refuses to DROP COLUMN), triggers + unlock rename.
# ---------------------------------------------------------------------------

_DROP_ATTEMPTS_REBUILD_SQL = "DROP TABLE IF EXISTS shop_payment_attempts_m913"

_ATTEMPTS_REBUILD_DDL = """
CREATE TABLE shop_payment_attempts_m913 (
    id VARCHAR(36) NOT NULL,
    order_id VARCHAR(36) NOT NULL,
    payment_method_id VARCHAR(36) NOT NULL,
    account_id VARCHAR(36),
    merchant VARCHAR NOT NULL,
    testing BOOLEAN NOT NULL,
    total_kopecks INTEGER NOT NULL,
    created_at DATETIME NOT NULL,
    state VARCHAR NOT NULL,
    bill_id VARCHAR,
    bill_url VARCHAR,
    transaction_id VARCHAR,
    reason VARCHAR,
    next_check_at DATETIME,
    lease_until DATETIME,
    generation INTEGER NOT NULL,
    retry_count INTEGER NOT NULL,
    PRIMARY KEY (id),
    UNIQUE (merchant, testing, bill_id),
    UNIQUE (merchant, testing, transaction_id),
    CONSTRAINT ck_shop_payment_attempt_state CHECK (state IN (
        'creating', 'registration_unknown', 'open', 'needs_review',
        'closed_unpaid', 'applied')),
    CONSTRAINT ck_shop_payment_attempt_amount CHECK (
        typeof(total_kopecks) = 'integer' AND total_kopecks > 0),
    FOREIGN KEY (order_id) REFERENCES shop_orders (id),
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods (id)
)
"""

# account_id = the account SNAPSHOT of the method at migration time
# (spec step 6); attempts keep the same UUIDs.
_COPY_ATTEMPTS_SQL = """
INSERT INTO shop_payment_attempts_m913 (
    id, order_id, payment_method_id, account_id,
    merchant, testing, total_kopecks, created_at, state,
    bill_id, bill_url, transaction_id, reason, next_check_at,
    lease_until, generation, retry_count
)
SELECT
    a.id, a.order_id, a.cashbox_id,
    (SELECT pm.account_id FROM payment_methods pm WHERE pm.id = a.cashbox_id),
    a.merchant, a.testing, a.total_kopecks, a.created_at, a.state,
    a.bill_id, a.bill_url, a.transaction_id, a.reason, a.next_check_at,
    a.lease_until, a.generation, a.retry_count
FROM shop_payment_attempts a
"""

_ATTEMPTS_SWAP_SQL = (
    "DROP TABLE shop_payment_attempts",
    "ALTER TABLE shop_payment_attempts_m913 RENAME TO shop_payment_attempts",
)

_ATTEMPTS_INDEXES_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_shop_payment_attempt_open"
    " ON shop_payment_attempts (order_id)"
    " WHERE state IN ('creating', 'registration_unknown', 'open', 'needs_review')",
    "CREATE INDEX IF NOT EXISTS ix_shop_payment_attempt_reconcile"
    " ON shop_payment_attempts (next_check_at, lease_until)",
)

_CERT_SETTINGS_COLUMN_SQL = (
    "ALTER TABLE certificate_settings ADD COLUMN online_payment_method_id VARCHAR(36)"
)

_DROP_QUICK_RECORD_SQL = (
    "ALTER TABLE locations DROP COLUMN quick_record_cashbox_ids"
)

_DROP_ACCOUNTS_REBUILD_SQL = "DROP TABLE IF EXISTS accounts_m913"

_ACCOUNTS_REBUILD_DDL = """
CREATE TABLE accounts_m913 (
    name VARCHAR(100) NOT NULL,
    is_active BOOLEAN NOT NULL,
    id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id)
)
"""

_COPY_ACCOUNTS_SQL = """
INSERT INTO accounts_m913 (name, is_active, id, created_at, updated_at)
SELECT name, is_active, id, created_at, updated_at
FROM accounts
"""

_ACCOUNTS_SWAP_SQL = (
    "DROP TABLE accounts",
    "ALTER TABLE accounts_m913 RENAME TO accounts",
)

# The #850 immutable-ledger machinery under the new names: the OLD
# triggers were dropped in step 3 (they auto-follow the rename and would
# abort the snapshot UPDATE); this step re-creates the guards under the
# new names and renames the seed-reset unlock table + marker (data-only
# stand-down, the #850 Task 11 mechanism — gen_seed_canon.py emits the
# new marker name from Task 4 on).
_RENAME_UNLOCK_SQL = "ALTER TABLE cashbox_operations_unlock RENAME TO account_operations_unlock"

_RENAME_UNLOCK_MARKER_SQL = (
    "UPDATE account_operations_unlock SET id = 'account-unlock-seed-reset-marker'"
    " WHERE id = 'cashbox-unlock-seed-reset-marker'"
)

_NEW_TRIGGERS_SQL = (
    """
CREATE TRIGGER IF NOT EXISTS account_operations_no_update
BEFORE UPDATE ON account_operations
WHEN NOT EXISTS (SELECT 1 FROM account_operations_unlock)
BEGIN
    SELECT RAISE(ABORT, 'account_operations immutable');
END
""",
    """
CREATE TRIGGER IF NOT EXISTS account_operations_no_delete
BEFORE DELETE ON account_operations
WHEN NOT EXISTS (SELECT 1 FROM account_operations_unlock)
BEGIN
    SELECT RAISE(ABORT, 'account_operations immutable');
END
""",
)

# Final honesty check: the env.py connection runs with FK enforcement
# OFF (GH #211), so the rebuilds' reference validity is proven HERE, not
# assumed.
_FOREIGN_KEY_CHECK_SQL = "PRAGMA foreign_key_check"


def upgrade() -> None:
    """Upgrade schema — the six spec steps, each guarded to its done-state."""
    bind = op.get_bind()
    legacy_world = _table_exists(bind, "cashboxes")

    # 0) Pre-check BEFORE any DDL (see the module docstring): every
    #    payments/operations/attempts cashbox link must resolve; abort
    #    with the per-table orphan counts otherwise.
    if legacy_world:
        orphan_payments = bind.execute(sa.text(_ORPHAN_PAYMENTS_SQL)).scalar_one()
        orphan_operations = bind.execute(sa.text(_ORPHAN_OPERATIONS_SQL)).scalar_one()
        orphan_attempts = (
            bind.execute(sa.text(_ORPHAN_ATTEMPTS_SQL)).scalar_one()
            if _table_exists(bind, "shop_payment_attempts") else 0
        )
        if orphan_payments or orphan_operations or orphan_attempts:
            raise RuntimeError(
                "Cannot migrate accounts (#913): orphaned cashbox references —"
                f" payments: {orphan_payments},"
                f" cashbox_operations: {orphan_operations},"
                f" shop_payment_attempts: {orphan_attempts} row(s) point to"
                " missing cashboxes; fix the data and retry — nothing was"
                " migrated."
            )

    # 1) cashboxes → accounts (legacy columns survive until step 2/6).
    if legacy_world and not _table_exists(bind, "accounts"):
        op.execute(sa.text(_RENAME_CASHBOXES_SQL))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_cashboxes_active_lower_name"))
    op.execute(sa.text(_UX_ACCOUNTS_SQL))

    # 2) The method/commission/join tables + one method and one period
    #    per former cashbox (same UUID; guards skip already-created rows).
    op.execute(sa.text(_PAYMENT_METHODS_DDL))
    op.execute(sa.text(_UX_PAYMENT_METHODS_SQL))
    op.execute(sa.text(_PAYMENT_METHOD_COMMISSIONS_DDL))
    op.execute(sa.text(_UQ_COMMISSIONS_SQL))
    op.execute(sa.text(_PAYMENT_METHOD_LOCATIONS_DDL))
    # The method/period transfers READ the accounts legacy columns —
    # they run only while those exist (a done-state re-run — columns
    # already dropped by step 6d — must not even compile these
    # statements; the methods/periods exist by then).
    if _has_column(bind, "accounts", "legacy_code"):
        op.execute(sa.text(_CREATE_METHODS_SQL))
        op.execute(
            sa.text(_CREATE_COMMISSION_PERIODS_SQL).bindparams(
                sa.bindparam("date_offset", _DATE_OFFSET)
            )
        )

    # 3) cashbox_operations → account_operations + the snapshot fill.
    if _table_exists(bind, "cashbox_operations"):
        op.execute(sa.text(_RENAME_OPERATIONS_SQL))
    if _table_exists(bind, "account_operations"):
        # The old immutable triggers auto-followed the table rename —
        # out BEFORE the snapshot UPDATE, or they abort it. The new-name
        # triggers are created in step 6e (IF NOT EXISTS survives every
        # partial state between here and there).
        for sql in _DROP_OLD_TRIGGERS_SQL:
            op.execute(sa.text(sql))
        for column, sql in _RENAME_OPERATIONS_COLUMNS_SQL:
            if _has_column(bind, "account_operations", column):
                op.execute(sa.text(sql))
        for column, sql in _OPERATIONS_NEW_COLUMNS_SQL:
            if not _has_column(bind, "account_operations", column):
                op.execute(sa.text(sql))
    op.execute(sa.text("DROP INDEX IF EXISTS uq_cashbox_operations_posting"))
    op.execute(sa.text(_UQ_OPERATIONS_SQL))
    op.execute(
        sa.text(_FILL_OPERATION_SNAPSHOTS_SQL).bindparams(
            sa.bindparam("date_offset", _DATE_OFFSET)
        )
    )

    # 4) payments rebuild: cashbox_id → payment_method_id (FK retarget).
    if _has_column(bind, "payments", "cashbox_id") and not _has_column(
        bind, "payments", "payment_method_id"
    ):
        op.execute(sa.text(_DROP_PAYMENTS_REBUILD_SQL))
        op.execute(sa.text(_PAYMENTS_REBUILD_DDL))
        op.execute(sa.text(_COPY_PAYMENTS_SQL))
        for sql in _PAYMENTS_SWAP_SQL:
            op.execute(sa.text(sql))

    # 5) Locations: the default method + availability rows (only while
    #    the legacy JSON list still exists).
    if _has_column(bind, "locations", "quick_record_cashbox_ids"):
        if not _has_column(bind, "locations", "default_payment_method_id"):
            op.execute(sa.text(_LOCATIONS_DEFAULT_COLUMN_SQL))
        op.execute(sa.text(_LOCATIONS_DEFAULT_FILL_SQL))
        op.execute(sa.text(_FILL_METHOD_LOCATIONS_SQL))

    # 6) The old schema goes.
    # 6a) Shop payment attempts: rename + account snapshot + FK retarget.
    if _has_column(bind, "shop_payment_attempts", "cashbox_id"):
        op.execute(sa.text(_DROP_ATTEMPTS_REBUILD_SQL))
        op.execute(sa.text(_ATTEMPTS_REBUILD_DDL))
        op.execute(sa.text(_COPY_ATTEMPTS_SQL))
        for sql in _ATTEMPTS_SWAP_SQL:
            op.execute(sa.text(sql))
    for sql in _ATTEMPTS_INDEXES_SQL:
        op.execute(sa.text(sql))

    # 6b) certificate_settings.online_payment_method_id — NULL: the admin
    #     picks the method once after the release (spec step 6).
    if _table_exists(bind, "certificate_settings") and not _has_column(
        bind, "certificate_settings", "online_payment_method_id"
    ):
        op.execute(sa.text(_CERT_SETTINGS_COLUMN_SQL))

    # 6c) The location JSON list goes (the default column stays).
    if _has_column(bind, "locations", "quick_record_cashbox_ids"):
        op.execute(sa.text(_DROP_QUICK_RECORD_SQL))

    # 6d) accounts loses legacy_code/commission (UNIQUE-constrained
    #     legacy_code forces a rebuild).
    if _has_column(bind, "accounts", "legacy_code"):
        op.execute(sa.text(_DROP_ACCOUNTS_REBUILD_SQL))
        op.execute(sa.text(_ACCOUNTS_REBUILD_DDL))
        op.execute(sa.text(_COPY_ACCOUNTS_SQL))
        for sql in _ACCOUNTS_SWAP_SQL:
            op.execute(sa.text(sql))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_cashboxes_active_lower_name"))
    op.execute(sa.text(_UX_ACCOUNTS_SQL))

    # 6e) The immutable-ledger triggers under the new names + the unlock
    #     table/marker rename (the seed-reset stand-down, data-only).
    if _table_exists(bind, "cashbox_operations_unlock"):
        op.execute(sa.text(_RENAME_UNLOCK_SQL))
    if _table_exists(bind, "account_operations_unlock"):
        op.execute(sa.text(_RENAME_UNLOCK_MARKER_SQL))
    for sql in _NEW_TRIGGERS_SQL:
        op.execute(sa.text(sql))

    # Final: with FK enforcement OFF on this connection, prove the
    # rebuilds kept every reference valid.
    violations = bind.execute(sa.text(_FOREIGN_KEY_CHECK_SQL)).fetchall()
    if violations:
        raise RuntimeError(
            f"Accounts migration (#913): foreign_key_check found"
            f" {len(violations)} violation(s) after the rebuilds —"
            " aborting; restore from backup and investigate."
        )


def downgrade() -> None:
    """Downgrade is refused by design: the old schema cannot express the
    account/method split (spec «Миграция и совместимость» — restore the
    pre-migration DATABASE BACKUP instead)."""
    raise RuntimeError(
        "The #913 migration cannot be downgraded: the old cashbox schema"
        " does not express the account/payment-method split. Restore the"
        " pre-migration database backup instead."
    )
