"""Store shared print schedule labels."""

import sqlalchemy as sa

from alembic import op

revision = "a951b070e301"
down_revision = "d951ae196c01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "print_schedule_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("labels", sa.JSON(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_print_schedule_settings_singleton"),
    )


def downgrade() -> None:
    op.drop_table("print_schedule_settings")
