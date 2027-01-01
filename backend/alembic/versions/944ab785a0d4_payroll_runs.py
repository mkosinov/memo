"""Add payroll runs and painting sale snapshots."""

import sqlalchemy as sa

from alembic import op

revision = "944ab785a0d4"
down_revision = "943ab785a0d3"
branch_labels = None
depends_on = None


def timestamps() -> tuple[sa.Column, ...]:
    return (
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def upgrade() -> None:
    op.create_table(
        "payroll_runs",
        *timestamps(),
        sa.Column("starts_on", sa.Date(), nullable=False),
        sa.Column("ends_on", sa.Date(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("approved_at", sa.DateTime()),
        sa.Column("approved_by", sa.String(36)),
        sa.Column("snapshot", sa.JSON(), nullable=False),
    )
    op.create_table(
        "payroll_claims",
        *timestamps(),
        sa.Column("source_key", sa.String(64), nullable=False, unique=True),
        sa.Column("run_id", sa.String(36), sa.ForeignKey("payroll_runs.id"), nullable=False),
    )
    op.create_index("ix_payroll_claims_run_id", "payroll_claims", ["run_id"])
    op.add_column("shop_paintings", sa.Column("sale_author_id", sa.String(36)))
    op.add_column("shop_paintings", sa.Column("sale_base_kopecks", sa.Integer()))
    op.add_column("shop_paintings", sa.Column("sale_confirmed_at", sa.DateTime()))
    op.create_index("ix_shop_paintings_sale_confirmed_at", "shop_paintings", ["sale_confirmed_at"])


def downgrade() -> None:
    op.drop_index("ix_shop_paintings_sale_confirmed_at", table_name="shop_paintings")
    op.drop_column("shop_paintings", "sale_confirmed_at")
    op.drop_column("shop_paintings", "sale_base_kopecks")
    op.drop_column("shop_paintings", "sale_author_id")
    op.drop_table("payroll_claims")
    op.drop_table("payroll_runs")
