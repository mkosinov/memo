"""add payment to locations (GH #854)

Revision ID: d6f8a0c2e4b6
Revises: c6e2a0b8d4f8
Create Date: 2026-12-25

Payment-terms free text for locations, used in notification templates
(variable substitution); never shown on the public site. Nullable with
NO server default — existing rows keep NULL (the seeded data stays NULL
too); see docs/domain-rules/locations.md → Fields.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd6f8a0c2e4b6'
down_revision: Union[str, Sequence[str], None] = 'c8a4e2f6b0d9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(table: str, column: str) -> bool:
    """Check if a column exists (idempotent upgrade, local-run guard)."""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    return column in [c["name"] for c in inspector.get_columns(table)]


def upgrade() -> None:
    """Upgrade schema."""
    if not _column_exists("locations", "payment"):
        op.add_column(
            "locations",
            sa.Column("payment", sa.Text(), nullable=True),
        )


def downgrade() -> None:
    """Downgrade schema."""
    # The batch recreate rebuilds the table from reflected metadata; alembic
    # does NOT carry expression-based indexes over (SAWarning "Skipped
    # unsupported reflection of expression-based index"), so the unique
    # partial index created by c1d2e3f4a5b6 would be silently lost — and a
    # later downgrade step (c1d2e3f4a5b6's own DROP INDEX) would fail with
    # "no such index". Recreate it with the identical definition.
    with op.batch_alter_table("locations", schema=None) as batch_op:
        batch_op.drop_column("payment")
    op.create_index(
        'ux_locations_lower_short_title',
        'locations',
        [sa.text('lower(trim(short_title))')],
        unique=True,
        sqlite_where=sa.text("short_title IS NOT NULL AND trim(short_title) <> ''"),
    )
