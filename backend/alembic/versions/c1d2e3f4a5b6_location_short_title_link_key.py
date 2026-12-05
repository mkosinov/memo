"""location short_title becomes the site link key (GH #708)

Revision ID: c1d2e3f4a5b6
Revises: e9f3a5c7b1d9
Create Date: 2026-12-04 00:00:00.000000

Step 1 normalizes the legacy «empty» values (the admin form used to save an
unfilled key as '' or spaces) to NULL. Step 2 creates the partial unique index
on ``lower(trim(short_title))``. Existing duplicate keys make step 2 fail —
the owner checks production with three read-only queries BEFORE deploying.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'c1d2e3f4a5b6'
down_revision: Union[str, Sequence[str], None] = 'e9f3a5c7b1d9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(sa.text(
        "UPDATE locations SET short_title = NULL "
        "WHERE short_title IS NOT NULL AND trim(short_title) = ''"
    ))
    op.create_index(
        'ux_locations_lower_short_title',
        'locations',
        [sa.text('lower(trim(short_title))')],
        unique=True,
        sqlite_where=sa.text("short_title IS NOT NULL AND trim(short_title) <> ''"),
    )


def downgrade() -> None:
    op.drop_index('ux_locations_lower_short_title', table_name='locations')
