"""Convert certificate amounts from kopecks to whole rubles (#928)."""

from alembic import op

revision = "a6b9412c8e70"
down_revision = "a6fb073d9929"
branch_labels = None
depends_on = None

_MAX_DOWNGRADE_AMOUNT = (2**63 - 1) // 100
_IMMUTABLE_TRIGGERS = ("certificates_immutable_issue", "certificate_operations_no_update")


def _convert(*, downgrade: bool) -> None:
    connection = op.get_bind()
    # SQLite's legacy transaction mode does not start a transaction for DDL.
    # Keep the trigger changes, data conversion and Alembic stamp together.
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN")

    with connection.begin_nested():
        definitions = []
        for trigger in _IMMUTABLE_TRIGGERS:
            definition = connection.exec_driver_sql(
                "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?", (trigger,),
            ).scalar_one()
            connection.exec_driver_sql(f"DROP TRIGGER {trigger}")
            definitions.append(definition)

        for table, first, second in (
            ("certificates", "nominal", "balance"),
            ("certificate_operations", "amount", "balance_after"),
        ):
            if downgrade:
                invalid = (
                    f"{first} NOT BETWEEN {-_MAX_DOWNGRADE_AMOUNT} AND {_MAX_DOWNGRADE_AMOUNT}"
                    f" OR {second} > {_MAX_DOWNGRADE_AMOUNT}"
                )
                operator = "*"
                reason = "amount exceeds the SQLite integer range in kopecks"
            else:
                invalid = f"{first} % 100 != 0 OR {second} % 100 != 0"
                operator = "/"
                reason = "amount is not an exact number of rubles"

            row_id = connection.exec_driver_sql(
                f"SELECT id FROM {table} WHERE {invalid} LIMIT 1",
            ).scalar()
            if row_id is not None:
                raise RuntimeError(f"Cannot convert {table} row {row_id}: {reason}")
            connection.exec_driver_sql(
                f"UPDATE {table} SET {first} = {first} {operator} 100, "
                f"{second} = {second} {operator} 100",
            )

        for definition in definitions:
            connection.exec_driver_sql(definition)


def upgrade() -> None:
    _convert(downgrade=False)


def downgrade() -> None:
    _convert(downgrade=True)
