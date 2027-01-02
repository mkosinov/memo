"""Store a print template and its text placement per location."""

import sqlalchemy as sa
from alembic import op

revision = "a27c9e61d402"
down_revision = "917ab785a0d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE locations ADD COLUMN print_template_image_id VARCHAR REFERENCES media_images(id)")
    op.add_column("locations", sa.Column("print_template_layout", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("locations", "print_template_layout")
    op.drop_column("locations", "print_template_image_id")
