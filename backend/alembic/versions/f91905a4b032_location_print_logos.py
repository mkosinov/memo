"""Store the two managed print logo keys for each location."""

import sqlalchemy as sa

from alembic import op

revision = "f91905a4b032"
down_revision = "922e9f141acf"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("locations", sa.Column("print_hotel_logo_key", sa.String(100), nullable=True))
    op.add_column("locations", sa.Column("print_studio_logo_key", sa.String(100), nullable=True))


def downgrade() -> None:
    op.drop_column("locations", "print_studio_logo_key")
    op.drop_column("locations", "print_hotel_logo_key")
