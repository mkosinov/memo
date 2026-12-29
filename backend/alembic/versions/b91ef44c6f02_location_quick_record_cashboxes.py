"""Store the cashboxes available for quick recording at a location."""

import sqlalchemy as sa

from alembic import op

revision = "b91ef44c6f02"
down_revision = "a887c0de2026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column("quick_record_cashbox_ids", sa.JSON(), nullable=False, server_default=sa.text("'[]'")),
    )


def downgrade() -> None:
    op.drop_column("locations", "quick_record_cashbox_ids")
