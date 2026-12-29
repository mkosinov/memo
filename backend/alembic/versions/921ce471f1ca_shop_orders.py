"""Create the certificate catalog and shop order snapshots (#921)."""

import sqlalchemy as sa

from alembic import op

revision = "921ce471f1ca"
down_revision = "2a646eaa293e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "shop_offers",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("price_rub", sa.Integer, nullable=False),
        sa.Column("kind", sa.String, nullable=False),
        sa.Column("nominal_rub", sa.Integer),
        sa.Column("published", sa.Boolean, nullable=False),
        sa.CheckConstraint("typeof(price_rub) = 'integer' AND price_rub > 0"),
        sa.CheckConstraint(
            "kind <> 'certificate' OR (typeof(nominal_rub) = 'integer' AND nominal_rub > 0)"
        ),
    )
    op.create_table(
        "certificate_settings",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("validity_days", sa.Integer),
        sa.CheckConstraint("id = 1"),
        sa.CheckConstraint(
            "validity_days IS NULL OR (typeof(validity_days) = 'integer' AND validity_days > 0)"
        ),
    )
    op.create_table(
        "shop_orders",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("request_digest", sa.String(64), nullable=False, unique=True),
        sa.Column("items_digest", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("currency", sa.String, nullable=False),
        sa.Column("total_rub", sa.Integer, nullable=False),
        sa.Column("status", sa.String, nullable=False),
    )
    op.create_table(
        "shop_order_items",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("order_id", sa.String(36), sa.ForeignKey("shop_orders.id"), nullable=False),
        sa.Column("position", sa.Integer, nullable=False),
        sa.Column("offer_id", sa.String(36), sa.ForeignKey("shop_offers.id"), nullable=False),
        sa.Column("kind", sa.String, nullable=False),
        sa.Column("price_rub", sa.Integer, nullable=False),
        sa.Column("details", sa.JSON, nullable=False),
        sa.UniqueConstraint("order_id", "position"),
    )
    op.execute("""
CREATE TRIGGER shop_order_items_immutable
BEFORE UPDATE ON shop_order_items
BEGIN
    SELECT RAISE(ABORT, 'shop order item is immutable');
END
""")


def downgrade() -> None:
    op.drop_table("shop_order_items")
    op.drop_table("shop_orders")
    op.drop_table("certificate_settings")
    op.drop_table("shop_offers")
