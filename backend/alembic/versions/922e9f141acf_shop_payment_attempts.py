"""Add shop payment attempts and online certificate sources (#922)."""

import sqlalchemy as sa

from alembic import op

revision = "922e9f141acf"
down_revision = "922e9f141ace"
branch_labels = None
depends_on = None

_SOURCE_CHECK = (
    "(legacy_sale_id IS NOT NULL) + (shop_order_item_id IS NOT NULL) "
    "+ (manual_request_id IS NOT NULL) = 1"
)
_TARGET_CHECK = (
    "(record_id IS NOT NULL AND sale_id IS NULL AND amount IS NOT NULL "
    "AND amount_kopecks IS NULL) OR "
    "(record_id IS NULL AND sale_id IS NOT NULL AND amount IS NULL "
    "AND typeof(amount_kopecks) = 'integer' AND amount_kopecks > 0)"
)


def upgrade() -> None:
    connection = op.get_bind()
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN")
    op.add_column("shop_orders", sa.Column("paid_at", sa.DateTime))
    op.create_table(
        "shop_payment_attempts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("order_id", sa.String(36), sa.ForeignKey("shop_orders.id"), nullable=False),
        sa.Column("cashbox_id", sa.String(36), sa.ForeignKey("cashboxes.id"), nullable=False),
        sa.Column("merchant", sa.String, nullable=False),
        sa.Column("testing", sa.Boolean, nullable=False),
        sa.Column("total_kopecks", sa.Integer, nullable=False),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("state", sa.String, nullable=False),
        sa.Column("bill_id", sa.String),
        sa.Column("bill_url", sa.String),
        sa.Column("transaction_id", sa.String),
        sa.Column("reason", sa.String),
        sa.Column("next_check_at", sa.DateTime),
        sa.Column("lease_until", sa.DateTime),
        sa.Column("generation", sa.Integer, nullable=False),
        sa.Column("retry_count", sa.Integer, nullable=False),
        sa.UniqueConstraint("merchant", "testing", "bill_id"),
        sa.UniqueConstraint("merchant", "testing", "transaction_id"),
        sa.CheckConstraint(
            "state IN ('creating', 'registration_unknown', 'open', 'needs_review', "
            "'closed_unpaid', 'applied')", name="ck_shop_payment_attempt_state",
        ),
        sa.CheckConstraint(
            "typeof(total_kopecks) = 'integer' AND total_kopecks > 0",
            name="ck_shop_payment_attempt_amount",
        ),
    )
    op.create_index(
        "ux_shop_payment_attempt_open", "shop_payment_attempts", ["order_id"], unique=True,
        sqlite_where=sa.text(
            "state IN ('creating', 'registration_unknown', 'open', 'needs_review')",
        ),
    )
    op.create_index(
        "ix_shop_payment_attempt_reconcile", "shop_payment_attempts",
        ["next_check_at", "lease_until"],
    )
    op.create_table(
        "shop_payment_notices",
        sa.Column("attempt_id", sa.String(36), sa.ForeignKey("shop_payment_attempts.id"), primary_key=True),
        sa.Column("transaction_id", sa.String(50), primary_key=True),
        sa.Column("observed_at", sa.DateTime, nullable=False),
        sa.Column("checked_at", sa.DateTime),
        sa.Column("result", sa.String),
    )
    with op.batch_alter_table("payments") as batch:
        batch.alter_column("record_id", existing_type=sa.String(36), nullable=True)
        batch.alter_column("amount", existing_type=sa.Integer, nullable=True)
        batch.add_column(sa.Column("sale_id", sa.String(36)))
        batch.add_column(sa.Column("amount_kopecks", sa.Integer))
        batch.create_foreign_key("fk_payments_shop_order", "shop_orders", ["sale_id"], ["id"])
        batch.create_unique_constraint("uq_payments_sale", ["sale_id"])
        batch.create_check_constraint("ck_payment_target_amount", _TARGET_CHECK)

    definitions = {}
    for trigger in ("certificates_immutable_issue", "certificate_operations_issue_nominal"):
        definitions[trigger] = connection.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?", (trigger,),
        ).scalar_one()
        connection.exec_driver_sql(f"DROP TRIGGER {trigger}")
    with op.batch_alter_table("certificates") as batch:
        batch.drop_constraint("ck_certificate_source", type_="check")
        batch.alter_column("sale_id", new_column_name="legacy_sale_id", existing_type=sa.String(36))
        batch.add_column(sa.Column("shop_order_item_id", sa.String(36)))
        batch.create_foreign_key(
            "fk_certificate_shop_item", "shop_order_items", ["shop_order_item_id"], ["id"],
        )
        batch.create_unique_constraint("uq_certificate_shop_item", ["shop_order_item_id"])
        batch.create_check_constraint("ck_certificate_source", _SOURCE_CHECK)
    connection.exec_driver_sql(definitions["certificate_operations_issue_nominal"])
    connection.exec_driver_sql(definitions["certificates_immutable_issue"].replace(
        "NEW.sale_id IS NOT OLD.sale_id",
        "NEW.legacy_sale_id IS NOT OLD.legacy_sale_id "
        "OR NEW.shop_order_item_id IS NOT OLD.shop_order_item_id",
    ))


def downgrade() -> None:
    connection = op.get_bind()
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN")
    for query in (
        "SELECT 1 FROM shop_payment_attempts LIMIT 1",
        "SELECT 1 FROM payments WHERE sale_id IS NOT NULL LIMIT 1",
        "SELECT 1 FROM certificates WHERE shop_order_item_id IS NOT NULL LIMIT 1",
    ):
        if connection.exec_driver_sql(query).scalar():
            raise RuntimeError("Preserve shop payment and certificate history before rolling back #922")
    definitions = {}
    for trigger in ("certificates_immutable_issue", "certificate_operations_issue_nominal"):
        definitions[trigger] = connection.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?", (trigger,),
        ).scalar_one()
        connection.exec_driver_sql(f"DROP TRIGGER {trigger}")
    with op.batch_alter_table("certificates") as batch:
        batch.drop_constraint("ck_certificate_source", type_="check")
        batch.drop_constraint("fk_certificate_shop_item", type_="foreignkey")
        batch.drop_constraint("uq_certificate_shop_item", type_="unique")
        batch.drop_column("shop_order_item_id")
        batch.alter_column("legacy_sale_id", new_column_name="sale_id", existing_type=sa.String(36))
        batch.create_check_constraint(
            "ck_certificate_source", "(sale_id IS NULL) <> (manual_request_id IS NULL)",
        )
    connection.exec_driver_sql(definitions["certificate_operations_issue_nominal"])
    connection.exec_driver_sql(definitions["certificates_immutable_issue"].replace(
        "NEW.legacy_sale_id IS NOT OLD.legacy_sale_id "
        "OR NEW.shop_order_item_id IS NOT OLD.shop_order_item_id",
        "NEW.sale_id IS NOT OLD.sale_id",
    ))
    with op.batch_alter_table("payments") as batch:
        batch.drop_constraint("ck_payment_target_amount", type_="check")
        batch.drop_constraint("fk_payments_shop_order", type_="foreignkey")
        batch.drop_constraint("uq_payments_sale", type_="unique")
        batch.drop_column("sale_id")
        batch.drop_column("amount_kopecks")
        batch.alter_column("record_id", existing_type=sa.String(36), nullable=False)
        batch.alter_column("amount", existing_type=sa.Integer, nullable=False)
    op.drop_table("shop_payment_notices")
    op.drop_table("shop_payment_attempts")
    op.drop_column("shop_orders", "paid_at")
