"""Preserve certificate history while adding admin record refunds (#924)."""

import sqlalchemy as sa

from alembic import op

revision = "b258ece733c1"
down_revision = "a6b9412c8e70"
branch_labels = None
depends_on = None

_ISSUE = (
    "kind = 'issue' AND amount > 0 AND balance_after = amount "
    "AND request_id IS NULL AND channel IS NULL AND target_kind IS NULL AND target_id IS NULL"
)
_DEBIT = (
    "kind = 'debit' AND amount < 0 AND request_id IS NOT NULL "
    "AND channel IS NOT NULL AND channel IN ('admin', 'online') "
    "AND target_kind IS NOT NULL AND target_kind IN ('record', 'sale') "
    "AND target_id IS NOT NULL AND (channel = 'online' OR actor_id IS NOT NULL)"
)
_REFUND = (
    "kind = 'refund' AND amount > 0 AND request_id IS NOT NULL "
    "AND length(request_id) = 36 AND substr(request_id, 9, 1) = '-' "
    "AND substr(request_id, 14, 1) = '-' AND substr(request_id, 19, 1) = '-' "
    "AND substr(request_id, 24, 1) = '-' AND length(replace(request_id, '-', '')) = 32 "
    "AND lower(replace(request_id, '-', '')) NOT GLOB '*[^0-9a-f]*' AND channel IS NOT NULL AND channel = 'admin' "
    "AND target_kind IS NOT NULL AND target_kind = 'record' "
    "AND target_id IS NOT NULL AND actor_id IS NOT NULL AND reversal_of_id IS NOT NULL"
)
_NO_REPLACE_REFUND = """  OR (NEW.reversal_of_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM certificate_operations WHERE reversal_of_id = NEW.reversal_of_id
  ))
"""
_REFUND_DEBIT_TRIGGER = """
CREATE TRIGGER certificate_operations_refund_debit BEFORE INSERT ON certificate_operations
WHEN NEW.kind = 'refund' AND NOT EXISTS (
    SELECT 1 FROM certificate_operations AS debit
    WHERE debit.id = NEW.reversal_of_id AND debit.kind = 'debit'
      AND debit.channel = 'admin' AND debit.target_kind = 'record'
      AND debit.certificate_id = NEW.certificate_id AND debit.target_id = NEW.target_id
      AND debit.amount = -NEW.amount
)
BEGIN
    SELECT RAISE(ABORT, 'certificate refund does not match debit');
END
"""


def _rebuild(*, add_refunds: bool) -> None:
    connection = op.get_bind()
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN")

    with connection.begin_nested():
        if not add_refunds and connection.exec_driver_sql(
            "SELECT EXISTS (SELECT 1 FROM certificate_operations WHERE kind = 'refund')",
        ).scalar_one():
            raise RuntimeError("Cannot downgrade the certificate ledger while it contains refunds")

        triggers = connection.exec_driver_sql(
            "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' "
            "AND tbl_name = 'certificate_operations' AND name != 'certificate_operations_refund_debit'",
        ).all()

        with op.batch_alter_table("certificate_operations", recreate="always") as batch:
            batch.drop_constraint("ck_certificate_operation_context", type_="check")
            if add_refunds:
                batch.create_index("ix_certificate_operations_target", ["target_kind", "target_id", "kind"])
                batch.add_column(sa.Column("reversal_of_id", sa.Integer(), nullable=True))
                batch.create_unique_constraint("uq_certificate_operations_reversal", ["reversal_of_id"])
                context = (
                    f"({_ISSUE} AND reversal_of_id IS NULL) OR "
                    f"({_DEBIT} AND reversal_of_id IS NULL) OR ({_REFUND})"
                )
            else:
                batch.drop_index("ix_certificate_operations_target")
                batch.drop_constraint("uq_certificate_operations_reversal", type_="unique")
                batch.drop_column("reversal_of_id")
                context = f"({_ISSUE}) OR ({_DEBIT})"
            batch.create_check_constraint("ck_certificate_operation_context", context)

        for name, definition in triggers:
            if name == "certificate_operations_no_replace":
                if add_refunds:
                    definition = definition.replace("\nBEGIN", "\n" + _NO_REPLACE_REFUND + "BEGIN", 1)
                else:
                    definition = definition.replace(_NO_REPLACE_REFUND, "", 1)
            connection.exec_driver_sql(definition)

        if add_refunds:
            connection.exec_driver_sql(_REFUND_DEBIT_TRIGGER)


def upgrade() -> None:
    _rebuild(add_refunds=True)


def downgrade() -> None:
    _rebuild(add_refunds=False)
