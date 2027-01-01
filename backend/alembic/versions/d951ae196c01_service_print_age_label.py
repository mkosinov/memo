"""Add optional age wording for printed schedules."""

import sqlalchemy as sa

from alembic import op

revision = "d951ae196c01"
down_revision = "a27c9e61d402"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("services", sa.Column("print_age_label", sa.String(120), nullable=True))


def downgrade() -> None:
    op.drop_column("services", "print_age_label")
