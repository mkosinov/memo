"""Add payroll rules and versions."""
import sqlalchemy as sa

from alembic import op

revision = "942ab785a0d2"
down_revision = "917ab785a0d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    def common():
        return [
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
        ]
    op.create_table("payroll_rules", *common(), sa.Column("name", sa.String(200), nullable=False))
    op.create_table(
        "payroll_versions", *common(),
        sa.Column("rule_id", sa.String(36), sa.ForeignKey("payroll_rules.id"), nullable=False),
        sa.Column("state", sa.String(12), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("starts_on", sa.Date()),
        sa.Column("rules", sa.JSON(), nullable=False),
        sa.Column("published_at", sa.DateTime()),
        sa.Column("published_by", sa.String(36)),
    )
    op.create_index("ux_payroll_draft", "payroll_versions", ["rule_id"], unique=True,
                    sqlite_where=sa.text("state = 'draft'"))
    op.create_index("ux_payroll_date", "payroll_versions", ["rule_id", "starts_on"], unique=True,
                    sqlite_where=sa.text("state = 'published'"))


def downgrade() -> None:
    op.drop_table("payroll_versions")
    op.drop_table("payroll_rules")
