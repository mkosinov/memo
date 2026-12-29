"""Add tariff visibility in client web.

Revision ID: a6fb073d9929
Revises: 921ce471f1ca
"""

import sqlalchemy as sa

from alembic import op

revision = "a6fb073d9929"
down_revision = "921ce471f1ca"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "tariffs",
        sa.Column("show_in_web", sa.Boolean(), server_default=sa.true(), nullable=False),
    )


def downgrade() -> None:
    with op.batch_alter_table("tariffs") as batch:
        batch.drop_column("show_in_web")
