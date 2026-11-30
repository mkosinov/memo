"""add tariff_type to tariffs (GH #676/#678)

Revision ID: e9f3a5c7b1d9
Revises: f2a4b6c8d0e2
Create Date: 2026-12-01 00:00:00.000000

Booking FORMAT the price belongs to (spec 2026-11-30, batch #676/#678/#679):
``group`` — the default, participates in the web schedule price range and
the group-booking seat counters; ``individual`` — stays in the public
payload and the price hint but leaves the group contexts. Column mirrors
the audience recipe (revision ``b3d5f7a9c1e8``).
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'e9f3a5c7b1d9'
down_revision: Union[str, Sequence[str], None] = 'f2a4b6c8d0e2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _column_exists(table: str, column: str) -> bool:
    """Check if a column exists (idempotent upgrade, local-run guard)."""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    return column in [c["name"] for c in inspector.get_columns(table)]


def _backfill_tariff_type(bind) -> None:
    """Derive ``tariff_type`` from the tariff title — EXACT match after
    ``lower(trim(title))``: «индивидуальный» → individual, everything
    else → group. One atomic UPDATE; a re-run rewrites the same values
    (no-op). Covers soft-deleted rows too (no is_active filter)."""
    bind.execute(sa.text(
        "UPDATE tariffs SET tariff_type = CASE"
        " WHEN lower(trim(title)) = 'индивидуальный' THEN 'individual'"
        " ELSE 'group' END"
    ))


def upgrade() -> None:
    """Upgrade schema."""
    if not _column_exists("tariffs", "tariff_type"):
        with op.batch_alter_table('tariffs', schema=None) as batch_op:
            batch_op.add_column(sa.Column(
                'tariff_type', sa.String(length=10), nullable=False,
                server_default='group',
            ))
        _backfill_tariff_type(op.get_bind())


def downgrade() -> None:
    """Downgrade schema (backfill is irreversible — accepted)."""
    with op.batch_alter_table('tariffs', schema=None) as batch_op:
        batch_op.drop_column('tariff_type')
