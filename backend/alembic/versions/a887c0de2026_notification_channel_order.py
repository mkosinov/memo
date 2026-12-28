"""Freeze notification channel order (#887)."""

import sqlalchemy as sa
from alembic import op

revision = "a887c0de2026"
down_revision = "a6c8e0f2b4d6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("notification_tasks", sa.Column("channel_order", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("notification_tasks", "channel_order")
