"""records.source — where the record came from: staff or site (GH #761)

Revision ID: a7b3c9d1e5f2
Revises: c1d2e3f4a5b6
Create Date: 2026-12-07 00:00:00.000000

Every row that exists before this revision — staff bookings, reference
imports — reads back as ``staff``: the column arrives NOT NULL with a
server default (SQLite needs one to add a NOT NULL column to a populated
table). Provenance is written at creation only and never edited.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a7b3c9d1e5f2'
down_revision: Union[str, Sequence[str], None] = 'c1d2e3f4a5b6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(table: str, column: str) -> bool:
    """Check if a column exists (idempotent upgrade, local-run guard)."""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    return column in [c["name"] for c in inspector.get_columns(table)]


def upgrade() -> None:
    """Upgrade schema."""
    if not _column_exists("records", "source"):
        with op.batch_alter_table('records', schema=None) as batch_op:
            batch_op.add_column(sa.Column(
                'source', sa.String(length=20), nullable=False,
                server_default='staff',
            ))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('records', schema=None) as batch_op:
        batch_op.drop_column('source')
