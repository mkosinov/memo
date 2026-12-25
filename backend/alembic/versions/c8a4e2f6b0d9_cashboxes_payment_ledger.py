"""Cashboxes directory + immutable operation ledger; payments move to cashbox_id (#850)

Revision ID: c8a4e2f6b0d9
Revises: c6e2a0b8d4f8
Create Date: 2026-12-24

The #850 migration (spec 2026-12-21-cashboxes-850-design.md, sections
«Данные и инварианты» and «Миграция и совместимость»):

- ``cashboxes`` — the income-source directory (soft-delete): name,
  ``legacy_code`` (only the three BUILT-IN cashboxes carry it — the API v1
  ``method`` adapter source), the commission rule (``percent`` basis points
  or ``fixed`` kopecks). Active-name uniqueness is the FUNCTIONAL PARTIAL
  index ``UNIQUE(lower(trim(name))) WHERE is_active = 1`` — the
  ``ux_specialties_lower_title`` precedent: autogenerate skips expression
  indexes, so the migration hand-writes the mirror of the ORM
  ``__table_args__`` declaration.
- ``cashbox_operations`` — the immutable ledger: one row per posted
  movement in signed kopecks. Rows are NEVER updated or deleted — two
  BEFORE UPDATE/DELETE triggers RAISE(ABORT) (repo's first triggers, by
  design: the balance is always ``SUM(amount_kopecks)`` and payment
  mutations post reversal rows instead of rewriting history). The
  posting uniqueness ``UNIQUE(payment_source_id, posting_revision, slot)``
  relies on SQLite NULLs being distinct (manual rows carry NULLs and are
  unconstrained).
- ``payments.cashbox_id`` — the ONE cashbox link (nullable: legacy
  payments stay unassigned until a manual PATCH); the old ``method``
  DB column is dropped at the end, so no dual source of truth remains
  (the API v1 ``method`` field survives as the ``legacy_code`` adapter).

Data migration: the three built-in cashboxes are seeded under FIXED
uuids (deterministic seed canon, ``c970adc6b3d6`` / ``b7e8a2c4d6f8``
idiom, zero commission); every payment with a legacy ``method`` is
assigned its cashbox and receives the initial ``receipt`` ledger row
(``amount * 100`` kopecks, ``posting_revision = 1``, service and
cashbox-name snapshots from the CURRENT record→activity→service link,
``actor_id = NULL`` = «Система (миграция)», ``payment_at`` /
``posted_at`` = the historical payment's ``created_at``).

Pre-check FIRST — before ANY DDL: every ``method IS NOT NULL`` payment
must have a full payment → record → activity → service chain; a broken
row raises with the broken-row count. The migration connection runs
NON-transactional DDL (pysqlite auto-commits DDL — alembic logs «Will
assume non-transactional DDL»), so an abort after ``CREATE TABLE``
would leave empty tables behind and break the retry; checking first
leaves the database byte-for-byte untouched (the 611 persona preflight
precedent, ``624dc96d91a1`` — validate, then migrate). The DML backfill
runs after the check, so the spec guarantee holds literally: not a
single payment is transferred on a broken chain.

Idempotency: repeated backfill runs never duplicate — the seed uses
``ON CONFLICT DO NOTHING``, the ledger INSERT combines a
``NOT EXISTS`` guard with the same ``ON CONFLICT DO NOTHING`` on the
posting unique index.

Downgrade restores the ``method`` column (backfilled from the assigned
cashbox's ``legacy_code``, NULL where unassigned / user-defined), then
drops the triggers, the indexes and both tables. Per spec, a rollback
needs a compatible read layer for user-created cashboxes — their
payments come back with ``method = NULL``.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c8a4e2f6b0d9"
down_revision: str | Sequence[str] | None = "c6e2a0b8d4f8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Fixed uuids (NOT random): the built-in cashboxes enter the deterministic
# seed canon — every DB built from this migration carries the same ids
# (spec table «Миграция и совместимость»).
_BUILT_IN_CASHBOXES = (
    # (id, name, legacy_code)
    ("b86e9bfe-1e0b-580b-a7d4-286a2e47f625", "Наличные", "cash"),
    ("fee1289b-d6b8-5e88-8761-68a098e0d315", "Карта", "card"),
    ("e061c273-a91e-50ad-8145-d6a7724ad3b1", "Перевод", "transfer"),
)

# Raw DDL mirroring src/models/cashbox.py and src/models/cashbox_operation.py
# column-for-column in the declarative order create_all emits (own columns,
# then the base-class columns per MRO depth). Alembic never imports src.* —
# repo canon.
_CASHBOXES_DDL = """
CREATE TABLE cashboxes (
    name VARCHAR(100) NOT NULL,
    legacy_code VARCHAR(20),
    commission_kind VARCHAR(10) NOT NULL,
    commission_basis_points INTEGER NOT NULL,
    commission_fixed_kopecks INTEGER,
    is_active BOOLEAN NOT NULL,
    id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE (legacy_code)
)
"""

_CASHBOX_OPERATIONS_DDL = """
CREATE TABLE cashbox_operations (
    cashbox_id VARCHAR(36) NOT NULL,
    amount_kopecks INTEGER NOT NULL,
    operation_type VARCHAR(20) NOT NULL,
    slot VARCHAR(20) NOT NULL,
    payment_source_id VARCHAR(36),
    posting_revision INTEGER,
    service_id VARCHAR(36),
    service_name VARCHAR(255),
    cashbox_name VARCHAR(100),
    reason TEXT,
    actor_id VARCHAR(36),
    payment_at DATETIME NOT NULL,
    posted_at DATETIME NOT NULL,
    id VARCHAR(36) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    FOREIGN KEY (cashbox_id) REFERENCES cashboxes (id)
)
"""

"""
The seed-reset UNLOCK MARKER (GH #850 Task 11). The e2e canon reset clears
the ledger with a plain ``DELETE`` — but a BEFORE DELETE trigger with no
way to stand down would abort it. Dropping/recreating the triggers from
the reset side (the only alternative) bumps the schema cookie from a
SECOND process, which poisons the live backend's pooled connections
("database disk image is malformed" on their next write — reproduced
deterministically). A DATA marker row is the schema-stable stand-down:
the guards fire only while the marker row is ABSENT, the app never
touches the table, and the reset lifts/restores the guard with two plain
data statements (gen_seed_canon.py emits them; no DDL involved). The
table ships EMPTY — the DB-level immutability contract ("a raw
UPDATE/DELETE hits the trigger") holds everywhere outside a reset.
"""

_UNLOCK_TABLE_DDL = """
CREATE TABLE cashbox_operations_unlock (
    id VARCHAR(36) PRIMARY KEY
)
"""

_UNLOCK_MARKER_ID = "cashbox-unlock-seed-reset-marker"

_UNLOCK_MARKER_INSERT_SQL = (
    "INSERT OR REPLACE INTO cashbox_operations_unlock (id) VALUES"
    " ('" + _UNLOCK_MARKER_ID + "')"
)

_NO_UPDATE_TRIGGER_DDL = """
CREATE TRIGGER cashbox_operations_no_update
BEFORE UPDATE ON cashbox_operations
WHEN NOT EXISTS (SELECT 1 FROM cashbox_operations_unlock)
BEGIN
    SELECT RAISE(ABORT, 'cashbox_operations immutable');
END
"""

_NO_DELETE_TRIGGER_DDL = """
CREATE TRIGGER cashbox_operations_no_delete
BEFORE DELETE ON cashbox_operations
WHEN NOT EXISTS (SELECT 1 FROM cashbox_operations_unlock)
BEGIN
    SELECT RAISE(ABORT, 'cashbox_operations immutable');
END
"""

# The full payment → record → activity → service chain, counted over
# migrateable payments only (method IS NOT NULL).
_BROKEN_CHAIN_SQL = """
SELECT COUNT(*) FROM payments p
WHERE p.method IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM records r
      JOIN activities a ON a.id = r.activity_id
      JOIN services s ON s.id = a.service_id
      WHERE r.id = p.record_id
  )
"""

# The ledger row id = the source payment's id: deterministic, unique among
# receipt rows, so a repeated backfill is fully stable.
_LEDGER_BACKFILL_SQL = """
INSERT INTO cashbox_operations (
    cashbox_id, amount_kopecks, operation_type, slot,
    payment_source_id, posting_revision, service_id, service_name,
    cashbox_name, reason, actor_id, payment_at, posted_at,
    id, created_at, updated_at
)
SELECT
    p.cashbox_id,
    p.amount * 100,
    'payment',
    'receipt',
    p.id,
    1,
    s.id,
    s.title,
    c.name,
    NULL,
    NULL,
    p.created_at,
    p.created_at,
    p.id,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM payments p
JOIN cashboxes c ON c.id = p.cashbox_id
JOIN records r ON r.id = p.record_id
JOIN activities a ON a.id = r.activity_id
JOIN services s ON s.id = a.service_id
WHERE p.method IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM cashbox_operations o
      WHERE o.payment_source_id = p.id
        AND o.posting_revision = 1
        AND o.slot = 'receipt'
  )
ON CONFLICT DO NOTHING
"""


def upgrade() -> None:
    """Upgrade schema: the pre-flight chain check, then directory +
    ledger tables, immutable triggers, built-in seeds, payment backfill —
    then the old ``method`` goes."""
    # 0) Pre-flight BEFORE any DDL (see the module docstring: DDL here is
    #    non-transactional, so a broken chain must abort before the first
    #    CREATE TABLE — the migration then leaves NOTHING behind and a
    #    fixed retry starts clean). Every migrateable payment needs the
    #    full payment → record → activity → service chain — the snapshot
    #    source for its ledger row.
    broken = op.get_bind().execute(sa.text(_BROKEN_CHAIN_SQL)).scalar_one()
    if broken:
        raise RuntimeError(
            f"Cannot migrate cashboxes (#850): {broken} payment(s) with a "
            "legacy method have a broken payment -> record -> activity -> "
            "service chain; fix the data and retry — nothing was migrated."
        )

    # 1) Tables (column-for-column mirrors of the ORM models).
    op.execute(sa.text(_CASHBOXES_DDL))
    op.execute(sa.text(_CASHBOX_OPERATIONS_DDL))
    # 1a) The seed-reset unlock marker (empty — the reset inserts the row
    #     as DATA around the ledger DELETE; see the docstring above).
    op.execute(sa.text(_UNLOCK_TABLE_DDL))

    # 1b) The new payments link — nullable (legacy payments stay
    #     unassigned until a manual PATCH). SQLite takes a REFERENCES
    #     clause on ADD COLUMN when the column defaults to NULL. The
    #     downgrade leaves the column in place (only ``method`` returns),
    #     so an upgrade after a downgrade must not re-add it.
    column_exists = op.get_bind().execute(
        sa.text(
            "SELECT COUNT(*) FROM pragma_table_info('payments')"
            " WHERE name = 'cashbox_id'"
        )
    ).scalar_one()
    if not column_exists:
        op.execute(
            sa.text(
                "ALTER TABLE payments ADD COLUMN cashbox_id VARCHAR(36)"
                " REFERENCES cashboxes (id)"
            )
        )

    # 2) Indexes — hand-written mirrors of the models' __table_args__
    #    (autogenerate skips expression indexes; the specialty precedent).
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX ux_cashboxes_active_lower_name"
            " ON cashboxes (lower(trim(name))) WHERE is_active = 1"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX uq_cashbox_operations_posting"
            " ON cashbox_operations (payment_source_id, posting_revision, slot)"
        )
    )

    # 3) The ledger is immutable (spec «Данные и инварианты» — repo's
    #    first triggers; payment corrections post reversal rows instead).
    op.execute(sa.text(_NO_UPDATE_TRIGGER_DDL))
    op.execute(sa.text(_NO_DELETE_TRIGGER_DDL))

    # 4) The three built-in cashboxes — zero commission, fixed uuids;
    #    a repeated run is a no-op (any uniqueness conflict skipped).
    for cashbox_id, name, legacy_code in _BUILT_IN_CASHBOXES:
        op.execute(
            sa.text(
                "INSERT INTO cashboxes (name, legacy_code, commission_kind,"
                " commission_basis_points, commission_fixed_kopecks,"
                " id, created_at, updated_at, is_active)"
                " VALUES (:name, :legacy_code, 'percent', 0, NULL,"
                " :id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1)"
                " ON CONFLICT DO NOTHING"
            ).bindparams(
                sa.bindparam("id", cashbox_id),
                sa.bindparam("name", name),
                sa.bindparam("legacy_code", legacy_code),
            )
        )

    # 5) Assign the built-in cashbox by the legacy method value (a repeated
    #    run touches only unassigned rows — guard on cashbox_id IS NULL).
    op.execute(
        sa.text(
            "UPDATE payments SET cashbox_id ="
            " (SELECT id FROM cashboxes WHERE legacy_code = payments.method)"
            " WHERE method IS NOT NULL AND cashbox_id IS NULL"
        )
    )

    # 6) Initial receipt ledger rows for every migrated payment — the
    #    historical payment date in both date columns, system actor
    #    («Система (миграция)»). The NOT EXISTS guard plus ON CONFLICT DO
    #    NOTHING make a repeated backfill never create second rows.
    op.execute(sa.text(_LEDGER_BACKFILL_SQL))

    # 7) The legacy column goes — cashbox_id is the single source of truth
    #    (the API v1 ``method`` field lives on as the legacy_code adapter).
    op.execute(sa.text("ALTER TABLE payments DROP COLUMN method"))


def downgrade() -> None:
    """Downgrade schema: ``method`` back from the cashbox legacy codes,
    then the ledger machinery out."""
    # Restore the column first (the legacy_code lookup still needs the
    # tables), backfill its values: assigned built-ins → their code,
    # unassigned / user-defined → NULL (the old enum cannot express
    # user-created cashboxes — spec «Миграция и совместимость»).
    op.execute(sa.text("ALTER TABLE payments ADD COLUMN method VARCHAR(20)"))
    op.execute(
        sa.text(
            "UPDATE payments SET method ="
            " (SELECT c.legacy_code FROM cashboxes c WHERE c.id = payments.cashbox_id)"
            " WHERE cashbox_id IS NOT NULL"
        )
    )

    # Triggers reference cashbox_operations — out before the tables.
    op.execute(sa.text("DROP TRIGGER IF EXISTS cashbox_operations_no_delete"))
    op.execute(sa.text("DROP TRIGGER IF EXISTS cashbox_operations_no_update"))
    op.execute(sa.text("DROP INDEX IF EXISTS uq_cashbox_operations_posting"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_cashboxes_active_lower_name"))
    # IF EXISTS on the unlock table: DBs migrated by the pre-#850-review
    # body of this revision (same revision id, before the unlock marker
    # block landed — the dev memo.db precedent) are stamped at head but
    # carry no unlock table, and an alembic upgrade head no-ops on them.
    op.execute(sa.text("DROP TABLE IF EXISTS cashbox_operations_unlock"))
    op.execute(sa.text("DROP TABLE cashbox_operations"))
    op.execute(sa.text("DROP TABLE cashboxes"))
