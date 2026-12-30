"""Store shop prices and totals in kopecks (#922)."""

from alembic import op

revision = "922e9f141ace"
down_revision = "b258ece733c1"
branch_labels = None
depends_on = None

_COLUMNS = (
    ("shop_offers", "price_rub", "price_kopecks"),
    ("shop_orders", "total_rub", "total_kopecks"),
    ("shop_order_items", "price_rub", "price_kopecks"),
)


def _convert(*, downgrade: bool) -> None:
    connection = op.get_bind()
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN")
    with connection.begin_nested():
        trigger = connection.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' "
            "AND name = 'shop_order_items_immutable'"
        ).scalar_one()
        connection.exec_driver_sql("DROP TRIGGER shop_order_items_immutable")
        for table, rubles, kopecks in _COLUMNS:
            old, new = (kopecks, rubles) if downgrade else (rubles, kopecks)
            invalid = (
                f"{old} % 100 != 0" if downgrade
                else f"{old} > {(2**63 - 1) // 100}"
            )
            if connection.exec_driver_sql(
                f"SELECT 1 FROM {table} WHERE typeof({old}) != 'integer' OR {invalid} LIMIT 1"
            ).scalar():
                raise RuntimeError(f"Cannot exactly convert {table}.{old}")
            operator = "/" if downgrade else "*"
            connection.exec_driver_sql(f"UPDATE {table} SET {old} = {old} {operator} 100")
            connection.exec_driver_sql(f"ALTER TABLE {table} RENAME COLUMN {old} TO {new}")
        connection.exec_driver_sql(trigger)


def upgrade() -> None:
    _convert(downgrade=False)


def downgrade() -> None:
    _convert(downgrade=True)
