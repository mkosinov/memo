"""Add effective-dated staff payroll assignments."""

import sqlalchemy as sa

from alembic import op

revision = "943ab785a0d3"
down_revision = "942ab785a0d2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "payroll_assignments",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("staff_id", sa.String(36), sa.ForeignKey("staff.id", ondelete="CASCADE"), nullable=False),
        sa.Column("rule_id", sa.String(36), sa.ForeignKey("payroll_rules.id"), nullable=False),
        sa.Column("starts_on", sa.Date(), nullable=False),
        sa.Column("remote_location_ids", sa.JSON(), nullable=False),
    )
    op.create_index("ux_payroll_assignment_start", "payroll_assignments", ["staff_id", "starts_on"], unique=True)


def downgrade() -> None:
    op.drop_table("payroll_assignments")
